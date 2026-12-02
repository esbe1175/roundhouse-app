import test from "node:test";
import assert from "node:assert/strict";
import { PlayerAudio } from "../standalone/main/player/player-audio.mjs";
import { PlayerSessions } from "../standalone/main/player/player-sessions.mjs";

function fixture(volume = 80) {
  const commands = [],
    saved = [],
    emitted = [];
  const state = { volume, mute: false, status: "playing" };
  let audio;
  const player = {
    state,
    slug: "fixture",
    ipc: {
      socket: { destroyed: false },
      async command(command) {
        commands.push(command);
        audio.observe(command[1], command[2]);
      },
    },
    emit(patch) {
      emitted.push(patch);
      Object.assign(state, patch);
    },
  };
  audio = player.audio = new PlayerAudio({
    state,
    emit: (patch) => player.emit(patch),
    getIPC: () => player.ipc,
    persist: (value) => saved.push(value),
  });
  return { player, audio, state, commands, saved, emitted };
}

test("slider zero silences MPV and raising it clears mute with the chosen volume", async () => {
  const { audio, state, commands, emitted, saved } = fixture();
  await audio.setVolume(0);
  assert.deepEqual(commands, [
    ["set_property", "mute", true],
    ["set_property", "volume", 0],
  ]);
  assert.equal(state.volume, 0);
  assert.equal(state.mute, true);
  assert.deepEqual(emitted, [{ volume: 0, mute: true }]);
  commands.length = 0;
  await audio.setVolume(1);
  assert.deepEqual(commands, [
    ["set_property", "volume", 1],
    ["set_property", "mute", false],
  ]);
  assert.equal(state.volume, 1);
  assert.equal(state.mute, false);
  assert.deepEqual(saved, [0, 1]);
});

test("mute button zeros the slider and unmute restores that player's last positive level", async () => {
  const first = fixture(36),
    second = fixture(92);
  await first.audio.toggle();
  await second.audio.toggle();
  assert.equal(first.state.volume, 0);
  assert.equal(second.state.volume, 0);
  await first.audio.toggle();
  await second.audio.toggle();
  assert.equal(first.state.volume, 36);
  assert.equal(second.state.volume, 92);
  assert.equal(first.state.mute, false);
  assert.equal(second.state.mute, false);
  await first.audio.setVolume(18);
  await first.audio.toggle();
  await first.audio.toggle();
  assert.equal(first.state.volume, 18);
});

test("a saved zero starts muted and unmute has a sensible positive fallback", async () => {
  const { audio, state, commands } = fixture(0);
  assert.equal(state.volume, 0);
  assert.equal(state.mute, true);
  await audio.toggle();
  assert.equal(state.volume, 80);
  assert.equal(state.mute, false);
  assert.deepEqual(commands, [
    ["set_property", "volume", 80],
    ["set_property", "mute", false],
  ]);
});

test("fresh main streams restore saved volume after ownership mute and preserve intentional saved zero", async () => {
  const { audio, state, saved } = fixture(42);
  await audio.setMuted(true);
  assert.deepEqual(saved, []);
  assert.equal(state.volume, 0);
  audio.initializeVolume(42);
  assert.equal(state.volume, 42);
  assert.equal(state.mute, false);
  await audio.setVolume(0);
  assert.deepEqual(saved, [0]);
  audio.initializeVolume(saved.at(-1));
  assert.equal(state.volume, 0);
  assert.equal(state.mute, true);
});

test("fast consecutive volume and mute operations preserve invocation order", async () => {
  const { audio, state, saved } = fixture();
  await Promise.all([audio.setVolume(0), audio.setVolume(22), audio.toggle(), audio.toggle()]);
  assert.deepEqual(saved, [0, 22, 0, 22]);
  assert.equal(state.volume, 22);
  assert.equal(state.mute, false);
});

