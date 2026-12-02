import test from "node:test";
import assert from "node:assert/strict";
import { choosePlaybackQuality } from "../standalone/shared/player-layout.mjs";

const qualities = [
  { id: "audio", height: 0 },
  { id: "360p", width: 640, height: 360 },
  { id: "720p", width: 1280, height: 720 },
  { id: "1080p", width: 1920, height: 1080 },
];

test("browsing in the mini player retains full-view media quality", () => {
  const full = { width: 1600, height: 900, miniPlayer: false };
  const selected = choosePlaybackQuality(qualities, full);
  assert.equal(selected.id, "1080p");
  const mini = { width: 320, height: 180, miniPlayer: true };
  assert.equal(choosePlaybackQuality(qualities, mini, 1, selected.id), selected);
  assert.equal(choosePlaybackQuality(qualities, mini, 2, "720p").id, "720p");
});

test("a mini player without a prior variant starts at full video quality", () => {
  assert.equal(choosePlaybackQuality(qualities, { width: 320, height: 180, miniPlayer: true }).id, "1080p");
  assert.equal(choosePlaybackQuality([{ id: "audio", height: 0 }], { miniPlayer: true }), null);
});

test("ordinary playback keeps adapting to view size after leaving mini mode", () => {
  assert.equal(choosePlaybackQuality(qualities, { width: 640, height: 300 }, 1, "1080p").id, "360p");
  assert.equal(choosePlaybackQuality(qualities, { width: 1280, height: 600 }, 1, "1080p").id, "720p");
  assert.equal(choosePlaybackQuality(qualities, null), null);
});
