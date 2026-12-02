import test from "node:test";
import assert from "node:assert/strict";
import { PlayerSessions } from "../standalone/main/player/player-sessions.mjs";
import { MULTIVIEW_LIMIT } from "../standalone/shared/multiview-layout.mjs";
import { PlayerAudio } from "../standalone/main/player/player-audio.mjs";

function fixture() {
  const created = [],
    stopped = [];
  const sessions = new PlayerSessions((id) => {
    created.push(id);
    const player = {
      state: { mute: false, volume: 80 },
      async open(channel) {
        this.slug = channel;
        return id;
      },
      async stop() {
        stopped.push(id);
      },
      emit(patch) {
        Object.assign(this.state, patch);
      },
    };
    player.audio = new PlayerAudio({
      state: player.state,
      emit: (patch) => player.emit(patch),
      getIPC: () => player.ipc,
    });
    return player;
  });
  return { sessions, created, stopped };
}

test("session capacity includes the existing primary and rejects the eighth before creating a player", async () => {
  const { sessions, created, stopped } = fixture();
  for (let index = 0; index < MULTIVIEW_LIMIT - 1; index++) {
    const id = `companion-${index}`;
    assert.equal(
      await sessions.open(id, { platform: index % 2 ? "twitch" : "kick", login: `stream_${index}` }, true, true),
      id,
    );
    assert.equal(sessions.get(id).state.mute, true);
  }
  assert.equal(sessions.players.size, 6);
  assert.throws(() => sessions.open("eighth", { platform: "kick", login: "eighth" }, true, true), /Up to 7 streams/);
  assert.equal(created.length, 6);
  await sessions.close("companion-0");
  await sessions.open("replacement", { platform: "twitch", login: "replacement" }, true, true);
  assert.equal(sessions.players.size, 6);
  await sessions.stop();
  assert.equal(sessions.players.size, 0);
  assert.equal(stopped.length, 7);
  assert.equal(new Set(stopped).size, 7);
});

test("an idle primary leaves capacity for seven sessions and replacements retain the same cap", async () => {
  const { sessions, created } = fixture();
  for (let index = 0; index < MULTIVIEW_LIMIT; index++)
    await sessions.open(`stream-${index}`, `channel_${index}`, true, false);
  assert.equal(sessions.players.size, 7);
  assert.throws(() => sessions.open("extra", "extra", true, false), /Up to 7 streams/);
  assert.equal(created.length, 7);
  assert.throws(() => sessions.open("stream-0", "same", true, false), /already exists/);
  await sessions.stop();
});

function sourceFixture() {
  const opened = [],
    resolved = [];
  const make = (id) => ({
    slug: { platform: "twitch", login: `${id}_tv` },
    generation: 1,
    state: { status: "playing", mute: id !== "primary", volume: 37, pause: false },
    account: {
      async resolveStream(platform, login, options) {
        resolved.push({ platform, login, options });
        return { livestream: { is_live: true }, playback_url: "https://media.example/live.m3u8" };
      },
    },
    async open(channel, options) {
      opened.push({ id, channel, options });
      this.generation++;
      this.slug = channel;
    },
    async stop() {
      this.generation++;
      this.slug = null;
    },
  });
  const sessions = new PlayerSessions(make);
  const primary = make("primary"),
    companion = make("companion");
  sessions.players.set("companion", companion);
  sessions.mainId = "companion";
  return { sessions, primary, companion, opened, resolved };
}

test("automatic source changes preserve the physical session, Main role and audio intent", async () => {
  const { sessions, primary, companion, opened, resolved } = sourceFixture();
  const target = { platform: "kick", login: "companion_kick" };
  assert.deepEqual(await sessions.changeSource("companion", target, primary, { automatic: true }), { switched: true });
  assert.equal(sessions.get("companion"), companion);
  assert.equal(sessions.mainId, "companion");
  assert.deepEqual(companion.state, { status: "playing", mute: true, volume: 37, pause: false });
  assert.equal(primary.slug.platform, "twitch");
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].options.interactive, false);
  assert.equal(opened[0].options.interactive, false);
  assert.equal(opened[0].options.resolvedStream.livestream.is_live, true);
  await sessions.changeSource("primary", { platform: "kick", login: "main_kick" }, primary, { automatic: true });
  assert.equal(sessions.mainId, "companion");
  assert.equal(primary.state.mute, false);
});

test("automatic source preflight keeps the current stream for offline or failed target lookups", async () => {
  const { sessions, primary, companion, opened } = sourceFixture();
  const target = { platform: "kick", login: "companion_kick" };
  for (const response of [{ livestream: null }, { livestream: { is_live: false } }, {}]) {
    companion.account.resolveStream = async () => response;
    assert.deepEqual(await sessions.changeSource("companion", target, primary, { automatic: true }), {
      switched: false,
    });
    assert.equal(companion.slug.platform, "twitch");
  }
  companion.account.resolveStream = async () => {
    throw new Error("Rate limited");
  };
  await assert.rejects(sessions.changeSource("companion", target, primary, { automatic: true }), /Rate limited/);
  assert.equal(opened.length, 0);
});

