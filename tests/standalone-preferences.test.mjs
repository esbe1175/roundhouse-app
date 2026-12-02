import test from "node:test";
import assert from "node:assert/strict";
import { CHAT_DEFAULTS, PREFERENCE_DEFAULTS, validatePreferencesPatch } from "../standalone/shared/preferences.mjs";
import {
  chatAccountCanSend,
  normalizeChatPlatformPriority,
  preferredChatDestination,
} from "../standalone/shared/chat-destination.mjs";

test("go-live and background preferences default to alerts and tray with startup opt-in", () => {
  assert.equal(PREFERENCE_DEFAULTS.goLiveNotifications, true);
  assert.equal(PREFERENCE_DEFAULTS.closeToTray, true);
  assert.equal(PREFERENCE_DEFAULTS.startWithWindows, false);
  for (const key of ["goLiveNotifications", "closeToTray", "startWithWindows"]) {
    for (const value of [false, true]) assert.deepEqual(validatePreferencesPatch({ [key]: value }), { [key]: value });
    for (const value of [0, "true", null, [], {}])
      assert.throws(() => validatePreferencesPatch({ [key]: value }), /Invalid preference/);
  }
});

test("retired video filter preferences cannot be re-enabled", () => {
  for (const [key, value] of Object.entries({
    videoEnhancementEnabled: true,
    videoEnhancementScaler: "ewa_lanczossharp",
    videoEnhancementDeband: true,
    videoEnhancementActivation: "always",
    videoEnhancementMainOnly: false,
    videoEnhancementProtect: false,
  })) {
    assert.equal(Object.hasOwn(PREFERENCE_DEFAULTS, key), false);
    assert.throws(() => validatePreferencesPatch({ [key]: value }), /Invalid preference/);
  }
});

test("new chat display defaults preserve existing behavior and show each platform's pins", () => {
  for (const key of ["emotes", "sevenTVEmotes", "roleBadges", "platformIcons", "usernameColors", "chatLinks", "pins"])
    assert.equal(CHAT_DEFAULTS[key], true, key);
  assert.equal(CHAT_DEFAULTS.timestamps, false);
  assert.equal(CHAT_DEFAULTS.alternatingRows, false);
  assert.deepEqual(CHAT_DEFAULTS.mutedPinPlatforms, []);
  assert.equal(PREFERENCE_DEFAULTS.chatWidth, 360);
  assert.equal(PREFERENCE_DEFAULTS.volume, 80);
  assert.equal(PREFERENCE_DEFAULTS.ambientGlow, true);
  assert.equal(PREFERENCE_DEFAULTS.highlightMentions, true);
  assert.equal(PREFERENCE_DEFAULTS.highlightReplies, true);
  assert.equal(PREFERENCE_DEFAULTS.mentionSound, false);
  assert.equal(PREFERENCE_DEFAULTS.replySound, false);
  assert.equal(PREFERENCE_DEFAULTS.sendButton, true);
  assert.equal(PREFERENCE_DEFAULTS.moderatedMessages, "collapsed");
});

test("chat preference updates accept actual booleans and reject coercion or account data", () => {
  const switches = Object.keys(CHAT_DEFAULTS).filter((key) => typeof CHAT_DEFAULTS[key] === "boolean");
  for (const key of switches) {
    assert.deepEqual(validatePreferencesPatch({ [key]: false }), { [key]: false });
    for (const value of ["false", 0, null, [], {}])
      assert.throws(() => validatePreferencesPatch({ [key]: value }), /Invalid preference/, `${key}: ${value}`);
  }
  for (const key of ["credentials", "cookies", "token", "access_token", "__proto__", "toString"])
    assert.throws(() => validatePreferencesPatch({ [key]: "private" }), /Invalid preference/);
  assert.throws(() => validatePreferencesPatch({ timestamps: true, unknown: false }), /Invalid preference/);
});

test("default pin mutes are bounded platform identities and remain independent of caller arrays", () => {
  const platforms = ["kick", "twitch", "youtube"];
  const result = validatePreferencesPatch({ mutedPinPlatforms: platforms });
  platforms.pop();
  assert.deepEqual(result.mutedPinPlatforms, ["kick", "twitch", "youtube"]);
  for (const invalid of [["kick", "kick"], ["Kick"], ["unknown"], [null], {}, "kick"])
    assert.throws(() => validatePreferencesPatch({ mutedPinPlatforms: invalid }), /Invalid preference/);
  assert.deepEqual(validatePreferencesPatch({ mutedPinPlatforms: [] }), { mutedPinPlatforms: [] });
});

test("deleted-message display accepts only supported modes and defaults old profiles to click-to-reveal", () => {
  for (const moderatedMessages of ["hidden", "collapsed", "visible"])
    assert.deepEqual(validatePreferencesPatch({ moderatedMessages }), { moderatedMessages });
  for (const invalid of [true, false, null, "show", "Collapsed", [], {}])
    assert.throws(() => validatePreferencesPatch({ moderatedMessages: invalid }), /Invalid preference/);
  const oldProfile = { alternatingRows: true, timestamps: true };
  const migrated = { ...PREFERENCE_DEFAULTS, ...oldProfile };
  assert.equal(migrated.moderatedMessages, "collapsed");
  assert.equal(migrated.alternatingRows, true);
  assert.equal(migrated.timestamps, true);
});

