import { PLATFORM_REGISTRY, validateChannelLogin } from "./platforms.mjs";

const identityId = (value) => typeof value === "string" && /^(?:[A-Z0-9]{26}|[a-f0-9]{24})$/.test(value);
export function platformIdentityId(platform, value) {
  const id = String(value ?? "");
  if (platform === "youtube") return /^UC[a-zA-Z0-9_-]{22}$/.test(id) ? id : null;
  return ["kick", "twitch"].includes(platform) && /^[1-9][0-9]{0,19}$/.test(id) ? id : null;
}

// A username is metadata, never evidence that two platform accounts are related.
export function normalizeSevenTvIdentity(body, platform, requestedId) {
  const id = platformIdentityId(platform, requestedId);
  const descriptor = PLATFORM_REGISTRY.find((entry) => entry.id === platform)?.creatorIdentity;
  const user = body?.user;
  if (!id || !descriptor || body?.platform !== descriptor.platform || String(body?.id) !== id || !identityId(user?.id))
    throw new Error("7TV returned an unfamiliar creator identity.");
  if (!Array.isArray(user.connections) || user.connections.length > 32)
    throw new Error("7TV returned unfamiliar connected accounts.");
  const connections = [];
  const seen = new Set();
  for (const row of user.connections) {
    const connectionPlatform = row?.platform === "GOOGLE" ? "YOUTUBE" : row?.platform;
    const provider = PLATFORM_REGISTRY.find((entry) => entry.creatorIdentity?.platform === connectionPlatform);
    if (!provider) continue;
    const externalId = platformIdentityId(provider.id, row.id);
    if (!externalId) throw new Error("7TV returned an invalid connected account.");
    const login = validateChannelLogin(
      provider.id,
      provider.id === "youtube" ? externalId : row.username || externalId,
    );
    const key = `${provider.id}:${externalId}`;
    if (seen.has(key)) throw new Error("7TV returned duplicate connected accounts.");
    seen.add(key);
    connections.push({
      platform: provider.id,
      id: externalId,
      login,
      name: String(row.display_name || row.username || externalId).slice(0, 150),
    });
  }
  if (!connections.some((row) => row.platform === platform && row.id === id))
    throw new Error("7TV did not confirm the requested account.");
  return { id: user.id, connections };
}

export function isVerifiedChannel(channel) {
  return (
    channel?.identitySource === "7tv" &&
    identityId(channel.identityId) &&
    !!platformIdentityId(channel.platform, channel.identityPlatformId)
  );
}

// Chat has one explicit destination per platform. Preserve the watched channel
// when a creator has several accounts on the same service.
export function creatorChatChannels(channels = [], watched) {
  return PLATFORM_REGISTRY.filter((platform) => platform.chat)
    .map((platform) => {
      const available = channels.filter((channel) => channel.platform === platform.id);
      return (
        available.find(
          (channel) => watched?.platform === channel.platform && (watched.login || watched.slug) === channel.login,
        ) ||
        available.find((channel) => channel.isLive || channel.live) ||
        available[0]
      );
    })
    .filter(Boolean);
}
