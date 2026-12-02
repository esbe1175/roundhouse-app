import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Icon from "./Icon";
import AmbientGlow from "./AmbientGlow";
import VideoOverlay, { useVideoOverlay } from "./VideoOverlay";
import QualitySelector from "./QualitySelector";
import { soundIcon } from "../../../shared/icon-states.mjs";

export default function PlayerView({
  api,
  player,
  sessionId,
  mini = false,
  obscured = false,
  onControl,
  onFullscreen,
  onCinema,
  fullscreen,
  cinema = false,
  controlsVisible = false,
  headingRef,
  showControls = true,
  onResume,
}) {
  const surface = useRef(null),
    controls = useRef(null),
    synchronize = useRef(null),
    flags = useRef(null),
    nativeClick = useRef(null),
    resume = useRef(onResume);
  resume.current = onResume;
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const overlayWindow = useVideoOverlay();
  const controlsShown = showControls && !mini && controlsVisible;
  flags.current = {
    obscured,
    status: player.status,
    controlsShown,
    headingShown: controlsVisible && !mini,
    headingRef,
    mini,
    cinema,
    overlayComposited: !!overlayWindow,
  };
  useEffect(() => {
    let frame, lastBounds;
    const sendBounds = (payload) =>
      (sessionId ? api.sessionBounds(sessionId, payload) : api.bounds(payload)).catch(() => {});
    const sync = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = surface.current?.getBoundingClientRect();
        if (!rect) return;
        const current = flags.current;
        setDimensions((previous) =>
          previous.width === rect.width && previous.height === rect.height
            ? previous
            : { width: rect.width, height: rect.height },
        );
        const intersects = (box) =>
          box.left < rect.right && box.right > rect.left && box.top < rect.bottom && box.bottom > rect.top;
        const covered =
          (current.obscured && !current.overlayComposited) ||
          [...document.querySelectorAll("dialog[open]")].some((item) => {
            const box = item.getBoundingClientRect();
            return item.matches(":modal") && intersects(box);
          });
        const overlays = [...document.querySelectorAll("dialog[open]:not(:modal)")];
        if (!current.overlayComposited && current.headingRef?.current && current.headingShown)
          overlays.push(current.headingRef.current);
        // Native window regions use coordinates relative to the video host.
        const overlayRects = overlays
          .map((item) => item.getBoundingClientRect())
          .filter(intersects)
          .slice(0, 16)
          .map((box) => ({
            x: Math.max(0, box.left - rect.left),
            y: Math.max(0, box.top - rect.top),
            width: Math.min(rect.right, box.right) - Math.max(rect.left, box.left),
            height: Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top),
          }));
        const payload = {
          x: Math.max(0, rect.x),
          y: Math.max(0, rect.y),
          width: rect.width,
          height: rect.height,
          visible:
            !covered &&
            !document.hidden &&
            rect.width > 0 &&
            rect.height > 0 &&
            ["playing", "loading"].includes(current.status),
          overlayBottom: current.controlsShown ? controls.current?.getBoundingClientRect().height || 0 : 0,
          overlayRects,
          overlayComposited: current.overlayComposited,
          miniPlayer: current.mini,
          cinema: current.cinema,
          borderRadius: 0,
          dividerWidth: 0,
          titlebarHeight: 0,
        };
        lastBounds = payload;
        void sendBounds(payload);
      });
    };
    synchronize.current = sync;
    const resize = new ResizeObserver(sync);
    resize.observe(surface.current);
    if (controls.current) resize.observe(controls.current);
    const mutation = new MutationObserver(sync);
    mutation.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["open"], childList: true });
    window.addEventListener("resize", sync);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
      window.removeEventListener("resize", sync);
      document.removeEventListener("visibilitychange", sync);
      synchronize.current = null;
      if (lastBounds) void sendBounds({ ...lastBounds, visible: false });
    };
  }, [api, sessionId]);
  useLayoutEffect(
    () => synchronize.current?.(),
    [player.status, controlsShown, controlsVisible, obscured, mini, cinema, fullscreen, overlayWindow],
  );
  useEffect(() => {
    const count = player.videoClick || 0;
    const previous = nativeClick.current;
    nativeClick.current = { sessionId, count, mini };
    // Native MPV receives the content click instead of React. Only clicks made
    // while this mini player is present can resume its existing stream deck.
    if (mini && !obscured && previous?.mini && previous.sessionId === sessionId && count > previous.count)
      resume.current?.();
  }, [mini, obscured, player.videoClick, sessionId]);
  const action = (name, value) => onControl?.(name, value);
  return (
    <div
      className={`rh-video ${mini ? "is-mini" : ""}`}
      ref={surface}
      onClick={(event) => {
        if (mini && !obscured && !event.target.closest("button,input,select,a")) onResume?.();
      }}
      onDoubleClick={(event) => {
        if (event.target.closest("button,input,select")) return;
        if (!mini) onFullscreen?.();
      }}
      onKeyDown={(event) => {
        if (mini && !obscured && event.key === "Enter" && event.target === surface.current) {
          event.preventDefault();
          onResume?.();
        }
      }}
      role={mini ? "button" : undefined}
      tabIndex={0}
      aria-label={mini ? "Return to stream" : "Video area"}
    >
      {!mini && !player.adBreak && player.ambientGlow && player.ambientColors && (
        <AmbientGlow
          colors={player.ambientColors}
          columns={player.ambientColumns}
          rows={player.ambientRows}
          response={player.ambientResponse}
          intensity={player.ambientIntensity}
          falloff={player.ambientFalloff}
          frame={player.videoFrame}
          width={dimensions.width}
          height={dimensions.height}
        />
      )}
      {(player.adBreak || player.status !== "playing") && (
        <div className={`rh-player-state ${player.adBreak ? "is-ad-break" : ""}`} role="status">
          <span className={!player.adBreak && ["loading", "reconnecting"].includes(player.status) ? "rh-spinner" : ""}>
            {!player.adBreak && !["loading", "reconnecting"].includes(player.status) && <Icon kind="play" size={28} />}
          </span>
          <h2>
            {player.adBreak
              ? "Ad break"
              : player.status === "offline"
                ? "Offline"
                : player.status === "loading"
                  ? "Opening stream…"
                  : player.status === "reconnecting"
                    ? "Reconnecting…"
                    : player.status === "error"
                      ? "Playback error"
                      : "Stopped"}
          </h2>
          {player.adBreak ? <p>Waiting for the stream to resume.</p> : player.error && <p>{player.error}</p>}
          {!player.adBreak && ["offline", "error", "ended"].includes(player.status) && (
            <button className="rhui-btn rhui-btn-sm" onClick={() => action("retry")}>
              Try again
            </button>
          )}
        </div>
      )}
      {!mini && showControls && (
        <VideoOverlay anchorRef={surface} visible={controlsShown && !obscured} streamId={sessionId || "primary"}>
          <div
            ref={controls}
            className={`rh-video-controls ${controlsShown ? "is-visible" : ""}`}
            role="toolbar"
            aria-label="Playback controls"
            aria-hidden={!controlsShown}
            inert={!controlsShown ? "" : undefined}
          >
            <button
              aria-label={player.pause ? "Play" : "Pause"}
              disabled={player.status !== "playing"}
              onClick={() => action("pause")}
              onKeyDown={(event) => {
                if (event.code === "Space") event.preventDefault();
              }}
            >
              <Icon kind={player.pause ? "play" : "pause"} size={18} />
            </button>
            <button
              aria-label={player.mute ? "Unmute" : "Mute"}
              title={player.mute ? "Unmute" : "Mute"}
              aria-pressed={!!player.mute}
              onClick={() => action("mute")}
            >
              <Icon kind={soundIcon(player)} size={18} />
            </button>
            <input
              aria-label="Volume"
              type="range"
              min="0"
              max="100"
              value={player.volume ?? 80}
              onChange={(event) => action("volume", Number(event.target.value))}
            />
            <button className="rh-live-button" disabled={player.status !== "playing"} onClick={() => action("live")}>
              LIVE
            </button>
            <span className="rh-video-spacer" />
            <button
              className="rh-low-latency"
              aria-label="Low latency"
              title={`Low latency: ${player.lowLatency ? "on" : "off"}`}
              aria-pressed={!!player.lowLatency}
              onClick={() => action("lowLatency", !player.lowLatency)}
            >
              <Icon kind={player.lowLatency ? "flash" : "flash-off"} size={18} />
            </button>
            <QualitySelector
              value={player.quality || "auto"}
              qualities={player.qualities || []}
              onChange={(value) => action("quality", value)}
            />
            {onCinema && (
              <button aria-label={cinema ? "Exit cinema" : "Cinema"} aria-pressed={cinema} onClick={onCinema}>
                <Icon kind="cinema" size={18} />
              </button>
            )}
            {onFullscreen && (
              <button
                aria-label={fullscreen && !cinema ? "Exit fullscreen" : "Fullscreen"}
                aria-pressed={fullscreen && !cinema}
                onClick={onFullscreen}
              >
                <Icon kind="expand" size={18} />
              </button>
            )}
          </div>
        </VideoOverlay>
      )}
    </div>
  );
}
