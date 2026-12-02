import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import PlatformLogo from "./PlatformIcon";
import RoundhouseIcon from "./Icon";
import { channelKey, PLATFORM_REGISTRY, preferredPlaybackChannel } from "../../../shared/platforms.mjs";
import { EMPTY_LIBRARY_VISIBILITY } from "../../../shared/library-visibility.mjs";
import CategoryRules from "./CategoryRules";
import ChannelSearch from "./ChannelSearch";
import StreamerChannels from "./StreamerChannels";
import { ModalOverlay, useVideoOverlay } from "./VideoOverlay";
import { reconcileLibraryCards, sectionLibraryCards } from "../library-cards.mjs";

const api = window.roundhouse;
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

export const selectStream = (streamer, platform, priority) => {
  const choices = streamer.channels || [streamer];
  const eligible = streamer.libraryChannels || choices;
  const explicit = choices.find((item) =>
    platform && typeof platform === "object" ? channelKey(item) === channelKey(platform) : item.platform === platform,
  );
  const channel = explicit || preferredPlaybackChannel(eligible, { priority }) || eligible[0] || choices[0];
  return {
    ...channel,
    slug: channel.login || channel.slug,
    platform: channel.platform || "kick",
    name: streamer.name,
    streamerChannels: choices,
    streamerId: streamer.id,
    playbackSelection: explicit?.platform || "auto",
  };
};

function StreamerPreview({ streamer, identity, previews }) {
  const scope = streamer.libraryChannels?.map(channelKey).join("+") || "";
  const [ready, setReady] = useState(() => previews.get(identity) || null);
  const [visible, setVisible] = useState(false);
  const preview = useRef(null);
  const retryPreview = useRef(null);
  const candidates = [...new Set(streamer.thumbnailCandidates || [streamer.thumbnail])].filter(Boolean).slice(0, 16);
  const candidatesKey = JSON.stringify(candidates);
  const source = streamer.channels?.find((channel) =>
    [channel.liveThumbnail, channel.offlineThumbnail, channel.thumbnail].includes(candidates[0]),
  );
  const checkedAt = source
    ? source.liveCheckedAt || 0
    : Math.max(0, ...(streamer.channels || []).map((channel) => channel.liveCheckedAt || 0));
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(preview.current);
    return () => observer.disconnect();
  }, []);
  // Decode replacement previews before changing the visible image. Refreshes
  // can finish out of order; an obsolete snapshot must never replace a newer
  // preview or clear the image that is already on screen.
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let pending = null;
    let loading = false;
    const cachedUrl = () => {
      const cached = previews.get(identity);
      return cached?.scope === scope ? cached.url : null;
    };
    const candidates = JSON.parse(candidatesKey);
    let index = 0;
    const next = () => {
      if (cancelled) return;
      if (index >= candidates.length) {
        loading = false;
        return;
      }
      const url = candidates[index++];
      // A decoded fallback is already usable. Retain it while retries probe
      // the preferred provider, without downloading that fallback again.
      if (url === cachedUrl()) {
        loading = false;
        return;
      }
      const image = new Image();
      pending = image;
      image.decoding = "async";
      image.onload = async () => {
        try {
          await image.decode();
          if (!cancelled) {
            const nextPreview = { url, scope };
            previews.set(identity, nextPreview);
            setReady(nextPreview);
            loading = false;
          }
        } catch {
          next();
        }
      };
      image.onerror = next;
      image.src = url;
    };
    const retry = () => {
      if (cancelled || loading || !candidates.length || candidates[0] === cachedUrl()) return;
      loading = true;
      index = 0;
      next();
    };
    retryPreview.current = retry;
    retry();
    return () => {
      cancelled = true;
      if (retryPreview.current === retry) retryPreview.current = null;
      if (pending) {
        pending.onload = null;
        pending.onerror = null;
      }
    };
  }, [candidatesKey, identity, previews, scope, visible]);
  // A fresh check of the preferred provider may recover a failed URL within the
  // same thumbnail minute. Identity enrichment and other channels' snapshots
  // cannot repeatedly retry it; no update interrupts an image still loading.
  useEffect(() => {
    retryPreview.current?.();
  }, [checkedAt]);
  const thumbnail = ready?.scope === scope ? ready.url : null;
  return thumbnail ? (
    <img ref={preview} src={thumbnail} alt="" loading="lazy" decoding="async" />
  ) : (
    <div ref={preview} className="rh-stream-placeholder rh-placeholder">
      <span>{streamer.name.slice(0, 1).toUpperCase()}</span>
      <RoundhouseIcon kind="play" size={28} />
    </div>
  );
}

