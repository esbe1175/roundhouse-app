import test from "node:test";
import assert from "node:assert/strict";
import { playbackUpgrade } from "../standalone/shared/platforms.mjs";

const stream = { platform: "twitch", login: "main_tv", playbackSelection: "auto" };
const playing = { status: "playing", pause: false, mute: false, volume: 65 };
const twitch = { platform: "twitch", login: "main_tv", isLive: true };
const kick = { platform: "kick", login: "main_kick", isLive: true };
const upgrade = (current = stream, channels = [twitch, kick], options = {}) =>
  playbackUpgrade(current, channels, { enabled: true, state: playing, ...options });

test("Auto upgrades to a newly live higher-priority linked source", () => {
  assert.equal(upgrade(), kick);
  assert.equal(upgrade(stream, [twitch, { ...kick, isLive: false }]), null);
  assert.equal(upgrade(stream, [twitch, kick], { priority: ["twitch", "kick"] }), null);
  assert.equal(upgrade({ ...stream, platform: "kick" }), null);
  assert.equal(upgrade({ ...stream, platform: "kick" }, [twitch], { priority: ["kick", "twitch"] }), null);
});

test("Automatic upgrades require opt-in, Auto selection and uninterrupted active playback", () => {
  assert.equal(upgrade(stream, [twitch, kick], { enabled: false }), null);
  assert.equal(upgrade({ ...stream, playbackSelection: "twitch" }), null);
  assert.equal(upgrade({ ...stream, playbackSelection: undefined }), null);
  assert.equal(upgrade(stream, [twitch, kick], { state: { ...playing, pause: true } }), null);
  for (const status of ["idle", "loading", "offline", "error", "stopped"])
    assert.equal(upgrade(stream, [twitch, kick], { state: { ...playing, status } }), null);
  assert.equal(upgrade(stream, [twitch, kick], { state: undefined }), null);
});

test("Automatic upgrades ignore stale live metadata and unsupported playback platforms", () => {
  assert.equal(upgrade(stream, [twitch, { ...kick, metadataStale: true }]), null);
  assert.equal(upgrade(stream, [twitch, { platform: "youtube", login: "main_youtube", isLive: true }]), null);
  assert.equal(upgrade(stream, [twitch, { ...kick, metadataStale: false }]).platform, "kick");
});
