import test from "node:test";
import assert from "node:assert/strict";
import { ambientSampleInterval, glowOpacity, glowRasterSize } from "../standalone/shared/ambient-glow.mjs";

test("glow renders at physical resolution through 4K and caps larger surfaces", () => {
  assert.deepEqual(glowRasterSize(1920, 1080, 2, 16384), { width: 3840, height: 2160 });
  assert.deepEqual(glowRasterSize(3840, 2160, 2, 16384), { width: 3840, height: 2160 });
  assert.deepEqual(glowRasterSize(4000, 2000, 1, 2048), { width: 2048, height: 1024 });
});

test("palette capture adapts to measured full-frame readback cost", () => {
  assert.equal(ambientSampleInterval(10), 2000);
  assert.equal(ambientSampleInterval(22), 2000);
  assert.equal(ambientSampleInterval(35), 2000);
  assert.equal(ambientSampleInterval(45), 3000);
  assert.equal(ambientSampleInterval(80), 5000);
  assert.equal(ambientSampleInterval(undefined), 3000);
  assert.equal(ambientSampleInterval(10, 1), 1250);
  assert.equal(ambientSampleInterval(50, 1), 1750);
  assert.equal(ambientSampleInterval(10, 2), 750);
  assert.equal(ambientSampleInterval(50, 2), 1250);
  assert.equal(ambientSampleInterval(300, 2), 5000);
});

test("glow has a smooth tail, rounded corners and an unfaded option", () => {
  const frame = { left: 0.2, right: 0.8, top: 0.2, bottom: 0.8 };
  const alpha = (x, y) => glowOpacity(x, y, frame, 1, 60);
  assert.equal(alpha(0.2, 0.5), 1);
  assert.ok(alpha(0.199, 0.5) > 0.999, "no abrupt slope at the picture edge");
  assert.ok(alpha(0.1, 0.5) > alpha(0, 0.5));
  assert.ok(alpha(0, 0.5) > 0, "no finite box cutoff");
  assert.ok(alpha(0.1, 0.1) < alpha(0.1, 0.5), "corners fade radially");
  assert.equal(glowOpacity(0, 0, frame, 1, 0), 1);
});

test("identical aspect ratios produce identical glow falloff at 1080p and 4K", () => {
  const frame = { left: 0.1, right: 0.9, top: 0.05, bottom: 0.95 };
  for (const falloff of [1, 35, 70, 100]) {
    for (const [x, y] of [
      [0, 0],
      [0.05, 0.5],
      [0.5, 0.02],
      [0.97, 0.8],
    ]) {
      assert.equal(glowOpacity(x, y, frame, 1920 / 1080, falloff), glowOpacity(x, y, frame, 3840 / 2160, falloff));
    }
  }
});
