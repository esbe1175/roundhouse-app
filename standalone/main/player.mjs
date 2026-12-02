import { app, screen } from "electron";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { MpvIPC } from "./player/mpv-ipc.mjs";
import { parseQualities } from "./player/hls.mjs";
import store from "./settings.mjs";
import { latencyOptions } from "./player/playback-options.mjs";
import { LowLatencyStream } from "./player/low-latency.mjs";
import { TwitchLiveStream } from "./player/twitch-live.mjs";
import { GLOW_DEFAULTS, GLOW_DETAIL } from "../shared/glow-settings.mjs";
import { ambientSampleInterval } from "../shared/ambient-glow.mjs";
import { PlaybackRecovery, shouldRecoverEnd } from "./player/playback-recovery.mjs";
import { PlaybackLog } from "./player/playback-log.mjs";
import { choosePlaybackQuality } from "../shared/player-layout.mjs";
import { PlayerAudio } from "./player/player-audio.mjs";

export class Player {
  constructor(account, sessionId = null) {
    this.account = account;
    this.sessionId = sessionId;
    this.state = {
      status: "idle",
      pause: false,
      volume: store.get("volume"),
      mute: false,
      qualities: [],
      quality: "auto",
      lowLatency: store.get("lowLatency"),
      ambientGlow: store.get("ambientGlow"),
      ambientIntensity: store.get("ambientIntensity"),
      ambientFalloff: store.get("ambientFalloff"),
      ambientDetail: store.get("ambientDetail"),
      ambientResponse: store.get("ambientResponse"),
      cacheAhead: 0,
    };
    this.generation = 0;
    this.audio = new PlayerAudio({
      state: this.state,
      emit: (patch) => this.emit(patch),
      getIPC: () => this.ipc,
      persist: (volume) => {
        if (!this.sessionId) store.set("volume", volume);
      },
    });
    this.glowMain = !sessionId;
    if (sessionId) this.state.ambientGlow = false;
    this.ambientNextAt = 0;
    this.log = new PlaybackLog(() => join(app.getPath("userData"), "logs"));
    this.recovery = new PlaybackRecovery({
      retry: (attempt) => {
        if (this.slug)
          void this.open(this.slug, {
            quality: this.state.quality,
            pause: this.state.pause,
            recovering: true,
            forceHls: this.forceHls || (this.state.lowLatency && attempt >= 2),
          });
      },
      waiting: (attempt, total, delay) => {
        this.log.record("reconnect-scheduled", { attempt, delay, transport: this.state.transport });
        this.emit({ status: "reconnecting", error: `Connection interrupted. Reconnecting (${attempt}/${total})…` });
      },
      exhausted: () => {
        this.log.record("reconnect-exhausted");
        this.emit({
          status: "error",
          error: "Could not restore playback. Check your connection, then retry the stream.",
        });
      },
    });
  }
  emit(patch) {
    Object.assign(this.state, patch);
    if (this.window && !this.window.isDestroyed())
      this.window.webContents.send(
        this.sessionId ? "roundhouse:session" : "roundhouse:player",
        this.sessionId ? { id: this.sessionId, ...this.state } : this.state,
      );
  }
  focusGlow(preferences, isMain) {
    this.glowMain = !!isMain;
    const patch = Object.fromEntries(
      Object.entries(GLOW_DEFAULTS).map(([key, fallback]) => [key, preferences[key] ?? fallback]),
    );
    patch.ambientGlow = this.glowMain && patch.ambientGlow;
    if (!patch.ambientGlow) patch.ambientColors = null;
    if (!Object.entries(patch).some(([key, value]) => this.state[key] !== value)) return;
    this.emit(patch);
    this.setBounds(this.rect);
    this.ambientNextAt = 0;
    this.sampleAmbient();
  }
  watchPointer() {
    // Native video receives mouse events instead of the DOM. Track edge hover in
    // screen DIPs, then convert to the same CSS coordinates as the player bounds.
    this.hoverTimer = setInterval(() => {
      if (!this.window || this.window.isDestroyed()) return;
      const bounds = this.window.getContentBounds();
      const point = screen.getCursorScreenPoint();
      const zoom = this.window.webContents.getZoomFactor();
      const x = (point.x - bounds.x) / zoom,
        y = (point.y - bounds.y) / zoom;
      const rect = this.rect;
      // Hover should work while another app has focus, just like the chat pane.
      // Only hidden/minimized windows should suppress the native-video controls.
      const active = this.slug && this.window.isVisible() && !this.window.isMinimized() && rect?.visible;
      const inside = active && x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
      const moved = !!inside && (x !== this.pointerPoint?.x || y !== this.pointerPoint?.y || !this.state.hoverInside);
      this.pointerPoint = { x, y };
      const overTitlebar = !!active && x >= 0 && x < bounds.width / zoom && y >= 0 && y < (rect.titlebarHeight || 0);
      const topHoverHeight = rect?.miniPlayer
        ? Math.min(40, rect.height * 0.25)
        : Math.max(64, (rect?.height || 0) * 0.15);
      const hoverTop = overTitlebar || (!!inside && y - rect.y < topHoverHeight);
      const hoverBottom =
        !!inside && rect.y + rect.height - y < Math.max(64, rect.height * 0.15, rect.overlayBottom || 0);
      // The invisible divider sits over the first few pixels of chat. Native
      // video can swallow DOM mouseleave, so its hover must also use screen position.
      const hoverDivider =
        !!active &&
        x >= rect.x + rect.width &&
        x < rect.x + rect.width + (rect.dividerWidth || 0) &&
        y >= rect.y &&
        y < rect.y + rect.height;
      const mainDivider = rect?.mainDivider;
      const hoverMainDivider =
        !!active &&
        !!mainDivider &&
        x >= mainDivider.x &&
        x < mainDivider.x + mainDivider.width &&
        y >= mainDivider.y &&
        y < mainDivider.y + mainDivider.height;
      const hoverChanged =
        hoverTop !== this.state.hoverTop ||
        hoverBottom !== this.state.hoverBottom ||
        hoverDivider !== this.state.hoverDivider ||
        hoverMainDivider !== this.state.hoverMainDivider ||
        !!inside !== this.state.hoverInside;
      const videoClicks = this.host?.consumeClicks?.() || 0;
      const videoDoubleClicks = this.host?.consumeDoubleClicks?.() || 0;
      const clicked = !!active && (videoClicks || videoDoubleClicks);
      if (hoverChanged || moved || clicked)
        this.emit({
          pointerX: Number.isFinite(x) ? x : null,
          pointerY: Number.isFinite(y) ? y : null,
          ...(hoverChanged ? { hoverTop, hoverBottom, hoverDivider, hoverMainDivider, hoverInside: !!inside } : {}),
          ...(moved || clicked ? { pointerActivity: (this.state.pointerActivity || 0) + 1 } : {}),
          ...(clicked && videoClicks ? { videoClick: (this.state.videoClick || 0) + videoClicks } : {}),
          ...(clicked && videoDoubleClicks
            ? { videoDoubleClick: (this.state.videoDoubleClick || 0) + videoDoubleClicks }
            : {}),
        });
    }, 100);
    this.window.once("closed", () => clearInterval(this.hoverTimer));
    // The sample payload reports its readback cost; cheap systems update more
    // often, while slower systems automatically reduce capture frequency.
    this.ambientTimer = setInterval(() => this.sampleAmbient(), 250);
    this.window.once("closed", () => clearInterval(this.ambientTimer));
  }
  sampleAmbient() {
    const dims = this.videoDimensions;
    if (
      this.sampling ||
      Date.now() < this.ambientNextAt ||
      !this.ipc ||
      !this.state.ambientGlow ||
      this.state.ambientIntensity === 0 ||
      this.state.pause ||
      this.state.status !== "playing" ||
      !this.window?.isVisible() ||
      this.window.isMinimized() ||
      !this.rect?.visible ||
      !dims ||
      dims.ml + dims.mr + dims.mt + dims.mb < 4
    )
      return;
    const ipc = this.ipc;
    const { columns, rows } = GLOW_DETAIL[this.state.ambientDetail];
    this.sampling = true;
    this.ambientNextAt = Date.now() + 3000;
    void ipc
      .command(["script-message", "roundhouse-ambient-sample", String(columns), String(rows)])
      .catch(() => {})
      .finally(() => {
        this.sampling = false;
      });
  }
  async mediaURL(url) {
    this.transport?.close();
    this.transport = null;
    this.emit({ transport: "hls" });
    if (this.platform === "twitch") {
      const generation = this.generation;
      const transport = new TwitchLiveStream({
        lowLatency: this.state.lowLatency,
        // Repeated prefetch failures can fall back to completed segments while
        // still honoring the user's live-edge startup and polling preference.
        allowPrefetch: !this.forceHls,
        onAdBreak: (adBreak) => {
          if (generation !== this.generation || this.transport !== transport) return;
          this.emit({ adBreak, ambientColors: null });
          this.setBounds(this.rect);
        },
        onFailure: (failure) => {
          if (generation === this.generation && this.transport === transport) {
            this.log.record("transport-failure", failure);
            this.recovery.failure();
          }
        },
        onDiagnostic: (details) => this.log.record("transport-retry", details),
      });
      this.transport = transport;
      const local = await transport.start(url);
      if (generation !== this.generation || this.transport !== transport) {
        transport.close();
        throw new Error("Playback changed.");
      }
      this.emit({ transport: "twitch" });
      return local;
    }
    if (!this.state.lowLatency || this.forceHls || this.platform !== "kick") return url;
    const generation = this.generation;
    const transport = new LowLatencyStream({
      onFailure: (error) => {
        if (generation === this.generation && this.transport === transport) {
          this.log.record("transport-failure", error);
          this.recovery.failure();
        }
      },
      onDiagnostic: (details) => this.log.record("transport-retry", details),
    });
    this.transport = transport;
    try {
      const local = await transport.start(url);
      if (generation !== this.generation || this.transport !== transport) throw new Error("Playback changed.");
      if (local) {
        this.emit({ transport: "prefetch" });
        return local;
      }
    } catch (error) {
      if (generation !== this.generation || this.transport !== transport) {
        transport.close();
        throw error;
      }
      // Ordinary HLS remains playable when prefetch is absent/unsupported.
      this.log.record("prefetch-unavailable", error);
    }
    transport.close();
    this.transport = null;
    return url;
  }
  async open(
    slug,
    {
      quality = "auto",
      pause = false,
      recovering = false,
      forceHls = false,
      interactive = !recovering,
      resolvedStream,
    } = {},
  ) {
    const platform = typeof slug === "object" && slug ? slug.platform : "kick";
    const login = typeof slug === "object" && slug ? slug.login : slug;
    if (!["kick", "twitch"].includes(platform) || typeof login !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(login))
      throw new Error("Invalid channel.");
    const generation = ++this.generation;
    if (!recovering) this.recovery.reset();
    this.forceHls = forceHls;
    this.slug = slug;
    this.platform = platform;
    await this.dispose();
    if (generation !== this.generation) return;
    this.ambientNextAt = 0;
    this.emit({
      status: recovering ? "reconnecting" : "loading",
      error: recovering ? this.state.error : null,
      qualities: [],
      quality,
      pause,
      "paused-for-cache": false,
      ambientColors: null,
      hoverTop: false,
      hoverBottom: false,
      hoverInside: false,
      fallback: forceHls,
      cacheAhead: 0,
      adBreak: false,
      platform,
    });
    this.log.record(recovering ? "reconnect-start" : "playback-start", {
      generation,
      lowLatency: this.state.lowLatency,
      fallback: forceHls,
      paused: pause,
    });
    try {
      const data =
        resolvedStream ||
        (await this.account.resolveStream(platform, login, {
          interactive,
          isCurrent: () => generation === this.generation,
        }));
      if (generation !== this.generation) return;
      if (!data || typeof data !== "object" || !Object.hasOwn(data, "livestream"))
        throw Object.assign(new Error("The platform did not return the channel's live status. Retry the stream."), {
          code: "PLATFORM_ERROR",
        });
      if (!data.livestream || data.livestream.is_live === false) {
        this.recovery.halt();
        this.log.record("channel-offline");
        this.emit({ status: "offline" });
        return;
      }
      const startedAt = data.livestream.created_at ?? data.livestream.started_at ?? data.livestream.start_time;
      this.emit({
        startedAt: typeof startedAt === "string" && Number.isFinite(Date.parse(startedAt)) ? startedAt : null,
      });
      const url = new URL(data.playback_url);
      if (url.protocol !== "https:") throw new Error("The platform did not return an HTTPS playback URL.");
      this.url = url.href;
      this.qualities = [];
      try {
        const response = await fetch(this.url, { signal: AbortSignal.timeout(12000) });
        if (response.ok) this.qualities = parseQualities(await response.text(), this.url);
      } catch {
        /* Master playback is still usable when quality inspection fails. */
      }
      if (generation !== this.generation) return;
      const base = app.isPackaged ? process.resourcesPath : app.getAppPath();
      const executable = join(base, app.isPackaged ? "mpv" : "resources/mpv", "mpv.exe");
      const addon = join(base, app.isPackaged ? "native" : "native/build/Release", "roundhouse_host.node");
      if (!existsSync(executable) || !existsSync(addon))
        throw new Error("Player files are missing. Run npm run setup:mpv and npm run build:native.");
      this.host = this.sessionId ? require(addon).createInstance() : require(addon);
      const handle = this.host.create(this.window.getNativeWindowHandle());
      const pipe = `\\\\.\\pipe\\roundhouse-${process.pid}-${this.sessionId || "main"}-${generation}`;
      const child = (this.child = spawn(
        executable,
        [
          `--wid=${handle}`,
          `--input-ipc-server=${pipe}`,
          "--idle=yes",
          "--force-window=yes",
          "--no-config",
          "--no-terminal",
          "--osc=no",
          "--input-default-bindings=no",
          "--input-vo-keyboard=no",
          "--input-cursor-passthrough=yes",
          "--hwdec=auto-safe",
          "--keep-open=no",
          "--ytdl=no",
          ...(platform === "twitch" ? ["--network-timeout=900"] : []),
          `--script=${join(base, app.isPackaged ? "player" : "resources/player", "ambient.lua")}`,
          ...latencyOptions(this.state.lowLatency),
        ],
        { windowsHide: true, stdio: "ignore" },
      ));
      child.on("error", () => {
        if (generation === this.generation && this.child === child) {
          this.log.record("mpv-start-failed");
          this.recovery.failure();
        }
      });
      child.on("exit", (exitCode) => {
        if (generation === this.generation && this.child === child) {
          this.transport?.close();
          this.transport = null;
          this.ipc?.close();
          this.host?.destroy();
          this.log.record("mpv-exit", { exitCode });
          this.recovery.failure();
        }
      });
      const ipc = (this.ipc = new MpvIPC());
      await ipc.connect(pipe);
      if (generation !== this.generation) {
        ipc.close();
        return;
      }
      ipc.onEvent = (event) => {
        if (generation !== this.generation || ipc !== this.ipc) return;
        if (event.event === "file-loaded") {
          this.recovery.playing();
          this.log.record("file-loaded", { transport: this.state.transport, fallback: this.forceHls });
          this.emit({ status: "playing", error: null });
          this.transport?.setPaused(this.state.pause);
        }
        if (event.event === "end-file") {
          this.log.record("mpv-end", { reason: event.reason, transport: this.state.transport });
          // EOF can mean a broken HTTP connection, not an offline broadcaster.
          // Only the fresh Kick channel response above may declare it offline.
          if (shouldRecoverEnd(event)) this.recovery.failure();
        }
        if (event.event === "property-change" && ["volume", "mute"].includes(event.name))
          this.audio.observe(event.name, event.data);
        if (
          event.event === "property-change" &&
          ["pause", "paused-for-cache", "demuxer-cache-duration"].includes(event.name)
        )
          this.emit({
            [event.name === "demuxer-cache-duration" ? "cacheAhead" : event.name]:
              event.name === "demuxer-cache-duration" ? Math.max(0, Number(event.data) || 0) : event.data,
          });
        if (event.event === "property-change" && event.name === "osd-dimensions") {
          this.videoDimensions = event.data;
          const d = event.data;
          if (d?.w > 0 && d?.h > 0)
            this.emit({
              videoFrame: { left: d.ml / d.w, top: d.mt / d.h, right: 1 - d.mr / d.w, bottom: 1 - d.mb / d.h },
            });
          this.setBounds(this.rect);
        }
        // OSD dimensions are rounded after scaling to the native window. Feeding
        // that measured ratio into layout makes resize change its own input.
        // The source display ratio stays independent of window size.
        if (
          event.event === "property-change" &&
          event.name === "video-out-params/aspect" &&
          Number.isFinite(event.data) &&
          event.data > 0 &&
          event.data !== this.state.aspect
        )
          this.emit({ aspect: event.data });
        if (event.event === "property-change" && event.name === "user-data/roundhouse/ambient") {
          const colors = event.data?.colors;
          const { columns, rows } = GLOW_DETAIL[this.state.ambientDetail];
          if (
            this.state.ambientGlow &&
            event.data?.columns === columns &&
            event.data?.rows === rows &&
            Array.isArray(colors) &&
            colors.length === columns * rows &&
            colors.every(
              (color) =>
                Array.isArray(color) &&
                color.length === 3 &&
                color.every((value) => Number.isInteger(value) && value >= 0 && value <= 255),
            )
          ) {
            this.ambientNextAt = Date.now() + ambientSampleInterval(event.data.sampleMs, this.state.ambientResponse);
            this.emit({
              ambientColors: colors,
              ambientColumns: columns,
              ambientRows: rows,
              ambientSampleMs: event.data.sampleMs,
            });
            this.setBounds(this.rect);
          }
        }
      };
      // Apply saved values before observing, so MPV's initial defaults cannot
      // overwrite them while a mode change is restarting the process.
      await ipc.command(["set_property", "volume", this.state.volume]);
      await ipc.command(["set_property", "mute", this.state.mute]);
      await ipc.command(["set_property", "pause", pause]);
      for (const [index, property] of [
        "pause",
        "volume",
        "mute",
        "paused-for-cache",
        "demuxer-cache-duration",
        "osd-dimensions",
        "video-out-params/aspect",
        "user-data/roundhouse/ambient",
      ].entries())
        await ipc.command(["observe_property", index, property]);
      const variant = quality === "auto" ? this.autoVariant() : this.qualities.find((q) => q.id === quality);
      this.activeVariant = variant?.id;
      const media = await this.mediaURL(variant?.url || this.qualities[0]?.url || this.url);
      if (generation !== this.generation) return;
      await ipc.command(["loadfile", media, "replace"]);
      if (generation !== this.generation) return;
      this.emit({
        quality,
        resolvedQuality: variant?.label || null,
        qualities: this.qualities.map(({ id, label }) => ({ id, label })),
      });
      this.setBounds(this.rect);
    } catch (error) {
      if (generation === this.generation) {
        await this.dispose();
        if (generation === this.generation) {
          this.log.record("playback-open-failed", {
            code: error.code || "UNKNOWN",
            stage: error.stage,
            status: error.status,
          });
          if (
            ["SESSION_EXPIRED", "CHALLENGE", "RATE_LIMIT", "TWITCH_PLAYBACK_LOGIN", "TWITCH_PLAYBACK_DENIED"].includes(
              error.code,
            )
          ) {
            this.recovery.halt();
            this.emit({ status: "error", error: error.message });
          } else if (recovering || error.code === "NETWORK") this.recovery.failure();
          else this.emit({ status: "error", error: error.message });
        }
      }
    }
  }
  setBounds(rect) {
    if (!rect) return;
    if (!["x", "y", "width", "height"].every((k) => Number.isFinite(rect[k]) && rect[k] >= 0 && rect[k] < 20000))
      throw new Error("Invalid player rectangle.");
    const top = rect.overlayTop ?? 0,
      bottom = rect.overlayBottom ?? 0;
    if (![top, bottom].every((value) => Number.isFinite(value) && value >= 0 && value <= 512))
      throw new Error("Invalid player overlay bounds.");
    if (
      !Number.isFinite(rect.titlebarHeight ?? 0) ||
      (rect.titlebarHeight ?? 0) < 0 ||
      (rect.titlebarHeight ?? 0) > 256
    )
      throw new Error("Invalid title bar height.");
    if (!Number.isFinite(rect.dividerWidth ?? 0) || (rect.dividerWidth ?? 0) < 0 || (rect.dividerWidth ?? 0) > 16)
      throw new Error("Invalid divider width.");
    if (!Number.isFinite(rect.borderRadius ?? 0) || (rect.borderRadius ?? 0) < 0 || (rect.borderRadius ?? 0) > 64)
      throw new Error("Invalid player corner radius.");
    if (rect.miniPlayer !== undefined && typeof rect.miniPlayer !== "boolean")
      throw new Error("Invalid mini player state.");
    if (rect.cinema !== undefined && typeof rect.cinema !== "boolean") throw new Error("Invalid cinema state.");
    if (rect.overlayComposited !== undefined && typeof rect.overlayComposited !== "boolean")
      throw new Error("Invalid video overlay state.");
    const holes = rect.overlayRects ?? [];
    if (
      rect.mainDivider !== undefined &&
      rect.mainDivider !== null &&
      !["x", "y", "width", "height"].every(
        (key) => Number.isFinite(rect.mainDivider[key]) && rect.mainDivider[key] >= 0 && rect.mainDivider[key] < 20000,
      )
    )
      throw new Error("Invalid Main divider bounds.");
    if (
      !Array.isArray(holes) ||
      holes.length > 16 ||
      !holes.every(
        (hole) =>
          hole &&
          ["x", "y", "width", "height"].every(
            (key) => Number.isFinite(hole[key]) && hole[key] >= 0 && hole[key] < 20000,
          ),
      )
    )
      throw new Error("Invalid player overlay rectangles.");
    const resized = !this.rect || rect.width !== this.rect.width || rect.height !== this.rect.height;
    this.rect = rect;
    if (resized) {
      clearTimeout(this.autoTimer);
      this.autoTimer = null;
    }
    if (this.state.quality === "auto" && rect.visible) {
      const next = this.autoVariant(this.activeVariant);
      if (next && next.id !== this.activeVariant && !this.autoTimer && this.state.status === "playing") {
        this.autoTimer = setTimeout(() => {
          this.autoTimer = null;
          const target = this.autoVariant(this.activeVariant);
          if (
            this.slug &&
            this.rect?.visible &&
            this.state.quality === "auto" &&
            target &&
            target.id !== this.activeVariant
          )
            void this.open(this.slug, { quality: "auto", pause: this.state.pause, interactive: false });
        }, 1500);
      }
    }
    const zoom = this.window.webContents.getZoomFactor();
    const visible = !!rect.visible && !this.state.adBreak && !this.window.isMinimized();
    const d = this.videoDimensions;
    const clip =
      this.state.ambientGlow && this.state.ambientColors && d?.w > 0 && d?.h > 0
        ? [d.ml / d.w, d.mt / d.h, 1 - d.mr / d.w, 1 - d.mb / d.h]
        : [0, 0, 1, 1];
    this.host?.bounds(
      rect.x * zoom,
      rect.y * zoom,
      rect.width * zoom,
      rect.height * zoom,
      visible,
      // Rails are composited in a transparent owned window. Keep the complete
      // video behind them; only actual main-document menus remain HWND holes.
      rect.overlayComposited ? 0 : top * zoom,
      rect.overlayComposited ? 0 : bottom * zoom,
      ...clip,
      holes.flatMap((hole) => [hole.x * zoom, hole.y * zoom, hole.width * zoom, hole.height * zoom]),
      (rect.borderRadius || 0) * zoom,
    );
  }
  autoVariant(currentId = null) {
    if (!this.rect || !this.window) return null;
    // Browsing in a mini player must not replace the stream with a lower
    // variant. Keep the current media generation and its full-view quality.
    const display = screen.getDisplayMatching(this.window.getBounds());
    return choosePlaybackQuality(
      this.qualities || [],
      this.rect,
      display.scaleFactor * this.window.webContents.getZoomFactor(),
      this.rect.miniPlayer ? currentId || this.activeVariant : currentId,
    );
  }
  async control(action, value) {
    if (action === "resetGlow") {
      store.set({ ...GLOW_DEFAULTS });
      this.focusGlow(store.store, this.glowMain);
      return;
    }
    if (["ambientIntensity", "ambientFalloff"].includes(action)) {
      if (!Number.isFinite(value) || value < 0 || value > 100) throw new Error("Invalid ambient setting.");
      store.set(action, value);
      this.focusGlow(store.store, this.glowMain);
      return;
    }
    if (["ambientDetail", "ambientResponse"].includes(action)) {
      if (!Number.isInteger(value) || value < 0 || value > 2) throw new Error("Invalid ambient setting.");
      store.set(action, value);
      this.focusGlow(store.store, this.glowMain);
      return;
    }
    if (action === "ambientGlow") {
      if (typeof value !== "boolean") throw new Error("Invalid ambient glow setting.");
      store.set("ambientGlow", value);
      this.focusGlow(store.store, this.glowMain);
      return;
    }
    if (action === "lowLatency") {
      if (typeof value !== "boolean") throw new Error("Invalid low latency setting.");
      if (value === this.state.lowLatency) return;
      store.set("lowLatency", value);
      this.emit({ lowLatency: value });
      if (this.slug) return this.open(this.slug, { quality: this.state.quality, pause: this.state.pause });
      return;
    }
    if (action === "retry" || action === "live") {
      if (this.slug) return this.open(this.slug, { quality: this.state.quality });
      return;
    }
    if (!this.ipc) throw new Error("No active stream.");
    switch (action) {
      case "pause":
        if (this.transport && this.state.pause) return this.open(this.slug, { quality: this.state.quality });
        this.transport?.setPaused(true);
        return this.ipc.command(["cycle", "pause"]);
      case "mute":
        return this.audio.toggle();
      case "volume":
        return this.audio.setVolume(value);
      case "quality": {
        const target = value === "auto" ? this.url : this.qualities.find((q) => q.id === value)?.url;
        if (!target) throw new Error("Invalid quality.");
        // Replace the playback generation before closing the old transport, so
        // its delayed EOF cannot trigger recovery for the newly selected quality.
        return this.open(this.slug, { quality: value, pause: this.state.pause });
      }
      default:
        throw new Error("Unknown player action.");
    }
  }
  async dispose() {
    clearTimeout(this.autoTimer);
    this.autoTimer = null;
    if (this.disposing) return this.disposing;
    const child = this.child,
      ipc = this.ipc,
      host = this.host;
    this.transport?.close();
    this.transport = null;
    this.videoDimensions = null;
    this.child = null;
    this.ipc = null;
    this.host = null;
    this.disposing = (async () => {
      // Start the kill deadline before asking MPV to quit: an unresponsive IPC
      // command must not keep a removed stream alive for its full timeout.
      const exited =
        child && child.exitCode === null
          ? new Promise((resolve) => {
              const timer = setTimeout(() => {
                child.kill();
                resolve();
              }, 1000);
              child.once("exit", () => {
                clearTimeout(timer);
                resolve();
              });
            })
          : Promise.resolve();
      if (ipc) {
        await Promise.race([ipc.command(["quit"]).catch(() => {}), exited]);
        ipc.close();
      }
      await exited;
      host?.destroy();
    })();
    try {
      await this.disposing;
    } finally {
      this.disposing = null;
    }
  }
  async stop() {
    this.recovery.halt();
    const generation = ++this.generation;
    this.slug = null;
    await this.dispose();
    if (generation === this.generation)
      this.emit({ status: "idle", qualities: [], error: null, startedAt: null, cacheAhead: 0, adBreak: false });
  }
}
