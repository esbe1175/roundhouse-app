import test from "node:test";
import assert from "node:assert/strict";
import { chatReader } from "../standalone/renderer/src/chat/readers.js";
import { normalizeChatMessage } from "../standalone/shared/chat.mjs";

test("fresh public readers share one socket, batch rows, acknowledge pings and never send IRC chat", async () => {
  const originalSocket = globalThis.WebSocket;
  const originalFetch = globalThis.fetch;
  const sockets = [];
  class FixtureSocket extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    writes = [];
    constructor(url) {
      super();
      this.url = url;
      sockets.push(this);
      queueMicrotask(() => this.dispatchEvent(new Event("open")));
    }
    emit(data) {
      this.dispatchEvent(new MessageEvent("message", { data }));
    }
    send(value) {
      this.writes.push(value);
      if (value.startsWith("NICK")) queueMicrotask(() => this.emit(":tmi.twitch.tv 001 fixture :Welcome\r\n"));
      if (value.startsWith("JOIN"))
        queueMicrotask(() =>
          this.emit(
            `:tmi.twitch.tv 353 fixture = #channel :@reader +quiet ${this.writes.find((value) => value.startsWith("NICK ")).slice(5)}\r\n:tmi.twitch.tv 353 fixture = #other :unrelated\r\n@room-id=201 :tmi.twitch.tv ROOMSTATE #channel\r\n@id=1;user-id=7;display-name=Reader;emotes=25:0-4 :reader!reader@host PRIVMSG #channel :Kappa hello\r\nPING :fixture\r\n`,
          ),
        );
    }
    close() {
      this.readyState = 3;
      this.dispatchEvent(new Event("close"));
    }
  }
  globalThis.WebSocket = FixtureSocket;
  globalThis.fetch = async () => new Response("{}", { status: 404 });
  const api = { chatEmotes: async () => [], onAccounts: () => () => {} };
  let releaseOne, releaseTwo, releaseMessages;
  const liveMessages = [];
  try {
    const reader = chatReader(api, { platform: "twitch", login: "channel", id: "201" });
    assert.equal(reader, chatReader(api, { platform: "twitch", login: "channel", id: "201" }));
    releaseMessages = reader.subscribeMessages((message) => liveMessages.push(message));
    assert.equal(sockets.length, 0);
    releaseOne = reader.subscribe(() => {});
    releaseTwo = reader.subscribe(() => {});
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(sockets.length, 1);
    assert.equal(reader.snapshot().status, "Live");
    assert.equal(reader.snapshot().messages[0].text, "Kappa hello");
    assert.deepEqual(reader.snapshot().participants, [{ login: "reader" }, { login: "quiet" }]);
    assert.ok(sockets[0].writes.includes("CAP REQ :twitch.tv/membership"));
    assert.deepEqual(
      liveMessages.map((message) => message.id),
      ["1"],
    );
    assert.equal(sockets[0].writes.includes("PONG :fixture"), true);
    assert.equal(
      sockets[0].writes.some((write) => write.startsWith("PRIVMSG")),
      false,
    );
    const paused = reader.snapshot().messages[0];
    sockets[0].emit(":quiet!quiet@host PART #channel\r\n:newviewer!newviewer@host JOIN :#channel\r\n");
    sockets[0].emit("@target-msg-id=1 :tmi CLEARMSG #channel :Kappa hello\r\n");
    sockets[0].emit("@id=1;user-id=7;display-name=Reader :reader!reader@host PRIVMSG #channel :Replay\r\n");
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(reader.snapshot().messages.length, 1);
    assert.equal(reader.snapshot().messages[0].text, "Kappa hello");
    assert.equal(reader.snapshot().messages[0].moderation.kind, "deleted");
    assert.deepEqual(reader.snapshot().participants, [{ login: "reader" }, { login: "newviewer" }]);
    assert.equal(reader.reconcile(paused), reader.snapshot().messages[0]);
    assert.equal(reader.visible(paused), false);
    assert.deepEqual(
      liveMessages.map((message) => message.id),
      ["1"],
    );
    sockets[0].emit(
      "@id=other;user-id=8;tmi-sent-ts=100 :other!other@host PRIVMSG #channel :Other message\r\n@id=target;user-id=7;tmi-sent-ts=100 :reader!reader@host PRIVMSG #channel :Target message\r\n@ban-duration=60;tmi-sent-ts=200 :tmi CLEARCHAT #channel :reader\r\n",
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(reader.snapshot().messages.find((row) => row.id === "other").moderation, undefined);
    assert.deepEqual(reader.snapshot().messages.find((row) => row.id === "target").moderation, {
      kind: "timeout",
      timestamp: 200,
      duration: 60,
    });
    const alertsBefore = liveMessages.length;
    sockets[0].emit(
      "@target-msg-id=late-deleted;tmi-sent-ts=250 :tmi CLEARMSG #channel :Late original\r\n@id=late-deleted;user-id=9;tmi-sent-ts=200 :late!late@host PRIVMSG #channel :Late original\r\n@target-user-id=10;tmi-sent-ts=250 :tmi CLEARCHAT #channel :timedout\r\n@id=late-banned;user-id=10;tmi-sent-ts=200 :timedout!timedout@host PRIVMSG #channel :Late banned original\r\n",
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(reader.snapshot().messages.find((row) => row.id === "late-deleted").text, "Late original");
    assert.equal(reader.snapshot().messages.find((row) => row.id === "late-deleted").moderation.kind, "deleted");
    assert.equal(reader.snapshot().messages.find((row) => row.id === "late-banned").moderation.kind, "ban");
    assert.equal(liveMessages.length, alertsBefore, "Moderated late originals never trigger notification listeners");
    sockets[0].emit(
      "@id=after-ban;user-id=10;tmi-sent-ts=300 :timedout!timedout@host PRIVMSG #channel :New original\r\n",
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(liveMessages.at(-1).id, "after-ban");
    assert.equal(liveMessages.length, alertsBefore + 1);
    releaseOne();
    await Promise.resolve();
    assert.equal(sockets[0].readyState, 1);
    releaseTwo();
    await Promise.resolve();
    assert.equal(sockets[0].readyState, 3);
  } finally {
    releaseOne?.();
    releaseTwo?.();
    releaseMessages?.();
    await Promise.resolve();
    globalThis.WebSocket = originalSocket;
    globalThis.fetch = originalFetch;
  }
});

test("Kick reader retains moderated originals through gap history and ignores untargeted ban packets", async () => {
  const originalSocket = globalThis.WebSocket,
    originalFetch = globalThis.fetch;
  const subscriptions = [],
    unsubscriptions = [];
  let listener;
  class ForbiddenRendererSocket {
    constructor() {
      throw new Error("Kick credentials and sockets belong in main");
    }
  }
  const emit = (event, payload, login = "channel") => {
    let data = payload;
    if (event === "App\\Events\\ChatMessageEvent") data = normalizeChatMessage("kick", payload, login);
    if (event === "App\\Events\\PinnedMessageCreatedEvent")
      data = { message: normalizeChatMessage("kick", { id: "pin", ...payload.message }, login) };
    listener?.({ login, kind: "packet", event, data });
  };
  globalThis.WebSocket = ForbiddenRendererSocket;
  globalThis.fetch = async () => new Response("{}", { status: 404 });
  const old = { id: "old", text: "Old history", timestamp: 1000 };
  let resolveHistory,
    calls = 0,
    unsubscribe,
    unsubscribeMessages;
  const liveMessages = [];
  const api = {
    chatEmotes: async () => [],
    onAccounts: () => () => {},
    onKickChat: (callback) => {
      listener = callback;
      return () => (listener = null);
    },
    kickChatSubscribe: async (login) => {
      subscriptions.push(login);
      queueMicrotask(() => listener?.({ login, kind: "status", status: "Live" }));
      return { login, subscribed: true };
    },
    kickChatUnsubscribe: async (login) => {
      unsubscriptions.push(login);
      return { login, subscribed: false };
    },
    chatHistory: async () => {
      calls++;
      if (calls === 1) return { channelId: "4", roomId: "3", broadcastId: "5", messages: [old] };
      return new Promise((resolve) => {
        resolveHistory = resolve;
      });
    },
  };
  try {
    const reader = chatReader(api, { platform: "kick", login: "channel", id: "3" });
    unsubscribeMessages = reader.subscribeMessages((message) => liveMessages.push(message));
    unsubscribe = reader.subscribe(() => {});
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(calls, 2);
    assert.deepEqual(subscriptions, ["channel"]);
    emit("App\\Events\\ChatMessageEvent", {
      id: "live",
      content: "Newest live message",
      created_at: "2026-10-07T10:00:00Z",
      sender: { id: 7, username: "Viewer" },
    });
    emit("App\\Events\\MessageDeletedEvent", { message: { id: "old" } });
    emit("App\\Events\\PinnedMessageCreatedEvent", { message: { content: "Newest announcement" } });
    resolveHistory({
      channelId: "4",
      roomId: "3",
      broadcastId: "5",
      messages: [old, { id: "gap", text: "Gap history", timestamp: 2000 }],
      announcement: { content: "Stale announcement" },
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.deepEqual(
      reader.snapshot().messages.map((row) => row.id),
      ["old", "live", "gap"],
    );
    assert.equal(reader.snapshot().messages[0].moderation.kind, "deleted");
    assert.ok(
      reader.snapshot().messages.find((row) => row.id === "live").receivedAt > Date.parse("2026-10-07T10:00:00Z"),
    );
    assert.ok(
      reader.snapshot().messages.find((row) => row.id === "gap").arrivalOrder >
        reader.snapshot().messages.find((row) => row.id === "live").arrivalOrder,
    );
    assert.equal(reader.snapshot().announcement.text, "Newest announcement");
    assert.equal(reader.snapshot().announcement.platform, "kick");
    assert.equal(reader.snapshot().status, "Live");
    assert.deepEqual(
      liveMessages.map((message) => message.id),
      ["live"],
    );
    emit("App\\Events\\ChatMessageEvent", {
      id: "reply",
      content: "Thanks",
      created_at: "2026-10-07T10:00:01Z",
      sender: { id: 8, username: "Another" },
      metadata: { original_message: { id: "live", content: "Newest live message" } },
    });
    assert.deepEqual(liveMessages.at(-1).replyTo, {
      id: "live",
      content: "Newest live message",
      userId: "7",
      login: "viewer",
      name: "Viewer",
    });
    emit("App\\Events\\UserBannedEvent", {});
    emit("App\\Events\\UserBannedEvent", { user: { id: {} } });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(reader.snapshot().messages.find((row) => row.id === "live").moderation, undefined);
    assert.equal(reader.snapshot().messages.find((row) => row.id === "gap").moderation, undefined);
    emit("App\\Events\\UserBannedEvent", {
      user: { id: 7 },
      permanent: false,
      banned_at: "2026-10-07T10:00:00.500Z",
      reason: "Spam",
      duration_seconds: 60,
    });
    emit("App\\Events\\MessageDeletedEvent", { message_id: "gap", reason: "Duplicate" });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.deepEqual(reader.snapshot().messages.find((row) => row.id === "live").moderation, {
      kind: "timeout",
      timestamp: Date.parse("2026-10-07T10:00:00.500Z"),
      reason: "Spam",
      duration: 60,
    });
    assert.equal(reader.snapshot().messages.find((row) => row.id === "gap").moderation.reason, "Duplicate");
    assert.equal(reader.snapshot().messages.find((row) => row.id === "reply").moderation, undefined);
    emit("App\\Events\\ChatroomClearEvent", { created_at: "2026-10-07T10:00:00.500Z" });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(reader.snapshot().messages.find((row) => row.id === "reply").moderation, undefined);
    assert.equal(reader.snapshot().messages.length, 4);
    const alertsBefore = liveMessages.length;
    emit("App\\Events\\MessageDeletedEvent", { message: { id: "late-deleted" } });
    emit("App\\Events\\ChatMessageEvent", {
      id: "late-deleted",
      content: "Late deleted original",
      created_at: "2026-10-07T10:00:00Z",
      sender: { id: 9, username: "Late" },
    });
    emit("App\\Events\\ChatMessageEvent", {
      id: "late-clear",
      content: "Late room-clear original",
      created_at: "2026-10-07T10:00:00Z",
      sender: { id: 10, username: "Cleared" },
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(reader.snapshot().messages.find((row) => row.id === "late-deleted").text, "Late deleted original");
    assert.equal(reader.snapshot().messages.find((row) => row.id === "late-deleted").moderation.kind, "deleted");
    assert.equal(reader.snapshot().messages.find((row) => row.id === "late-clear").moderation.kind, "clear");
    assert.equal(liveMessages.length, alertsBefore, "Neither late originals nor moderation replay the attention sound");
  } finally {
    unsubscribe?.();
    unsubscribeMessages?.();
    await Promise.resolve();
    assert.deepEqual(unsubscriptions, ["channel"]);
    globalThis.WebSocket = originalSocket;
    globalThis.fetch = originalFetch;
  }
});

test("Kick bridge shares one main subscription, receives startup events before acknowledgement and releases pending setup", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("{}", { status: 404 });
  let listener, delayedAcknowledgement, releaseOne, releaseTwo;
  const calls = { start: [], stop: [], listeners: 0, releases: 0 };
  const message = (id, text) => normalizeChatMessage("kick", { id, text, timestamp: 1 }, "omie");
  const api = {
    chatHistory: async () => ({ channelId: "89448", roomId: "89446", messages: [] }),
    chatEmotes: async () => [],
    onAccounts: () => () => {},
    onKickChat: (callback) => {
      calls.listeners++;
      listener = callback;
      return () => calls.releases++;
    },
    kickChatSubscribe: (login) => {
      calls.start.push(login);
      assert.equal(typeof listener, "function", "Attach the event listener before requesting main setup");
      listener({ login, kind: "status", status: "Live" });
      listener({
        login,
        kind: "packet",
        event: "App\\Events\\ChatMessageEvent",
        data: message("early", "Early human"),
      });
      return new Promise((resolve) => (delayedAcknowledgement = resolve));
    },
    kickChatUnsubscribe: async (login) => {
      calls.stop.push(login);
      return { login, subscribed: false };
    },
  };
  try {
    const reader = chatReader(api, { platform: "kick", login: "omie", id: "89448" });
    releaseOne = reader.subscribe(() => {});
    releaseTwo = reader.subscribe(() => {});
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.deepEqual(calls.start, ["omie"]);
    assert.equal(calls.listeners, 1);
    assert.equal(reader.snapshot().status, "Live");
    assert.equal(reader.snapshot().messages[0].text, "Early human");
    listener({
      login: "some_other_room",
      kind: "packet",
      event: "App\\Events\\ChatMessageEvent",
      data: message("other", "Other room"),
    });
    releaseOne();
    await Promise.resolve();
    assert.deepEqual(calls.stop, []);
    listener({
      login: "omie",
      kind: "packet",
      event: "App\\Events\\ChatMessageEvent",
      data: message("shared", "Still shared"),
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.deepEqual(
      reader.snapshot().messages.map((row) => row.id),
      ["early", "shared"],
    );
    releaseTwo();
    await Promise.resolve();
    assert.deepEqual(calls.stop, ["omie"]);
    assert.equal(calls.releases, 1);
    const snapshot = reader.snapshot();
    listener({
      login: "omie",
      kind: "packet",
      event: "App\\Events\\ChatMessageEvent",
      data: message("late", "Late old feed"),
    });
    delayedAcknowledgement({ login: "omie", subscribed: false });
    await new Promise(setImmediate);
    assert.equal(reader.snapshot(), snapshot);
    assert.deepEqual(calls.stop, ["omie"], "A late startup acknowledgement cannot release a different reader");
  } finally {
    releaseOne?.();
    releaseTwo?.();
    delayedAcknowledgement?.({ login: "omie", subscribed: false });
    await Promise.resolve();
    globalThis.fetch = originalFetch;
  }
});

test("Kick bridge recovers each reconnect gap without replaying history as new message notifications", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("{}", { status: 404 });
  let listener,
    release,
    releaseMessages,
    histories = 0;
  const notices = [];
  const message = (id, timestamp) => ({ id, text: id, timestamp });
  const api = {
    chatHistory: async () => {
      histories++;
      return {
        channelId: "89448",
        roomId: "89446",
        messages: [message("history", 1), ...(histories > 2 ? [message("gap", 2)] : [])],
      };
    },
    chatEmotes: async () => [],
    onAccounts: () => () => {},
    onKickChat: (callback) => {
      listener = callback;
      return () => {};
    },
    kickChatSubscribe: async (login) => {
      listener({ login, kind: "status", status: "Live" });
      return { login, subscribed: true };
    },
    kickChatUnsubscribe: async (login) => ({ login, subscribed: false }),
  };
  try {
    const reader = chatReader(api, { platform: "kick", login: "omie", id: "89448" });
    releaseMessages = reader.subscribeMessages((message) => notices.push(message.id));
    release = reader.subscribe(() => {});
    await new Promise(setImmediate);
    assert.equal(histories, 2);
    listener({ login: "omie", kind: "status", status: "Reconnecting" });
    assert.equal(reader.snapshot().status, "Reconnecting");
    listener({ login: "omie", kind: "status", status: "Live" });
    await new Promise(setImmediate);
    assert.equal(histories, 3);
    listener({ login: "omie", kind: "status", status: "Live" });
    await new Promise(setImmediate);
    assert.equal(histories, 3, "A duplicate Live status does not generate another history request");
    listener({
      login: "omie",
      kind: "packet",
      event: "App\\Events\\ChatMessageEvent",
      data: normalizeChatMessage("kick", message("gap", 2), "omie"),
    });
    listener({
      login: "omie",
      kind: "packet",
      event: "App\\Events\\ChatMessageEvent",
      data: normalizeChatMessage("kick", message("live", 3), "omie"),
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.deepEqual(
      reader.snapshot().messages.map((row) => row.id),
      ["history", "gap", "live"],
    );
    assert.deepEqual(notices, ["live"]);
  } finally {
    release?.();
    releaseMessages?.();
    await Promise.resolve();
    globalThis.fetch = originalFetch;
  }
});

test("public channel emotes become available while native metadata is pending and survive a failed account refresh", async () => {
  const originalSocket = globalThis.WebSocket,
    originalFetch = globalThis.fetch;
  class FixtureSocket extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event("open")));
    }
    send(value) {
      if (value.startsWith("NICK")) this.emit(":tmi.twitch.tv 001 fixture :Welcome\r\n");
      if (value.startsWith("JOIN")) this.emit("@room-id=987654321 :tmi.twitch.tv ROOMSTATE #catalog_channel\r\n");
    }
    emit(data) {
      this.dispatchEvent(new MessageEvent("message", { data }));
    }
    close() {
      this.readyState = 3;
      this.dispatchEvent(new Event("close"));
    }
  }
  globalThis.WebSocket = FixtureSocket;
  globalThis.fetch = async (url) =>
    new Response(
      JSON.stringify({
        emote_set: {
          emotes: [
            {
              id: "01FGGAKA0G00064MEQW00DN8V4",
              name: "Prayge",
              data: { host: { files: [{ name: "2x.webp", width: 64, height: 64 }] } },
            },
          ],
        },
      }),
      { status: url.endsWith("users/twitch/987654321") ? 200 : 404 },
    );
  let resolveNative,
    refreshAccount,
    failNative = false,
    release;
  const api = {
    chatEmotes: () =>
      failNative
        ? Promise.reject(new Error("Temporary native catalog failure"))
        : new Promise((resolve) => {
            resolveNative = resolve;
          }),
    onAccounts: (callback) => {
      refreshAccount = callback;
      return () => {};
    },
  };
  try {
    const reader = chatReader(api, { platform: "twitch", login: "catalog_channel", id: "987654321" });
    release = reader.subscribe(() => {});
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(reader.snapshot().status, "Live");
    assert.ok(reader.snapshot().thirdParty.Prayge);
    assert.deepEqual(reader.snapshot().nativeEmotes, []);
    const native = [
      { id: "25", name: "Kappa", image: "https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/2.0" },
    ];
    resolveNative(native);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(reader.snapshot().nativeEmotes, native);
    failNative = true;
    refreshAccount();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(reader.snapshot().nativeEmotes, native);
    assert.ok(reader.snapshot().thirdParty.Prayge);
  } finally {
    release?.();
    await Promise.resolve();
    globalThis.WebSocket = originalSocket;
    globalThis.fetch = originalFetch;
  }
});