const StreamerCard = memo(function StreamerCard({
  streamer,
  identity,
  previews,
  onOpen,
  onChannels,
  onCategory,
  onHide,
  hidePending,
  manuallyHidden,
  hiddenReason,
}) {
  const live = streamer.isLive ?? streamer.live;
  const reasonId = useId();
  return (
    <article className={`rh-streamer-card ${live ? "" : "rh-offline"}`}>
      <button
        className={`rh-channel ${live ? "" : "rh-offline"}`}
        onClick={() => onOpen(streamer)}
        aria-label={`${live ? "Watch" : "Open"} ${streamer.name}`}
        aria-describedby={hiddenReason ? reasonId : undefined}
      >
        <div className="rh-thumbnail">
          <StreamerPreview streamer={streamer} identity={identity} previews={previews} />
          {live ? (
            <span className="rh-live">
              LIVE {streamer.viewers != null && <span>· {compact.format(streamer.viewers)}</span>}
            </span>
          ) : (
            <span className="rh-offline-label">Offline</span>
          )}
          {hiddenReason && (
            <span id={reasonId} className="rh-card-hidden-reason" title={hiddenReason}>
              <RoundhouseIcon kind="hidden" size={14} /> {hiddenReason}
            </span>
          )}
          <span className="rh-thumbnail-play">
            <RoundhouseIcon kind="play" size={26} />
          </span>
        </div>
      </button>
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            className="rh-card-options"
            aria-label={`Options for ${streamer.name}`}
            title="Streamer options"
          >
            <RoundhouseIcon kind="more" size={18} />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="rh-card-menu" align="end" sideOffset={4}>
            <DropdownMenu.Item disabled={hidePending} onSelect={() => onHide(streamer, !manuallyHidden)}>
              <RoundhouseIcon kind={manuallyHidden ? "check" : "hidden"} size={16} />
              {manuallyHidden ? "Unhide streamer" : "Hide streamer"}
            </DropdownMenu.Item>
            <DropdownMenu.Item onSelect={() => onChannels(streamer)}>
              <RoundhouseIcon kind="link" size={16} /> Linked channels
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <div className="rh-card-details">
        <button
          className="rh-card-info rh-card-identity"
          aria-label={`Channels for ${streamer.name}`}
          title="Linked channels"
          onClick={() => onChannels(streamer)}
        >
          {streamer.avatar ? (
            <img className="rh-avatar" src={streamer.avatar} alt="" loading="lazy" />
          ) : (
            <span className="rh-avatar rh-initial">{streamer.name.slice(0, 1).toUpperCase()}</span>
          )}
          <div>
            <strong title={streamer.name}>{streamer.name}</strong>
            {streamer.title && <p title={streamer.title}>{streamer.title}</p>}
          </div>
        </button>
        {streamer.category && (
          <button
            type="button"
            className="rh-card-category"
            title={`Manage ${streamer.category}`}
            onClick={() => onCategory(streamer.category)}
          >
            {streamer.category}
          </button>
        )}
        <div className="rh-streamer-platforms" role="group" aria-label={`${streamer.name} linked platforms`}>
          {PLATFORM_REGISTRY.map((platform) => {
            const channel = streamer.channels.find((item) => item.platform === platform.id);
            const isLive = !!(channel?.isLive || channel?.live);
            return (
              <button
                key={platform.id}
                className="rh-platform-pill"
                data-inactive={!isLive}
                title={
                  channel
                    ? `${platform.label} · ${channel.name || channel.login} · ${isLive ? "Live" : "Offline"}`
                    : `Add ${platform.label} channel`
                }
                aria-label={`Channels for ${streamer.name} on ${platform.label}`}
                onClick={() => onChannels(streamer, channel ? undefined : platform.id)}
              >
                <PlatformLogo platform={platform.id} monochrome decorative />
              </button>
            );
          })}
        </div>
      </div>
    </article>
  );
});

