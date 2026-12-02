import { emoteImage } from "./emotes.mjs";

export const CHAT_WINDOW = 600;
// This counter belongs to the renderer's shared module, so different public
// readers have one receipt order even when their clocks or publish timers differ.
let nextChatArrival = 0;
const chatArrival = (message) => ({ ...message, receivedAt: Date.now(), arrivalOrder: ++nextChatArrival });
const arrivalCompare = (left, right) =>
  Number.isSafeInteger(left.arrivalOrder) && Number.isSafeInteger(right.arrivalOrder)
    ? left.arrivalOrder - right.arrivalOrder
    : left.timestamp - right.timestamp;
const cleanText = (value, limit = 10000) => (typeof value === "string" ? value.slice(0, limit) : "");
const safeId = (value) => (typeof value === "string" || typeof value === "number" ? String(value).slice(0, 120) : "");
const badgeName = (badge) => {
  const name = cleanText(typeof badge === "string" ? badge : badge?.type || badge?.name, 40).toLowerCase();
  return (
    { admin: "staff", global_mod: "staff", owner: "broadcaster", streamer: "broadcaster", mod: "moderator" }[name] ||
    name
  );
};

// Both history adapters and public live readers use the same reply shape. Keep
// only message context; provider metadata may contain unrelated user details.
export function normalizeChatReply(payload) {
  const target = payload?.replyTo || payload?.metadata?.original_message;
  if (!target || typeof target !== "object" || Array.isArray(target)) return null;
  const id = safeId(target.id);
  if (!id) return null;
  const sender = target.sender || target.user || payload.metadata?.original_sender || {};
  const userId = safeId(target.userId ?? target.user_id ?? sender.id);
  const login = cleanText(target.login ?? target.user_login ?? sender.login ?? sender.username, 100).toLowerCase();
  const name = cleanText(
    target.name ?? target.display_name ?? target.username ?? sender.displayName ?? sender.username,
    100,
  );
  const threadId = safeId(target.threadId);
  const threadUserId = safeId(target.threadUserId);
  const threadLogin = cleanText(target.threadLogin, 100).toLowerCase();
  return {
    id,
    content: cleanText(target.content ?? target.text, 5000),
    ...(userId ? { userId } : {}),
    ...(login ? { login } : {}),
    ...(name ? { name } : {}),
    ...(threadId ? { threadId } : {}),
    ...(threadUserId ? { threadUserId } : {}),
    ...(threadLogin ? { threadLogin } : {}),
  };
}

export function normalizeChatMessage(platform, payload, channel = "") {
  if (!["kick", "twitch", "youtube"].includes(platform) || !payload) return null;
  const sender = payload.sender || payload.user || {};
  const id = safeId(payload.id);
  const text = cleanText(payload.text ?? payload.content);
  if (!id || !text) return null;
  const rawTime = payload.timestamp ?? payload.created_at;
  const time = typeof rawTime === "number" ? rawTime : Date.parse(rawTime);
  return {
    id,
    platform,
    channel,
    key: `${platform}:${channel}:${id}`,
    userId: safeId(payload.userId ?? sender.id),
    login: cleanText(payload.login ?? sender.login ?? sender.username ?? payload.username, 100).toLowerCase(),
    name: cleanText(payload.name ?? sender.username, 100) || "Viewer",
    color: /^#[0-9a-f]{6}$/i.test(payload.color ?? sender.identity?.color ?? "")
      ? (payload.color ?? sender.identity.color)
      : "",
    text,
    timestamp: Number.isFinite(new Date(time).getTime()) ? time : Date.now(),
    emotes: cleanText(payload.emotes, 6000),
    // Adapters can supply native emotes without leaking provider-specific
    // fragments into the renderer. Offsets are inclusive Unicode code points.
    emoteRanges: (Array.isArray(payload.emoteRanges) ? payload.emoteRanges : []).slice(0, 500).flatMap((item) => {
      const image = emoteImage(item?.image);
      return image &&
        Number.isInteger(item.start) &&
        Number.isInteger(item.end) &&
        item.start >= 0 &&
        item.end >= item.start
        ? [
            {
              start: item.start,
              end: item.end,
              image,
              name: cleanText(item.name, 100),
              id: safeId(item.id),
              ...(Number.isFinite(item.width) &&
              item.width > 0 &&
              item.width <= 16384 &&
              Number.isFinite(item.height) &&
              item.height > 0 &&
              item.height <= 16384
                ? { width: item.width, height: item.height }
                : {}),
              ...(item.overlay ? { overlay: true } : {}),
            },
          ]
        : [];
    }),
    badges: (Array.isArray(payload.badges)
      ? payload.badges
      : Array.isArray(sender.identity?.badges)
        ? sender.identity.badges
        : []
    )
      .slice(0, 10)
      .map(badgeName)
      .filter(Boolean),
    replyTo: normalizeChatReply(payload),
  };
}

