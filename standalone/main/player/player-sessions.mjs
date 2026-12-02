import { MULTIVIEW_LIMIT } from "../../shared/multiview-layout.mjs";

export class PlayerSessions {
  constructor(createPlayer) {
    this.createPlayer = createPlayer;
    this.players = new Map();
    this.stopping = new Set();
    this.mainId = "primary";
  }
  get(id) {
    const player = this.players.get(id);
    if (!player) throw new Error("This stream is no longer open.");
    return player;
  }
  async changeSource(id, channel, primary, { automatic = false, isAllowed = () => true } = {}) {
    const player = id === "primary" ? primary : this.get(id);
    if (!player?.slug) throw new Error("This stream is no longer open.");
    if (!isAllowed()) return { switched: false };
    const generation = player.generation;
    const token = Symbol("source");
    player.sourceRequest = token;
    if (!automatic && player.slug.platform === channel.platform && player.slug.login === channel.login)
      return { switched: true };
    const current = () =>
      player.sourceRequest === token &&
      isAllowed() &&
      player.generation === generation &&
      !!player.slug &&
      (id === "primary" || this.players.get(id) === player);
    // Confirm an automatic upgrade before interrupting the playing source.
    // Authentication prompts are reserved for deliberate source selections.
    const resolvedStream = automatic
      ? await player.account.resolveStream(channel.platform, channel.login, { interactive: false, isCurrent: current })
      : undefined;
    if (
      !current() ||
      (automatic &&
        (player.state.pause ||
          player.state.status !== "playing" ||
          !resolvedStream?.livestream ||
          resolvedStream.livestream.is_live === false))
    )
      return { switched: false };
    if (automatic) {
      const media = new URL(resolvedStream.playback_url);
      if (media.protocol !== "https:" || media.username || media.password)
        throw new Error("The platform did not return an HTTPS playback URL.");
    }
    const previous = player.slug;
    const pause = player.state.pause;
    await player.open(channel, { pause: player.state.pause, interactive: !automatic, resolvedStream });
    if (
      automatic &&
      player.sourceRequest === token &&
      player.generation === generation + 1 &&
      ["offline", "error"].includes(player.state.status)
    ) {
      await player.open(previous, { pause, interactive: false });
      return { switched: false };
    }
    return { switched: true };
  }
  async revive(id, channel, primary) {
    const player = id === "primary" ? primary : this.players.get(id);
    if (!player?.slug || player.state.status !== "offline") return { revived: false };
    const generation = player.generation;
    const key = `${channel.platform}:${channel.login}`;
    const pending = player.reviveRequest;
    if (pending?.generation === generation && pending.key === key && player.sourceRequest === pending.token)
      return pending.promise;
    const token = Symbol("revive");
    player.sourceRequest = token;
    const previous = player.slug;
    const present = () => id === "primary" || this.players.get(id) === player;
    const current = () =>
      present() &&
      player.sourceRequest === token &&
      player.generation === generation &&
      player.slug === previous &&
      player.state.status === "offline";
    const request = { generation, key, token };
    player.reviveRequest = request;
    request.promise = (async () => {
      // A live library update may precede playable media. Confirm it without
      // opening account prompts or interrupting the current Main/audio choice.
      let resolvedStream;
      try {
        resolvedStream = await player.account.resolveStream(channel.platform, channel.login, {
          interactive: false,
          isCurrent: current,
        });
      } catch (error) {
        if (!current()) return { revived: false };
        throw error;
      }
      if (!current() || !resolvedStream?.livestream || resolvedStream.livestream.is_live === false)
        return { revived: false };
      const media = new URL(resolvedStream.playback_url);
      if (media.protocol !== "https:" || media.username || media.password)
        throw new Error("The platform did not return an HTTPS playback URL.");
      await player.audio.setMuted(true);
      if (!current()) return { revived: false };
      await player.open(channel, {
        quality: player.state.quality,
        pause: player.state.pause,
        interactive: false,
        resolvedStream,
      });
      return {
        revived:
          present() &&
          player.sourceRequest === token &&
          player.generation === generation + 1 &&
          !["offline", "error", "idle"].includes(player.state.status),
      };
    })();
    try {
      return await request.promise;
    } finally {
      if (player.reviveRequest === request) delete player.reviveRequest;
    }
  }
  open(id, slug, muted = this.players.size > 0, primaryOpen = false) {
    if (this.players.has(id)) throw new Error("Stream session already exists.");
    if (this.players.size + Number(primaryOpen) >= MULTIVIEW_LIMIT)
      throw new Error(`Up to ${MULTIVIEW_LIMIT} streams can be watched at once.`);
    const player = this.createPlayer(id);
    player.audio.initializeMuted(muted);
    this.players.set(id, player);
    return player.open(slug);
  }
  async close(id) {
    const player = this.players.get(id);
    this.players.delete(id);
    if (player) await this.stopPlayer(player);
  }
  async stopPlayer(player) {
    clearInterval(player.hoverTimer);
    clearInterval(player.ambientTimer);
    const pending = player.stop();
    this.stopping.add(pending);
    try {
      await pending;
    } finally {
      this.stopping.delete(pending);
    }
  }
  async stop() {
    const players = [...this.players.values()];
    this.players.clear();
    this.mainId = "primary";
    await Promise.all([...players.map((player) => this.stopPlayer(player)), ...this.stopping]);
  }
  selectMain(id, primary, glowPreferences) {
    // Main determines the ambient sampler, independently of the audible stream.
    // Resolve before changing roles so a stale session cannot disable the glow.
    const target = id === "primary" ? primary : this.get(id);
    if (!target) throw new Error("This stream is no longer open.");
    this.mainId = id;
    this.updateGlow(primary, glowPreferences);
    return id;
  }
  updateGlow(primary, glowPreferences) {
    primary?.focusGlow(glowPreferences, this.mainId === "primary");
    for (const [id, player] of this.players) player.focusGlow(glowPreferences, this.mainId === id);
  }
  async listen(id, primary) {
    if (id !== "primary" || !primary?.slug) this.get(id);
    const players = [...this.players];
    if (primary?.slug) players.push(["primary", primary]);
    await Promise.all(
      players.map(async ([key, player]) => {
        // Choosing the original stream's audio is an explicit unmute, just like
        // its player button. Muting it for another stream must not save zero.
        await player.audio.setMuted(key !== id, { persist: key === "primary" && key === id });
      }),
    );
  }
}
