import { isVerifiedChannel } from "./creator-identities.mjs";
import { channelKey } from "./platforms.mjs";

export const EMPTY_LIBRARY_VISIBILITY = Object.freeze({ categoryRules: [], hiddenStreamers: [] });
const MAX_CATEGORY_RULES = 500;
const MAX_HIDDEN_STREAMERS = 1000;
const isLive = (channel) => (channel.isLive ?? channel.live) === true;

export function categoryName(value) {
  return typeof value === "string" ? value.normalize("NFKC").trim().replace(/\s+/gu, " ") : "";
}

export const categoryKey = (name) => categoryName(name).toLowerCase();

export function updateCategoryRule(visibility, value, mode) {
  const name = categoryName(value);
  if (!name || name.length > 150 || /\p{Cc}/u.test(name) || !["follow", "hide", "clear"].includes(mode))
    throw new Error("Choose a category name and action.");
  const key = categoryKey(name);
  const categoryRules = visibility.categoryRules.filter((entry) => categoryKey(entry.name) !== key);
  if (mode !== "clear") categoryRules.push({ name, mode });
  if (categoryRules.length > MAX_CATEGORY_RULES) throw new Error("Too many category rules.");
  return { ...visibility, categoryRules };
}

const streamerIdentities = (streamer) => ({
  channels: streamer.channels.map(channelKey),
  creators: [...new Set(streamer.channels.filter(isVerifiedChannel).map((channel) => channel.identityId))],
});

export function updateHiddenStreamer(visibility, streamer, hidden) {
  if (typeof hidden !== "boolean") throw new Error("Invalid streamer visibility.");
  const identity = streamerIdentities(streamer);
  const hiddenStreamers = visibility.hiddenStreamers.flatMap((row) => {
    const channels = row.channels.filter((key) => !identity.channels.includes(key));
    const creators = row.creators.filter((id) => !identity.creators.includes(id));
    return channels.length || creators.length ? [{ channels, creators }] : [];
  });
  if (hidden) hiddenStreamers.push(identity);
  if (hiddenStreamers.length > MAX_HIDDEN_STREAMERS) throw new Error("Too many hidden streamers.");
  return { ...visibility, hiddenStreamers };
}

export function indexLibraryVisibility(visibility = EMPTY_LIBRARY_VISIBILITY) {
  const modes = new Map(visibility.categoryRules.map(({ name, mode }) => [categoryKey(name), mode]));
  const channels = new Set(visibility.hiddenStreamers.flatMap((row) => row.channels));
  const creators = new Set(visibility.hiddenStreamers.flatMap((row) => row.creators));
  return {
    categoryMode: (name) => modes.get(categoryKey(name)),
    hiddenStreamer: (streamer) =>
      streamer.channels.some(
        (channel) =>
          channels.has(channelKey(channel)) || (isVerifiedChannel(channel) && creators.has(channel.identityId)),
      ),
  };
}

export function classifyLibraryStreamer(streamer, rules, platform) {
  const manuallyHidden = rules.hiddenStreamer(streamer);
  const live = streamer.channels.filter(
    (channel) => isLive(channel) && (platform === "all" || channel.platform === platform),
  );
  if (!live.length) return { section: "offline", manuallyHidden };
  if (manuallyHidden) return { section: "hidden", manuallyHidden, sources: live };
  const visible = live.filter((channel) => rules.categoryMode(channel.category) !== "hide");
  if (!visible.length) {
    const hiddenCategories = [
      ...new Map(live.map(({ category }) => [categoryKey(category), categoryName(category)])).values(),
    ];
    return { section: "hidden", sources: live, hiddenCategories };
  }
  const followed = visible.filter((channel) => rules.categoryMode(channel.category) === "follow");
  return followed.length ? { section: "followed", sources: followed } : { section: "live", sources: visible };
}