export function readTwitchLine(line, channel = "") {
  let rest = line;
  const tags = {};
  let sender = "";
  if (rest.startsWith("@")) {
    const boundary = rest.indexOf(" ");
    if (boundary < 0) return null;
    for (const item of rest.slice(1, boundary).split(";")) {
      const separator = item.indexOf("=");
      const name = separator < 0 ? item : item.slice(0, separator);
      tags[name] =
        separator < 0
          ? ""
          : item
              .slice(separator + 1)
              .replace(
                /\\(.)/g,
                (_, character) => ({ s: " ", ":": ";", n: "\n", r: "\r", "\\": "\\" })[character] || character,
              );
    }
    rest = rest.slice(boundary + 1);
  }
  if (rest.startsWith(":")) {
    const boundary = rest.indexOf(" ");
    if (boundary < 0) return null;
    sender = rest.slice(1, boundary);
    rest = rest.slice(boundary + 1);
  }
  const boundary = rest.indexOf(" ");
  const command = boundary < 0 ? rest : rest.slice(0, boundary);
  const parameters = boundary < 0 ? "" : rest.slice(boundary + 1);
  const textAt = parameters.startsWith(":") ? 0 : parameters.indexOf(" :");
  const text = textAt < 0 ? "" : parameters.slice(textAt + (textAt === 0 ? 1 : 2));
  if (command === "353" || command === "JOIN" || command === "PART") {
    const room = command === "353" ? parameters.slice(0, textAt).split(" ").at(-1) : parameters.split(" ")[0];
    if (room?.replace(/^:/, "").toLowerCase() !== `#${channel.toLowerCase()}`) return { command, tags };
    const logins =
      command === "353" ? text.split(" ").map((name) => name.replace(/^[@+]+/, "")) : [sender.split("!")[0]];
    return {
      command,
      tags,
      participants: logins.map((login) => login.toLowerCase()).filter((login) => /^[a-z0-9_]{1,25}$/.test(login)),
    };
  }
  if (command === "PRIVMSG")
    return {
      command,
      tags,
      event: {
        kind: "message",
        message: normalizeChatMessage(
          "twitch",
          {
            id: tags.id,
            userId: tags["user-id"],
            login: sender.split("!")[0],
            name: tags["display-name"] || sender.split("!")[0],
            color: tags.color,
            text,
            timestamp: Number(tags["tmi-sent-ts"]) || Date.now(),
            emotes: tags.emotes,
            badges: (tags.badges || "")
              .split(",")
              .map((badge) => badge.split("/")[0])
              .filter(Boolean),
            replyTo: tags["reply-parent-msg-id"]
              ? {
                  id: tags["reply-parent-msg-id"],
                  content: tags["reply-parent-msg-body"],
                  userId: tags["reply-parent-user-id"],
                  login: tags["reply-parent-user-login"],
                  name: tags["reply-parent-display-name"],
                  threadId: tags["reply-thread-parent-msg-id"],
                  threadUserId: tags["reply-thread-parent-user-id"],
                  threadLogin: tags["reply-thread-parent-user-login"],
                }
              : null,
          },
          channel,
        ),
      },
    };
  if (command === "USERNOTICE" && tags["msg-id"] === "announcement")
    return {
      command,
      tags,
      event: {
        kind: "announcement",
        message: normalizeChatMessage(
          "twitch",
          {
            id: tags.id || `announcement-${tags["tmi-sent-ts"] || Date.now()}`,
            userId: tags["user-id"],
            login: sender.split("!")[0],
            name: tags["display-name"] || sender.split("!")[0],
            color: tags.color,
            text,
            timestamp: Number(tags["tmi-sent-ts"]) || Date.now(),
            emotes: tags.emotes,
            badges: (tags.badges || "")
              .split(",")
              .map((badge) => badge.split("/")[0])
              .filter(Boolean),
          },
          channel,
        ),
      },
    };
  const moderationTime =
    Number.isFinite(Number(tags["tmi-sent-ts"])) && Number(tags["tmi-sent-ts"]) > 0
      ? { timestamp: Number(tags["tmi-sent-ts"]) }
      : {};
  if (command === "CLEARMSG")
    return { command, tags, event: { kind: "remove", id: tags["target-msg-id"], ...moderationTime } };
  if (command === "CLEARCHAT") {
    // Twitch's trailing login identifies a ban/timeout even if optional tags
    // are absent. Only a command without a target means a room-wide clear.
    const login = text.toLowerCase();
    if (text && !/^[a-z0-9_]{1,25}$/.test(login)) return { command, tags };
    const userId = safeId(tags["target-user-id"]);
    const duration = Number(tags["ban-duration"]);
    const targeted = !!userId || !!login;
    return {
      command,
      tags,
      event: {
        kind: "clear",
        ...(userId ? { userId } : {}),
        ...(login ? { login } : {}),
        moderation: {
          kind: targeted ? (Number.isInteger(duration) && duration > 0 ? "timeout" : "ban") : "clear",
          ...(targeted && Number.isInteger(duration) && duration > 0 ? { duration } : {}),
        },
        ...moderationTime,
      },
    };
  }
  return { command, tags, text };
}

