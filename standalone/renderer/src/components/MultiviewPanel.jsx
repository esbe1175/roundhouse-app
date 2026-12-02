import { useEffect, useMemo, useRef, useState } from "react";
import { PLATFORM_REGISTRY, preferredPlaybackChannel } from "../../../shared/platforms.mjs";
import { MULTIVIEW_LIMIT } from "../../../shared/multiview-layout.mjs";
import { soundIcon } from "../../../shared/icon-states.mjs";
import Icon from "./Icon";
import PlatformIcon from "./PlatformIcon";
import NativeSelect from "./NativeSelect";
import { selectStream } from "./StreamerLibrary";
import "./multiview-panel.css";

const platformName = (id) => PLATFORM_REGISTRY.find((platform) => platform.id === id)?.label || id;
const streamKey = (stream) => `${stream.platform}:${(stream.slug || stream.login || "").toLowerCase()}`;
const positions = ["left", "right", "top", "bottom"];

function PlacementPreview({ alignment, balanced = false, count = 2 }) {
  if (balanced) {
    const sideCount = Math.ceil(count / 2);
    const orientation = ["left", "right"].includes(alignment) ? "sides" : "rows";
    return (
      <span className={`rh-mv-placement-preview rh-mv-placement-${orientation}`} aria-hidden="true">
        <span className="rh-mv-preview-others">
          {Array.from({ length: sideCount }, (_, index) => (
            <i key={index} />
          ))}
        </span>
        <span className="rh-mv-preview-main">Main</span>
        <span className="rh-mv-preview-others">
          {Array.from({ length: count - sideCount }, (_, index) => (
            <i key={index} />
          ))}
        </span>
      </span>
    );
  }
  return (
    <span className={`rh-mv-placement-preview rh-mv-placement-${alignment}`} aria-hidden="true">
      <span className="rh-mv-preview-main">Main</span>
      <span className="rh-mv-preview-others">
        <i />
        <i />
      </span>
    </span>
  );
}

