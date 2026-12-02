import { randomUUID } from "node:crypto";
import { validateChannelLogin } from "../../shared/platforms.mjs";
import { normalizeChatMessage } from "../../shared/chat.mjs";
import { jsonRequest } from "./platform-http.mjs";

const API = "https://web.kick.com/api/v1/realtime";
const ID = /^[1-9][0-9]{0,19}$/;
const KICK_REALTIME_HOST =
  /^realtime\.(?:us|eu|ap|sa|ca|me|af|il|mx)-(?:east|west|central|north|south|northeast|northwest|southeast|southwest)-[1-9]\.platform\.kick\.com$/;
const record = (value) => value && typeof value === "object" && !Array.isArray(value);
const id = (value) =>
  (typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value))) && ID.test(String(value))
    ? String(value)
    : "";
const text = (value, limit = 120) => (typeof value === "string" ? value.slice(0, limit) : "");
const messageId = (value) =>
  typeof value === "string" || (typeof value === "number" && Number.isSafeInteger(value))
    ? String(value).slice(0, 120)
    : "";
const decode = (value) => (typeof value === "string" ? JSON.parse(value) : value);

function transport(body) {
  const descriptor = body?.data;
  if (
    descriptor?.mode !== "websocket" ||
    !Array.isArray(descriptor.connections) ||
    !descriptor.connections.length ||
    descriptor.connections.length > 8
  )
    throw new Error("Kick chat transport is unavailable.");
  for (const connection of descriptor.connections) {
    if (connection?.provider === "centrifugo") {
      const url = new URL(connection.credentials?.url);
      if (
        url.protocol !== "wss:" ||
        !KICK_REALTIME_HOST.test(url.hostname) ||
        url.port ||
        url.pathname !== "/connection/websocket" ||
        url.search ||
        url.hash ||
        url.username ||
        url.password
      )
        throw new Error("Kick returned an invalid chat transport.");
      return { provider: "centrifugo", url: url.href };
    }
    if (connection?.provider === "pusher") {
      const { app_key: key, cluster } = connection.credentials || {};
      if (typeof key !== "string" || !/^[a-zA-Z0-9]{10,64}$/.test(key) || !/^[a-z]{2,4}[0-9]{0,2}$/.test(cluster))
        throw new Error("Kick returned an invalid chat transport.");
      return {
        provider: "pusher",
        url: `wss://ws-${cluster}.pusher.com/app/${key}?protocol=7&client=roundhouse&version=1.0&flash=false`,
      };
    }
  }
  throw new Error("Kick chat transport is unavailable.");
}

// Only fields needed for display cross IPC. Provider tokens, identities and
// arbitrary nested metadata never become renderer state or diagnostics.
function packet(event, payload, login, roomId) {
  if (!record(payload)) return null;
  if (payload.chatroom_id !== undefined && id(payload.chatroom_id) !== roomId) return null;
  const moderation = {};
  for (const key of ["deleted_at", "banned_at", "created_at", "timestamp"]) {
    const value = payload[key];
    if (typeof value === "string") moderation[key] = text(value, 100);
    else if (typeof value === "number" && Number.isFinite(value)) moderation[key] = value;
  }
  if (typeof payload.reason === "string") moderation.reason = text(payload.reason, 500);
  if (Number.isInteger(payload.duration_seconds) && payload.duration_seconds > 0)
    moderation.duration_seconds = Math.min(payload.duration_seconds, 315360000);
  if (typeof payload.permanent === "boolean") moderation.permanent = payload.permanent;
  if (typeof payload.is_permanent === "boolean") moderation.is_permanent = payload.is_permanent;
  switch (event) {
    case "App\\Events\\ChatMessageEvent": {
      const data = normalizeChatMessage("kick", payload, login);
      return data ? { event, data } : null;
    }
    case "App\\Events\\MessageDeletedEvent": {
      const deleted = messageId(payload.message?.id ?? payload.message_id);
      return deleted ? { event, data: { ...moderation, message: { id: deleted } } } : null;
    }
    case "App\\Events\\UserBannedEvent": {
      const user = payload.user || payload.banned_user;
      const userId = messageId(user?.id ?? user?.user_id ?? payload.user_id);
      const username = text(user?.username, 100).toLowerCase();
      if (!userId && !/^[a-zA-Z0-9_-]{1,100}$/.test(username)) return null;
      return { event, data: { ...moderation, user: { id: userId, username } } };
    }
    case "App\\Events\\ChatroomClearEvent":
      return { event, data: moderation };
    case "App\\Events\\PinnedMessageCreatedEvent": {
      const data = normalizeChatMessage("kick", payload.message || payload, login);
      return data ? { event, data: { message: data } } : null;
    }
    case "App\\Events\\PinnedMessageDeletedEvent":
      return { event, data: {} };
    default:
      return null;
  }
}

