import { APP_THEME } from "./theme.mjs";
// Roundhouse's platform model is independent of API response shapes and UI components.
export const PLATFORM_REGISTRY = Object.freeze([
  Object.freeze({
    id: "kick",
    label: "Kick",
    color: APP_THEME["--platform-kick"],
    follows: true,
    playback: true,
    chat: true,
    livePollMs: 10000,
    creatorIdentity: Object.freeze({ platform: "KICK", idField: "userId" }),
  }),
  Object.freeze({
    id: "twitch",
    label: "Twitch",
    color: APP_THEME["--platform-twitch"],
    follows: true,
    playback: true,
    chat: true,
    livePollMs: 5000,
    liveEvents: "eventsub",
    creatorIdentity: Object.freeze({ platform: "TWITCH", idField: "id" }),
    chatWriteScopes: Object.freeze(["user:write:chat"]),
  }),
  Object.freeze({
    id: "youtube",
    label: "YouTube",
    color: APP_THEME["--platform-youtube"],
    follows: false,
    playback: false,
    chat: false,
    creatorIdentity: Object.freeze({ platform: "YOUTUBE", idField: "id" }),
  }),
]);

export const PLAYBACK_PLATFORM_PRIORITY = Object.freeze(
  PLATFORM_REGISTRY.filter((platform) => platform.playback).map(({ id }) => id),
);

export function normalizePlaybackPlatformPriority(value) {
  return [...new Set([...(Array.isArray(value) ? value : []), ...PLAYBACK_PLATFORM_PRIORITY])].filter((id) =>
    PLAYBACK_PLATFORM_PRIORITY.includes(id),
  );
}

// Explicit source choices bypass the user's Auto playback preference.
export function preferredPlaybackChannel(channels, { liveOnly = false, priority } = {}) {
  const playable = normalizePlaybackPlatformPriority(priority);
  for (const id of playable) {
    const live = channels.find((channel) => channel.platform === id && (channel.isLive || channel.live));
    if (live) return live;
  }
  if (!liveOnly)
    for (const id of playable) {
      const channel = channels.find((channel) => channel.platform === id);
      if (channel) return channel;
    }
  return null;
}

// Upgrade only to a confirmed live source above the current source. Transient
// offline snapshots and lower-priority platforms cannot interrupt playback.
export function playbackUpgrade(stream, channels, { enabled = false, priority, state } = {}) {
  if (!enabled || stream.playbackSelection !== "auto" || state?.pause || state?.status !== "playing") return null;
  const preferred = preferredPlaybackChannel(
    channels.filter((channel) => !channel.metadataStale),
    { liveOnly: true, priority },
  );
  const order = normalizePlaybackPlatformPriority(priority);
  if (!preferred || order.indexOf(preferred.platform) >= order.indexOf(stream.platform)) return null;
  return preferred;
}

export function validatePlatform(platform) {
  if (!PLATFORM_REGISTRY.some((entry) => entry.id === platform)) throw new Error("Unknown platform.");
  return platform;
}

export function validateChannelLogin(platform, login) {
  validatePlatform(platform);
  if (typeof login !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(login)) throw new Error("Invalid channel name.");
  return login.toLowerCase();
}

export function validateChatReplyTarget(platform, channel, replyTo) {
  if (replyTo === undefined || replyTo === null) return null;
  if (
    typeof replyTo !== "object" ||
    Array.isArray(replyTo) ||
    typeof replyTo.id !== "string" ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(replyTo.id) ||
    Object.keys(replyTo).some((key) => !["id", "content", "platform", "channel"].includes(key)) ||
    (replyTo.content !== undefined && (typeof replyTo.content !== "string" || replyTo.content.length > 5000))
  )
    throw new Error("Invalid reply target.");
  if (
    (replyTo.platform !== undefined && replyTo.platform !== platform) ||
    (replyTo.channel !== undefined && validateChannelLogin(platform, replyTo.channel) !== channel.toLowerCase())
  )
    throw new Error("The reply belongs to a different chat. Choose its destination before sending.");
  return { id: replyTo.id, ...(replyTo.content !== undefined ? { content: replyTo.content } : {}) };
}