test("invalid levels never write MPV or preferences", async () => {
  const { audio, commands, saved } = fixture();
  for (const value of [-1, 101, NaN, Infinity, "20", null, undefined])
    await assert.rejects(audio.setVolume(value), /Invalid volume/);
  assert.deepEqual(commands, []);
  assert.deepEqual(saved, []);
});

test("exclusive listening zeros every other session and restores independent target levels", async () => {
  const main = fixture(42),
    companion = fixture(67),
    other = fixture(15);
  const sessions = new PlayerSessions();
  sessions.players.set("companion", companion.player);
  sessions.players.set("other", other.player);
  await sessions.listen("companion", main.player);
  for (const inactive of [main, other]) {
    assert.equal(inactive.state.volume, 0);
    assert.equal(inactive.state.mute, true);
    assert.deepEqual(inactive.commands, [
      ["set_property", "mute", true],
      ["set_property", "volume", 0],
    ]);
  }
  assert.equal(companion.state.volume, 67);
  assert.equal(companion.state.mute, false);
  await sessions.listen("primary", main.player);
  assert.equal(main.state.volume, 42);
  assert.equal(main.state.mute, false);
  assert.equal(companion.state.volume, 0);
  assert.equal(companion.state.mute, true);
  assert.deepEqual(main.saved, [42]);
  assert.deepEqual(companion.saved, []);
});

test("explicit primary unmute through multiview saves the same restored volume as its player button", async () => {
  const main = fixture(90),
    companion = fixture(80);
  const sessions = new PlayerSessions();
  sessions.players.set("companion", companion.player);
  await main.audio.toggle();
  assert.deepEqual(main.saved, [0]);
  await sessions.listen("primary", main.player);
  assert.equal(main.state.volume, 90);
  assert.equal(main.state.mute, false);
  assert.deepEqual(main.saved, [0, 90]);
  await sessions.listen("companion", main.player);
  assert.equal(main.state.volume, 0);
  assert.equal(main.state.mute, true);
  assert.deepEqual(main.saved, [0, 90]);
  main.audio.initializeVolume(main.saved.at(-1));
  assert.equal(main.state.volume, 90);
  assert.equal(main.state.mute, false);
});

test("session startup is actually zero volume and ownership unmute works before MPV connects", async () => {
  const { player, audio, state } = fixture(35);
  player.ipc = null;
  audio.initializeMuted(true);
  assert.equal(state.volume, 0);
  assert.equal(state.mute, true);
  await audio.setMuted(false);
  assert.equal(state.volume, 35);
  assert.equal(state.mute, false);
  await assert.rejects(audio.setVolume(10), /No active stream/);
  assert.equal(state.volume, 35);
});

test("a removed IPC never receives the second audio command", async () => {
  const { player, audio, commands } = fixture(20);
  const old = player.ipc;
  old.command = async (command) => {
    commands.push(command);
    player.ipc = null;
  };
  await audio.setVolume(40);
  assert.deepEqual(commands, [["set_property", "volume", 40]]);
});

test("failed writes do not poison the next audio control or save failed levels", async () => {
  const { player, audio, saved, state } = fixture(50);
  let failed = false;
  player.ipc.command = async () => {
    if (!failed) {
      failed = true;
      throw new Error("Player disconnected.");
    }
  };
  await assert.rejects(audio.setVolume(0), /Player disconnected/);
  assert.deepEqual(saved, []);
  await audio.setVolume(25);
  assert.equal(state.volume, 25);
  assert.equal(state.mute, false);
  assert.deepEqual(saved, [25]);
});

test("partial MPV failures expose the observed silent state without saving an unsuccessful operation", async () => {
  const { player, audio, saved, state } = fixture(50);
  player.ipc.command = async ([, name, value]) => {
    if (name === "volume") throw new Error("MPV volume failed.");
    audio.observe(name, value);
  };
  await assert.rejects(audio.setVolume(0), /MPV volume failed/);
  assert.equal(state.volume, 0);
  assert.equal(state.mute, true);
  assert.deepEqual(saved, []);
});
