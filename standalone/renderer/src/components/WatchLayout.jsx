import { useRef, useState } from "react";
import PlayerView from "./PlayerView";
import PlatformIcon from "./PlatformIcon";
import Icon from "./Icon";
import VideoOverlay from "./VideoOverlay";
import useSeparatorHover from "../useSeparatorHover";
import { soundIcon } from "../../../shared/icon-states.mjs";
import "./watch-layout.css";

function OtherTile({
  stream,
  status,
  style,
  api,
  obscured,
  controlsVisible,
  onControl,
  onPromote,
  cinema,
  fullscreen,
}) {
  const heading = useRef(null);
  const tile = useRef(null);
  return (
    <div className="rh-other-tile" ref={tile} data-stream-id={stream.id} style={style}>
      <VideoOverlay
        anchorRef={tile}
        visible={controlsVisible && !obscured}
        className="rh-other-tile"
        streamId={stream.id}
      >
        <div
          ref={heading}
          className={`rh-other-heading ${controlsVisible ? "is-visible" : ""}`}
          aria-hidden={!controlsVisible}
          inert={!controlsVisible ? "" : undefined}
        >
          <PlatformIcon platform={stream.platform} monochrome />
          <strong title={stream.name}>{stream.name}</strong>
          <div className="rh-other-actions">
            <button
              type="button"
              aria-label={`${status.mute ? "Unmute" : "Mute"} ${stream.name}`}
              aria-pressed={!!status.mute}
              title={status.mute ? "Unmute" : "Mute"}
              onClick={() => onControl("mute", undefined, stream.id)}
            >
              <Icon kind={soundIcon(status)} size={14} />
            </button>
            {onPromote && (
              <button
                type="button"
                aria-label={`Make ${stream.name} main`}
                title="Make main"
                onClick={() => onPromote(stream.id)}
              >
                <Icon kind="crown" size={15} />
              </button>
            )}
          </div>
        </div>
      </VideoOverlay>
      <PlayerView
        api={api}
        sessionId={stream.id === "primary" ? undefined : stream.id}
        player={status}
        obscured={obscured}
        showControls={false}
        cinema={cinema}
        fullscreen={fullscreen}
        controlsVisible={controlsVisible}
        headingRef={heading}
        onControl={(action, value) => onControl(action, value, stream.id)}
      />
    </div>
  );
}

