import test from "node:test";
import assert from "node:assert/strict";
import { PlayerSessions } from "../standalone/main/player/player-sessions.mjs";
import { GLOW_DEFAULTS } from "../standalone/shared/glow-settings.mjs";
import { PlayerAudio } from "../standalone/main/player/player-audio.mjs";

function fixture() {
  const players = [];
  const create = (id) => {
    const player = {
      id,
      state: { mute: id !== "primary", volume: 80 },
      emit(patch) {
        Object.assign(this.state, patch);
      },
      focusGlow(preferences, isMain) {
        this.glow = { ...preferences, ambientGlow: isMain && preferences.ambientGlow };
      },
      open() {},
      async stop() {},
    };
    player.audio = new PlayerAudio({ state: player.state, emit: (patch) => player.emit(patch), getIPC: () => null });
    players.push(player);
    return player;
  };
  const primary = create("primary");
  const sessions = new PlayerSessions(create);
  sessions.open("companion", { platform: "twitch", login: "fixture" }, true);
  return { sessions, primary, companion: players[1] };
}

test("promoting a stream transfers glow without changing the audible stream", () => {
  const { sessions, primary, companion } = fixture();
  sessions.selectMain("primary", primary, GLOW_DEFAULTS);
  assert.equal(primary.glow.ambientGlow, true);
  assert.equal(companion.glow.ambientGlow, false);
  sessions.selectMain("companion", primary, GLOW_DEFAULTS);
  assert.equal(primary.glow.ambientGlow, false);
  assert.equal(companion.glow.ambientGlow, true);
  assert.equal(primary.state.mute, false);
  assert.equal(companion.state.mute, true);
});

test("persisted glow preferences follow the logical main across return and promotion", () => {
  const { sessions, primary, companion } = fixture();
  const configured = {
    ...GLOW_DEFAULTS,
    ambientIntensity: 70,
    ambientFalloff: 20,
    ambientResponse: 2,
    ambientDetail: 1,
  };
  sessions.selectMain("companion", primary, configured);
  sessions.updateGlow(primary, { ...configured, ambientGlow: false });
  assert.equal(companion.glow.ambientGlow, false);
  sessions.updateGlow(primary, configured);
  assert.equal(companion.glow.ambientGlow, true);
  sessions.selectMain("primary", primary, configured);
  assert.deepEqual(primary.glow, configured);
  assert.equal(companion.glow.ambientGlow, false);
  assert.equal(companion.glow.ambientIntensity, 70);
});

test("a stale main session cannot disable the current glow", () => {
  const { sessions, primary, companion } = fixture();
  sessions.selectMain("companion", primary, GLOW_DEFAULTS);
  assert.throws(() => sessions.selectMain("removed", primary, GLOW_DEFAULTS), /no longer open/);
  assert.equal(sessions.mainId, "companion");
  assert.equal(companion.glow.ambientGlow, true);
  assert.equal(primary.glow.ambientGlow, false);
});
