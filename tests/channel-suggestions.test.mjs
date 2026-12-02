import test from "node:test";
import assert from "node:assert/strict";
import { rankFollowedChannels } from "../standalone/shared/channel-suggestions.mjs";

const channel = (id, login, name = login, platform = "twitch") => ({ platform, id, login, name });

test("followed suggestions match partial login and display names without case sensitivity", () => {
  const channels = [
    channel("1", "lothacin_tv", "Lothacin"),
    channel("2", "related", "The Lothacin Archive"),
    channel("3", "someone"),
  ];
  assert.deepEqual(
    rankFollowedChannels(channels, { platform: "twitch", query: "LoThA" }).map((row) => row.id),
    ["1", "2"],
  );
  assert.deepEqual(
    rankFollowedChannels(channels, { platform: "twitch", query: "_TV" }).map((row) => row.id),
    ["1"],
  );
  assert.deepEqual(
    rankFollowedChannels(channels, { platform: "twitch", query: "archive" }).map((row) => row.id),
    ["2"],
  );
});

test("likely alternate identities sort ahead of unrelated follows before typing", () => {
  const channels = [
    channel("1", "aardvark"),
    channel("2", "lothacin_tv"),
    channel("3", "Lothacin"),
    channel("4", "lothtv"),
  ];
  assert.deepEqual(
    rankFollowedChannels(channels, { platform: "twitch", contextNames: ["Lothacin"] }).map((row) => row.id),
    ["3", "2", "4", "1"],
  );
});

test("every existing name and login alias can rank an alternate while a query narrows the list", () => {
  const channels = [channel("1", "zeta_osrs"), channel("2", "alpha_osrs"), channel("3", "other")];
  assert.deepEqual(
    rankFollowedChannels(channels, {
      platform: "twitch",
      query: "osrs",
      contextNames: ["Different Display Name", "zeta"],
    }).map((row) => row.id),
    ["1", "2"],
  );
});

test("ranking retains explicit platform identities, deduplicates identities and never merges matching names", () => {
  const channels = [
    channel("1", "same"),
    channel("2", "same"),
    channel("1", "same", "same", "kick"),
    channel("1", "duplicate"),
  ];
  const result = rankFollowedChannels(channels, { platform: "twitch", contextNames: ["same"] });
  assert.deepEqual(
    result.map((row) => row.id),
    ["1", "2"],
  );
  assert.equal(result[0], channels[0]);
  assert.equal(result[1], channels[1]);
  assert.equal(channels.length, 4);
});

test("group names participate in local matching and diacritics do not hide a followed channel", () => {
  const channels = [
    { ...channel("1", "alternate_login", "Café"), streamerName: "Preferred Name" },
    channel("2", "different"),
  ];
  assert.deepEqual(
    rankFollowedChannels(channels, { query: "cafe" }).map((row) => row.id),
    ["1"],
  );
  assert.deepEqual(
    rankFollowedChannels(channels, { query: "preferred" }).map((row) => row.id),
    ["1"],
  );
});