test("partial chat saves retain existing playback/layout validation and cannot mutate default arrays", () => {
  assert.deepEqual(validatePreferencesPatch({ accentColor: "#123456", chatLinks: false, multiviewAlignment: "top" }), {
    accentColor: "#123456",
    chatLinks: false,
    multiviewAlignment: "top",
  });
  for (const patch of [{ chatWidth: 259 }, { volume: 101 }, { multiviewRatio: 0.81 }, { accentColor: "#fff" }])
    assert.throws(() => validatePreferencesPatch(patch), /Invalid preference/);
  for (const patch of [null, undefined, true, [], "bad"])
    assert.throws(() => validatePreferencesPatch(patch), /Invalid preferences/);
  assert.throws(() => CHAT_DEFAULTS.mutedPinPlatforms.push("kick"), TypeError);
});

test("chat destination priorities persist a complete unique platform order", () => {
  assert.deepEqual(CHAT_DEFAULTS.chatPlatformPriority, ["kick", "twitch", "youtube"]);
  assert.equal(PREFERENCE_DEFAULTS.preferLiveChat, true);
  const order = ["twitch", "kick", "youtube"];
  const result = validatePreferencesPatch({ chatPlatformPriority: order });
  order.reverse();
  assert.deepEqual(result.chatPlatformPriority, ["twitch", "kick", "youtube"]);
  for (const invalid of [[], ["kick"], ["kick", "kick", "youtube"], ["twitch", "kick", "unknown"], "twitch", null])
    assert.throws(() => validatePreferencesPatch({ chatPlatformPriority: invalid }), /Invalid preference/);
  assert.throws(() => CHAT_DEFAULTS.chatPlatformPriority.reverse(), TypeError);
  assert.deepEqual(normalizeChatPlatformPriority(["twitch", "removed", "twitch"]), ["twitch", "kick", "youtube"]);
});

test("Auto playback priority persists all playable platforms and switching is opt-in", () => {
  assert.deepEqual(PREFERENCE_DEFAULTS.playbackPlatformPriority, ["kick", "twitch"]);
  assert.equal(PREFERENCE_DEFAULTS.autoSwitchPlatform, false);
  const priority = ["twitch", "kick"];
  const validated = validatePreferencesPatch({ playbackPlatformPriority: priority, autoSwitchPlatform: true });
  priority.reverse();
  assert.deepEqual(validated, { playbackPlatformPriority: ["twitch", "kick"], autoSwitchPlatform: true });
  for (const invalid of [[], ["kick"], ["kick", "kick"], ["kick", "youtube"], ["twitch", "kick", "youtube"], null])
    assert.throws(() => validatePreferencesPatch({ playbackPlatformPriority: invalid }), /Invalid preference/);
  for (const invalid of ["true", 1, null, [], {}])
    assert.throws(() => validatePreferencesPatch({ autoSwitchPlatform: invalid }), /Invalid preference/);
  assert.throws(() => PREFERENCE_DEFAULTS.playbackPlatformPriority.reverse(), TypeError);
});

test("chat defaults choose a linked authorized platform, then an unavailable-account fallback", () => {
  const channels = [{ platform: "twitch" }, { platform: "kick" }, { platform: "youtube" }];
  const accounts = [
    { platform: "kick", connected: true },
    { platform: "twitch", connected: true, scopes: ["user:write:chat"] },
    { platform: "youtube", connected: true },
  ];
  assert.equal(preferredChatDestination(channels, accounts), "kick");
  assert.equal(preferredChatDestination(channels, accounts, ["twitch", "kick", "youtube"]), "twitch");
  assert.equal(preferredChatDestination(channels, accounts.slice(0, 1), ["twitch", "kick", "youtube"]), "kick");
  assert.equal(preferredChatDestination(channels, [], ["twitch", "kick", "youtube"]), "twitch");
  assert.equal(preferredChatDestination([{ platform: "kick" }], accounts, ["twitch", "kick", "youtube"]), "kick");
  assert.equal(preferredChatDestination([{ platform: "youtube" }], accounts), null);
  assert.equal(preferredChatDestination([], accounts), null);
  assert.equal(chatAccountCanSend("youtube", accounts), false, "YouTube chat remains unavailable");
  assert.equal(chatAccountCanSend("twitch", [{ platform: "twitch", connected: true, scopes: [] }]), false);
  assert.equal(chatAccountCanSend("kick", [{ platform: "kick", connected: false }]), false);
});

test("chat defaults favor linked live channels before priority or account access unless opted out", () => {
  const kick = { platform: "kick", isLive: true };
  const twitch = { platform: "twitch", live: false };
  const youtube = { platform: "youtube", isLive: true };
  const priority = ["twitch", "kick", "youtube"];
  const accounts = [{ platform: "twitch", connected: true, scopes: ["user:write:chat"] }];

  assert.equal(preferredChatDestination([kick, twitch, youtube], accounts, priority), "kick");
  assert.equal(preferredChatDestination([kick, twitch, youtube], accounts, priority, { preferLive: false }), "twitch");
  assert.equal(preferredChatDestination([kick, { ...twitch, live: true }], accounts, priority), "twitch");
  assert.equal(preferredChatDestination([twitch, youtube], accounts, priority), "twitch");
});
