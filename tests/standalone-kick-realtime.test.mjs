import test from "node:test";
import assert from "node:assert/strict";
import { KickRealtime } from "../standalone/main/services/kick-realtime.mjs";

const CHAT_EVENT = "App\\Events\\ChatMessageEvent";
const CENTRIFUGO_URL = "wss://realtime.us-east-1.platform.kick.com/connection/websocket";
const room = "chatrooms.89446.v2";
const settle = () => new Promise(setImmediate);
const ordinaryMessage = (id = "human-one", extras = {}) => ({
  id,
  chatroom_id: 89446,
  content: "Hello [emote:12:Smile]",
  type: "message",
  created_at: "2026-10-14T12:00:00Z",
  sender: {
    id: 123,
    username: "Viewer",
    slug: "viewer",
    identity: { color: "#abcdef", badges: [{ type: "subscriber" }], badges_v2: [] },
    private_account_metadata: "fixture-private-user-data",
  },
  metadata: { message_ref: "fixture-provider-metadata" },
  ...extras,
});

function fixture(context, options = {}) {
  const state = { events: [], requests: [], sockets: [], timers: [], detailCalls: [], authCalls: 0, now: 100000 };
  class FixtureSocket extends EventTarget {
    static OPEN = 1;
    readyState = 0;
    writes = [];
    constructor(url) {
      super();
      this.url = url;
      state.sockets.push(this);
      queueMicrotask(() => {
        if (this.readyState === 3) return;
        this.readyState = 1;
        this.dispatchEvent(new Event("open"));
        if (url.includes("pusher.com"))
          this.emit({ event: "pusher:connection_established", data: JSON.stringify({ socket_id: "fixture.socket" }) });
      });
    }
    emit(packet) {
      this.dispatchEvent(
        new MessageEvent("message", { data: typeof packet === "string" ? packet : JSON.stringify(packet) }),
      );
    }
    send(raw) {
      const packet = JSON.parse(raw);
      this.writes.push(packet);
      if (options.autoReply === false) return;
      if (packet.connect)
        queueMicrotask(() =>
          this.emit({
            id: packet.id,
            connect: { client: "fixture-client", expires: true, ttl: 2700, ping: 25, pong: true },
          }),
        );
      if (packet.subscribe) queueMicrotask(() => this.emit({ id: packet.id, subscribe: {} }));
      if (packet.refresh) queueMicrotask(() => this.emit({ id: packet.id, refresh: { expires: true, ttl: 2700 } }));
      if (packet.event === "pusher:subscribe")
        queueMicrotask(() =>
          this.emit({ event: "pusher_internal:subscription_succeeded", channel: packet.data.channel, data: "{}" }),
        );
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.dispatchEvent(new Event("close"));
    }
    publish(event, data, channel = room) {
      this.emit({ push: { channel, pub: { data: { event, data } } } });
    }
  }
  const service = new KickRealtime({
    account: {
      detail: async (login) => {
        state.detailCalls.push(login);
        return options.detail ? options.detail(login, state) : { id: 89448, chatroom: { id: 89446 } };
      },
    },
    onEvent: (event) => state.events.push(event),
    socket: FixtureSocket,
    request: async (url, requestOptions) => {
      state.requests.push({ url, options: requestOptions });
      if (options.request) return options.request(url, requestOptions, state);
      if (new URL(url).pathname.endsWith("/chat/connection"))
        return {
          data: {
            connections: options.connections || [{ provider: "centrifugo", credentials: { url: CENTRIFUGO_URL } }],
            mode: "websocket",
          },
        };
      assert.equal(url, "https://web.kick.com/api/v1/realtime/auth/connection");
      return { data: { token: `fixture-realtime-secret-${++state.authCalls}` } };
    },
    schedule: (callback, ms) => {
      const timer = {
        callback: (...args) => {
          timer.fired = true;
          return callback(...args);
        },
        ms,
        cancelled: false,
        fired: false,
      };
      state.timers.push(timer);
      return timer;
    },
    cancel: (timer) => {
      if (timer) timer.cancelled = true;
    },
    now: () => state.now,
  });
  context.after(() => service.dispose());
  return { service, state };
}

async function connect(service, state, login = "omie") {
  const result = await service.subscribe(login);
  await settle();
  assert.deepEqual(result, { login, subscribed: true });
  assert.equal(state.sockets.length, 1);
  return state.sockets[0];
}

