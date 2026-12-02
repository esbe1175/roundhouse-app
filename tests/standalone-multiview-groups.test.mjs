import test from "node:test";
import assert from "node:assert/strict";
import {
  validateMultiviewGroup,
  resolveMultiviewGroup,
  validateMultiviewGroupId,
  multiviewGroupChannel,
} from "../standalone/shared/multiview-groups.mjs";

const group = () => ({
  name: "NoPixel",
  alignment: "bottom",
  ratio: 0.7,
  main: "twitch:main_one",
  channels: [
    { platform: "kick", login: "other_one", channelId: "12", name: "Other" },
    { platform: "twitch", login: "main_one", channelId: "13", name: "Main" },
  ],
});
test("saved groups retain explicit platform identities, designated main and layout", () => {
  const input = group();
  input.channels[0].login = "OTHER_ONE";
  input.name = " NoPixel ";
  const saved = validateMultiviewGroup(input);
  assert.equal(saved.name, "NoPixel");
  assert.equal(saved.channels[0].login, "other_one");
  assert.equal(saved.main, "twitch:main_one");
  assert.equal(saved.alignment, "bottom");
  assert.equal(saved.ratio, 0.7);
  saved.channels[0].name = "Changed";
  assert.equal(input.channels[0].name, "Other");
});
test("groups reject unbounded, duplicate, unsupported or credential-bearing payloads", () => {
  for (const patch of [
    { name: "" },
    { name: "x".repeat(61) },
    { ratio: NaN },
    { ratio: 0.9 },
    { alignment: "diagonal" },
    { channels: [] },
    { channels: [group().channels[0]] },
    { channels: Array(8).fill(group().channels[0]) },
    { main: "kick:unknown" },
    { main: null },
    { token: "secret" },
    { id: "../account-cache" },
    { channels: [group().channels[0], group().channels[0]] },
    { channels: [group().channels[0], { ...group().channels[1], token: "secret" }] },
    { channels: [group().channels[0], { ...group().channels[1], platform: "youtube" }] },
    { channels: [group().channels[0], { ...group().channels[1], login: "https://twitch.tv/main" }] },
    { channels: [group().channels[0], { ...group().channels[1], name: "line\nline" }] },
    { channels: [group().channels[0], { ...group().channels[1], selection: "twitch" }] },
    { channels: [group().channels[0], { ...group().channels[1], selection: null }] },
  ])
    assert.throws(() => validateMultiviewGroup({ ...group(), ...patch }));
  for (const id of [null, {}, "", "a/b", "x".repeat(81)]) assert.throws(() => validateMultiviewGroupId(id));
});
test("groups can preserve seven distinct platform channels and reject an eighth", () => {
  const channels = Array.from({ length: 7 }, (_, index) => ({
    platform: index % 2 ? "twitch" : "kick",
    login: `stream_${index}`,
    channelId: String(index + 100),
    name: `Streamer ${index}`,
  }));
  const input = { ...group(), channels, main: "twitch:stream_3" };
  const saved = validateMultiviewGroup(input);
  assert.equal(saved.channels.length, 7);
  assert.equal(saved.main, "twitch:stream_3");
  assert.throws(
    () =>
      validateMultiviewGroup({
        ...input,
        channels: [...channels, { platform: "twitch", login: "eighth", channelId: "108", name: "Eighth" }],
      }),
    /Invalid multiview group/,
  );
});
test("live group counts resolve stable channel IDs across renames without merging equal names", () => {
  const saved = validateMultiviewGroup(group());
  const streamers = [
    { id: "renamed", name: "Main", channels: [{ platform: "twitch", id: "13", login: "new_login", isLive: true }] },
    { id: "imposter", name: "Other", channels: [{ platform: "kick", id: "99", login: "other_one", isLive: true }] },
  ];
  const resolved = resolveMultiviewGroup(saved, streamers);
  assert.equal(resolved.live, 1);
  assert.equal(resolved.total, 2);
  assert.equal(resolved.entries[1].slug, "new_login");
  assert.equal(resolved.entries[1].isMain, true);
  assert.equal(resolved.entries[0].streamerId, undefined);
  assert.equal(resolved.entries[0].isLive, false);
});