export function channelKey(channel) {
  return `${validatePlatform(channel.platform)}:${channel.id || validateChannelLogin(channel.platform, channel.login || channel.slug)}`;
}

export const platformImage = (value) => {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
};

// Live preview paths can remain constant while their image changes. Revalidate
// them once per minute; avatars and offline channel art keep their normal cache.
export function refreshLiveThumbnail(value, now = Date.now()) {
  const image = platformImage(value);
  if (!image) return null;
  const url = new URL(image);
  // Adding a parameter would invalidate signed image URLs.
  if (
    [...url.searchParams.keys()].some((key) =>
      /^(x-amz-|x-goog-)|^(signature|sig|token|expires|policy|key-pair-id)$/i.test(key),
    )
  )
    return image;
  url.searchParams.set("_roundhouse", String(Math.floor(now / 60000)));
  return url.href;
}

export function normalizePlatformChannel(platform, item = {}) {
  const login = validateChannelLogin(platform, item.login || item.slug || item.broadcaster_login || item.user_login);
  const id = String(item.id || item.broadcaster_id || item.user_id || login);
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) throw new Error("Invalid channel identity.");
  const live = item.isLive === true || item.is_live === true || item.live === true || item.type === "live";
  const image = platformImage(item.thumbnail) || platformImage(item.thumbnail_url);
  const liveThumbnail = Object.hasOwn(item, "liveThumbnail") ? platformImage(item.liveThumbnail) : live ? image : null;
  const offlineThumbnail = Object.hasOwn(item, "offlineThumbnail")
    ? platformImage(item.offlineThumbnail)
    : !live
      ? image
      : null;
  const thumbnail = live ? liveThumbnail || offlineThumbnail : offlineThumbnail || liveThumbnail;
  const url =
    platform === "youtube"
      ? `https://www.youtube.com/channel/${id}`
      : `https://${platform === "kick" ? "kick.com" : "www.twitch.tv"}/${login}`;
  return {
    platform,
    id,
    login,
    slug: login,
    name: String(item.name || item.display_name || item.broadcaster_name || item.user_name || login).slice(0, 150),
    url,
    avatar: platformImage(item.avatar) || platformImage(item.profile_image_url),
    thumbnail,
    liveThumbnail,
    offlineThumbnail,
    isLive: live,
    live,
    title: String(item.title || "").slice(0, 500),
    category: String(item.category || item.game_name || "").slice(0, 150),
    viewers:
      typeof item.viewers === "number" && Number.isFinite(item.viewers) && item.viewers >= 0
        ? item.viewers
        : typeof item.viewer_count === "number" && Number.isFinite(item.viewer_count) && item.viewer_count >= 0
          ? item.viewer_count
          : null,
    startedAt:
      typeof item.startedAt === "string" && Number.isFinite(Date.parse(item.startedAt)) ? item.startedAt : null,
  };
}