test("Kick follows the selected Omie transport and forwards ordinary human chat without exposing main credentials", async (context) => {
  const { service, state } = fixture(context);
  const socket = await connect(service, state);
  assert.equal(socket.url, CENTRIFUGO_URL);
  assert.ok(state.events.some((event) => event.kind === "status" && event.status === "Live"));
  const descriptor = state.requests.find((request) => request.url.endsWith("/chat/connection"));
  const auth = state.requests.find((request) => request.url.endsWith("/auth/connection"));
  assert.equal(descriptor.url, "https://web.kick.com/api/v1/realtime/channels/89448/chat/connection");
  const descriptorBody = JSON.parse(descriptor.options.body),
    authBody = JSON.parse(auth.options.body);
  assert.equal(descriptorBody.client.id, authBody.client_id);
  assert.match(authBody.client_id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  assert.equal(descriptor.options.method, "POST");
  assert.equal(auth.options.method, "POST");
  assert.equal(descriptor.options.credentials, "omit");
  assert.equal(auth.options.credentials, "omit");
  assert.equal(auth.options.headers?.Authorization, undefined);
  assert.deepEqual(socket.writes.find((packet) => packet.subscribe)?.subscribe, { channel: room });
  socket.publish(CHAT_EVENT, ordinaryMessage());
  socket.publish(CHAT_EVENT, ordinaryMessage("bot-one", { content: "!uptime", sender: { id: 456, username: "Bot" } }));
  const messages = state.events.filter((event) => event.kind === "packet" && event.event === CHAT_EVENT);
  assert.deepEqual(
    messages.map((event) => event.data.id),
    ["human-one", "bot-one"],
  );
  assert.equal(messages[0].login, "omie");
  assert.equal(messages[0].data.text, "Hello [emote:12:Smile]");
  assert.equal(messages[0].data.name, "Viewer");
  assert.equal(messages[0].data.login, "viewer");
  assert.equal(messages[0].data.color, "#abcdef");
  assert.deepEqual(messages[0].data.badges, ["subscriber"]);
  assert.doesNotMatch(
    JSON.stringify(state.events),
    /fixture-realtime-secret|fixture-private-user-data|fixture-provider-metadata/,
  );
  assert.equal(
    state.sockets.some((value) => value.url.includes("pusher.com")),
    false,
  );
});

test("Kick ignores malformed or other-room publications without interrupting the following human message", async (context) => {
  const { service, state } = fixture(context);
  const socket = await connect(service, state);
  socket.emit("not json");
  socket.publish(CHAT_EVENT, ordinaryMessage("foreign-room"), "chatrooms.999.v2");
  socket.publish(CHAT_EVENT, { content: "No ID", sender: { username: "Viewer" } });
  socket.publish(CHAT_EVENT, { id: "no-text", content: { unsafe: true } });
  socket.publish("App\\Events\\UserBannedEvent", {});
  socket.publish("App\\Events\\UserBannedEvent", { user: { id: {} } });
  socket.publish("unknown-token-event", { token: "fixture-realtime-secret-untrusted" });
  socket.publish(CHAT_EVENT, ordinaryMessage("human-after-invalid"));
  const packets = state.events.filter((event) => event.kind === "packet");
  assert.deepEqual(
    packets.map((event) => event.data.id),
    ["human-after-invalid"],
  );
  assert.equal(state.sockets.length, 1);
  assert.equal(socket.readyState, 1);
});

test("Kick forwards only bounded moderation details and does not let malformed bans clear a room", async (context) => {
  const { service, state } = fixture(context);
  const socket = await connect(service, state);
  socket.publish("App\\Events\\MessageDeletedEvent", {
    message: { id: "removed", content: "fixture-private-deleted-content" },
    reason: "Duplicate",
    token: "fixture-realtime-secret-untrusted",
  });
  socket.publish("App\\Events\\UserBannedEvent", {
    user: { id: 123, username: "Viewer", private_account_metadata: "fixture-private-metadata" },
    permanent: false,
    duration_seconds: 60,
    banned_at: "2026-10-14T12:00:01Z",
    reason: "Spam",
  });
  socket.publish("App\\Events\\UserBannedEvent", { user: { id: {} }, token: "fixture-realtime-secret-untrusted" });
  socket.publish("App\\Events\\ChatroomClearEvent", { created_at: "2026-10-14T12:00:01Z" });
  const packets = state.events.filter((event) => event.kind === "packet");
  assert.deepEqual(
    packets.map((event) => event.event),
    ["App\\Events\\MessageDeletedEvent", "App\\Events\\UserBannedEvent", "App\\Events\\ChatroomClearEvent"],
  );
  assert.equal(packets[0].data.message?.id ?? packets[0].data.message_id, "removed");
  assert.equal(packets[1].data.user?.id ?? packets[1].data.user_id, "123");
  assert.equal(packets[1].data.duration_seconds, 60);
  assert.doesNotMatch(JSON.stringify(packets), /fixture-private|fixture-realtime-secret/);
});

test("legacy Pusher remains available only when selected by Kick's connection descriptor", async (context) => {
  const { service, state } = fixture(context, {
    connections: [{ provider: "pusher", credentials: { app_key: "32cbd69e4b950bf97679", cluster: "us2" } }],
  });
  const socket = await connect(service, state);
  assert.match(socket.url, /^wss:\/\/ws-us2\.pusher\.com\/app\/32cbd69e4b950bf97679\?/);
  assert.equal(state.authCalls, 0);
  assert.ok(socket.writes.some((packet) => packet.event === "pusher:subscribe" && packet.data.channel === room));
  socket.emit({ event: CHAT_EVENT, channel: room, data: JSON.stringify(ordinaryMessage("pusher-human")) });
  assert.equal(state.events.find((event) => event.kind === "packet")?.data.id, "pusher-human");
  assert.ok(state.events.some((event) => event.status === "Live"));
});

test("invalid selected transport does not fall back to a stale Pusher feed", async (context) => {
  const { service, state } = fixture(context, {
    connections: [
      {
        provider: "centrifugo",
        credentials: { url: "wss://foreign.example/connection/websocket?token=fixture-realtime-secret-untrusted" },
      },
      { provider: "pusher", credentials: { app_key: "32cbd69e4b950bf97679", cluster: "us2" } },
    ],
  });
  await service.subscribe("omie");
  await settle();
  assert.equal(state.sockets.length, 0);
  assert.equal(state.authCalls, 0);
  assert.ok(state.timers.some((timer) => !timer.cancelled));
  assert.doesNotMatch(JSON.stringify(state.events), /fixture-realtime-secret|foreign\.example/);
});

test("shared main subscriptions close the transport only after the final reader releases it", async (context) => {
  const { service, state } = fixture(context);
  const [first, second] = await Promise.all([service.subscribe("omie"), service.subscribe("omie")]);
  await settle();
  assert.deepEqual(first, second);
  assert.equal(state.sockets.length, 1);
  assert.equal(state.detailCalls.length, 1);
  const socket = state.sockets[0];
  assert.deepEqual(service.unsubscribe("omie"), { login: "omie", subscribed: false });
  assert.equal(socket.readyState, 1);
  socket.publish(CHAT_EVENT, ordinaryMessage("still-shared"));
  assert.equal(state.events.at(-1).data.id, "still-shared");
  service.unsubscribe("omie");
  assert.equal(socket.readyState, 3);
  const before = state.events.length;
  socket.publish(CHAT_EVENT, ordinaryMessage("released"));
  assert.equal(state.events.length, before);
  assert.ok(state.timers.every((timer) => timer.cancelled || timer.fired));
});

test("an unsubscribe during a pending descriptor cannot create a late socket or leak the eventual token", async (context) => {
  let resolveDescriptor;
  const { service, state } = fixture(context, {
    request: (url) => {
      assert.match(url, /\/chat\/connection$/);
      return new Promise((resolve) => (resolveDescriptor = resolve));
    },
  });
  const pending = service.subscribe("omie");
  await settle();
  assert.equal(typeof resolveDescriptor, "function");
  service.unsubscribe("omie");
  resolveDescriptor({
    data: { connections: [{ provider: "centrifugo", credentials: { url: CENTRIFUGO_URL } }], mode: "websocket" },
  });
  await pending;
  await settle();
  assert.equal(state.sockets.length, 0);
  assert.equal(state.requests.length, 1, "Cancelling the room avoids a subsequent credential request");
  assert.ok(state.timers.every((timer) => timer.cancelled || timer.fired));
});

test("Centrifugo refresh renews credentials in main and responds to its application heartbeat", async (context) => {
  const { service, state } = fixture(context);
  const socket = await connect(service, state);
  const refresh = state.timers.find((timer) => !timer.cancelled && timer.ms > 1000000);
  assert.ok(refresh, "An expiring connection schedules token refresh");
  state.now += refresh.ms;
  await refresh.callback();
  await settle();
  assert.equal(state.authCalls, 2);
  assert.equal(socket.writes.find((packet) => packet.refresh)?.refresh.token, "fixture-realtime-secret-2");
  const authBodies = state.requests
    .filter((request) => request.url.endsWith("/auth/connection"))
    .map((request) => JSON.parse(request.options.body));
  assert.equal(authBodies[0].client_id, authBodies[1].client_id);
  socket.emit({});
  assert.deepEqual(socket.writes.at(-1), {});
  assert.doesNotMatch(JSON.stringify(state.events), /fixture-realtime-secret/);
});

test("Kick reconnect rechecks the selected provider and rejects stale packets from the previous connection", async (context) => {
  const { service, state } = fixture(context);
  const original = await connect(service, state);
  original.close();
  const retry = state.timers.findLast((timer) => !timer.cancelled && timer.ms <= 30000);
  assert.ok(retry);
  state.now += retry.ms;
  await retry.callback();
  await settle();
  assert.equal(state.sockets.length, 2);
  assert.equal(state.authCalls, 2);
  assert.equal(state.requests.filter((request) => request.url.endsWith("/chat/connection")).length, 2);
  original.publish(CHAT_EVENT, ordinaryMessage("stale"));
  state.sockets[1].publish(CHAT_EVENT, ordinaryMessage("reconnected-human"));
  const messages = state.events.filter((event) => event.kind === "packet");
  assert.deepEqual(
    messages.map((event) => event.data.id),
    ["reconnected-human"],
  );
  service.dispose();
  assert.equal(state.sockets[1].readyState, 3);
  assert.ok(state.timers.every((timer) => timer.cancelled || timer.fired));
});
