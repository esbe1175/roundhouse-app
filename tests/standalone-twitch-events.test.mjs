import test from "node:test";
import assert from "node:assert/strict";
import { TwitchLiveEvents } from "../standalone/main/services/twitch-live-events.mjs";

const settle = () => new Promise(setImmediate);
const startedAt = "2026-11-06T16:00:00Z";
const rows = (...ids) => ids.map((id) => ({ platform: "twitch", id }));
const envelope = (type, payload = {}) => ({ metadata: { message_type: type }, payload });
const notification = (id = "123", live = true, extras = {}) =>
  envelope("notification", {
    subscription: { type: live ? "stream.online" : "stream.offline", condition: { broadcaster_user_id: id } },
    event: { broadcaster_user_id: id, ...(live ? { type: "live", started_at: startedAt } : {}) },
    ...extras,
  });
const deferred = () => {
  let resolve;
  const promise = new Promise((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
};

function fixture(context, options = {}) {
  const state = { sockets: [], timers: [], requests: [], events: [] };
  class FixtureSocket extends EventTarget {
    constructor(url) {
      super();
      this.url = url;
      this.closed = false;
      this.writes = [];
      state.sockets.push(this);
    }
    emit(packet) {
      this.receive(typeof packet === "string" ? packet : JSON.stringify(packet));
    }
    receive(data) {
      this.dispatchEvent(new MessageEvent("message", { data }));
    }
    welcome(id = "session-one", keepalive = 10) {
      this.emit(envelope("session_welcome", { session: { id, keepalive_timeout_seconds: keepalive } }));
    }
    close() {
      if (!this.closed) {
        this.closed = true;
        this.dispatchEvent(new Event("close"));
      }
    }
    send(raw) {
      this.writes.push(raw);
    }
  }
  const account = {
    user: options.signedOut ? null : { id: "999" },
    generation: 1,
    privateAccessToken: "fixture-main-process-secret",
    async request(path, params, request) {
      state.requests.push({ path, params, request });
      return options.request ? options.request(path, params, request) : { data: [{ status: "enabled" }] };
    },
  };
  const service = new TwitchLiveEvents({
    account,
    socket: FixtureSocket,
    onEvent: (event) => {
      state.events.push(event);
      options.onEvent?.(event);
    },
    schedule: (callback, ms) => {
      const timer = { callback, ms, cancelled: false, fired: false, unref() {} };
      state.timers.push(timer);
      return timer;
    },
    cancel: (timer) => {
      if (timer) timer.cancelled = true;
    },
  });
  context.after(() => service.dispose());
  return { service, account, state };
}

test("Twitch subscribes to online/offline events through the main account request only", async (context) => {
  const { service, state } = fixture(context);
  service.sync(rows("123", "456"));
  assert.equal(state.sockets.length, 1);
  const socket = state.sockets[0];
  assert.equal(socket.url, "wss://eventsub.wss.twitch.tv/ws");
  socket.welcome();
  await settle();
  assert.equal(state.requests.length, 4);
  for (const [index, { path, params, request }] of state.requests.entries()) {
    assert.equal(path, "eventsub/subscriptions");
    assert.deepEqual(params, {});
    assert.equal(request.method, "POST");
    assert.equal(request.signal.aborted, false);
    assert.deepEqual(request.body, {
      type: index % 2 ? "stream.offline" : "stream.online",
      version: "1",
      condition: { broadcaster_user_id: index < 2 ? "123" : "456" },
      transport: { method: "websocket", session_id: "session-one" },
    });
    assert.equal(request.headers, undefined, "Credential application belongs to the account adapter");
  }
  assert.equal(service.groups[0].subscriptions.size, 4);
  socket.welcome();
  service.sync(rows("456", "123", "123", "not-an-id", "0"));
  await settle();
  assert.equal(state.requests.length, 4, "Repeated welcome/membership data cannot duplicate subscriptions");
  assert.equal(state.sockets.length, 1);
  assert.deepEqual(socket.writes, [], "EventSub needs no chat connection or token-bearing socket writes");
  socket.emit(notification());
  socket.emit(notification("123", false));
  assert.deepEqual(state.events, [
    { id: "123", live: true, startedAt },
    { id: "123", live: false, startedAt: null },
  ]);
  assert.doesNotMatch(
    JSON.stringify({ urls: state.sockets.map(({ url }) => url), events: state.events, requests: state.requests }),
    /fixture-main-process-secret/,
  );
});

test("Twitch waits for an account, closes subscriptions on sign-out, and ignores late packets", async (context) => {
  const { service, account, state } = fixture(context, { signedOut: true });
  service.sync(rows("123"));
  assert.equal(state.sockets.length, 0);
  account.user = { id: "999" };
  service.sync(rows("123"));
  const socket = state.sockets[0];
  socket.welcome();
  await settle();
  account.user = null;
  service.sync(rows("123"));
  assert.equal(socket.closed, true);
  assert.equal(service.groups.length, 0);
  socket.emit(notification());
  socket.welcome("late-session");
  await settle();
  assert.deepEqual(state.events, []);
  assert.equal(state.requests.length, 2);
  assert.ok(state.timers.every(({ cancelled }) => cancelled));
});

test("Keepalive expiry reconnects with bounded backoff and new session subscriptions", async (context) => {
  const { service, state } = fixture(context);
  service.sync(rows("123"));
  const socket = state.sockets[0];
  socket.welcome();
  await settle();
  const health = state.timers.at(-1);
  assert.equal(health.ms, 12000);
  socket.emit(envelope("session_keepalive"));
  assert.equal(health.cancelled, true);
  const refreshed = state.timers.at(-1);
  assert.equal(refreshed.ms, 12000);
  refreshed.callback();
  assert.equal(socket.closed, true);
  const retry = state.timers.at(-1);
  assert.equal(retry.ms, 1000);
  retry.callback();
  assert.equal(state.sockets.length, 2);
  const replacement = state.sockets[1];
  replacement.welcome("session-two");
  await settle();
  assert.equal(state.requests.length, 4);
  assert.equal(state.requests.at(-1).request.body.transport.session_id, "session-two");
  replacement.close();
  state.timers.at(-1).callback();
  for (let attempt = 0; attempt < 9; attempt++) {
    state.sockets.at(-1).close();
    const timer = state.timers.at(-1);
    assert.ok(timer.ms <= 120000);
    timer.callback();
  }
  const count = state.sockets.length;
  service.dispose();
  assert.ok(state.sockets.every(({ closed }) => closed));
  state.sockets.at(-1).emit(notification());
  assert.equal(state.sockets.length, count);
  assert.deepEqual(state.events, []);
});

test("Validated migration transfers subscriptions without duplicate POSTs and retires the old socket", async (context) => {
  const { service, state } = fixture(context);
  service.sync(rows("123"));
  const original = state.sockets[0];
  original.welcome();
  await settle();
  const target = "wss://eventsub.wss.twitch.tv/ws?reconnect=fixture";
  original.emit(envelope("session_reconnect", { session: { reconnect_url: target } }));
  assert.equal(state.sockets.length, 2);
  assert.equal(state.sockets[1].url, target);
  assert.equal(original.closed, false, "Current socket stays active until replacement is welcomed");
  original.emit(envelope("session_reconnect", { session: { reconnect_url: target } }));
  assert.equal(state.sockets.length, 2);
  const replacement = state.sockets[1];
  replacement.welcome("session-transfer");
  await settle();
  assert.equal(original.closed, true);
  assert.equal(state.requests.length, 2);
  original.emit(notification());
  assert.deepEqual(state.events, []);
  replacement.emit(notification());
  assert.equal(state.events.length, 1);
});

test("Migration continues only pending subscription POSTs using the replacement session", async (context) => {
  const pending = deferred();
  let first = true;
  const { service, state } = fixture(context, {
    request: () => {
      if (first) {
        first = false;
        return pending.promise;
      }
      return { data: [{ status: "enabled" }] };
    },
  });
  service.sync(rows("123", "456"));
  state.sockets[0].welcome();
  assert.equal(state.requests.length, 1);
  state.sockets[0].emit(
    envelope("session_reconnect", { session: { reconnect_url: "wss://eventsub.wss.twitch.tv/ws?reconnect=fixture" } }),
  );
  state.sockets[1].welcome("transferred-session");
  pending.resolve({ data: [{ status: "enabled" }] });
  await settle();
  assert.equal(state.requests.length, 4);
  assert.equal(state.requests[0].request.body.transport.session_id, "session-one");
  assert.ok(
    state.requests.slice(1).every(({ request }) => request.body.transport.session_id === "transferred-session"),
  );
  assert.equal(service.groups[0].subscriptions.size, 4);
});

test("Migration rejects foreign hosts, insecure schemes, credentials, ports, fragments and paths", async (context) => {
  for (const url of [
    "ws://eventsub.wss.twitch.tv/ws",
    "wss://eventsub.wss.twitch.tv.attacker.test/ws",
    "wss://attacker.test/ws",
    "wss://secret@eventsub.wss.twitch.tv/ws",
    "wss://eventsub.wss.twitch.tv:444/ws",
    "wss://eventsub.wss.twitch.tv/other",
    "wss://eventsub.wss.twitch.tv/ws#fragment",
    "not-a-url",
  ]) {
    const { service, state } = fixture(context);
    service.sync(rows("123"));
    const socket = state.sockets[0];
    socket.welcome();
    await settle();
    socket.emit(envelope("session_reconnect", { session: { reconnect_url: url } }));
    assert.equal(state.sockets.length, 1, url);
    assert.equal(socket.closed, true, url);
    assert.equal(state.timers.at(-1).ms, 1000);
  }
});

test("Membership changes abort old requests and dispose old sockets before subscribing the current follows", async (context) => {
  const pending = deferred();
  let first = true;
  const { service, state } = fixture(context, {
    request: () => {
      if (first) {
        first = false;
        return pending.promise;
      }
      return { data: [{ status: "enabled" }] };
    },
  });
  service.sync(rows("123", "456"));
  const old = state.sockets[0];
  old.welcome();
  const signal = state.requests[0].request.signal;
  service.sync(rows("456"));
  assert.equal(old.closed, true);
  assert.equal(signal.aborted, true);
  old.emit(notification());
  pending.resolve({ data: [{ status: "enabled" }] });
  state.sockets[1].welcome("new-membership");
  await settle();
  assert.equal(state.requests.length, 3);
  assert.ok(state.requests.slice(1).every(({ request }) => request.body.condition.broadcaster_user_id === "456"));
  assert.deepEqual(state.events, []);
  service.sync([]);
  assert.ok(state.sockets.every(({ closed }) => closed));
});

test("At most three sockets and 300 subscriptions per socket cover the bounded push membership", async (context) => {
  const { service, state } = fixture(context);
  service.sync(Array.from({ length: 500 }, (_, index) => ({ id: String(index + 1) })));
  assert.equal(state.sockets.length, 3);
  assert.deepEqual(
    service.groups.map(({ ids }) => ids.size),
    [150, 150, 150],
  );
  for (const [index, socket] of state.sockets.entries()) socket.welcome(`session-${index}`);
  await settle();
  assert.equal(state.requests.length, 900);
  assert.deepEqual(
    service.groups.map(({ subscriptions }) => subscriptions.size),
    [300, 300, 300],
  );
  const counts = new Map();
  for (const { request } of state.requests)
    counts.set(request.body.transport.session_id, (counts.get(request.body.transport.session_id) || 0) + 1);
  assert.ok([...counts.values()].every((count) => count === 300));
});

test("Malformed, oversized and unrelated notifications cannot become live status events", async (context) => {
  const { service, state } = fixture(context, {
    onEvent: () => {
      throw new Error("Fixture consumer failed");
    },
  });
  service.sync(rows("123"));
  const socket = state.sockets[0];
  socket.welcome();
  await settle();
  for (const packet of ["not json", "null", "[]", "{}", "x".repeat(100001)]) socket.emit(packet);
  socket.receive(new Uint8Array([1, 2]));
  socket.emit(notification("456"));
  socket.emit(
    notification("123", true, { subscription: { type: "stream.online", condition: { broadcaster_user_id: "456" } } }),
  );
  socket.emit(
    notification("123", true, { event: { broadcaster_user_id: "123", type: "rerun", started_at: startedAt } }),
  );
  socket.emit(
    notification("123", true, { event: { broadcaster_user_id: "123", type: "live", started_at: "invalid" } }),
  );
  socket.emit(notification("123", true, { event: { broadcaster_user_id: "123", type: "live", started_at: 1 } }));
  socket.emit(
    notification("123", true, { subscription: { type: "channel.update", condition: { broadcaster_user_id: "123" } } }),
  );
  assert.deepEqual(state.events, []);
  socket.emit(notification());
  socket.emit(notification("123", false));
  assert.equal(state.events.length, 2, "A failing consumer cannot interrupt subsequent packets");
  assert.equal(socket.closed, false);
});

test("Subscription auth and rate-limit failures use polling fallback without a POST retry loop", async (context) => {
  for (const status of [400, 401, 403, 429]) {
    const { service, state } = fixture(context, {
      request: () => {
        throw Object.assign(new Error("Fixture refused"), { status });
      },
    });
    service.sync(rows("123", "456"));
    state.sockets[0].welcome();
    await settle();
    assert.equal(state.requests.length, 1);
    assert.equal(state.sockets.length, 1);
    assert.equal(state.sockets[0].closed, true);
    assert.ok(state.timers.filter(({ cancelled }) => !cancelled).every(({ ms }) => ms >= 120000));
  }
});

test("A subscription cost limit retains already accepted push channels while polling covers the rest", async (context) => {
  let calls = 0;
  const { service, state } = fixture(context, {
    request: () => {
      if (++calls > 1) throw Object.assign(new Error("Subscription cost limit"), { status: 429 });
      return { data: [{ status: "enabled" }] };
    },
  });
  service.sync(rows("123", "456"));
  state.sockets[0].welcome();
  await settle();
  assert.equal(state.requests.length, 2);
  assert.equal(service.groups[0].subscriptions.size, 1);
  assert.equal(state.sockets[0].closed, false);
  state.sockets[0].emit(notification());
  assert.equal(state.events.length, 1);
});
