import test from "node:test";
import assert from "node:assert/strict";
import { reconcileLibraryCards } from "../standalone/renderer/src/library-cards.mjs";

const streamer = (id, viewers, channels = [id], isLive = true) => ({
  id,
  name: id,
  viewers,
  isLive,
  channels: channels.map((channel) => ({ platform: "kick", id: channel, login: channel })),
});

test("Following cards keep their positions while viewer counts and provider order change", () => {
  const initial = reconcileLibraryCards([], [streamer("a", 100), streamer("b", 50)]);
  const updated = reconcileLibraryCards(initial, [streamer("b", 1000), streamer("a", 1)]);
  assert.deepEqual(
    updated.map(({ key }) => key),
    ["a", "b"],
  );
  assert.equal(updated[0].streamer.viewers, 1);
  assert.equal(updated[1].streamer.viewers, 1000);
});

test("Following cards retain their key across linked identity discovery, never by display name", () => {
  const initial = reconcileLibraryCards([], [streamer("a", 100)]);
  const linked = reconcileLibraryCards(initial, [streamer("a+c", 150, ["a", "c"])]);
  assert.equal(linked[0].key, initial[0].key);
  const unrelated = reconcileLibraryCards(linked, [{ ...streamer("b", 150), name: "a" }]);
  assert.notEqual(unrelated[0].key, linked[0].key);
});

test("Following cards reflect real live/offline transitions and remove missing identities", () => {
  const initial = reconcileLibraryCards([], [streamer("a", 100), streamer("b", 50), streamer("c", 0, ["c"], false)]);
  const changed = reconcileLibraryCards(initial, [
    streamer("c", 1000),
    streamer("a", 0, ["a"], false),
    streamer("d", 2000),
  ]);
  assert.deepEqual(
    changed.filter(({ streamer }) => streamer.isLive).map(({ key }) => key),
    ["c", "d"],
  );
  assert.deepEqual(
    changed.filter(({ streamer }) => !streamer.isLive).map(({ key }) => key),
    ["a"],
  );
  assert.equal(
    changed.some(({ key }) => key === "b"),
    false,
  );
});

test("Merging known linked groups retains one card without reusing a React key", () => {
  const initial = reconcileLibraryCards([], [streamer("a", 100), streamer("b", 50)]);
  const merged = reconcileLibraryCards(initial, [streamer("a+b", 200, ["a", "b"])]);
  assert.equal(merged[0].key, "a");
  const split = reconcileLibraryCards(merged, [streamer("a", 100), streamer("b", 50)]);
  assert.equal(new Set(split.map(({ key }) => key)).size, 2);
});