export class ChatTimeline {
  constructor(limit = CHAT_WINDOW) {
    this.limit = limit;
    this.rows = new Map();
    this.removed = new Map();
    this.cutoffs = new Map();
    this.seen = new Set();
    this.historyFloor = -Infinity;
  }
  append(message) {
    if (!message || this.seen.has(message.id) || this.rows.has(message.id)) return false;
    // A deletion can arrive before its original. Keep that original available
    // for reveal, without undoing its moderation or treating it as a new alert.
    this.rows.set(message.id, this.replyContext(this.marked(chatArrival(message))));
    this.remember(message.id);
    this.trim();
    return true;
  }
  history(messages) {
    // Sort only this recovered batch. Initial history is chronological; a later
    // gap recovery appends unseen rows without moving the conversation on screen.
    const recovered = messages.filter(Boolean).sort((left, right) => left.timestamp - right.timestamp);
    for (const message of recovered) {
      if (message.timestamp < this.historyFloor || this.seen.has(message.id) || this.rows.has(message.id)) continue;
      this.rows.set(message.id, this.marked(chatArrival(message)));
      this.remember(message.id);
      this.trim();
    }
  }
  remember(id) {
    this.seen.add(id);
    if (this.seen.size > this.limit * 4) this.seen.delete(this.seen.values().next().value);
  }
  trim() {
    if (this.rows.size <= this.limit) return;
    const id = this.rows.keys().next().value;
    // History cannot replay records older than the source window already
    // discarded. Live packets always bypass this floor, regardless of clock.
    this.historyFloor = Math.max(this.historyFloor, this.rows.get(id).timestamp);
    this.rows.delete(id);
  }
  remove(id, details = {}) {
    id = safeId(id);
    if (!id) return;
    if (!this.removed.has(id)) this.removed.set(id, normalizeModeration(details, "deleted"));
    const message = this.rows.get(id);
    if (message) this.rows.set(id, this.marked(message));
    if (this.removed.size > this.limit * 4) this.removed.delete(this.removed.keys().next().value);
  }
  clear(userId, time = Date.now(), details = {}, login = "") {
    const id = safeId(userId);
    const name = cleanText(login, 100).toLowerCase();
    const user = id ? `id:${id}` : name ? `login:${name}` : "*";
    const moderation = normalizeModeration({ ...details, timestamp: time }, user === "*" ? "clear" : "ban");
    if ((this.cutoffs.get(user)?.timestamp || 0) > moderation.timestamp) return;
    this.cutoffs.set(user, moderation);
    if (this.cutoffs.size > this.limit) {
      const oldest = [...this.cutoffs.keys()].find((key) => key !== "*");
      if (oldest) this.cutoffs.delete(oldest);
    }
    for (const [id, message] of this.rows) this.rows.set(id, this.marked(message));
  }
  snapshot() {
    return [...this.rows.values()].map((message) => this.get(message.id));
  }
  get(id) {
    const message = this.rows.get(id);
    if (!message) return null;
    const resolved = this.replyContext(message);
    if (resolved !== message) this.rows.set(id, resolved);
    return resolved;
  }
  reconcile(message) {
    if (!message) return null;
    const current = this.rows.get(message.id);
    return current?.key === message.key ? this.get(message.id) : this.marked(message);
  }
  moderation(message) {
    if (message.moderation) return message.moderation;
    const removed = this.removed.get(message.id);
    if (removed) return removed;
    let newest;
    for (const key of ["*", `id:${message.userId}`, `login:${message.login}`]) {
      const cutoff = this.cutoffs.get(key);
      if (cutoff && message.timestamp <= cutoff.timestamp && (!newest || cutoff.timestamp > newest.timestamp))
        newest = cutoff;
    }
    return newest;
  }
  marked(message) {
    const moderation = this.moderation(message);
    return !moderation || message.moderation === moderation ? message : { ...message, moderation };
  }
  replyContext(message) {
    const target = message.replyTo;
    if (!target) return message;
    const parent = this.rows.get(target.id);
    if (
      !parent ||
      parent.platform !== message.platform ||
      parent.channel !== message.channel ||
      (target.userId && target.userId !== parent.userId) ||
      (!target.userId && target.login && parent.login && target.login !== parent.login)
    )
      return message;
    const userId = target.userId || parent.userId;
    const login = target.login || parent.login;
    const name = target.name || parent.name;
    const content = target.content || parent.text;
    if (userId === target.userId && login === target.login && name === target.name && content === target.content)
      return message;
    return {
      ...message,
      replyTo: {
        ...target,
        content,
        ...(userId ? { userId } : {}),
        ...(login ? { login } : {}),
        ...(name ? { name } : {}),
      },
    };
  }
  visible(message) {
    return !this.moderation(message);
  }
}

