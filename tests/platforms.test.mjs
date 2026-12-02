import { test } from "node:test";
import assert from "node:assert/strict";
import {
  channelKey,
  groupStreamers,
  normalizePlatformChannel,
  PLATFORM_REGISTRY,
  refreshLiveThumbnail,
  preferredPlaybackChannel,
} from "../standalone/shared/platforms.mjs";
import { validatePlatformOperation as validateOperation } from "../standalone/shared/platforms.mjs";

const kick = (extras = {}) => normalizePlatformChannel("kick", { id: 10, slug: "creator", name: "Creator", ...extras });
const twitch = (extras = {}) =>
  normalizePlatformChannel("twitch", { id: "20", login: "creator", name: "Creator", ...extras });

test("default multiview playback prefers live Kick, then Twitch and skips unavailable future adapters", () => {
  const kickLive = kick({ isLive: true }),
    twitchLive = twitch({ isLive: true });
  const youtubeLive = { platform: "youtube", login: "creator", isLive: true };
  assert.equal(preferredPlaybackChannel([youtubeLive, twitchLive, kickLive], { liveOnly: true }), kickLive);
  assert.equal(preferredPlaybackChannel([youtubeLive, kick(), twitchLive], { liveOnly: true }), twitchLive);
  assert.equal(preferredPlaybackChannel([youtubeLive, kick(), twitch()], { liveOnly: true }), null);
  assert.equal(preferredPlaybackChannel([twitch(), kickLive]), kickLive);
  assert.equal(preferredPlaybackChannel([]), null);
});

test("normalizes platform channels with safe images and stable platform identities", () => {
  const row = twitch({
    thumbnail: "https://images.example/live.jpg",
    avatar: "javascript:alert(1)",
    isLive: true,
    viewers: 25,
  });
  assert.equal(row.url, "https://www.twitch.tv/creator");
  assert.equal(row.avatar, null);
  assert.equal(row.thumbnail, "https://images.example/live.jpg");
  assert.equal(row.live, true);
  assert.equal(channelKey(row), "twitch:20");
  assert.equal(channelKey(twitch({ login: "renamed_creator" })), channelKey(row));
  assert.equal(twitch({ viewers: -5 }).viewers, null);
  assert.equal(twitch({ thumbnail: "https://user:secret@images.example/a.jpg" }).thumbnail, null);
  assert.throws(() => twitch({ login: "../redirect" }), /channel/);
  assert.throws(() => normalizePlatformChannel("other", { login: "creator" }), /platform/);
  assert.ok(PLATFORM_REGISTRY.find((entry) => entry.id === "youtube" && !entry.playback));
});

test("does not conflate unrelated streamers with matching usernames", () => {
  const result = groupStreamers([kick(), twitch()]);
  assert.equal(result.length, 2);
  assert.notEqual(result[0].id, result[1].id);
});

test("an offline Kick poster cannot mask a linked Twitch live preview", () => {
  const result = groupStreamers(
    [
      kick({ thumbnail: "https://images.example/kick.jpg" }),
      twitch({ isLive: true, thumbnail: "https://images.example/twitch.jpg", viewers: 42, title: "Live" }),
    ],
    [["kick:10", "twitch:20"]],
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].thumbnail, "https://images.example/twitch.jpg");
  assert.equal(result[0].preferredPlatform, "twitch");
  assert.equal(result[0].viewers, 42);
  assert.equal(result[0].channels[0].platform, "kick");
  assert.equal(result[0].isLive, true);
});

test("live Kick previews remain preferred, while missing previews fall back to a live platform", () => {
  const other = twitch({ isLive: true, thumbnail: "https://images.example/twitch-live.jpg" });
  const preview = kick({
    isLive: true,
    liveThumbnail: "https://images.example/kick-live.jpg",
    offlineThumbnail: "https://images.example/kick-poster.jpg",
  });
  const links = [["kick:10", "twitch:20"]];
  assert.equal(groupStreamers([preview, other], links)[0].thumbnail, preview.liveThumbnail);
  const missing = kick({
    isLive: true,
    liveThumbnail: null,
    offlineThumbnail: "https://images.example/kick-poster.jpg",
  });
  assert.equal(missing.liveThumbnail, null);
  assert.equal(groupStreamers([missing, other], links)[0].thumbnail, other.liveThumbnail);
  assert.equal(groupStreamers([missing, twitch()], links)[0].thumbnail, missing.offlineThumbnail);
});

