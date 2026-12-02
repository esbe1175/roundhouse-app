import test from "node:test";
import assert from "node:assert/strict";
import { Fmp4Timeline } from "../standalone/main/player/fmp4-timeline.mjs";
import { box, full, u32, u64, initialization, fragment, clocks, chunks, collect } from "./helpers/fmp4-fixture.mjs";

test("ordinary fMP4 timestamps, nonzero epochs, SIDX and encoded payload remain byte-for-byte unchanged", async () => {
  const timeline = new Fmp4Timeline();
  timeline.initialize(initialization());
  for (const time of [21600000n, 21602000n]) {
    const original = fragment([1, 2, 3], { tracks: [{ id: 1, time }], sidx: true });
    assert.deepEqual(await collect(timeline.rewrite(chunks(original, 1))), original);
  }
});

test("one common clock shift closes skipped gaps while preserving differing track scales, A/V offsets and SIDX", async () => {
  const timeline = new Fmp4Timeline();
  timeline.initialize(
    initialization(9, [
      { id: 1, scale: 1000, kind: "vide", duration: 2000 },
      { id: 2, scale: 48000, kind: "soun", duration: 96000 },
    ]),
  );
  const first = fragment([1, 2], {
    tracks: [
      { id: 1, time: 21600000n, scale: 1000 },
      { id: 2, time: 1036800480n, scale: 48000 },
    ],
    sidx: true,
  });
  assert.deepEqual(await collect(timeline.rewrite(chunks(first, 13))), first);
  timeline.discontinuity();
  const after = fragment([3, 4], {
    tracks: [
      { id: 1, time: 21662000n, scale: 1000 },
      { id: 2, time: 1039776480n, scale: 48000 },
    ],
    sidx: true,
  });
  const patched = await collect(timeline.rewrite(chunks(after, 7)));
  assert.deepEqual(clocks(patched).tfdt, [21602000n, 1036896480n]);
  assert.deepEqual(clocks(patched).sidx, [21602000n, 1036896480n]);
  assert.deepEqual(patched.subarray(-10), after.subarray(-10), "MDAT samples are never rewritten");
  const next = fragment(5, {
    tracks: [
      { id: 1, time: 21664000n, scale: 1000 },
      { id: 2, time: 1039872480n, scale: 48000 },
    ],
    sidx: true,
  });
  assert.deepEqual(clocks(await collect(timeline.rewrite(chunks(next)))).tfdt, [21604000n, 1036992480n]);
});

test("backwards timestamp resets, map scale changes and per-sample/default durations maintain the last live clock", async () => {
  const timeline = new Fmp4Timeline();
  timeline.initialize(initialization());
  await collect(timeline.rewrite(chunks(fragment(1, { tracks: [{ id: 1, time: 10000n, durations: [250, 750] }] }))));
  timeline.discontinuity();
  assert.deepEqual(
    clocks(
      await collect(
        timeline.rewrite(chunks(fragment(2, { tracks: [{ id: 1, time: 0n, defaultDuration: 500, count: 2 }] }))),
      ),
    ).tfdt,
    [11000n],
  );
  timeline.initialize(initialization(8, [{ id: 1, scale: 2000, kind: "vide", duration: 4000 }]));
  assert.deepEqual(
    clocks(await collect(timeline.rewrite(chunks(fragment(3, { tracks: [{ id: 1, time: 0n }] }))))).tfdt,
    [24000n],
  );
});

test("SIDX, PRFT and padding between MOOF and MDAT retain original order and sample offsets", async () => {
  const timeline = new Fmp4Timeline();
  timeline.initialize(initialization());
  await collect(timeline.rewrite(chunks(fragment(1))));
  timeline.discontinuity();
  const prft = full("prft", 1, 0, u32(1), u64(123), u64(62000));
  const middle = Buffer.concat([box("free", Buffer.from([8, 9])), prft, box("emsg", Buffer.from([10, 11]))]);
  const original = fragment([4, 5, 6], { tracks: [{ id: 1, time: 62000n }], sidx: true, middle });
  const trun = original.indexOf(Buffer.from("trun")),
    moof = original.indexOf(Buffer.from("moof")) - 4,
    payloadOffset = original.indexOf(Buffer.from("mdat")) + 4 - moof;
  original.writeInt32BE(payloadOffset, trun + 12);
  const patched = await collect(timeline.rewrite(chunks(original, 5)));
  assert.deepEqual(clocks(patched).types, clocks(original).types);
  assert.deepEqual(clocks(patched).prft, [2000n]);
  assert.deepEqual(clocks(patched).tfdt, [2000n]);
  assert.equal(patched.length, original.length);
  assert.deepEqual(patched.subarray(trun + 12, trun + 16), original.subarray(trun + 12, trun + 16));
  assert.equal(patched.readInt32BE(trun + 12), patched.indexOf(Buffer.from("mdat")) + 4 - moof);
  assert.deepEqual(patched.subarray(-11), original.subarray(-11));
});