function normalizeModeration(details, fallback) {
  const kind = ["deleted", "timeout", "ban", "clear"].includes(details.kind) ? details.kind : fallback;
  const timestamp = Number.isFinite(details.timestamp) && details.timestamp > 0 ? details.timestamp : Date.now();
  const reason = cleanText(details.reason, 300)
    .replace(/\p{Cc}/gu, " ")
    .trim();
  return {
    kind,
    timestamp,
    ...(reason ? { reason } : {}),
    ...(Number.isInteger(details.duration) && details.duration > 0 && details.duration <= 31536000
      ? { duration: details.duration }
      : {}),
  };
}

export function mergeChatRooms(rooms, view = "all") {
  return rooms
    .flatMap((room) => room.messages)
    .filter((message) => view === "all" || message.platform === view)
    .sort(arrivalCompare)
    .slice(-CHAT_WINDOW);
}

// Per-room publishes can arrive on different timer ticks. Keep already shown
// rows in place and order only newly visible rows by their shared receipt order.
// A bounded seen registry prevents an evicted source row being admitted again.
export class ChatDisplayOrder {
  constructor(limit = CHAT_WINDOW) {
    this.limit = limit;
    this.rows = new Map();
    this.seen = new Map();
    this.sources = new Map();
  }
  retain(messages) {
    const current = new Map(messages.map((message) => [message.key, message]));
    const source = (message) => `${message.platform}:${message.channel}`;
    for (const [key, previous] of this.rows) {
      if (current.has(key)) {
        const message = current.get(key);
        this.rows.set(
          key,
          message.arrivalOrder === previous.arrivalOrder
            ? message
            : { ...message, arrivalOrder: previous.arrivalOrder, receivedAt: previous.receivedAt },
        );
        this.seen.set(key, message.arrivalOrder);
      } else this.rows.delete(key);
    }
    const incoming = [...current.values()]
      .filter((message) => {
        if (this.rows.has(message.key)) return false;
        if (this.seen.has(message.key) && this.seen.get(message.key) === message.arrivalOrder) return false;
        return (
          !Number.isSafeInteger(message.arrivalOrder) || message.arrivalOrder > (this.sources.get(source(message)) || 0)
        );
      })
      .sort(arrivalCompare);
    for (const message of incoming) {
      this.rows.set(message.key, message);
      this.seen.set(message.key, message.arrivalOrder);
      if (this.rows.size > this.limit) this.rows.delete(this.rows.keys().next().value);
    }
    for (const message of current.values())
      if (Number.isSafeInteger(message.arrivalOrder))
        this.sources.set(source(message), Math.max(this.sources.get(source(message)) || 0, message.arrivalOrder));
    while (this.seen.size > this.limit * 4) this.seen.delete(this.seen.keys().next().value);
    while (this.sources.size > this.limit * 4) this.sources.delete(this.sources.keys().next().value);
    return [...this.rows.values()];
  }
}

// Shades belong to retained messages, rather than their current list positions.
// A paused viewport can retain older rows after the live source buffers roll on.
export class ChatRowTones {
  constructor() {
    this.tones = new Map();
    this.next = 0;
  }
  retain(messages, frozen = []) {
    const retained = new Set();
    for (const collection of [messages, frozen])
      for (const message of collection) {
        retained.add(message.key);
        if (!this.tones.has(message.key)) {
          this.tones.set(message.key, this.next);
          this.next ^= 1;
        }
      }
    for (const key of this.tones.keys()) if (!retained.has(key)) this.tones.delete(key);
  }
  tone(key) {
    return this.tones.get(key) ?? 0;
  }
}