test("a delayed automatic lookup cannot replace a removed, paused or manually selected session", async () => {
  for (const cancel of ["removed", "paused", "manual", "same-source", "disabled"]) {
    const { sessions, primary, companion, opened } = sourceFixture();
    let release;
    companion.account.resolveStream = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    let allowed = true;
    const pending = sessions.changeSource("companion", { platform: "kick", login: "late" }, primary, {
      automatic: true,
      isAllowed: () => allowed,
    });
    if (cancel === "removed") await sessions.close("companion");
    if (cancel === "paused") companion.state.pause = true;
    if (cancel === "disabled") allowed = false;
    if (cancel === "manual") await sessions.changeSource("companion", { platform: "twitch", login: "manual" }, primary);
    if (cancel === "same-source")
      await sessions.changeSource("companion", { platform: "twitch", login: "companion_tv" }, primary);
    release({ livestream: { is_live: true } });
    assert.deepEqual(await pending, { switched: false });
    assert.equal(opened.length, cancel === "manual" ? 1 : 0);
    if (cancel === "manual") assert.equal(companion.slug.login, "manual");
  }
});

test("an automatic startup failure restores the old source without changing audio or Main", async () => {
  const { sessions, primary, companion, opened } = sourceFixture();
  const originalOpen = companion.open;
  companion.open = async function (channel, options) {
    await originalOpen.call(this, channel, options);
    this.state.status = channel.platform === "kick" ? "error" : "playing";
  };
  const audio = { mute: companion.state.mute, volume: companion.state.volume };
  assert.deepEqual(
    await sessions.changeSource("companion", { platform: "kick", login: "broken" }, primary, { automatic: true }),
    { switched: false },
  );
  assert.equal(companion.slug.login, "companion_tv");
  assert.equal(opened.length, 2);
  assert.equal(opened[1].options.interactive, false);
  assert.equal(sessions.mainId, "companion");
  assert.deepEqual({ mute: companion.state.mute, volume: companion.state.volume }, audio);
});

function revivalFixture() {
  const value = sourceFixture();
  for (const player of [value.primary, value.companion]) {
    Object.assign(player.state, { status: "offline", quality: "720", pause: true });
    player.emit = (patch) => Object.assign(player.state, patch);
    player.audio = new PlayerAudio({ state: player.state, emit: player.emit, getIPC: () => player.ipc });
    const originalOpen = player.open;
    player.open = async function (channel, options) {
      await originalOpen.call(this, channel, options);
      Object.assign(this.state, { status: "playing", quality: options.quality, pause: options.pause });
    };
  }
  return value;
}

test("offline sessions rejoin muted with their quality and pause preserved without taking Main or other audio", async () => {
  for (const id of ["primary", "companion"]) {
    const { sessions, primary, companion, opened, resolved } = revivalFixture();
    const target = id === "primary" ? primary : companion;
    const other = id === "primary" ? companion : primary;
    const otherState = { ...other.state };
    const channel = { ...target.slug };
    assert.deepEqual(await sessions.revive(id, channel, primary), { revived: true });
    assert.equal(sessions.mainId, "companion");
    assert.deepEqual(other.state, otherState);
    assert.equal(target.state.mute, true);
    assert.equal(target.state.volume, 0);
    assert.equal(target.state.pause, true);
    assert.equal(target.state.quality, "720");
    assert.equal(opened.length, 1);
    assert.deepEqual(opened[0].channel, channel);
    assert.equal(opened[0].options.quality, "720");
    assert.equal(opened[0].options.pause, true);
    assert.equal(opened[0].options.interactive, false);
    assert.equal(opened[0].options.resolvedStream.livestream.is_live, true);
    assert.equal(resolved[0].options.interactive, false);
    await target.audio.setMuted(false);
    assert.equal(target.state.volume, 37, "Muting a returning stream retains its last audible volume");
  }
});

test("revival ignores closed sessions and every status except confirmed offline", async () => {
  const { sessions, primary, companion, opened, resolved } = revivalFixture();
  for (const status of ["idle", "playing", "loading", "reconnecting", "error"]) {
    companion.state.status = status;
    assert.deepEqual(await sessions.revive("companion", companion.slug, primary), { revived: false });
  }
  assert.deepEqual(await sessions.revive("missing", { platform: "kick", login: "missing" }, primary), {
    revived: false,
  });
  primary.slug = null;
  assert.deepEqual(await sessions.revive("primary", { platform: "kick", login: "closed" }, primary), {
    revived: false,
  });
  assert.equal(opened.length, 0);
  assert.equal(resolved.length, 0);
});