test("streamed MDAT starts before the whole payload arrives and retains its bytes through chunk boundaries", async () => {
  const timeline = new Fmp4Timeline();
  timeline.initialize(initialization());
  const original = fragment([1, 2, 3, 4]);
  const mdat = original.indexOf(Buffer.from("mdat")) - 4;
  let released = false,
    finish;
  const input = async function* () {
    yield original.subarray(0, mdat + 9);
    await new Promise((resolve) => {
      finish = resolve;
    });
    yield original.subarray(mdat + 9);
    released = true;
  };
  const iterator = timeline.rewrite(input());
  const result = [];
  for (let index = 0; index < 3; index++) result.push((await iterator.next()).value);
  assert.equal(released, false);
  const pending = iterator.next();
  await new Promise(setImmediate);
  finish();
  result.push((await pending).value);
  assert.equal((await iterator.next()).done, true);
  assert.deepEqual(Buffer.concat(result), original);
});

test("malformed, oversized, unknown track or absolute-position headers fail with bounded safe format errors", async () => {
  assert.throws(
    () => new Fmp4Timeline().initialize(Buffer.from([1, 2])),
    (error) => error.code === "FORMAT" && error.stage === "initialization",
  );
  for (const original of [
    fragment(1, { tracks: [{ id: 1, time: 0n, absolute: 100n }] }),
    fragment(1, { tracks: [{ id: 2, time: 0n }] }),
    fragment(1).subarray(0, -1),
    Buffer.concat([u32(4 * 1024 * 1024 + 1), Buffer.from("free")]),
    box("mdat", Buffer.from([1])),
  ]) {
    const timeline = new Fmp4Timeline();
    timeline.initialize(initialization());
    await assert.rejects(
      collect(timeline.rewrite(chunks(original, 3))),
      (error) => error.code === "FORMAT" && error.stage === "segment-body" && !error.message.includes("http"),
    );
  }
  const noDuration = new Fmp4Timeline();
  noDuration.initialize(initialization(9, [{ id: 1, scale: 1000, duration: 0 }]));
  await assert.rejects(collect(noDuration.rewrite(chunks(fragment(1)))), (error) => error.code === "FORMAT");
});

test("unsigned clock widths reject overflow and a common shift that would make another track negative", async () => {
  const timeline = new Fmp4Timeline();
  timeline.initialize(initialization());
  await collect(
    timeline.rewrite(
      chunks(fragment(1, { version: 0, tracks: [{ id: 1, time: 0xffffffffn - 500n, defaultDuration: 500 }] })),
    ),
  );
  timeline.discontinuity();
  await collect(
    timeline.rewrite(chunks(fragment(2, { version: 0, tracks: [{ id: 1, time: 0n, defaultDuration: 500 }] }))),
  );
  await assert.rejects(
    collect(
      timeline.rewrite(chunks(fragment(3, { version: 0, tracks: [{ id: 1, time: 500n, defaultDuration: 500 }] }))),
    ),
    (error) => error.code === "FORMAT",
  );
  const inconsistent = new Fmp4Timeline();
  inconsistent.initialize(
    initialization(9, [
      { id: 1, scale: 1000, kind: "vide", duration: 2000 },
      { id: 2, scale: 48000, kind: "soun", duration: 96000 },
    ]),
  );
  await collect(
    inconsistent.rewrite(
      chunks(
        fragment(1, {
          tracks: [
            { id: 1, time: 0n },
            { id: 2, time: 0n },
          ],
        }),
      ),
    ),
  );
  inconsistent.discontinuity();
  await assert.rejects(
    collect(
      inconsistent.rewrite(
        chunks(
          fragment(2, {
            tracks: [
              { id: 1, time: 62000n },
              { id: 2, time: 0n },
            ],
          }),
        ),
      ),
    ),
    (error) => error.code === "FORMAT" && error.stage === "segment-body",
  );
});
