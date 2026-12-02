import test from "node:test";
import assert from "node:assert/strict";
import { watchTitle } from "../standalone/shared/watch-title.mjs";

test("idle playback uses the app name, even with a retained roster", () => {
  assert.equal(watchTitle(), "Roundhouse");
  assert.equal(watchTitle({ watching: true }), "Roundhouse");
  assert.equal(
    watchTitle({ watching: false, streams: [{ id: "primary", name: "Omie" }], groupName: "Brick Boys" }),
    "Roundhouse",
  );
});

test("single streams keep their existing title while live or waiting", () => {
  for (const waiting of [false, true])
    assert.equal(
      watchTitle({ watching: true, streams: [{ id: "primary", name: "Omie", waiting }], liveCount: 0 }),
      "Omie — Roundhouse",
    );
});

test("named multiview titles count every selected stream and put main first", () => {
  const streams = [
    { id: "a", name: "Buddha" },
    { id: "b", name: "Omie" },
    { id: "c", name: "Tony", waiting: true },
    { id: "d", name: "Lang", waiting: true },
  ];
  const before = structuredClone(streams);
  assert.equal(
    watchTitle({ watching: true, streams, mainId: "b", groupName: "Brick Boys", liveCount: 2 }),
    "Brick Boys: 2/4, Omie, Buddha, Tony, Lang — Roundhouse",
  );
  assert.deepEqual(streams, before);
  assert.equal(
    watchTitle({ watching: true, streams, mainId: "d", groupName: "Brick Boys", liveCount: 0 }),
    "Brick Boys: 0/4, Lang, Buddha, Omie, Tony — Roundhouse",
  );
});

test("manual multiview uses a default name and preserves selection order without main", () => {
  const streams = [
    { id: "a", name: "Omie" },
    { id: "b", name: "Buddha", waiting: true },
  ];
  assert.equal(watchTitle({ watching: true, streams, mainId: "missing" }), "Multiview: 1/2, Omie, Buddha — Roundhouse");
  assert.equal(
    watchTitle({ watching: true, streams, mainId: "a", groupName: " ", liveCount: 2 }),
    "Multiview: 2/2, Omie, Buddha — Roundhouse",
  );
});

test("named groups retain live counts after only one selection remains", () => {
  const streams = [{ id: "a", name: "Omie" }];
  assert.equal(
    watchTitle({ watching: true, streams, groupName: " Brick Boys ", liveCount: 1 }),
    "Brick Boys: 1/1, Omie — Roundhouse",
  );
  assert.equal(
    watchTitle({ watching: true, streams, groupName: "Brick Boys", liveCount: 0 }),
    "Brick Boys: 0/1, Omie — Roundhouse",
  );
});

test("incomplete labels have readable fallbacks and counts stay inside the roster size", () => {
  const streams = [
    { id: "a", name: " ", streamer: { name: " Omie " } },
    { id: "b", slug: "buddha" },
    { id: "c", login: "tony" },
    { id: "d" },
  ];
  assert.equal(
    watchTitle({ watching: true, streams, liveCount: 8 }),
    "Multiview: 4/4, Omie, buddha, tony, Unnamed stream — Roundhouse",
  );
  assert.equal(
    watchTitle({ watching: true, streams, liveCount: -1 }),
    "Multiview: 0/4, Omie, buddha, tony, Unnamed stream — Roundhouse",
  );
});
