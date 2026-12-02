import { test } from "node:test";
import assert from "node:assert/strict";
import {
  creatorProfileLink,
  normalizeCreatorProfile,
  kickCreatorProfile,
  twitchCreatorProfile,
  creatorSpecificContacts,
  profilesShareCreatorContact,
} from "../standalone/main/services/creator-profile.mjs";

const creator = (platform, overrides = {}) =>
  normalizeCreatorProfile({
    platform,
    id: platform === "kick" ? "16236772" : "472066926",
    login: "theburntpeanut",
    name: "TheBurntPeanut",
    verified: true,
    description: "Business: theburntpeanut@creator.example",
    ...overrides,
  });

test("profile channel URLs use exact provider hosts and reject non-channel destinations", () => {
  assert.deepEqual(creatorProfileLink("https://www.kick.com/TheBurntPeanut/"), {
    platform: "kick",
    login: "theburntpeanut",
  });
  assert.deepEqual(creatorProfileLink("https://twitch.tv/Other_Name?source=profile"), {
    platform: "twitch",
    login: "other_name",
  });
  for (const url of [
    "https://kick.com.evil.example/theburntpeanut",
    "https://evil.example/kick.com/theburntpeanut",
    "https://kick.com@evil.example/theburntpeanut",
    "https://user:password@kick.com/theburntpeanut",
    "https://kick.com:8443/theburntpeanut",
    "https://kick.com/",
    "https://twitch.tv/directory",
    "https://twitch.tv/videos/123",
    "https://kick.com/search",
    "javascript:alert(1)",
  ])
    assert.equal(creatorProfileLink(url), null, url);
});

test("own-profile links can point to a differently named account", () => {
  const profile = creator("twitch", {
    description: "Kick: https://kick.com/a_different_handle.\nWatch me on Twitch: https://twitch.tv/alternate_channel",
  });
  assert.deepEqual(profile.links, [
    { platform: "kick", login: "a_different_handle" },
    { platform: "twitch", login: "alternate_channel" },
  ]);
});

test("friend and shoutout links are not treated as creator-owned channels", () => {
  for (const description of [
    "Follow my friend: https://kick.com/someone_else",
    "Kick: https://kick.com/someone_else — my friend",
    "Friends:\nKick: https://kick.com/someone_else",
    "Shoutouts:\nhttps://kick.com/someone_else",
  ])
    assert.deepEqual(creator("twitch", { description }).links, [], description);
});

test("Kick profiles bind to broadcaster user IDs and Twitch profiles require partner verification", () => {
  const kick = kickCreatorProfile({
    id: 15462911,
    user_id: 16236772,
    slug: "theburntpeanut",
    verified: true,
    user: { id: 16236772, username: "TheBurntPeanut", bio: "Business: theburntpeanut@creator.example" },
  });
  assert.equal(kick.id, "16236772");
  assert.equal(kick.verified, true);
  const user = { id: "472066926", login: "theburntpeanut", display_name: "TheBurntPeanut" };
  assert.equal(twitchCreatorProfile({ ...user, broadcaster_type: "partner" }).verified, true);
  assert.equal(twitchCreatorProfile({ ...user, broadcaster_type: "affiliate" }).verified, false);
  assert.equal(twitchCreatorProfile({ ...user, type: "staff" }).verified, false);
  assert.throws(() => kickCreatorProfile({ id: 15462911, slug: "theburntpeanut", user: {} }), /identity/);
});

test("corroborated matching requires both verified accounts, exact logins and the same creator-specific contact", () => {
  const twitch = creator("twitch");
  assert.equal(profilesShareCreatorContact(twitch, creator("kick")), true);
  assert.equal(
    profilesShareCreatorContact(
      twitch,
      creator("kick", { login: "TheBurntPeanut", description: "THEBURNTPEANUT@CREATOR.EXAMPLE" }),
    ),
    true,
  );
  for (const target of [
    creator("kick", { verified: false }),
    creator("kick", { login: "different_creator" }),
    creator("kick", { description: "Business: theburntpeanut@another.example" }),
    creator("kick", { description: "TheBurntPeanut" }),
  ])
    assert.equal(profilesShareCreatorContact(twitch, target), false);
  assert.equal(profilesShareCreatorContact(creator("twitch", { verified: false }), creator("kick")), false);
});

test("generic agency contacts and arbitrary display names cannot establish creator ownership", () => {
  const generic = { description: "Business: business@agency.example" };
  assert.equal(profilesShareCreatorContact(creator("twitch", generic), creator("kick", generic)), false);
  const misleading = { ...generic, name: "Business" };
  assert.deepEqual([...creatorSpecificContacts(creator("twitch", misleading))], []);
  assert.equal(profilesShareCreatorContact(creator("twitch", misleading), creator("kick", misleading)), false);
});

test("profile descriptions and discovered links remain bounded", () => {
  const profile = creator("twitch", {
    description: "a".repeat(9000),
    socialLinks: Array.from({ length: 50 }, (_, index) => `https://kick.com/creator_${index}`),
  });
  assert.equal(profile.description.length, 8000);
  assert.ok(profile.links.length <= 16);
});
