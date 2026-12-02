import { PLATFORM_REGISTRY } from "./platforms.mjs";

export const CHAT_PLATFORM_PRIORITY = Object.freeze(PLATFORM_REGISTRY.map(({ id }) => id));

// Append newly supported platforms to older saved orders. Invalid/retired
// identities cannot become a send destination.
export function normalizeChatPlatformPriority(value) {
  const known = new Set(CHAT_PLATFORM_PRIORITY);
  return [...new Set([...(Array.isArray(value) ? value : []), ...CHAT_PLATFORM_PRIORITY])].filter((id) =>
    known.has(id),
  );
}

export function chatAccountCanSend(platform, accounts = []) {
  const capability = PLATFORM_REGISTRY.find(({ id }) => id === platform);
  const account = accounts.find((entry) => entry.platform === platform);
  return !!(
    capability?.chat &&
    account?.connected &&
    (capability.chatWriteScopes || []).every((scope) => account.scopes?.includes(scope))
  );
}

export function preferredChatDestination(channels = [], accounts = [], priority, { preferLive = true } = {}) {
  const available = new Set(
    channels
      .filter((channel) => PLATFORM_REGISTRY.some(({ id, chat }) => chat && id === channel.platform))
      .map(({ platform }) => platform),
  );
  const ordered = normalizeChatPlatformPriority(priority).filter((platform) => available.has(platform));
  const live = preferLive
    ? ordered.filter((platform) =>
        channels.some((channel) => channel.platform === platform && (channel.isLive || channel.live)),
      )
    : [];
  const candidates = live.length ? live : ordered;
  return candidates.find((platform) => chatAccountCanSend(platform, accounts)) || candidates[0] || null;
}