test("Auto selections retain an explicit anchor and choose a live linked platform when opening", () => {
  const input = group();
  input.channels[1].selection = "auto";
  const saved = validateMultiviewGroup(input);
  assert.equal(saved.channels[1].selection, "auto");
  assert.equal(saved.channels[1].platform, "twitch");
  const twitch = { platform: "twitch", id: "13", login: "renamed_main", isLive: false };
  const kick = { platform: "kick", id: "42", login: "main_kick", isLive: true };
  const streamers = [{ id: "linked", name: "Main", channels: [twitch, kick] }];
  const resolved = resolveMultiviewGroup(saved, streamers);
  assert.equal(resolved.live, 1);
  assert.equal(resolved.entries[1].platform, "kick");
  assert.equal(resolved.entries[1].slug, "main_kick");
  assert.equal(resolved.entries[1].playbackSelection, "auto");
  assert.equal(resolved.entries[1].streamerId, "linked");
  assert.equal(resolved.entries[1].isMain, true);
});

test("Auto respects playback priority while fixed group selections keep their platform", () => {
  const input = group();
  input.channels[1].selection = "auto";
  const twitch = { platform: "twitch", id: "13", login: "main_one", isLive: true };
  const kick = { platform: "kick", id: "42", login: "main_kick", isLive: true };
  const streamers = [{ id: "linked", name: "Main", channels: [twitch, kick] }];
  const saved = validateMultiviewGroup(input);
  assert.equal(resolveMultiviewGroup(saved, streamers).entries[1].platform, "kick");
  assert.equal(resolveMultiviewGroup(saved, streamers, ["twitch", "kick"]).entries[1].platform, "twitch");
  const fixed = resolveMultiviewGroup(validateMultiviewGroup(group()), streamers, ["kick", "twitch"]);
  assert.equal(fixed.entries[1].platform, "twitch");
  assert.equal(fixed.entries[1].playbackSelection, "twitch");
});

test("Auto never selects an unrelated streamer with the same name or a changed channel identity", () => {
  const input = group();
  input.channels[1].selection = "auto";
  const streamers = [
    { id: "other", name: "Main", channels: [{ platform: "kick", id: "42", login: "main_one", isLive: true }] },
    { id: "imposter", name: "Main", channels: [{ platform: "twitch", id: "99", login: "main_one", isLive: true }] },
  ];
  const resolved = resolveMultiviewGroup(validateMultiviewGroup(input), streamers);
  assert.equal(resolved.live, 0);
  assert.equal(resolved.entries[1].platform, "twitch");
  assert.equal(resolved.entries[1].missing, true);
  assert.equal(resolved.entries[1].streamerId, undefined);
  assert.equal(resolved.entries[1].playbackSelection, "auto");
});

test("Auto uses only playable linked accounts and retains an offline source when none is live", () => {
  const input = group();
  input.channels[1].selection = "auto";
  const twitch = { platform: "twitch", id: "13", login: "main_one", isLive: false };
  const kick = { platform: "kick", id: "42", login: "main_kick", isLive: false };
  const youtube = { platform: "youtube", id: "43", login: "main_youtube", isLive: true };
  const streamers = [{ id: "linked", name: "Main", channels: [twitch, kick, youtube] }];
  const resolved = resolveMultiviewGroup(validateMultiviewGroup(input), streamers);
  assert.equal(resolved.live, 0);
  assert.equal(resolved.entries[1].platform, "kick");
  assert.equal(resolved.entries[1].missing, false);
});

test("saving current streams records Auto and provider identities without native session IDs", () => {
  const channel = { platform: "kick", login: "main_kick", id: "42", isLive: true };
  const stream = {
    ...channel,
    id: "primary",
    slug: "MAIN_KICK",
    name: "Main",
    playbackSelection: "auto",
    streamer: { channels: [channel] },
  };
  assert.deepEqual(multiviewGroupChannel(stream), {
    platform: "kick",
    login: "main_kick",
    name: "Main",
    channelId: "42",
    selection: "auto",
  });
  assert.deepEqual(multiviewGroupChannel({ ...stream, playbackSelection: "kick" }), {
    platform: "kick",
    login: "main_kick",
    name: "Main",
    channelId: "42",
  });
  assert.deepEqual(multiviewGroupChannel({ ...stream, streamer: undefined, streamerChannels: [channel] }), {
    platform: "kick",
    login: "main_kick",
    name: "Main",
    channelId: "42",
    selection: "auto",
  });
  const unlinked = multiviewGroupChannel({ ...stream, streamer: undefined });
  assert.equal(unlinked.channelId, undefined);
  assert.equal(unlinked.selection, "auto");
});
