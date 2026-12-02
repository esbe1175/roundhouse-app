import test from "node:test";
import assert from "node:assert/strict";
import { soundIcon } from "../standalone/shared/icon-states.mjs";

test("audio controls show the three volume thirds, including their exact boundaries", () => {
  for (const volume of [1, 20, 33, 100 / 3 - 0.001])
    assert.equal(soundIcon({ volume }), "sound-min", `volume ${volume}`);
  for (const volume of [100 / 3, 34, 50, 66, 200 / 3 - 0.001])
    assert.equal(soundIcon({ volume }), "sound-low", `volume ${volume}`);
  for (const volume of [200 / 3, 67, 80, 100]) assert.equal(soundIcon({ volume }), "sound-high", `volume ${volume}`);
});

test("muting overrides every volume third and zero always looks muted", () => {
  for (const volume of [undefined, 0, 33, 50, 80, 100]) {
    assert.equal(soundIcon({ mute: true, volume }), "sound-off");
    if (volume !== 0) assert.notEqual(soundIcon({ mute: false, volume }), "sound-off");
  }
  assert.equal(soundIcon({ volume: 0, mute: false }), "sound-off");
});

test("incomplete player states use the default volume and bounded levels", () => {
  assert.equal(soundIcon(), "sound-high");
  assert.equal(soundIcon({}), "sound-high");
  for (const volume of [null, "20", NaN, Infinity, -Infinity]) assert.equal(soundIcon({ volume }), "sound-high");
  assert.equal(soundIcon({ volume: -1 }), "sound-off");
  assert.equal(soundIcon({ volume: 101 }), "sound-high");
});
