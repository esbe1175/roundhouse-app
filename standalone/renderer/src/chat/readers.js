import { ChatTimeline, normalizeChatMessage, readTwitchLine } from "../../../shared/chat.mjs";
import { loadSevenTV } from "./emote-catalogs.js";

const connections = new WeakMap();
const CHANNEL = { kick: /^[a-zA-Z0-9_-]{1,100}$/, twitch: /^[a-zA-Z0-9_]{1,25}$/ };
const moderationId = (value) =>
  typeof value === "string" || typeof value === "number" ? String(value).slice(0, 120) : "";
const moderationDetails = (payload, kind) => {
  const value = payload?.deleted_at ?? payload?.banned_at ?? payload?.created_at ?? payload?.timestamp;
  const timestamp = typeof value === "number" ? value : Date.parse(value);
  return {
    kind,
    ...(Number.isFinite(timestamp) && timestamp > 0 ? { timestamp } : {}),
    ...(typeof payload?.reason === "string" ? { reason: payload.reason } : {}),
    ...(Number.isInteger(payload?.duration_seconds) && payload.duration_seconds > 0
      ? { duration: payload.duration_seconds }
      : {}),
  };
};

function openSocket(address, initialize, report) {
  let socket,
    retry,
    health,
    stopped = false,
    failures = 0;
  const connect = () => {
    if (stopped) return;
    report(failures ? "Reconnecting" : "Connecting");
    const current = (socket = new WebSocket(address));
    let activity = Date.now(),
      accepted = false;
    const send = (value) => {
      if (current.readyState === WebSocket.OPEN) current.send(value);
    };
    const ready = () => {
      failures = 0;
      accepted = true;
      report("Live");
    };
    initialize(current, send, ready);
    current.addEventListener("message", () => {
      activity = Date.now();
    });
    current.addEventListener("error", () => current.close());
    health = setInterval(() => {
      if (Date.now() - activity > (accepted ? 300000 : 20000)) current.close();
    }, 5000);
    current.addEventListener("close", () => {
      clearInterval(health);
      if (stopped) return;
      report("Reconnecting");
      retry = setTimeout(connect, Math.min(30000, 1000 * 2 ** Math.min(failures++, 5)));
    });
  };
  connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    clearInterval(health);
    socket?.close();
  };
}