export default function MultiviewPanel({
  open,
  onClose,
  primary,
  companions = [],
  streamers = [],
  alignment = "left",
  onAlignment,
  onAdd,
  onMute,
  onPromote,
  onRemove,
  onSaveGroup,
  onSource,
  playbackPlatformPriority,
  busy = false,
  error = "",
}) {
  const dialog = useRef(null);
  const [query, setQuery] = useState("");
  const [saveOpen, setSaveOpen] = useState(false),
    [groupName, setGroupName] = useState("");
  const [saving, setSaving] = useState(false),
    [saveError, setSaveError] = useState(""),
    [saved, setSaved] = useState(false);
  const saveLock = useRef(false),
    saveEpoch = useRef(0);
  const streams = [
    ...(primary ? [{ ...primary, id: primary.id || "primary", isPrimary: true }] : []),
    ...companions.map((stream) => ({ ...stream, isPrimary: false })),
  ];
  const atLimit = streams.length >= MULTIVIEW_LIMIT;
  const balanced = streams.length > 4;
  const layouts = balanced ? ["left", "top"] : positions;
  const selectedLayout = balanced ? (["left", "right"].includes(alignment) ? "left" : "top") : alignment;
  useEffect(() => {
    saveEpoch.current++;
    setSaved(false);
    setSaveError("");
    if (open) dialog.current?.showModal();
    else {
      dialog.current?.close();
      setQuery("");
      setSaveOpen(false);
      setSaveError("");
      setSaved(false);
    }
    window.dispatchEvent(new Event("roundhouse:overlay"));
    return () => window.dispatchEvent(new Event("roundhouse:overlay"));
  }, [open]);
  const available = useMemo(() => {
    const current = [primary, ...companions].filter(Boolean);
    const occupied = new Set(current.map(streamKey));
    const occupiedStreamers = new Set(current.map((stream) => stream.streamerId).filter(Boolean));
    const playbackPlatforms = new Set(
      PLATFORM_REGISTRY.filter((platform) => platform.playback).map((platform) => platform.id),
    );
    return streamers.flatMap((streamer) => {
      const channels = streamer.channels || [streamer];
      if (occupiedStreamers.has(streamer.id) || channels.some((channel) => occupied.has(streamKey(channel)))) return [];
      const choices = channels.filter(
        (channel) =>
          playbackPlatforms.has(channel.platform) &&
          (channel.isLive || channel.live) &&
          !occupied.has(streamKey(channel)),
      );
      if (!choices.length) return [];
      return [
        {
          ...selectStream(
            streamer,
            preferredPlaybackChannel(choices, { liveOnly: true, priority: playbackPlatformPriority }),
          ),
          streamerChannels: channels,
          streamer,
        },
      ];
    });
  }, [primary, companions, streamers, playbackPlatformPriority]);
  const results = available.filter((channel) =>
    `${channel.name} ${channel.streamerChannels.map((source) => source.login || source.slug).join(" ")}`
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <dialog
      ref={dialog}
      className="rh-multiview-dialog"
      aria-labelledby="rh-multiview-heading"
      aria-busy={busy}
      onCancel={onClose}
      onClose={onClose}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          onClose();
      }}
    >
      <header className="rh-dialog-heading">
        <h2 id="rh-multiview-heading">
          Multiview{" "}
          <span className="rh-mv-count" aria-hidden="true">
            {streams.length}/{MULTIVIEW_LIMIT}
          </span>
        </h2>
        <button
          className="rhui-btn rhui-btn-ghost rhui-btn-square"
          type="button"
          aria-label="Close multiview"
          onClick={onClose}
        >
          <Icon kind="close" />
        </button>
      </header>
      {error && (
        <p className="rh-mv-error" role="alert">
          {error}
        </p>
      )}

      <section className="rh-mv-section" aria-labelledby="rh-mv-position-heading">
        <h3 id="rh-mv-position-heading">{balanced ? "Layout" : "Main position"}</h3>
        <div
          className={`rh-mv-positions${balanced ? " rh-mv-balanced-positions" : ""}`}
          role="group"
          aria-label={balanced ? "Multiview layout" : "Main stream position"}
        >
          {layouts.map((position) => (
            <button
              key={position}
              type="button"
              className="rh-mv-position"
              aria-label={balanced ? (position === "left" ? "Sides" : "Rows") : `Main on ${position}`}
              aria-pressed={selectedLayout === position}
              disabled={busy}
              onClick={() => onAlignment(position)}
            >
              <PlacementPreview alignment={position} balanced={balanced} count={streams.length - 1} />
              <span>
                {balanced ? (position === "left" ? "Sides" : "Rows") : position[0].toUpperCase() + position.slice(1)}
              </span>
              {selectedLayout === position && <Icon kind="check" size={14} />}
            </button>
          ))}
        </div>
      </section>

      {!!streams.length && (
        <section className="rh-mv-section" aria-labelledby="rh-mv-streams-heading">
          <h3 id="rh-mv-streams-heading">Watching</h3>
          <div className="rh-mv-streams">
            {streams.map((stream) => {
              const isPrimary = stream.isPrimary;
              const waiting = !!stream.waiting;
              const muted = !!stream.state?.mute;
              const streamer =
                streamers.find((entry) => entry.id === stream.streamerId) ||
                streamers.find((entry) => entry.channels?.some((channel) => streamKey(channel) === streamKey(stream)));
              const channels = streamer?.channels || stream.streamerChannels || [stream];
              const sources = PLATFORM_REGISTRY.filter(
                (platform) => platform.playback && channels.some((channel) => channel.platform === platform.id),
              );
              return (
                <article className="rh-mv-stream" key={stream.id} data-waiting={waiting || undefined}>
                  <PlatformIcon platform={stream.platform} decorative />
                  <div className="rh-mv-stream-name">
                    <strong title={stream.name || stream.slug}>{stream.name || stream.slug}</strong>
                    <span>
                      {platformName(stream.platform)}
                      {isPrimary && !waiting && <span className="rh-mv-main-label">Main</span>}
                    </span>
                    {waiting && (
                      <span
                        className="rh-mv-waiting-status"
                        title="Offline streams return automatically when they go live."
                      >
                        {stream.waitingReason === "returning" ? "Returning…" : "Offline"}
                      </span>
                    )}
                  </div>
                  <NativeSelect
                    wrapperClassName="rh-mv-source-select"
                    aria-label={`Playback source for ${stream.name || stream.slug}`}
                    value={stream.playbackSelection || stream.platform}
                    disabled={busy || !onSource}
                    onChange={(event) => onSource(stream.id, event.target.value)}
                  >
                    <option value="auto">Auto</option>
                    {sources.map((platform) => (
                      <option key={platform.id} value={platform.id}>
                        {platform.label}
                      </option>
                    ))}
                  </NativeSelect>
                  <div className="rh-mv-stream-actions">
                    <button
                      type="button"
                      className="rhui-btn rhui-btn-ghost rhui-btn-sm"
                      disabled={busy || waiting}
                      aria-label={`${muted ? "Unmute" : "Mute"} ${stream.name || stream.slug}`}
                      aria-pressed={muted}
                      title={muted ? "Unmute" : "Mute"}
                      onClick={() => onMute(stream.id)}
                    >
                      <Icon kind={soundIcon(stream.state)} size={17} />
                      <span>{muted ? "Unmute" : "Mute"}</span>
                    </button>
                    {!isPrimary && (
                      <button
                        type="button"
                        className="rhui-btn rhui-btn-ghost rhui-btn-sm"
                        disabled={busy || waiting}
                        aria-label={`Make ${stream.name || stream.slug} main`}
                        onClick={() => onPromote(stream.id)}
                      >
                        <Icon kind="crown" size={15} />
                        <span>Make main</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="rhui-btn rhui-btn-ghost rhui-btn-square rhui-btn-sm rh-mv-remove"
                      disabled={busy}
                      aria-label={`Remove ${stream.name || stream.slug}`}
                      title="Remove stream"
                      onClick={() => onRemove(stream.id)}
                    >
                      <Icon kind="close" size={17} />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      <section className="rh-mv-section" aria-labelledby="rh-mv-add-heading">
        <h3 id="rh-mv-add-heading">Add stream</h3>
        {atLimit ? (
          <p className="rh-mv-empty" role="status">
            {MULTIVIEW_LIMIT}-stream limit reached.
          </p>
        ) : (
          <>
            {(available.length > 6 || query) && (
              <label className="rh-mv-search">
                <Icon kind="search" size={17} />
                <input
                  className="rhui-input rhui-input-sm"
                  aria-label="Find a streamer for multiview"
                  placeholder="Find a streamer"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
            )}
            <div className="rh-mv-candidates">
              {results.map((channel) => (
                <article
                  className="rh-mv-add"
                  key={channel.streamerId || streamKey(channel)}
                  aria-label={`Add ${channel.name || channel.slug}`}
                >
                  <span className="rh-mv-stream-name">
                    <strong>{channel.name || channel.slug}</strong>
                  </span>
                  <div className="rh-mv-source-buttons" role="group" aria-label={`${channel.name} sources`}>
                    <button
                      type="button"
                      className="rhui-btn rhui-btn-xs rh-mv-auto"
                      aria-label={`Add ${channel.name || channel.slug} automatically`}
                      title={`Auto: ${platformName(channel.platform)}`}
                      disabled={busy}
                      onClick={() => onAdd({ ...channel, playbackSelection: "auto" })}
                    >
                      Auto
                    </button>
                    {PLATFORM_REGISTRY.map((platform) => {
                      const source = channel.streamerChannels.find(
                        (item) => item.platform === platform.id && (item.isLive || item.live),
                      );
                      const availableSource = platform.playback && !!source;
                      return (
                        <button
                          type="button"
                          className="rhui-btn rhui-btn-xs rhui-btn-ghost"
                          key={platform.id}
                          aria-label={`Add ${channel.name || channel.slug} on ${platform.label}`}
                          title={
                            !platform.playback
                              ? `${platform.label} playback is unavailable`
                              : !source
                                ? `No live ${platform.label} channel`
                                : source.login || source.slug
                          }
                          disabled={busy || !availableSource}
                          onClick={() =>
                            onAdd({ ...selectStream(channel.streamer, source), playbackSelection: platform.id })
                          }
                        >
                          <PlatformIcon platform={platform.id} monochrome decorative />
                          {platform.label}
                        </button>
                      );
                    })}
                  </div>
                </article>
              ))}
            </div>
            {!results.length && (
              <p className="rh-mv-empty" role="status">
                {query ? "No matching live streams." : "No additional live streams."}
              </p>
            )}
          </>
        )}
      </section>
      <footer className="rh-mv-footer">
        {onSaveGroup && streams.length > 1 && (
          <div className="rh-mv-save-group">
            {saveOpen ? (
              <form
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (saveLock.current || !groupName.trim()) return;
                  saveLock.current = true;
                  const epoch = saveEpoch.current;
                  setSaving(true);
                  setSaveError("");
                  try {
                    await onSaveGroup(groupName.trim());
                    if (epoch === saveEpoch.current) {
                      setSaveOpen(false);
                      setSaved(true);
                    }
                  } catch (failure) {
                    if (epoch === saveEpoch.current) setSaveError(failure.message);
                  } finally {
                    saveLock.current = false;
                    setSaving(false);
                  }
                }}
              >
                <input
                  className="rhui-input rhui-input-sm"
                  aria-label="Multiview group name"
                  placeholder="Group name"
                  maxLength={60}
                  value={groupName}
                  autoFocus
                  disabled={saving}
                  onChange={(event) => setGroupName(event.target.value)}
                />
                <button className="rhui-btn rhui-btn-sm" type="submit" disabled={saving || !groupName.trim()}>
                  Save
                </button>
                <button
                  className="rhui-btn rhui-btn-ghost rhui-btn-sm"
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    setSaveOpen(false);
                    setSaveError("");
                  }}
                >
                  Cancel
                </button>
              </form>
            ) : (
              <button
                type="button"
                className="rhui-btn rhui-btn-ghost rhui-btn-sm"
                disabled={busy}
                onClick={() => {
                  setGroupName(
                    streams
                      .map((stream) => stream.name || stream.slug)
                      .join(" + ")
                      .slice(0, 60),
                  );
                  setSaved(false);
                  setSaveOpen(true);
                }}
              >
                Save group
              </button>
            )}
            {saved && (
              <span className="rh-mv-saved" role="status">
                Saved
              </span>
            )}
            {saveError && (
              <span className="rh-mv-error" role="alert">
                {saveError}
              </span>
            )}
          </div>
        )}
        <button type="button" className="rhui-btn rhui-btn-primary" onClick={onClose}>
          Done
        </button>
      </footer>
    </dialog>
  );
}