export class KickRealtime {
  constructor({
    account,
    onEvent,
    request = jsonRequest,
    socket,
    schedule = setTimeout,
    cancel = clearTimeout,
    now = Date.now,
    maxRooms = 32,
  }) {
    this.account = account;
    this.onEvent = onEvent;
    this.request = request;
    this.Socket = socket;
    this.schedule = schedule;
    this.cancel = cancel;
    this.now = now;
    this.maxRooms = Math.min(32, Math.max(1, Math.floor(maxRooms) || 32));
    this.clientId = randomUUID();
    this.rooms = new Map();
  }
  active(room) {
    return this.rooms.get(room.login) === room && room.references > 0;
  }
  emit(room, event) {
    if (!this.active(room)) return;
    try {
      this.onEvent({ login: room.login, ...event });
    } catch {
      // One renderer callback must not interrupt the transport.
    }
  }
  status(room, status) {
    room.status = status;
    this.emit(room, { kind: "status", status });
  }
  async subscribe(login) {
    login = validateChannelLogin("kick", login);
    const existing = this.rooms.get(login);
    if (existing) {
      existing.references++;
      this.status(existing, existing.status);
      await existing.pending;
      return { login, subscribed: this.active(existing) };
    }
    if (this.rooms.size >= this.maxRooms) throw new Error("Too many Kick chat rooms are open.");
    const room = { login, references: 1, generation: 0, failures: 0, status: "Connecting" };
    this.rooms.set(login, room);
    room.pending = this.connect(room);
    await room.pending;
    return { login, subscribed: this.active(room) };
  }
  unsubscribe(login) {
    login = validateChannelLogin("kick", login);
    const room = this.rooms.get(login);
    if (room && --room.references <= 0) {
      this.rooms.delete(login);
      this.stop(room);
    }
    return { login, subscribed: false };
  }
  dispose() {
    const rooms = [...this.rooms.values()];
    this.rooms.clear();
    for (const room of rooms) this.stop(room);
  }
  clearTimer(room, key) {
    if (room[key] !== undefined) this.cancel(room[key]);
    room[key] = undefined;
  }
  stop(room) {
    room.generation++;
    room.controller?.abort();
    room.controller = null;
    for (const key of ["retry", "handshake", "health", "refresh", "refreshDeadline"]) this.clearTimer(room, key);
    const socket = room.socket;
    room.socket = null;
    try {
      socket?.close();
    } catch {
      // A transport already closing needs no further action.
    }
  }
  reconnect(room) {
    if (!this.active(room)) return;
    this.stop(room);
    this.status(room, "Reconnecting");
    const wait = Math.min(30000, 1000 * 2 ** Math.min(room.failures++, 5));
    room.retry = this.schedule(() => {
      room.retry = undefined;
      if (this.active(room)) room.pending = this.connect(room);
    }, wait);
  }
  async post(room, path, body) {
    return this.request(
      `${API}${path}`,
      {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "x-app-platform": "web",
          Referer: "https://kick.com/",
        },
        body: JSON.stringify(body),
        signal: room.controller.signal,
      },
      "Kick chat",
    );
  }
  async token(room) {
    const response = await this.post(room, "/auth/connection", { client_id: this.clientId });
    const token = response?.data?.token;
    if (typeof token !== "string" || !token.length || token.length > 16384)
      throw new Error("Kick chat authorization is unavailable.");
    return token;
  }
  async connect(room) {
    if (!this.active(room)) return;
    const generation = ++room.generation;
    room.controller = new AbortController();
    const valid = () => this.active(room) && room.generation === generation;
    this.status(room, room.failures ? "Reconnecting" : "Connecting");
    try {
      const detail = await this.account.detail(room.login);
      if (!valid()) return;
      const channelId = id(detail?.id);
      const roomId = id(detail?.chatroom?.id);
      if (!channelId || !roomId) throw new Error("Kick chat room is unavailable.");
      room.roomId = roomId;
      room.channel = `chatrooms.${roomId}.v2`;
      const descriptor = await this.post(room, `/channels/${channelId}/chat/connection`, {
        client: { id: this.clientId, type: "web" },
        capabilities: { accepted_providers: [{ provider: "pusher" }, { provider: "centrifugo" }] },
      });
      if (!valid()) return;
      const assigned = transport(descriptor);
      const token = assigned.provider === "centrifugo" ? await this.token(room) : null;
      if (!valid()) return;
      const Socket = this.Socket || globalThis.WebSocket;
      const current = (room.socket = new Socket(assigned.url));
      room.provider = assigned.provider;
      room.commandId = 0;
      room.connectAccepted = false;
      room.subscriptionAccepted = false;
      room.refreshId = undefined;
      room.lastActivity = this.now();
      const connected = () => valid() && room.socket === current;
      const send = (value) => {
        if (connected() && current.readyState === 1) current.send(JSON.stringify(value));
      };
      room.send = send;
      room.handshake = this.schedule(() => {
        if (connected()) this.reconnect(room);
      }, 20000);
      current.addEventListener("open", () => {
        if (assigned.provider === "centrifugo") {
          room.connectId = ++room.commandId;
          send({ id: room.connectId, connect: { token, name: "js" } });
        }
      });
      current.addEventListener("error", () => {
        if (connected()) this.reconnect(room);
      });
      current.addEventListener("close", () => {
        if (connected()) this.reconnect(room);
      });
      current.addEventListener("message", ({ data }) => {
        if (!connected() || typeof data !== "string" || data.length > 2000000) return;
        room.lastActivity = this.now();
        const frames = data.split("\n");
        if (frames.length > 1000) return;
        for (const frame of frames) {
          if (!connected()) break;
          try {
            const envelope = JSON.parse(frame);
            if (!record(envelope)) continue;
            if (assigned.provider === "centrifugo") this.centrifugo(room, envelope, connected);
            else this.pusher(room, envelope);
          } catch {
            // Ignore one malformed upstream packet without logging its content.
          }
        }
      });
    } catch {
      if (valid()) this.reconnect(room);
    }
  }
  ready(room) {
    if (room.subscriptionAccepted) return;
    room.subscriptionAccepted = true;
    this.clearTimer(room, "handshake");
    room.failures = 0;
    this.status(room, "Live");
  }
  health(room, seconds) {
    this.clearTimer(room, "health");
    const delay = Math.min(300000, Math.max(10000, seconds * 1000 + 15000));
    const check = () => {
      if (!this.active(room) || !room.socket) return;
      const remaining = delay - (this.now() - room.lastActivity);
      if (remaining <= 0) return this.reconnect(room);
      room.health = this.schedule(check, remaining);
    };
    room.health = this.schedule(check, delay);
  }
  expiration(room, reply) {
    this.clearTimer(room, "refresh");
    if (reply.expires !== true) return;
    if (!Number.isInteger(reply.ttl) || reply.ttl <= 0 || reply.ttl > 86400) return this.reconnect(room);
    const delay = Math.max(1000, (reply.ttl - Math.min(30, reply.ttl / 2)) * 1000);
    const current = room.socket;
    room.refresh = this.schedule(async () => {
      room.refresh = undefined;
      try {
        const token = await this.token(room);
        if (!this.active(room) || room.socket !== current) return;
        room.refreshId = ++room.commandId;
        room.refreshDeadline = this.schedule(() => {
          if (this.active(room) && room.socket === current) this.reconnect(room);
        }, 20000);
        room.send({ id: room.refreshId, refresh: { token } });
      } catch {
        if (this.active(room) && room.socket === current) this.reconnect(room);
      }
    }, delay);
  }
  publication(room, envelope) {
    if (!record(envelope) || typeof envelope.event !== "string" || room.status !== "Live") return;
    const safe = packet(envelope.event, decode(envelope.data), room.login, room.roomId);
    if (safe) this.emit(room, { kind: "packet", ...safe });
  }
  centrifugo(room, envelope, connected) {
    if (!Object.keys(envelope).length) {
      if (room.pong) room.send({});
      return;
    }
    if (envelope.error && [room.connectId, room.subscribeId, room.refreshId].includes(envelope.id))
      return this.reconnect(room);
    if (envelope.id === room.connectId && record(envelope.connect)) {
      if (room.connectAccepted) return;
      room.connectAccepted = true;
      room.pong = envelope.connect.pong === true;
      this.health(room, Number.isInteger(envelope.connect.ping) ? envelope.connect.ping : 25);
      this.expiration(room, envelope.connect);
      if (!connected()) return;
      room.subscribeId = ++room.commandId;
      room.send({ id: room.subscribeId, subscribe: { channel: room.channel } });
    } else if (envelope.id === room.subscribeId && record(envelope.subscribe)) this.ready(room);
    else if (envelope.id === room.refreshId && record(envelope.refresh)) {
      room.refreshId = undefined;
      this.clearTimer(room, "refreshDeadline");
      this.expiration(room, envelope.refresh);
    } else if (record(envelope.push)) {
      if (envelope.push.disconnect) return this.reconnect(room);
      if (envelope.push.channel !== room.channel) return;
      if (envelope.push.unsubscribe) return this.reconnect(room);
      if (record(envelope.push.pub)) this.publication(room, envelope.push.pub.data);
    }
  }
  pusher(room, envelope) {
    if (envelope.event === "pusher:error") return this.reconnect(room);
    const payload = decode(envelope.data);
    if (envelope.event === "pusher:connection_established") {
      if (room.connectAccepted) return;
      room.connectAccepted = true;
      this.health(room, Number.isInteger(payload?.activity_timeout) ? payload.activity_timeout : 120);
      room.send({ event: "pusher:subscribe", data: { channel: room.channel, auth: "" } });
    } else if (envelope.event === "pusher:ping") room.send({ event: "pusher:pong", data: {} });
    else if (envelope.channel === room.channel) {
      if (envelope.event === "pusher_internal:subscription_succeeded") this.ready(room);
      else this.publication(room, { event: envelope.event, data: payload });
    }
  }
}