function makeReader(api, channel, remove) {
  const timeline = new ChatTimeline();
  const participants = new Set();
  const listeners = new Set();
  const messageListeners = new Set();
  let dirty = false,
    participantsChanged = false,
    active = false,
    disconnect,
    publishing,
    refresh,
    accountSubscription,
    metadataSequence = 0,
    metadataTimer,
    announcementSequence = 0;
  let state = {
    messages: [],
    participants: [],
    status: "Connecting",
    nativeEmotes: [],
    thirdParty: {},
    announcement: null,
  };
  let channelId = channel.id;
  const announcement = (payload) =>
    payload
      ? normalizeChatMessage(
          channel.platform,
          {
            ...payload,
            id: payload.id || `announcement-${channel.login}`,
            text: payload.text || payload.content,
          },
          channel.login,
        )
      : null;
  const publish = (changes) => {
    if (!active) return;
    state = { ...state, ...changes };
    listeners.forEach((callback) => callback());
  };
  const metadata = async () => {
    const sequence = ++metadataSequence;
    await Promise.all([
      api.chatEmotes({ platform: channel.platform, channel: channel.login }).then(
        (nativeEmotes) => {
          if (sequence === metadataSequence && Array.isArray(nativeEmotes)) publish({ nativeEmotes });
        },
        () => {},
      ),
      loadSevenTV(channel.platform, channelId).then((thirdParty) => {
        if (sequence === metadataSequence && thirdParty) publish({ thirdParty });
      }),
    ]);
  };
  const consume = (event) => {
    if (!active || !event) return;
    if (event.kind === "message") {
      if (timeline.append(event.message)) {
        const message = timeline.get(event.message.id);
        if (!message.moderation)
          for (const callback of messageListeners) {
            try {
              callback(message);
            } catch {
              /* A notification consumer must not interrupt the live feed. */
            }
          }
      }
    } else if (event.kind === "remove") timeline.remove(event.id, { ...event.moderation, timestamp: event.timestamp });
    else if (event.kind === "clear") timeline.clear(event.userId, event.timestamp, event.moderation, event.login);
    else if (event.kind === "announcement") publish({ announcement: event.message });
    dirty = true;
  };
  const startTwitch = () => {
    disconnect = openSocket(
      "wss://irc-ws.chat.twitch.tv:443",
      (socket, send, ready) => {
        const nickname = `justinfan${Math.floor(Math.random() * 90000) + 10000}`;
        let partial = "";
        if (participants.size) {
          participants.clear();
          participantsChanged = true;
        }
        socket.addEventListener("open", () => {
          send("CAP REQ :twitch.tv/tags twitch.tv/commands");
          send("CAP REQ :twitch.tv/membership");
          send("PASS SCHMOOPIIE");
          send(`NICK ${nickname}`);
        });
        socket.addEventListener("message", ({ data }) => {
          partial += String(data);
          if (partial.length > 100000) {
            socket.close();
            return;
          }
          const lines = partial.split("\r\n");
          partial = lines.pop();
          for (const line of lines) {
            const packet = readTwitchLine(line, channel.login);
            if (!packet) continue;
            if (packet.command === "001") send(`JOIN #${channel.login}`);
            if (packet.command === "PING") send(`PONG :${packet.text}`);
            if (packet.command === "ROOMSTATE" || packet.command === "366") ready();
            if (packet.command === "ROOMSTATE" && packet.tags["room-id"] && packet.tags["room-id"] !== channelId) {
              channelId = packet.tags["room-id"];
              void metadata();
            }
            if (packet.command === "RECONNECT") socket.close();
            if (packet.command === "NOTICE") publish({ status: packet.text || "Unavailable" });
            for (const login of packet.participants || []) {
              if (login === nickname) continue;
              if (packet.command === "PART") {
                if (participants.delete(login)) participantsChanged = true;
              } else if (participants.size < 1000 && !participants.has(login)) {
                participants.add(login);
                participantsChanged = true;
              }
            }
            consume(packet.event);
          }
        });
      },
      (status) => publish({ status }),
    );
    void metadata();
  };
  const startKick = async () => {
    try {
      const history = await api.chatHistory("kick", channel.login);
      if (!active) return;
      if (!history.roomId) throw new Error("Chat unavailable");
      channelId = history.channelId;
      timeline.history(
        (history.messages || []).map((message) => normalizeChatMessage("kick", message, channel.login)).filter(Boolean),
      );
      publish({ messages: timeline.snapshot(), announcement: announcement(history.announcement) });
      void metadata();
      if (!api.onKickChat || !api.kickChatSubscribe || !api.kickChatUnsubscribe)
        throw new Error("Restart Roundhouse to update its Kick chat connection.");
      const reconcile = async () => {
        const announcementVersion = announcementSequence;
        try {
          const recent = await api.chatHistory("kick", channel.login);
          if (!active || String(recent.roomId) !== String(history.roomId)) return;
          timeline.history(
            (recent.messages || [])
              .map((message) => normalizeChatMessage("kick", message, channel.login))
              .filter(Boolean),
          );
          publish({
            messages: timeline.snapshot(),
            ...(announcementSequence === announcementVersion
              ? { announcement: announcement(recent.announcement) }
              : {}),
          });
        } catch {
          /* New live messages remain usable when reconnect history fails. */
        }
      };
      // Kick chooses the transport per channel. Its connection tokens and
      // authenticated socket now remain entirely in the main process.
      const release = api.onKickChat((packet) => {
        if (!active || packet?.login !== channel.login) return;
        if (packet.kind === "status") {
          const reconnected = packet.status === "Live" && state.status !== "Live";
          publish({ status: packet.status });
          if (reconnected) void reconcile();
          return;
        }
        if (packet.kind !== "packet" || !packet.data) return;
        const payload = packet.data;
        try {
          if (packet.event === "App\\Events\\ChatMessageEvent")
            consume({ kind: "message", message: normalizeChatMessage("kick", payload, channel.login) });
          if (packet.event === "App\\Events\\MessageDeletedEvent") {
            const moderation = moderationDetails(payload, "deleted");
            consume({
              kind: "remove",
              id: moderationId(payload.message?.id ?? payload.message_id),
              timestamp: moderation.timestamp,
              moderation,
            });
          }
          if (packet.event === "App\\Events\\UserBannedEvent") {
            const user = payload.user || payload.banned_user;
            const userId = moderationId(user?.id ?? user?.user_id ?? payload.user_id);
            const login = typeof user?.username === "string" ? user.username.toLowerCase() : "";
            if (userId || CHANNEL.kick.test(login)) {
              const moderation = moderationDetails(
                payload,
                payload.permanent === false || payload.is_permanent === false || payload.duration_seconds > 0
                  ? "timeout"
                  : "ban",
              );
              consume({ kind: "clear", userId, login, timestamp: moderation.timestamp, moderation });
            }
          }
          if (packet.event === "App\\Events\\ChatroomClearEvent") {
            const moderation = moderationDetails(payload, "clear");
            consume({ kind: "clear", timestamp: moderation.timestamp, moderation });
          }
          if (packet.event === "App\\Events\\PinnedMessageCreatedEvent") {
            announcementSequence++;
            publish({ announcement: announcement(payload.message || payload) });
          }
          if (packet.event === "App\\Events\\PinnedMessageDeletedEvent") {
            announcementSequence++;
            publish({ announcement: null });
          }
        } catch {
          /* One malformed event must not interrupt the rest of the feed. */
        }
      });
      let released = false;
      disconnect = () => {
        if (released) return;
        released = true;
        release();
        void api.kickChatUnsubscribe(channel.login).catch(() => {});
      };
      try {
        await api.kickChatSubscribe(channel.login);
      } catch (error) {
        disconnect();
        disconnect = undefined;
        throw error;
      }
    } catch (error) {
      publish({ status: error.message || "Unavailable" });
      if (active) refresh = setTimeout(startKick, 10000);
    }
  };
  const start = () => {
    active = true;
    publishing = setInterval(() => {
      if (!dirty && !participantsChanged) return;
      const changes = {
        ...(dirty ? { messages: timeline.snapshot() } : {}),
        ...(participantsChanged ? { participants: [...participants].map((login) => ({ login })) } : {}),
      };
      dirty = participantsChanged = false;
      publish(changes);
    }, 64);
    if (channel.platform === "kick") void startKick();
    else startTwitch();
    accountSubscription = api.onAccounts?.(() => void metadata());
    metadataTimer = setInterval(metadata, 300000);
  };
  const stop = () => {
    active = false;
    metadataSequence++;
    clearInterval(publishing);
    clearTimeout(refresh);
    clearInterval(metadataTimer);
    disconnect?.();
    accountSubscription?.();
    remove();
  };
  return {
    channel,
    snapshot: () => state,
    visible: (message) => timeline.visible(message),
    reconcile: (message) => timeline.reconcile(message),
    async loadParticipants() {
      if (!active || channel.platform !== "kick" || !api.kickChatParticipants) return;
      try {
        const participants = await api.kickChatParticipants(channel.login);
        if (Array.isArray(participants)) publish({ participants });
      } catch {
        if (state.participants.length) publish({ participants: [] });
      }
    },
    subscribeMessages(callback) {
      messageListeners.add(callback);
      return () => messageListeners.delete(callback);
    },
    subscribe(callback) {
      listeners.add(callback);
      if (!active) start();
      return () => {
        listeners.delete(callback);
        if (!listeners.size)
          queueMicrotask(() => {
            if (!listeners.size) stop();
          });
      };
    },
  };
}

export function chatReader(api, channel) {
  if (!CHANNEL[channel?.platform]?.test(channel?.login || "")) return null;
  let registry = connections.get(api);
  if (!registry) {
    registry = new Map();
    connections.set(api, registry);
  }
  const key = `${channel.platform}:${channel.login}`;
  if (!registry.has(key))
    registry.set(
      key,
      makeReader(api, channel, () => registry.delete(key)),
    );
  return registry.get(key);
}
