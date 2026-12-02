import { test } from "node:test";
import assert from "node:assert/strict";
import { ProfileConnections } from "../standalone/main/services/profile-connections.mjs";
import { normalizeCreatorProfile } from "../standalone/main/services/creator-profile.mjs";
import { normalizePlatformChannel } from "../standalone/shared/platforms.mjs";

const creator = (platform, id, extras = {}) =>
  normalizeCreatorProfile({
    platform,
    id,
    login: "creatorone",
    verified: true,
    description: "Business: creatorone@studio.example",
    ...extras,
  });
const channel = (platform, id, extras = {}) => ({
  ...normalizePlatformChannel(platform, {
    id: platform === "kick" ? "creatorone" : id,
    login: "creatorone",
    ...extras,
  }),
  ...(platform === "kick" ? { userId: id } : {}),
});
const memory = () => ({
  data: [],
  writes: 0,
  get() {
    return this.data;
  },
  set(_, value) {
    this.data = value;
    this.writes++;
  },
});

test("verified creator-specific contact adds a public alternate and never returns or persists contact metadata", async () => {
  const store = memory();
  const service = new ProfileConnections({
    store,
    profile: async (platform) => creator(platform, platform === "twitch" ? "10" : "20"),
    lookup: async () => channel("kick", "20"),
  });
  const result = await service.discover(channel("twitch", "10"), ["kick"]);
  assert.equal(result[0].proof, "verified_contact");
  assert.equal(result[0].originPlatformId, "10");
  assert.equal(result[0].platformId, "20");
  service.flush();
  for (const metadata of [result, store.data]) {
    const serialized = JSON.stringify(metadata);
    assert.equal(serialized.includes("creatorone@studio.example"), false);
    assert.equal(serialized.includes("description"), false);
  }
});

test("same names, generic agency contacts, unverified profiles and different creator contacts never link", async () => {
  for (const extras of [
    { description: "" },
    { description: "Business: business@agency.example" },
    { description: "Business: creatorone@another.example" },
    { verified: false },
  ]) {
    const service = new ProfileConnections({
      profile: async (platform) =>
        creator(platform, platform === "twitch" ? "10" : "20", platform === "kick" ? extras : {}),
      lookup: async () => channel("kick", "20"),
    });
    assert.deepEqual(await service.discover(channel("twitch", "10"), ["kick"]), []);
  }
});

test("explicit profile links resolve different logins by exact provider identity and reject misrouted lookup results", async () => {
  let misroute = true;
  const service = new ProfileConnections({
    profile: async () =>
      creator("twitch", "10", { verified: false, description: "My Kick: https://kick.com/creator_alt" }),
    lookup: async () =>
      channel("kick", "20", { login: misroute ? "different_person" : "creator_alt", id: "creator_alt" }),
  });
  assert.deepEqual(await service.discover(channel("twitch", "10"), ["kick"]), []);
  service.cache.clear();
  misroute = false;
  const matches = await service.discover(channel("twitch", "10"), ["kick"]);
  assert.equal(matches[0].channel.login, "creator_alt");
  assert.equal(matches[0].proof, "profile_url");
});

test("one failed independent profile candidate does not discard a successfully confirmed link", async () => {
  const service = new ProfileConnections({
    profile: async () =>
      creator("twitch", "10", {
        description: "",
        socialLinks: ["https://kick.com/creator_alt", "https://kick.com/creator_backup"],
      }),
    lookup: async (_, login) => {
      if (login === "creator_backup") throw new Error("Fixture outage");
      return channel("kick", "20", { id: login, login });
    },
  });
  const result = await service.discover(channel("twitch", "10"), ["kick"]);
  assert.equal(result.length, 1);
  assert.equal(result[0].channel.login, "creator_alt");
  assert.ok(service.cache.get("twitch:10").retryAt > Date.now());
});

test("proof caches reject reused Kick slugs and preserve stale metadata honestly on restart", async () => {
  const store = memory();
  const service = new ProfileConnections({
    store,
    profile: async () => creator("kick", "20", { description: "My Twitch: https://twitch.tv/creatorone" }),
    lookup: async () => ({ ...channel("twitch", "10"), metadataStale: true }),
  });
  await service.discover(channel("kick", "20"), ["twitch"]);
  service.flush();
  const restarted = new ProfileConnections({
    store,
    profile: async () => {
      throw new Error("No profile calls expected");
    },
    lookup: async () => {},
  });
  assert.equal(restarted.cached(channel("kick", "20"))[0].channel.metadataStale, true);
  assert.deepEqual(restarted.cached(channel("kick", "21")), []);
});

test("fresh origin identity mismatch invalidates old proof rather than treating it as an outage", async () => {
  let time = 10000,
    originId = "20";
  const service = new ProfileConnections({
    now: () => time,
    profile: async () => creator("kick", originId, { description: "My Twitch: https://twitch.tv/creatorone" }),
    lookup: async () => channel("twitch", "10"),
  });
  await service.discover(channel("kick", "20"), ["twitch"]);
  time += 6 * 3600000 + 1;
  originId = "21";
  assert.deepEqual(await service.discover(channel("kick", "20"), ["twitch"]), []);
  assert.deepEqual(service.cached(channel("kick", "20")), []);
});

test("pending profile requests do not coalesce different owners of the same Kick slug", async () => {
  let finishOld,
    calls = 0;
  const service = new ProfileConnections({
    profile: async () => {
      if (++calls === 1)
        return new Promise((resolve) => {
          finishOld = resolve;
        });
      return creator("kick", "21", { description: "My Twitch: https://twitch.tv/creatorone" });
    },
    lookup: async () => channel("twitch", "10"),
  });
  const old = service.discover(channel("kick", "20"), ["twitch"]);
  assert.equal((await service.discover(channel("kick", "21"), ["twitch"]))[0].originPlatformId, "21");
  finishOld(creator("kick", "20", { description: "My Twitch: https://twitch.tv/creatorone" }));
  await old;
  assert.equal(service.cached(channel("kick", "21"))[0].originPlatformId, "21");
});

test("negative/error caches remain bounded and different verified identities cannot be inferred together", async () => {
  const service = new ProfileConnections({
    profile: async () => {
      throw new Error("Fixture outage");
    },
    lookup: async () => {},
  });
  for (let index = 1; index <= 2010; index++) await service.discover(channel("twitch", String(index)), ["kick"]);
  assert.equal(service.cache.size, 2000);
  assert.equal(service.latest.size, 2000);
  const incompatible = new ProfileConnections({
    profile: async (platform) => creator(platform, platform === "twitch" ? "10" : "20"),
    lookup: async () => channel("kick", "20"),
    compatible: async () => false,
  });
  assert.deepEqual(await incompatible.discover(channel("twitch", "10"), ["kick"]), []);
});
