import { GLOW_DEFAULTS } from "./glow-settings.mjs";
import { ACCENT_DEFAULT, isAccentColor } from "./accent.mjs";
import { PLATFORM_REGISTRY, PLAYBACK_PLATFORM_PRIORITY } from "./platforms.mjs";
import { CHAT_PLATFORM_PRIORITY } from "./chat-destination.mjs";

export const CHAT_DEFAULTS = Object.freeze({
  emotes: true,
  sevenTVEmotes: true,
  timestamps: false,
  alternatingRows: false,
  roleBadges: true,
  platformIcons: true,
  usernameColors: true,
  chatLinks: true,
  moderatedMessages: "collapsed",
  sendButton: true,
  highlightMentions: true,
  highlightReplies: true,
  mentionSound: false,
  replySound: false,
  pins: true,
  mutedPinPlatforms: Object.freeze([]),
  chatPlatformPriority: CHAT_PLATFORM_PRIORITY,
  preferLiveChat: true,
});

export const PREFERENCE_DEFAULTS = Object.freeze({
  ...GLOW_DEFAULTS,
  ...CHAT_DEFAULTS,
  lowLatency: true,
  volume: 80,
  chatWidth: 360,
  accentColor: ACCENT_DEFAULT,
  multiviewAlignment: "left",
  multiviewRatio: 0.65,
  playbackPlatformPriority: PLAYBACK_PLATFORM_PRIORITY,
  autoSwitchPlatform: false,
  goLiveNotifications: true,
  closeToTray: true,
  startWithWindows: false,
});

const platforms = new Set(PLATFORM_REGISTRY.map(({ id }) => id));
const playbackPlatforms = new Set(PLATFORM_REGISTRY.filter(({ playback }) => playback).map(({ id }) => id));
const validators = {
  ...Object.fromEntries(
    Object.keys(CHAT_DEFAULTS)
      .filter((key) => !["mutedPinPlatforms", "chatPlatformPriority", "moderatedMessages"].includes(key))
      .map((key) => [key, (value) => typeof value === "boolean"]),
  ),
  moderatedMessages: (value) => ["hidden", "collapsed", "visible"].includes(value),
  mutedPinPlatforms: (value) =>
    Array.isArray(value) &&
    value.length <= platforms.size &&
    value.every((platform) => typeof platform === "string" && platforms.has(platform)) &&
    new Set(value).size === value.length,
  chatPlatformPriority: (value) =>
    Array.isArray(value) &&
    value.length === platforms.size &&
    value.every((platform) => typeof platform === "string" && platforms.has(platform)) &&
    new Set(value).size === value.length,
  playbackPlatformPriority: (value) =>
    Array.isArray(value) &&
    value.length === playbackPlatforms.size &&
    value.every((platform) => typeof platform === "string" && playbackPlatforms.has(platform)) &&
    new Set(value).size === value.length,
  autoSwitchPlatform: (value) => typeof value === "boolean",
  goLiveNotifications: (value) => typeof value === "boolean",
  closeToTray: (value) => typeof value === "boolean",
  startWithWindows: (value) => typeof value === "boolean",
  accentColor: isAccentColor,
  chatWidth: (value) => Number.isFinite(value) && value >= 260 && value <= 900,
  volume: (value) => Number.isFinite(value) && value >= 0 && value <= 100,
  multiviewAlignment: (value) => ["left", "right", "top", "bottom"].includes(value),
  multiviewRatio: (value) => Number.isFinite(value) && value >= 0.2 && value <= 0.8,
};

// Validate the whole update before the preference store is changed. Account
// data and player operations never enter this renderer-facing save operation.
export function validatePreferencesPatch(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("Invalid preferences.");
  const validated = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(validators, key) || !validators[key](value)) throw new Error("Invalid preference.");
    validated[key] = Array.isArray(value) ? [...value] : value;
  }
  return validated;
}
