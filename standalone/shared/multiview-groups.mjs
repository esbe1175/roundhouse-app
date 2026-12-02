import { PLATFORM_REGISTRY, preferredPlaybackChannel, validateChannelLogin } from "./platforms.mjs";
import { MULTIVIEW_LIMIT } from "./multiview-layout.mjs";

export const MULTIVIEW_GROUP_LIMIT = 50;
const playbackPlatforms = new Set(PLATFORM_REGISTRY.filter((platform) => platform.playback).map(({ id }) => id));
const groupId = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
const text = (value, limit) =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value.length <= limit &&
  !Array.from(value).some((character) => character.charCodeAt(0) < 32);
export const multiviewChannelKey = (channel) => `${channel.platform}:${channel.login.toLowerCase()}`;

export function validateMultiviewGroup(input) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !["id", "name", "channels", "main", "alignment", "ratio"].includes(key)) ||
    (input.id !== undefined && !groupId(input.id)) ||
    !text(input.name, 60) ||
    !Array.isArray(input.channels) ||
    input.channels.length < 2 ||
    input.channels.length > MULTIVIEW_LIMIT ||
    !["left", "right", "top", "bottom"].includes(input.alignment) ||
    !Number.isFinite(input.ratio) ||
    input.ratio < 0.2 ||
    input.ratio > 0.8
  )
    throw new Error("Invalid multiview group.");
  const channels = input.channels.map((channel) => {
    if (
      !channel ||
      typeof channel !== "object" ||
      Array.isArray(channel) ||
      Object.keys(channel).some((key) => !["platform", "login", "channelId", "name", "selection"].includes(key)) ||
      !playbackPlatforms.has(channel.platform) ||
      !text(channel.name, 150) ||
      (channel.selection !== undefined && channel.selection !== "auto") ||
      (channel.channelId !== undefined &&
        (typeof channel.channelId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(channel.channelId)))
    )
      throw new Error("Invalid group channel.");
    return {
      platform: channel.platform,
      login: validateChannelLogin(channel.platform, channel.login),
      ...(channel.channelId ? { channelId: channel.channelId } : {}),
      name: channel.name.trim(),
      ...(channel.selection === "auto" ? { selection: "auto" } : {}),
    };
  });
  if (
    new Set(channels.map(multiviewChannelKey)).size !== channels.length ||
    new Set(channels.map((channel) => `${channel.platform}:${channel.channelId || channel.login}`)).size !==
      channels.length ||
    typeof input.main !== "string" ||
    !channels.some((channel) => multiviewChannelKey(channel) === input.main)
  )
    throw new Error("Choose one main channel and distinct streams.");
  return {
    ...(input.id ? { id: input.id } : {}),
    name: input.name.trim(),
    channels,
    main: input.main,
    alignment: input.alignment,
    ratio: input.ratio,
  };
}

export function validateMultiviewGroupId(id) {
  if (!groupId(id)) throw new Error("Invalid multiview group identity.");
  return id;
}

export function multiviewGroupChannel(stream) {
  const login = validateChannelLogin(stream.platform, stream.slug || stream.login);
  const source = (stream.streamer?.channels || stream.streamerChannels || []).find(
    (channel) =>
      channel.platform === stream.platform && (channel.login || channel.slug)?.toLowerCase() === login,
  );
  return {
    platform: stream.platform,
    login,
    name: stream.name,
    ...(source?.id ? { channelId: String(source.id) } : {}),
    ...(stream.playbackSelection === "auto" ? { selection: "auto" } : {}),
  };
}

export function resolveMultiviewGroup(group, streamers, priority) {
  const follows = streamers.flatMap((streamer) => streamer.channels.map((channel) => ({ channel, streamer })));
  const entries = group.channels.map((saved) => {
    const match = follows.find(
      ({ channel }) =>
        channel.platform === saved.platform &&
        (saved.channelId
          ? String(channel.id) === saved.channelId
          : (channel.login || channel.slug).toLowerCase() === saved.login),
    );
    // Auto follows the explicitly linked streamer found through the saved
    // platform identity. Display names never establish a link or fallback.
    const channel =
      (saved.selection === "auto" && match
        ? preferredPlaybackChannel(match.streamer.channels, { priority })
        : match?.channel) || { platform: saved.platform, login: saved.login, name: saved.name, isLive: false };
    return {
      ...channel,
      slug: channel.login || saved.login,
      name: match?.streamer.name || saved.name,
      ...(match
        ? { streamer: match.streamer, streamerId: match.streamer.id, streamerChannels: match.streamer.channels }
        : {}),
      missing: Boolean(saved.channelId && !match),
      isMain: multiviewChannelKey(saved) === group.main,
      playbackSelection: saved.selection === "auto" ? "auto" : saved.platform,
    };
  });
  return { entries, live: entries.filter((entry) => entry.isLive || entry.live).length, total: entries.length };
}
