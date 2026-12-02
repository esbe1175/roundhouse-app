import { channelKey } from "./platforms.mjs";

const fold = (value) =>
  typeof value === "string" ? value.normalize("NFKD").replace(/\p{M}/gu, "").trim().toLowerCase() : "";
const compact = (value) => fold(value).replace(/[^\p{L}\p{N}]/gu, "");
const aliases = (channel) => [channel.name, channel.login, channel.streamerName].map(fold).filter(Boolean);

function bigrams(value) {
  const result = new Set();
  for (let index = 0; index < value.length - 1; index++) result.add(value.slice(index, index + 2));
  return result;
}

function affinity(left, right) {
  if (!left || !right) return 0;
  if (left === right) return 1000;
  const lengthRatio = Math.min(left.length, right.length) / Math.max(left.length, right.length);
  if (Math.min(left.length, right.length) >= 3) {
    if (left.startsWith(right) || right.startsWith(left)) return 850 + lengthRatio * 100;
    if (left.includes(right) || right.includes(left)) return 700 + lengthRatio * 100;
  }
  const first = bigrams(left),
    second = bigrams(right);
  if (!first.size || !second.size) return 0;
  const overlap = [...first].filter((pair) => second.has(pair)).length;
  return (1200 * overlap) / (first.size + second.size);
}

// Similarity changes presentation only. The returned identities still require
// the user's explicit Link action; names never establish account ownership.
export function rankFollowedChannels(channels, { platform, query = "", contextNames = [] } = {}) {
  const search = fold(query);
  const context = [...new Set(contextNames.map(compact).filter(Boolean))];
  const seen = new Set();
  const rows = [];
  for (const channel of channels) {
    if (platform && channel.platform !== platform) continue;
    const names = aliases(channel);
    if (search && !names.some((name) => name.includes(search))) continue;
    const key = channelKey(channel);
    if (seen.has(key)) continue;
    seen.add(key);
    const normalized = names.map(compact);
    const related = Math.max(0, ...normalized.flatMap((name) => context.map((target) => affinity(name, target))));
    const queryRank = search
      ? Math.max(...names.map((name) => (name === search ? 2 : name.startsWith(search) ? 1 : 0)))
      : 0;
    rows.push({ channel, key, related, queryRank });
  }
  return rows
    .sort(
      (left, right) =>
        right.related - left.related ||
        right.queryRank - left.queryRank ||
        (left.channel.name || left.channel.login).localeCompare(right.channel.name || right.channel.login, undefined, {
          sensitivity: "base",
        }) ||
        left.key.localeCompare(right.key),
    )
    .map((row) => row.channel);
}