test("revival preflight requires live media over HTTPS and leaves audio untouched on failure", async () => {
  const { sessions, primary, companion, opened } = revivalFixture();
  const channel = { ...companion.slug };
  const prior = { ...companion.state };
  for (const response of [null, {}, { livestream: null }, { livestream: { is_live: false } }]) {
    companion.account.resolveStream = async () => response;
    assert.deepEqual(await sessions.revive("companion", channel, primary), { revived: false });
    assert.deepEqual(companion.state, prior);
  }
  for (const url of ["http://media.example/live.m3u8", "https://secret@media.example/live.m3u8", "file:///live.m3u8"]) {
    companion.account.resolveStream = async () => ({ livestream: { is_live: true }, playback_url: url });
    await assert.rejects(sessions.revive("companion", channel, primary), /HTTPS playback URL/);
    assert.deepEqual(companion.state, prior);
  }
  companion.account.resolveStream = async () => {
    throw new Error("Temporary lookup failure");
  };
  await assert.rejects(sessions.revive("companion", channel, primary), /Temporary lookup failure/);
  assert.equal(opened.length, 0);
});

test("concurrent library updates share one revival preflight and one native reopen", async () => {
  const { sessions, primary, companion, opened } = revivalFixture();
  let release;
  let lookups = 0;
  companion.account.resolveStream = () => {
    lookups++;
    return new Promise((resolve) => {
      release = resolve;
    });
  };
  const channel = { ...companion.slug };
  const first = sessions.revive("companion", channel, primary);
  const second = sessions.revive("companion", { ...channel }, primary);
  assert.equal(lookups, 1);
  release({ livestream: { is_live: true }, playback_url: "https://media.example/live.m3u8" });
  assert.deepEqual(await Promise.all([first, second]), [{ revived: true }, { revived: true }]);
  assert.equal(opened.length, 1);
  assert.deepEqual(await sessions.revive("companion", channel, primary), { revived: false });
  assert.equal(lookups, 1);
});

test("delayed revival never reopens after a removal, stop, manual source choice or superseding source token", async () => {
  for (const cancel of ["removed", "stop", "primary-stop", "manual", "same-source", "status", "token"]) {
    const { sessions, primary, companion, opened } = revivalFixture();
    const id = cancel === "primary-stop" ? "primary" : "companion";
    const target = id === "primary" ? primary : companion;
    let release;
    let isCurrent;
    target.account.resolveStream = (_platform, _login, options) => {
      isCurrent = options.isCurrent;
      return new Promise((resolve) => {
        release = resolve;
      });
    };
    const pending = sessions.revive(id, { ...target.slug }, primary);
    assert.equal(isCurrent(), true);
    if (cancel === "removed") await sessions.close(id);
    if (cancel === "stop") await sessions.stop();
    if (cancel === "primary-stop") await primary.stop();
    if (cancel === "manual") await sessions.changeSource(id, { platform: "kick", login: "manually_selected" }, primary);
    if (cancel === "same-source") await sessions.changeSource(id, { ...target.slug }, primary);
    if (cancel === "status") target.state.status = "playing";
    if (cancel === "token") target.sourceRequest = Symbol("newer-source");
    assert.equal(isCurrent(), false);
    release({ livestream: { is_live: true }, playback_url: "https://media.example/live.m3u8" });
    assert.deepEqual(await pending, { revived: false });
    assert.equal(opened.length, cancel === "manual" ? 1 : 0);
  }
});

test("cancelled revival suppresses obsolete lookup failures and guards the audio-to-open boundary", async () => {
  for (const afterMute of [false, true]) {
    const { sessions, primary, companion, opened } = revivalFixture();
    let release;
    if (afterMute)
      companion.audio.setMuted = () =>
        new Promise((resolve) => {
          release = resolve;
        });
    else
      companion.account.resolveStream = () =>
        new Promise((_resolve, reject) => {
          release = reject;
        });
    const pending = sessions.revive("companion", { ...companion.slug }, primary);
    await Promise.resolve();
    await sessions.close("companion");
    release(afterMute ? undefined : new Error("Playback changed."));
    assert.deepEqual(await pending, { revived: false });
    assert.equal(opened.length, 0);
  }
});

test("revival reports native startup failure without restoring an offline source or changing Main", async () => {
  const { sessions, primary, companion, opened } = revivalFixture();
  const originalOpen = companion.open;
  companion.open = async function (channel, options) {
    await originalOpen.call(this, channel, options);
    this.state.status = "error";
  };
  assert.deepEqual(await sessions.revive("companion", { ...companion.slug }, primary), { revived: false });
  assert.equal(opened.length, 1);
  assert.equal(sessions.mainId, "companion");
  assert.equal(primary.state.mute, false);
  assert.equal(companion.state.mute, true);
});