const twitchImage = (id) => `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/2.0`;
const nativeIndexes = new WeakMap();
const EMPTY_EMOTES = [];

// Reply references already identify the recipient. Trim only their leading
// mention after tokenization so provider emote offsets keep the original text.
export function stripChatReplyMention(message, parts) {
  const first = parts[0];
  if (!message.replyTo || !first || first.image) return parts;
  const aliases = [
    ...new Set([message.replyTo.login, message.replyTo.name].filter((name) => typeof name === "string" && name)),
  ]
    .sort((left, right) => right.length - left.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!aliases.length) return parts;
  const prefix = new RegExp(`^\\s*@(?:${aliases.join("|")})(?=$|[\\s,:])(?:[,:])?\\s*`, "i").exec(message.text)?.[0];
  if (!prefix || !first.text.startsWith(prefix)) return parts;
  const text = first.text.slice(prefix.length);
  return text ? [{ ...first, text }, ...parts.slice(1)] : parts.slice(1);
}

export function chatMessageParts(message, thirdParty = {}, nativeEmotes = EMPTY_EMOTES) {
  if (!nativeIndexes.has(nativeEmotes))
    nativeIndexes.set(nativeEmotes, {
      ids: new Map(nativeEmotes.map((emote) => [String(emote.id), emote])),
      names: new Map(nativeEmotes.map((emote) => [emote.name, emote])),
    });
  const known = nativeIndexes.get(nativeEmotes);
  const nativePart = (id, text, image, metadata = {}) => {
    const emote = { ...metadata, ...known.ids.get(String(id)) };
    return {
      text,
      image,
      ...(emote.width && emote.height ? { width: emote.width, height: emote.height } : {}),
      ...(metadata.overlay ? { overlay: true } : {}),
    };
  };
  const plain = [];
  if (message.platform === "kick") {
    let cursor = 0;
    for (const emote of message.text.matchAll(/\[emote:(\d+):([^\]]{1,100})\]/g)) {
      if (emote.index > cursor) plain.push({ text: message.text.slice(cursor, emote.index) });
      plain.push(nativePart(emote[1], emote[2], `https://files.kick.com/emotes/${emote[1]}/fullsize`));
      cursor = emote.index + emote[0].length;
    }
    if (cursor < message.text.length) plain.push({ text: message.text.slice(cursor) });
  } else {
    const letters = Array.from(message.text),
      ranges = [];
    for (const emote of (message.platform === "twitch" ? message.emotes || "" : "").split("/")) {
      const [id, offsets = ""] = emote.split(":");
      if (!/^[a-zA-Z0-9_-]+$/.test(id)) continue;
      for (const range of offsets.split(",")) {
        const match = /^(\d+)-(\d+)$/.exec(range);
        if (!match) continue;
        const start = Number(match[1]),
          end = Number(match[2]);
        if (Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end && end < letters.length)
          ranges.push({ start, end, id, image: twitchImage(id) });
      }
    }
    for (const range of message.emoteRanges || [])
      if (range.end < letters.length && emoteImage(range.image)) ranges.push(range);
    let cursor = 0;
    for (const range of ranges.sort((left, right) => left.start - right.start)) {
      if (range.start < cursor) continue;
      if (range.start > cursor) plain.push({ text: letters.slice(cursor, range.start).join("") });
      plain.push(nativePart(range.id, letters.slice(range.start, range.end + 1).join(""), range.image, range));
      cursor = range.end + 1;
    }
    if (cursor < letters.length) plain.push({ text: letters.slice(cursor).join("") });
  }
  const output = [];
  for (const part of plain) {
    const pieces = part.image
      ? [part]
      : part.text
          .split(/(\s+)/)
          .filter(Boolean)
          .map((text) => {
            // Native ranges remain authoritative. Exact catalog codes also
            // cover readable history and events that omit provider offsets.
            const native = known.names.get(text);
            if (native && emoteImage(native.image)) return { text, ...native };
            return Object.hasOwn(thirdParty, text) ? { text, ...thirdParty[text] } : { text };
          });
    for (const piece of pieces) {
      if (piece.overlay) {
        let previous = output.length - 1;
        while (previous >= 0 && /^\s*$/.test(output[previous].text) && !output[previous].image) previous--;
        if (previous >= 0 && output[previous].image) {
          output.splice(previous + 1);
          output[previous] = { ...output[previous], overlays: [...(output[previous].overlays || []), piece] };
          continue;
        }
      }
      const preceding = output.at(-1);
      if (!piece.image && preceding && !preceding.image) preceding.text += piece.text;
      else output.push(piece);
    }
  }
  return output;
}
