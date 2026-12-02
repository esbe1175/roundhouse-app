import test from "node:test";
import assert from "node:assert/strict";
import { classifyChatAttention } from "../standalone/shared/chat-attention.mjs";

const kick = { platform: "kick", connected: true, user: { id: "500", username: "KickMe", displayName: "KickMe" } };
const twitch = {
  platform: "twitch",
  connected: true,
  user: { id: "600", username: "twitchme", displayName: "TwitchMe" },
};
const message = (text, patch = {}) => ({
  platform: "kick",
  text,
  userId: "101",
  login: "other",
  name: "Other",
  ...patch,
});
const none = { mention: false, reply: false };

test("attention uses the connected account for the message's platform", () => {
  assert.deepEqual(classifyChatAttention(message("Hi @KICKME!"), kick), { mention: true, reply: false });
  assert.deepEqual(classifyChatAttention(message("Hi @TwitchMe"), twitch), none);
  assert.deepEqual(classifyChatAttention(message("Hi @KICKME"), { ...kick, connected: false }), none);
  assert.deepEqual(classifyChatAttention(message("Hi @KICKME"), { ...kick, connected: "true" }), none);
  assert.deepEqual(classifyChatAttention(message("Hi @KICKME"), { ...kick, user: null }), none);
  assert.deepEqual(
    classifyChatAttention(message("Hi @KICKME", { platform: "unknown" }), { ...kick, platform: "unknown" }),
    none,
  );
  assert.deepEqual(classifyChatAttention(null, kick), none);
  assert.deepEqual(classifyChatAttention(message("Hi @KICKME"), null), none);
  assert.deepEqual(classifyChatAttention(message("@TwitchMe", { platform: "twitch" }), twitch), {
    mention: true,
    reply: false,
  });
});

test("mentions accept case, punctuation, whitespace and complete canonical/display aliases", () => {
  for (const text of [
    "@kickme",
    "(@KickMe)",
    "hello, @kIcKmE!",
    "@KickMe.",
    "\n@KickMe\n",
    "@Other @KickMe",
    "hello @KickMe: hi",
  ])
    assert.equal(classifyChatAttention(message(text), kick).mention, true, text);
  const localized = {
    platform: "twitch",
    connected: true,
    user: { id: "900", username: "latin_user", displayName: "配信者" },
  };
  for (const text of ["Hi @LATIN_USER", "(@配信者)"])
    assert.equal(classifyChatAttention(message(text, { platform: "twitch" }), localized).mention, true, text);
  const aliasShape = {
    platform: "twitch",
    connected: true,
    user: { id: "700", login: "canonical", name: "VisibleName" },
  };
  for (const text of ["@Canonical", "@visiblename"])
    assert.equal(classifyChatAttention(message(text, { platform: "twitch" }), aliasShape).mention, true, text);
});

test("mentions reject substrings, near names, e-mail, URLs and Unicode lookalike tails", () => {
  for (const text of [
    "KickMe",
    "@KickMeOther",
    "@KickMe_other",
    "@KickMe-guest",
    "abc@KickMe",
    "@@KickMe",
    "@KickMeé",
    "@KickMe\u0301",
    "@KickMe\u200bOther",
    "@KіckMe",
    "someone@KickMe.com",
    "@KickMe.com",
    "https://example.com/@KickMe",
    "WWW.EXAMPLE.COM/@KickMe",
    "@ＫickMe",
    "@KickMeＡ",
  ])
    assert.equal(classifyChatAttention(message(text), kick).mention, false, text);
  assert.equal(classifyChatAttention(message("https://example.com/@KickMe hello @KickMe"), kick).mention, true);
});

test("direct reply IDs are authoritative and never fall back to a conflicting display name", () => {
  assert.deepEqual(classifyChatAttention(message("Reply", { replyTo: { userId: 500, login: "older_name" } }), kick), {
    mention: false,
    reply: true,
  });
  for (const replyTo of [
    { userId: "501", login: "KickMe", name: "KickMe" },
    { userId: "501", threadUserId: "500", threadLogin: "KickMe" },
    { threadUserId: "500", threadLogin: "KickMe" },
    { id: "parent", content: "@KickMe" },
    null,
  ])
    assert.deepEqual(classifyChatAttention(message("Reply", { replyTo }), kick), none);
  assert.deepEqual(classifyChatAttention(message("@kickme reply", { replyTo: { userId: "500" } }), kick), {
    mention: true,
    reply: true,
  });
});

test("legacy reply names fall back exactly only when parent IDs/canonical logins are absent", () => {
  for (const replyTo of [{ login: "kickme" }, { userId: "", login: "KICKME" }, { name: "KickMe" }])
    assert.equal(classifyChatAttention(message("Reply", { replyTo }), kick).reply, true);
  for (const replyTo of [
    { login: "other", name: "KickMe" },
    { login: "kickme_guest" },
    { name: "KіckMe" },
    { name: "KickMeGuest" },
  ])
    assert.equal(classifyChatAttention(message("Reply", { replyTo }), kick).reply, false);
});

test("own messages suppress mention/reply attention, but another ID cannot impersonate self", () => {
  assert.deepEqual(classifyChatAttention(message("@KickMe", { userId: 500, replyTo: { userId: "500" } }), kick), none);
  assert.deepEqual(classifyChatAttention(message("@KickMe", { userId: "", login: "kIcKmE" }), kick), none);
  assert.deepEqual(classifyChatAttention(message("@KickMe", { userId: "", login: "", name: "KickMe" }), kick), none);
  assert.deepEqual(
    classifyChatAttention(message("@KickMe", { userId: "501", login: "kickme", name: "KickMe" }), kick),
    { mention: true, reply: false },
  );
});

test("alias matching escapes pattern syntax and observes changed public identities", () => {
  const account = {
    platform: "kick",
    connected: true,
    user: { id: "1000", username: "plain", displayName: "Regex(User)+" },
  };
  assert.equal(classifyChatAttention(message("@Regex(User)+!"), account).mention, true);
  assert.equal(classifyChatAttention(message("@RegexUserrrrr"), account).mention, false);
  account.user.username = "renamed";
  account.user.displayName = "Renamed";
  assert.equal(classifyChatAttention(message("@plain"), account).mention, false);
  assert.equal(classifyChatAttention(message("@RENAMED"), account).mention, true);
});
