const DEFAULT_VOLUME = 80;
const validVolume = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;

/** Own one physical player's effective audio level and its last audible volume. */
export class PlayerAudio {
  constructor({ state, emit, getIPC, persist = () => {} }) {
    this.state = state;
    this.emit = emit;
    this.getIPC = getIPC;
    this.persist = persist;
    const volume = validVolume(state.volume) ? state.volume : DEFAULT_VOLUME;
    state.volume = volume;
    this.lastVolume = volume > 0 ? volume : DEFAULT_VOLUME;
    this.observedVolume = volume;
    this.observedMute = !!state.mute;
    this.pending = Promise.resolve();
    this.initializeMuted(!!state.mute || volume === 0);
  }
  initializeMuted(mute) {
    if (this.state.volume > 0) this.lastVolume = this.state.volume;
    const volume = mute ? 0 : this.state.volume > 0 ? this.state.volume : this.lastVolume;
    Object.assign(this.state, { volume, mute: volume === 0 });
    this.observedVolume = volume;
    this.observedMute = volume === 0;
  }
  initializeVolume(volume) {
    const level = validVolume(volume) ? volume : DEFAULT_VOLUME;
    if (level > 0) this.lastVolume = level;
    Object.assign(this.state, { volume: level, mute: level === 0 });
    this.observedVolume = level;
    this.observedMute = level === 0;
  }
  enqueue(operation) {
    const next = this.pending.catch(() => {}).then(operation);
    this.pending = next;
    return next;
  }
  setVolume(volume) {
    if (!validVolume(volume)) return Promise.reject(new Error("Invalid volume."));
    return this.enqueue(() => this.apply(volume, { persist: true, requireConnection: true }));
  }
  toggle() {
    return this.enqueue(() =>
      this.apply(this.state.mute || this.state.volume === 0 ? this.lastVolume : 0, {
        persist: true,
        requireConnection: true,
      }),
    );
  }
  setMuted(mute, { persist = false } = {}) {
    return this.enqueue(() =>
      this.apply(mute ? 0 : this.state.volume > 0 ? this.state.volume : this.lastVolume, { persist }),
    );
  }
  async apply(volume, { persist = false, requireConnection = false } = {}) {
    const mute = volume === 0;
    const ipc = this.getIPC();
    const connected = ipc?.socket && !ipc.socket.destroyed;
    if (!connected && requireConnection) throw new Error("No active stream.");
    const previousVolume = this.state.volume;
    this.applying = true;
    try {
      if (connected) {
        // Silence before lowering the slider; raise the level before unmuting.
        const commands = mute
          ? [
              ["set_property", "mute", true],
              ["set_property", "volume", 0],
            ]
          : [
              ["set_property", "volume", volume],
              ["set_property", "mute", false],
            ];
        for (const command of commands) {
          await ipc.command(command);
          // A replaced player generation must never receive stale audio writes.
          if (this.getIPC() !== ipc) return;
        }
      }
      if (previousVolume > 0) this.lastVolume = previousVolume;
      if (volume > 0) this.lastVolume = volume;
      this.observedVolume = volume;
      this.observedMute = mute;
      this.emit({ volume, mute });
      if (persist) this.persist(volume);
    } catch (error) {
      // Selecting audio during a stream restart still applies to its next MPV.
      if (!requireConnection && (this.getIPC() !== ipc || this.state.status !== "playing")) {
        if (previousVolume > 0) this.lastVolume = previousVolume;
        if (volume > 0) this.lastVolume = volume;
        this.observedVolume = volume;
        this.observedMute = mute;
        this.emit({ volume, mute });
        return;
      }
      const observedVolume = this.observedMute ? 0 : this.observedVolume;
      this.emit({ volume: observedVolume, mute: this.observedMute || observedVolume === 0 });
      throw error;
    } finally {
      this.applying = false;
    }
  }
  observe(name, value) {
    if (name === "volume") {
      if (!validVolume(value)) return;
      this.observedVolume = value;
    } else if (name === "mute") {
      if (typeof value !== "boolean") return;
      this.observedMute = value;
    } else return;
    if (this.applying) return;
    const volume = this.observedMute ? 0 : this.observedVolume;
    if (this.state.volume > 0) this.lastVolume = this.state.volume;
    if (volume > 0) this.lastVolume = volume;
    this.emit({ volume, mute: this.observedMute || volume === 0 });
  }
}