export default function StreamerLibrary({
  streamers,
  visibility = EMPTY_LIBRARY_VISIBILITY,
  onVisibility,
  query,
  refreshing,
  updated,
  identityStatus,
  playbackPlatformPriority,
  onOpen,
  onAccounts,
  onChanged,
  multiviewButton,
  multiviewDrawer,
}) {
  const [platform, setPlatform] = useState("all");
  const [selectedIdentity, setSelectedIdentity] = useState(null);
  const [linkingPlatform, setLinkingPlatform] = useState(null);
  const [add, setAdd] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [category, setCategory] = useState(null);
  const [hidePending, setHidePending] = useState(false);
  const [hideError, setHideError] = useState("");
  const dialog = useRef(null);
  const previousCards = useRef([]);
  const previews = useRef(new Map());
  const cards = useMemo(() => reconcileLibraryCards(previousCards.current, streamers), [streamers]);
  useLayoutEffect(() => {
    previousCards.current = cards;
    const retained = new Set(cards.map(({ key }) => key));
    for (const key of previews.current.keys()) if (!retained.has(key)) previews.current.delete(key);
  }, [cards]);
  const overlayWindow = useVideoOverlay();
  useEffect(() => {
    if (add) dialog.current?.showModal();
    else dialog.current?.close();
  }, [add, overlayWindow]);
  const selectedStreamer = streamers.find((streamer) =>
    streamer.channels.some((channel) => channelKey(channel) === selectedIdentity),
  );
  const showChannels = (streamer, addPlatform) => {
    setSelectedIdentity(channelKey(streamer.channels[0]));
    setLinkingPlatform(addPlatform || null);
  };
  const openStreamer = (streamer) => onOpen(selectStream(streamer, undefined, playbackPlatformPriority));
  const { followed, live, hidden, offline } = useMemo(
    () => sectionLibraryCards(cards, query, platform, visibility),
    [cards, query, platform, visibility],
  );
  const hideStreamer = async (streamer, hide) => {
    setHidePending(true);
    setHideError("");
    try {
      onVisibility(await api.setStreamerHidden(streamer.id, hide));
    } catch (failure) {
      setHideError(failure.message);
    } finally {
      setHidePending(false);
    }
  };
  const grid = (entries) => (
    <div className="rh-grid">
      {entries.map(({ key, streamer, manuallyHidden, hiddenReason }) => (
        <StreamerCard
          key={key}
          identity={key}
          previews={previews.current}
          streamer={streamer}
          onOpen={openStreamer}
          onChannels={showChannels}
          onCategory={setCategory}
          onHide={hideStreamer}
          hidePending={hidePending}
          manuallyHidden={manuallyHidden}
          hiddenReason={hiddenReason}
        />
      ))}
    </div>
  );
  const visibleCount = followed.length + live.length;
  const close = () => {
    setAdd(false);
    setError("");
  };
  const act = async (callback) => {
    setPending(true);
    setError("");
    try {
      await callback();
      await onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setPending(false);
    }
  };
  return (
    <>
      <section>
        <div className="rh-library-bar">
          <div className="rh-library-controls">
            <div className="rh-library-filters" role="group" aria-label="Filter platforms">
              {[{ id: "all", label: "All platforms" }, ...PLATFORM_REGISTRY.filter((entry) => entry.follows)].map(
                ({ id: item, label }) => (
                  <button
                    className={`rhui-btn rhui-btn-sm ${platform === item ? "rhui-btn-neutral" : "rhui-btn-ghost"}`}
                    key={item}
                    aria-pressed={platform === item}
                    onClick={() => setPlatform(item)}
                  >
                    {item !== "all" && <PlatformLogo platform={item} monochrome decorative />}
                    {label}
                  </button>
                ),
              )}
            </div>
            <div className="rh-library-heading">
              <h2 className="rh-library-live">
                Live now <span>{visibleCount}</span>
              </h2>
              {multiviewButton}
            </div>
          </div>
          <div className="rh-library-actions">
            <span className="rh-last-sync">
              {refreshing
                ? "Syncing…"
                : updated
                  ? `Updated ${updated.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                  : ""}
              {identityStatus && (refreshing || updated) && " · "}
              <span role="status">{identityStatus}</span>
            </span>
            <button type="button" className="rhui-btn rhui-btn-sm rhui-btn-ghost" onClick={() => setCategory("")}>
              <RoundhouseIcon kind="filter" size={16} /> Categories
            </button>
            <button className="rhui-btn rhui-btn-sm rhui-btn-ghost rh-library-add" onClick={() => setAdd(true)}>
              <RoundhouseIcon kind="plus" size={16} />
              Add streamer
            </button>
          </div>
        </div>
        {multiviewDrawer}
        {hideError && (
          <p className="rh-account-error" role="alert">
            {hideError}
          </p>
        )}
        {followed.length > 0 && (
          <section className="rh-followed-categories" aria-label="Followed categories">
            <h3>Followed categories</h3>
            {grid(followed)}
          </section>
        )}
        {live.length > 0 && grid(live)}
        {!visibleCount && (
          <div className="rh-library-empty">
            <div className="rh-empty-icon">
              <RoundhouseIcon kind={streamers.length ? "play" : "accounts"} size={32} />
            </div>
            <h2>
              {refreshing
                ? "Loading streams…"
                : hidden.length
                  ? "No visible live streams"
                  : query
                    ? "No matching streams"
                    : streamers.length
                      ? "No live streams"
                      : "No streamers"}
            </h2>
            {query && !hidden.length && <p>Try another name or platform.</p>}
            {!streamers.length && !refreshing && (
              <div className="rh-empty-actions">
                <button className="rhui-btn rhui-btn-primary" onClick={onAccounts}>
                  <RoundhouseIcon kind="accounts" size={18} />
                  Link accounts
                </button>
                <button className="rhui-btn rhui-btn-ghost" onClick={() => setAdd(true)}>
                  Add a streamer
                </button>
              </div>
            )}
          </div>
        )}
      </section>
      {hidden.length > 0 && (
        <details className="rh-offline-section rh-hidden-section">
          <summary>
            <RoundhouseIcon kind="chevron" size={16} /> Hidden <span>{hidden.length}</span>
          </summary>
          {grid(hidden)}
        </details>
      )}
      {offline.length > 0 && (
        <details className="rh-offline-section">
          <summary>
            <RoundhouseIcon kind="chevron" size={16} /> Offline <span>{offline.length}</span>
          </summary>
          {grid(offline)}
        </details>
      )}
      <ModalOverlay>
        <CategoryRules
          open={category !== null}
          initialName={category ?? ""}
          streamers={streamers}
          rules={visibility.categoryRules}
          onChange={async (name, mode) => onVisibility(await api.setCategoryRule(name, mode))}
          onClose={() => setCategory(null)}
        />
        <dialog ref={dialog} className="rh-library-dialog" aria-label="Add streamer" onCancel={close} onClose={close}>
          <div className="rh-dialog-heading">
            <h2>Add streamer</h2>
            <button
              className="rhui-btn rhui-btn-ghost rhui-btn-square"
              aria-label="Close streamer dialog"
              onClick={close}
            >
              <RoundhouseIcon kind="close" />
            </button>
          </div>
          {add && (
            <ChannelSearch
              disabled={pending}
              onSelect={(channel) =>
                act(async () => {
                  await api.followChannel(channel.platform, channel.login);
                  close();
                })
              }
            />
          )}
          <p className="rh-dialog-intro">Saved locally.</p>
          {error && (
            <p className="rh-account-error" role="alert">
              {error}
            </p>
          )}
        </dialog>
        <StreamerChannels
          streamer={selectedStreamer}
          initialPlatform={linkingPlatform}
          streamers={streamers}
          onClose={() => {
            setSelectedIdentity(null);
            setLinkingPlatform(null);
          }}
          onChanged={onChanged}
          onSelectIdentity={setSelectedIdentity}
          onWatch={(streamer, channel) => onOpen(selectStream(streamer, channel))}
          onAccounts={onAccounts}
        />
      </ModalOverlay>
    </>
  );
}