// Verified provider identities form permanent edges. Manual links can add
// accounts, but cannot combine two different verified creators.
export function groupStreamers(channels, links = []) {
  const rows = new Map(channels.map((channel) => [channelKey(channel), channel]));
  const parents = new Map([...rows.keys()].map((key) => [key, key]));
  const identities = new Map(
    [...rows].map(([key, channel]) => [
      key,
      new Set(channel.identitySource === "7tv" && channel.identityId ? [channel.identityId] : []),
    ]),
  );
  const find = (key) => {
    const parent = parents.get(key);
    if (parent === key) return key;
    const root = find(parent);
    parents.set(key, root);
    return root;
  };
  const join = (keys) => {
    const members = [...new Set(keys)].filter((key) => rows.has(key));
    if (members.length < 2) return;
    const roots = new Set(members.map(find));
    const verified = new Set([...roots].flatMap((root) => [...identities.get(root)]));
    if (verified.size > 1) return;
    const root = find(members[0]);
    for (const previous of roots) {
      parents.set(previous, root);
      if (previous !== root) identities.delete(previous);
    }
    identities.set(root, verified);
  };
  const verified = new Map();
  for (const [key, channel] of rows)
    if (channel.identitySource === "7tv" && channel.identityId) {
      if (!verified.has(channel.identityId)) verified.set(channel.identityId, []);
      verified.get(channel.identityId).push(key);
    }
  for (const keys of verified.values()) join(keys);
  for (const link of links) if (Array.isArray(link)) join(link);
  const groups = new Map();
  for (const [key, channel] of rows) {
    const root = find(key);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(channel);
  }
  return [...groups.values()]
    .map((members) => {
      const ranked = [...members].sort(
        (a, b) => Number(b.platform === "kick") - Number(a.platform === "kick") || a.platform.localeCompare(b.platform),
      );
      const preferred = ranked.find((channel) => channel.isLive) || ranked[0];
      const live = members.some((channel) => channel.isLive);
      // Keep alternatives so a failed provider image can fall back to another
      // live source before using channel artwork.
      const thumbnailCandidates = [
        ...new Set(
          [
            ...ranked
              .filter((channel) => channel.isLive)
              .map((channel) => (Object.hasOwn(channel, "liveThumbnail") ? channel.liveThumbnail : channel.thumbnail)),
            ...ranked.map((channel) => channel.offlineThumbnail),
            ...ranked.map((channel) => channel.thumbnail),
          ]
            .map(platformImage)
            .filter(Boolean),
        ),
      ].slice(0, 16);
      const thumbnail = thumbnailCandidates[0] || null;
      return {
        id: ranked.map(channelKey).sort().join("+"),
        name: ranked[0].name,
        avatar: ranked.find((channel) => channel.avatar)?.avatar || null,
        thumbnail,
        thumbnailCandidates,
        isLive: live,
        live,
        title: preferred.title,
        category: preferred.category,
        viewers: preferred.viewers,
        preferredPlatform: preferred.platform,
        slug: preferred.login,
        channels: ranked,
      };
    })
    .sort(
      (a, b) =>
        Number(b.isLive) - Number(a.isLive) || (b.viewers || 0) - (a.viewers || 0) || a.name.localeCompare(b.name),
    );
}

export function validatePlatformOperation(method, args) {
  if (["platformAccounts", "platformLibrary"].includes(method) && args.length)
    throw new Error("Invalid account request.");
  if (["platformLogin", "platformDisconnect"].includes(method)) {
    if (args.length !== 1) throw new Error("Invalid account request.");
    validatePlatform(args[0]);
  }
  if (["platformSearch", "platformFollow", "platformUnfollow"].includes(method)) {
    if (args.length !== 2) throw new Error("Invalid channel request.");
    validatePlatform(args[0]);
    if (method === "platformSearch") {
      if (typeof args[1] !== "string" || !args[1].trim() || args[1].length > 100)
        throw new Error("Invalid channel search.");
    } else validateChannelLogin(args[0], args[1]);
  }
  if (["platformOpen", "platformSendChat", "platformChatEmotes"].includes(method)) {
    const request = args[0];
    if (args.length !== 1 || !request || typeof request !== "object" || Array.isArray(request))
      throw new Error("Invalid platform request.");
    validateChannelLogin(request.platform, request.channel || request.login);
    if (
      method === "platformSendChat" &&
      (typeof request.content !== "string" || !request.content.trim() || Array.from(request.content).length > 500)
    )
      throw new Error("Chat messages must contain between 1 and 500 characters.");
    if (method === "platformSendChat") validateChatReplyTarget(request.platform, request.channel, request.replyTo);
  }
  if (method === "platformLink") {
    if (
      args.length !== 1 ||
      !Array.isArray(args[0]) ||
      args[0].length < 2 ||
      args[0].length > 32 ||
      args[0].some((key) => typeof key !== "string" || !/^(kick|twitch|youtube):[a-zA-Z0-9_-]{1,100}$/.test(key))
    )
      throw new Error("Choose channels to link.");
    if (new Set(args[0]).size !== args[0].length) throw new Error("Duplicate channel identity.");
  }
  if (
    ["platformUnlink", "platformRemoveStreamer"].includes(method) &&
    (args.length !== 1 ||
      typeof args[0] !== "string" ||
      args[0].length > 3500 ||
      !args[0].split("+").every((key) => /^(kick|twitch|youtube):[a-zA-Z0-9_-]{1,100}$/.test(key)))
  )
    throw new Error("Invalid streamer identity.");
}