function Divider({
  label,
  vertical,
  value,
  onChange,
  onCommit,
  style,
  enabled = true,
  direction = 1,
  scale = 1,
  paired = false,
}) {
  const drag = useRef(null);
  const hover = useSeparatorHover(enabled, 3);
  return (
    <div
      ref={hover.ref}
      className={`rh-stream-divider ${vertical ? "is-vertical" : "is-horizontal"}`}
      data-hovered={hover.hovered}
      data-dragging={hover.dragging}
      style={style}
      role="separator"
      aria-label={label}
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-valuemin={20}
      aria-valuemax={80}
      aria-valuenow={Math.round(value * 100)}
      aria-disabled={!enabled || undefined}
      tabIndex={enabled ? 0 : -1}
      onPointerDown={(event) => {
        if (event.button !== 0 || !enabled) return;
        const node = event.currentTarget;
        const bounds = node.parentElement.getBoundingClientRect();
        const dimension = vertical ? "width" : "height";
        // Adjacent weights divide just this pair, not the entire side stack.
        const size = paired
          ? node.previousElementSibling.getBoundingClientRect()[dimension] +
            node.nextElementSibling.getBoundingClientRect()[dimension]
          : bounds[dimension] - (scale === 2 ? 12 : 6);
        drag.current = {
          start: vertical ? event.clientX : event.clientY,
          value,
          size: Math.max(1, size),
          latest: value,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        hover.beginDrag(event);
      }}
      onPointerEnter={hover.move}
      onPointerLeave={hover.move}
      onPointerMove={(event) => {
        hover.move(event);
        if (!drag.current) return;
        const position = vertical ? event.clientX : event.clientY;
        const next = Math.max(
          0.2,
          Math.min(0.8, drag.current.value + (direction * scale * (position - drag.current.start)) / drag.current.size),
        );
        drag.current.latest = next;
        onChange(next);
      }}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onLostPointerCapture={() => {
        const latest = drag.current?.latest;
        drag.current = null;
        hover.endDrag();
        if (latest !== undefined) onCommit?.(latest);
      }}
      onPointerCancel={(event) => {
        drag.current = null;
        hover.endDrag(event);
      }}
      onKeyDown={(event) => {
        const keys = vertical ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
        if (!enabled || !keys.includes(event.key)) return;
        event.preventDefault();
        onChange(Math.max(0.2, Math.min(0.8, value + direction * (event.key === keys[1] ? 0.03 : -0.03))), true);
      }}
    />
  );
}

export default function WatchLayout({
  main,
  companions,
  player,
  state,
  api,
  alignment,
  ratio,
  onRatio,
  obscured,
  onControl,
  onFullscreen,
  onCinema,
  fullscreen,
  cinema,
  controlsVisible,
  heading,
  headingRef,
  onPromote,
  suspended = false,
  allOffline = false,
}) {
  const [weights, setWeights] = useState({});
  const mainTile = useRef(null);
  if (suspended) return null;
  if (allOffline)
    return (
      <div className="rh-watch-layout is-waiting">
        <div className="rh-main-tile" ref={mainTile} data-stream-id={main.id}>
          <VideoOverlay anchorRef={mainTile} visible={controlsVisible && !obscured} streamId={main.id}>
            {heading}
          </VideoOverlay>
          <div
            className="rh-watch-waiting"
            role="status"
            title="Selected streams return automatically when they go live."
          >
            <span className="rh-watch-waiting-icon" aria-hidden="true">
              <Icon kind="view-grid" size={28} />
            </span>
            <strong>Waiting for streams</strong>
          </div>
        </div>
      </div>
    );
  const vertical = alignment === "left" || alignment === "right";
  const reverse = alignment === "right" || alignment === "bottom";
  const centered = companions.length > 3;
  const groups = centered
    ? [companions.slice(0, Math.ceil(companions.length / 2)), companions.slice(Math.ceil(companions.length / 2))]
    : [companions];
  const sideShare = (1 - ratio) / 2;
  const columns = reverse
    ? `minmax(0,${1 - ratio}fr) 6px minmax(0,${ratio}fr)`
    : `minmax(0,${ratio}fr) 6px minmax(0,${1 - ratio}fr)`;
  const tracks = centered ? `minmax(0,${sideShare}fr) 6px minmax(0,${ratio}fr) 6px minmax(0,${sideShare}fr)` : columns;
  const layoutStyle = companions.length
    ? {
        gridTemplateColumns: vertical ? tracks : "minmax(0,1fr)",
        gridTemplateRows: vertical ? "minmax(0,1fr)" : tracks,
      }
    : {};
  const area = (isMain, group = 0) => ({
    [vertical ? "gridColumn" : "gridRow"]: centered
      ? isMain
        ? 3
        : group * 4 + 1
      : isMain
        ? reverse
          ? 3
          : 1
        : reverse
          ? 1
          : 3,
    [vertical ? "gridRow" : "gridColumn"]: 1,
  });
  return (
    <div
      className={`rh-watch-layout ${companions.length ? "has-streams" : ""} ${centered ? "has-centered-main" : ""}`}
      data-alignment={alignment}
      data-centered-main={centered}
      style={layoutStyle}
    >
      <div
        className="rh-main-tile"
        ref={mainTile}
        data-stream-id={main.id}
        style={companions.length ? area(true) : undefined}
      >
        <VideoOverlay anchorRef={mainTile} visible={controlsVisible && !obscured} streamId={main.id}>
          {heading}
        </VideoOverlay>
        <PlayerView
          api={api}
          sessionId={main.id === "primary" ? undefined : main.id}
          player={player}
          obscured={obscured}
          onControl={onControl}
          onFullscreen={onFullscreen}
          onCinema={onCinema}
          fullscreen={fullscreen}
          cinema={cinema}
          controlsVisible={controlsVisible}
          headingRef={headingRef}
        />
      </div>
      {companions.length > 0 && (
        <>
          {(centered ? [0, 1] : [0]).map((boundary) => (
            <Divider
              key={`main-divider-${boundary}`}
              label={
                centered
                  ? `Main stream size: ${vertical ? (boundary ? "right" : "left") : boundary ? "bottom" : "top"}`
                  : "Main stream size"
              }
              enabled={!obscured}
              vertical={vertical}
              value={centered ? ratio : reverse ? 1 - ratio : ratio}
              direction={centered && boundary === 0 ? -1 : 1}
              scale={centered ? 2 : 1}
              style={{
                [vertical ? "gridColumn" : "gridRow"]: boundary * 2 + 2,
                [vertical ? "gridRow" : "gridColumn"]: 1,
              }}
              onChange={(value, commit) => onRatio(!centered && reverse ? 1 - value : value, commit)}
              onCommit={(value) => onRatio(!centered && reverse ? 1 - value : value, true)}
            />
          ))}
          {groups.map((group, groupIndex) => {
            const others = group.map((stream) => weights[stream.id] || 1);
            const companionTracks = others.map((weight) => `minmax(0,${weight}fr)`).join(" 6px ");
            return (
              <div
                key={`companions-${groupIndex}`}
                className="rh-other-streams"
                data-stream-side={
                  centered ? (vertical ? (groupIndex ? "right" : "left") : groupIndex ? "bottom" : "top") : undefined
                }
                style={{
                  ...area(false, groupIndex),
                  gridTemplateRows: vertical ? companionTracks : "minmax(0,1fr)",
                  gridTemplateColumns: vertical ? "minmax(0,1fr)" : companionTracks,
                }}
              >
                {group.flatMap((stream, index) => {
                  const status = state(stream.id);
                  const tile = (
                    <OtherTile
                      key={stream.id}
                      stream={stream}
                      status={status}
                      style={{ [vertical ? "gridRow" : "gridColumn"]: index * 2 + 1 }}
                      api={api}
                      obscured={obscured}
                      controlsVisible={controlsVisible}
                      onControl={onControl}
                      onPromote={onPromote}
                      cinema={cinema}
                      fullscreen={fullscreen}
                    />
                  );
                  if (index === group.length - 1) return [tile];
                  const next = group[index + 1],
                    total = others[index] + others[index + 1];
                  return [
                    tile,
                    <Divider
                      key={`${stream.id}-divider`}
                      enabled={!obscured}
                      label={`Size between ${stream.name} and ${next.name}`}
                      vertical={!vertical}
                      paired
                      value={others[index] / total}
                      style={{ [vertical ? "gridRow" : "gridColumn"]: index * 2 + 2 }}
                      onChange={(value) =>
                        setWeights((prior) => ({
                          ...prior,
                          [stream.id]: value * total,
                          [next.id]: (1 - value) * total,
                        }))
                      }
                    />,
                  ];
                })}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}