test("live thumbnail refresh is bounded to a minute and preserves safe signed URLs", () => {
  const source = "https://images.example/live.jpg?size=640";
  const first = refreshLiveThumbnail(source, 120000);
  assert.equal(new URL(first).searchParams.get("size"), "640");
  assert.equal(new URL(first).searchParams.get("_roundhouse"), "2");
  assert.equal(refreshLiveThumbnail(source, 179999), first);
  const next = refreshLiveThumbnail(first, 180000);
  assert.equal(new URL(next).searchParams.get("_roundhouse"), "3");
  assert.equal([...new URL(next).searchParams].filter(([key]) => key === "_roundhouse").length, 1);
  const signed = "https://images.example/live.jpg?X-Amz-Signature=fixture";
  assert.equal(refreshLiveThumbnail(signed, 180000), signed);
  assert.equal(refreshLiveThumbnail("javascript:alert(1)", 180000), null);
  assert.equal(refreshLiveThumbnail("https://user:secret@images.example/live.jpg", 180000), null);
});

test("thumbnail alternatives preserve live-source priority and deduplicate safe fallback artwork", () => {
  const result = groupStreamers(
    [
      kick({
        isLive: true,
        liveThumbnail: "https://images.example/kick-live.webp",
        offlineThumbnail: "https://images.example/kick-poster.webp",
      }),
      twitch({
        isLive: true,
        liveThumbnail: "https://images.example/twitch-live.webp",
        offlineThumbnail: "https://images.example/twitch-poster.webp",
      }),
    ],
    [["kick:10", "twitch:20"]],
  )[0];
  assert.deepEqual(result.thumbnailCandidates, [
    "https://images.example/kick-live.webp",
    "https://images.example/twitch-live.webp",
    "https://images.example/kick-poster.webp",
    "https://images.example/twitch-poster.webp",
  ]);
  assert.equal(result.thumbnail, result.thumbnailCandidates[0]);
  const unsafe = groupStreamers([
    { ...kick(), isLive: true, liveThumbnail: "javascript:alert(1)", offlineThumbnail: "file:///private" },
  ])[0];
  assert.deepEqual(unsafe.thumbnailCandidates, []);
  assert.equal(unsafe.thumbnail, null);
  const legacy = { ...kick(), isLive: true, thumbnail: "https://images.example/legacy.webp" };
  delete legacy.liveThumbnail;
  assert.deepEqual(groupStreamers([legacy])[0].thumbnailCandidates, [legacy.thumbnail]);
});

test("links remain safe when a channel disappears or a follow occurs twice", () => {
  const result = groupStreamers([kick(), kick(), twitch()], [["kick:10", "twitch:20", "youtube:missing"]]);
  assert.equal(result.length, 1);
  assert.equal(result[0].channels.length, 2);
  assert.equal(groupStreamers([kick()], [["kick:10", "twitch:20"]]).length, 1);
});

test("validates named account and channel operations", () => {
  assert.doesNotThrow(() => validateOperation("platformLogin", ["twitch"]));
  assert.doesNotThrow(() => validateOperation("platformOpen", [{ platform: "twitch", login: "creator" }]));
  assert.throws(() => validateOperation("platformLogin", ["file"]), /platform/);
  assert.throws(() => validateOperation("platformAccounts", ["secret"]), /request/);
  assert.throws(() => validateOperation("platformOpen", [{ platform: "kick", login: "../other" }]), /channel/);
  assert.throws(() => validateOperation("platformSearch", ["twitch", ""]), /search/);
  assert.throws(() => validateOperation("platformSearch", ["twitch", "x".repeat(101)]), /search/);
});

test("validates explicit cross-platform links and avoids same-platform ambiguity", () => {
  assert.doesNotThrow(() => validateOperation("platformLink", [["kick:10", "twitch:20"]]));
  assert.doesNotThrow(() => validateOperation("platformLink", [["kick:10", "kick:11"]]));
  assert.throws(() => validateOperation("platformLink", [["kick:10", "kick:10"]]), /Duplicate/);
  assert.throws(() => validateOperation("platformLink", [["kick:10", "twitch:../bad"]]), /link/);
  assert.throws(() => validateOperation("platformUnlink", ["https://evil.example"]), /identity/);
});

test("chat validation counts Unicode characters and rejects silent or oversized writes", () => {
  assert.doesNotThrow(() =>
    validateOperation("platformSendChat", [{ platform: "twitch", channel: "creator", content: "😀".repeat(500) }]),
  );
  for (const content of ["", " ", "😀".repeat(501)])
    assert.throws(
      () => validateOperation("platformSendChat", [{ platform: "twitch", channel: "creator", content }]),
      /500/,
    );
});
