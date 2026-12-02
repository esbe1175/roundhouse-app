import { useEffect, useMemo, useRef, useState } from "react";
import { indexLibraryVisibility } from "../../shared/library-visibility.mjs";
import { MULTIVIEW_LIMIT } from "../../shared/multiview-layout.mjs";
import { playbackUpgrade, preferredPlaybackChannel } from "../../shared/platforms.mjs";

const loading = { status: "loading", mute: true, pause: false, volume: 80, qualities: [], quality: "auto" };
const sameChannel = (a, b) => a.platform === b.platform && (a.slug || a.login) === (b.slug || b.login);
const matchesChannel = (stream, channel) =>
  stream.platform === channel.platform &&
  (stream.platformChannelId ? String(stream.platformChannelId) === String(channel.id) : sameChannel(stream, channel));

// Native playback sessions belong to the deck, rather than to a particular
// tile. Moving a stream to Main or the mini player never restarts its player.
export default function useStreamDeck(api, library, primaryState, onError, settings = {}, visibility) {
  const [streams, setStreams] = useState([]),
    [mainId, setMainId] = useState("primary");
  const [watching, setWatching] = useState(false),
    [states, setStates] = useState({});
  const [adaptive, setAdaptive] = useState(false),
    [waiting, setWaiting] = useState({});
  const current = useRef([]),
    activeId = useRef("primary"),
    generation = useRef(0),
    stateRef = useRef({});
  const audioIntent = useRef(0);
  const pendingAudioRestore = useRef(null);
  const sourceRequests = useRef(new Map());
  const autoAttempts = useRef(new Map());
  const waitingRef = useRef({});
  const libraryVersion = useRef(0);
  const reviveRequests = useRef(new Map());
  const reviveAttempts = useRef(new Map());
  const knownSessions = useRef(new Set());
  const playedSessions = useRef(new Set());
  const autoAudioRestore = useRef(null);
  const categoryIsVisible = useMemo(() => {
    const { categoryMode } = indexLibraryVisibility(visibility);
    return (channel) => categoryMode(channel.category) !== "hide";
  }, [visibility]);
  const upgradeSource = (stream, playback) => {
    // A user can deliberately open a Hidden stream. Keep that source playing.
    if (!categoryIsVisible(stream)) return null;
    return playbackUpgrade(stream, stream.streamer.channels.filter(categoryIsVisible), {
      enabled: settings.autoSwitchPlatform,
      priority: settings.playbackPlatformPriority,
      state: playback,
    });
  };
  const updateWaiting = (next) => {
    waitingRef.current = next;
    setWaiting(next);
  };
  const resetWaiting = () => {
    updateWaiting({});
    reviveRequests.current.clear();
    reviveAttempts.current.clear();
    autoAudioRestore.current = null;
    knownSessions.current.clear();
    playedSessions.current.clear();
  };
  const update = (next) => {
    current.current = next;
    setStreams(next);
    const ids = new Set(next.map((stream) => stream.id));
    setStates((prior) => Object.fromEntries(Object.entries(prior).filter(([id]) => ids.has(id))));
  };
  const choose = (id) => {
    activeId.current = id;
    setMainId(id);
    void api.sessionMain(id).catch((error) => onError(error.message));
  };
  stateRef.current = { ...states, primary: primaryState };
  const playbackStatus = streams
    .map(({ id }) => {
      const value = stateRef.current[id];
      return `${id}:${value?.status}:${!!value?.pause}`;
    })
    .join("|");
  useEffect(
    () =>
      api.onSession((state) => {
        if (current.current.some((stream) => stream.id === state.id)) {
          knownSessions.current.add(state.id);
          setStates((prior) => ({ ...prior, [state.id]: state }));
        }
      }),
    [api],
  );
  useEffect(() => {
    libraryVersion.current++;
    // Refresh linked-channel metadata without opening or moving any native session.
    const next = current.current.map((stream) => {
      const streamer = library.find((item) => item.channels.some((channel) => matchesChannel(stream, channel)));
      const channel = streamer?.channels.find((item) => matchesChannel(stream, item));
      return channel
        ? {
            ...stream,
            ...channel,
            id: stream.id,
            slug: channel.login || channel.slug,
            name: streamer.name,
            streamerId: streamer.id,
            streamer,
            streamerChannels: streamer.channels,
          }
        : stream;
    });
    if (next.some((stream, index) => stream !== current.current[index])) {
      current.current = next;
      setStreams(next);
    }
  }, [library]);
  useEffect(() => {
    for (const stream of current.current) {
      if (
        sourceRequests.current.has(stream.id) ||
        reviveRequests.current.has(stream.id) ||
        waitingRef.current[stream.id]
      )
        continue;
      const upgrade = upgradeSource(stream, stateRef.current[stream.id]);
      if (!upgrade) {
        autoAttempts.current.delete(stream.id);
        continue;
      }
      const key = `${upgrade.platform}:${upgrade.login}:${JSON.stringify(settings.playbackPlatformPriority)}`;
      const previous = autoAttempts.current.get(stream.id);
      // Preview-only library events can arrive in bursts. A refused or failed
      // upgrade must not issue another playback lookup for every update.
      if (previous?.key === key && Date.now() - previous.time < 10000) continue;
      autoAttempts.current.set(stream.id, { key, time: Date.now() });
      void source(stream.id, "auto", true);
    }
  }, [library, settings.autoSwitchPlatform, settings.playbackPlatformPriority, playbackStatus, categoryIsVisible]);
  const state = (id) => stateRef.current[id] || loading;
  const roster = streams.map((stream) => ({
    ...stream,
    waiting: adaptive && !!waiting[stream.id],
    waitingReason: waiting[stream.id]?.phase,
  }));
  const selected = roster.find((stream) => stream.id === mainId) || null;
  const companions = roster.filter((stream) => stream.id !== mainId && !stream.waiting);
  const waitingCount = roster.filter((stream) => stream.waiting).length;
  const allOffline = !!roster.length && waitingCount === roster.length;
  const enrich = (channel) => {
    const streamer = channel.streamer ||
      library.find((item) => item.id === channel.streamerId) || {
        id: channel.streamerId || `${channel.platform}:${channel.slug || channel.login}`,
        name: channel.name,
        channels: channel.streamerChannels || [channel],
      };
    return {
      ...channel,
      platformChannelId: channel.platformChannelId || channel.id,
      slug: channel.slug || channel.login,
      name: streamer.name,
      streamerId: streamer.id,
      streamer,
      playbackSelection: channel.playbackSelection || channel.platform,
    };
  };
  const close = (id) => api.sessionClose(id);
  const run = async (action) => {
    try {
      return await action();
    } catch (error) {
      onError(error.message);
    }
  };
  const open = async (channel) => {
    if (
      current.current.some(
        (stream) =>
          stream.id === activeId.current && sameChannel(stream, channel) && state(stream.id).status !== "idle",
      )
    ) {
      const active = current.current.find((stream) => stream.id === activeId.current);
      const pendingSource = sourceRequests.current.has(active.id) || reviveRequests.current.has(active.id);
      sourceRequests.current.delete(active.id);
      reviveRequests.current.delete(active.id);
      update(
        current.current.map((stream) =>
          stream.id === activeId.current
            ? { ...stream, playbackSelection: channel.playbackSelection || channel.platform }
            : stream,
        ),
      );
      setWatching(true);
      if (pendingSource)
        await run(() => api.sessionSource(active.id, { platform: active.platform, login: active.slug }, false));
      return;
    }
    const existing = current.current.find(
      (stream) => sameChannel(stream, channel) && state(stream.id).status !== "idle",
    );
    const pendingSource =
      existing && (sourceRequests.current.has(existing.id) || reviveRequests.current.has(existing.id));
    const token = ++generation.current;
    setAdaptive(false);
    resetWaiting();
    sourceRequests.current.clear();
    autoAttempts.current.clear();
    const inheritAudio = pendingAudioRestore.current?.audioToken === audioIntent.current;
    const audioToken = ++audioIntent.current;
    pendingAudioRestore.current = null;
    const next = existing
      ? { ...existing, ...enrich(channel), id: existing.id }
      : { ...enrich(channel), id: "primary" };
    const previous = current.current;
    update([next]);
    knownSessions.current.add(next.id);
    choose(next.id);
    setWatching(true);
    await run(async () => {
      if (existing) {
        if (pendingSource)
          await api.sessionSource(existing.id, { platform: existing.platform, login: existing.slug }, false);
        const others = previous.filter((stream) => stream.id !== existing.id);
        const audible = inheritAudio || others.some((stream) => state(stream.id).mute === false);
        await Promise.all(others.map((stream) => close(stream.id)));
        if (token === generation.current && audioToken === audioIntent.current && audible)
          await api.sessionListen(existing.id);
      } else {
        await api.stop();
        if (token === generation.current && current.current.some((stream) => stream.id === next.id))
          await api.openPlatform(next.platform, next.slug);
      }
    });
  };
  const back = async () => {
    setWatching(false);
    void api.fullscreen(false);
  };
  const stop = () => {
    generation.current++;
    sourceRequests.current.clear();
    autoAttempts.current.clear();
    audioIntent.current++;
    pendingAudioRestore.current = null;
    setAdaptive(false);
    resetWaiting();
    update([]);
    setWatching(false);
    setStates({});
    void run(() => api.stop());
    void api.fullscreen(false);
  };
  const add = (channel) => {
    if (!current.current.length) return void open(channel);
    if (
      current.current.length >= MULTIVIEW_LIMIT ||
      current.current.some((stream) => sameChannel(stream, channel) || stream.streamerId === channel.streamerId)
    )
      return;
    const next = { ...enrich(channel), id: crypto.randomUUID() };
    setAdaptive(true);
    update([...current.current, next]);
    knownSessions.current.add(next.id);
    setStates((prior) => ({ ...prior, [next.id]: loading }));
    void run(() => api.sessionOpen(next.id, { platform: next.platform, login: next.slug }));
  };
  const source = async (id, selection, automatic = false) => {
    if (!automatic) autoAttempts.current.delete(id);
    const stream = current.current.find((item) => item.id === id);
    if (!stream) return;
    const pendingRevive = reviveRequests.current.has(id);
    if (!automatic && pendingRevive) {
      reviveRequests.current.delete(id);
      if (waitingRef.current[id])
        updateWaiting({ ...waitingRef.current, [id]: { phase: "offline", since: libraryVersion.current } });
    }
    const channels = stream.streamer.channels;
    const priority = settings.playbackPlatformPriority;
    const channel = automatic
      ? upgradeSource(stream, state(id))
      : selection === "auto"
        ? preferredPlaybackChannel(channels.filter(categoryIsVisible), { liveOnly: true, priority }) ||
          preferredPlaybackChannel(channels, { priority })
        : channels.find((item) => item.platform === selection);
    if (!channel) return;
    // Choosing Auto while its best source already plays still changes what is
    // saved and enables future upgrades without restarting the native player.
    const next = { ...enrich({ ...channel, streamer: stream.streamer }), id, playbackSelection: selection };
    if (sameChannel(stream, next) && !sourceRequests.current.has(id) && !pendingRevive) {
      update(current.current.map((item) => (item.id === id ? next : item)));
      return;
    }
    const request = Symbol("source");
    sourceRequests.current.set(id, request);
    const token = generation.current;
    try {
      const result = await api.sessionSource(id, { platform: next.platform, login: next.slug }, automatic);
      if (
        result?.switched &&
        token === generation.current &&
        sourceRequests.current.get(id) === request &&
        current.current.some((item) => item.id === id && sameChannel(item, stream))
      )
        update(current.current.map((item) => (item.id === id ? next : item)));
    } catch (error) {
      if (token === generation.current && sourceRequests.current.get(id) === request) onError(error.message);
    } finally {
      if (sourceRequests.current.get(id) === request) sourceRequests.current.delete(id);
    }
  };
  const openGroup = async (channels) => {
    if (!channels.length || channels.length > MULTIVIEW_LIMIT || !channels.some((channel) => channel.isMain)) return;
    const token = ++generation.current;
    resetWaiting();
    setAdaptive(channels.length > 1);
    sourceRequests.current.clear();
    autoAttempts.current.clear();
    const audioToken = ++audioIntent.current;
    pendingAudioRestore.current = null;
    const ordered = [...channels].sort((a, b) => Number(b.isMain) - Number(a.isMain));
    const next = ordered.map((channel, index) => ({ ...enrich(channel), id: index ? crypto.randomUUID() : "primary" }));
    update([]);
    setWatching(false);
    await api.stop();
    if (token !== generation.current) return;
    update(next);
    knownSessions.current.add("primary");
    updateWaiting(
      Object.fromEntries(
        next
          .filter((stream) => !stream.metadataStale && stream.isLive === false && !stream.live)
          .map((stream) => [stream.id, { phase: "offline", since: libraryVersion.current }]),
      ),
    );
    activeId.current = "primary";
    setMainId("primary");
    setStates(Object.fromEntries(next.map((stream) => [stream.id, loading])));
    setWatching(true);
    // Establish Main before opening the other muted sessions; each resolves its
    // own platform stream in the main process, without waiting for another tile.
    await api.sessionMain("primary");
    if (token !== generation.current) return;
    const results = await Promise.allSettled(
      next.map((stream, index) => {
        knownSessions.current.add(stream.id);
        return index
          ? api.sessionOpen(stream.id, { platform: stream.platform, login: stream.slug })
          : api.openPlatform(stream.platform, stream.slug);
      }),
    );
    if (token === generation.current) {
      const failures = results.filter((result) => result.status === "rejected");
      if (failures.length) onError(failures.map((result) => result.reason.message).join(" · "));
      if (results[0].status === "fulfilled" && audioIntent.current === audioToken && settings.volume !== 0) {
        const audible = current.current.find((stream) => stream.id === activeId.current);
        if (audible && !waitingRef.current[audible.id]) await api.sessionListen(audible.id);
        else autoAudioRestore.current = { audioToken };
      }
    }
  };
  const control = (action, value, id = activeId.current) => {
    if (action === "mute" || action === "volume") audioIntent.current++;
    return run(() => (id === "primary" ? api.control(action, value) : api.sessionControl(id, action, value)));
  };
  const promote = (id) => {
    if (waitingRef.current[id] || !current.current.some((stream) => stream.id === id)) return;
    audioIntent.current++;
    choose(id);
    void run(() => api.sessionListen(id));
  };
  const remove = async (id) => {
    const removed = current.current.find((stream) => stream.id === id);
    if (!removed) return;
    sourceRequests.current.delete(id);
    autoAttempts.current.delete(id);
    reviveRequests.current.delete(id);
    reviveAttempts.current.delete(id);
    knownSessions.current.delete(id);
    playedSessions.current.delete(id);
    const nextWaiting = { ...waitingRef.current };
    delete nextWaiting[id];
    updateWaiting(nextWaiting);
    const remaining = current.current.filter((stream) => stream.id !== id);
    if (!remaining.length) {
      stop();
      return;
    }
    const wasMain = id === activeId.current,
      audible = state(id).mute === false;
    const token = generation.current,
      audioToken = wasMain || audible ? ++audioIntent.current : audioIntent.current;
    const replacement = wasMain
      ? remaining.find((stream) => !waitingRef.current[stream.id]) || remaining[0]
      : remaining.find((stream) => stream.id === activeId.current);
    if (replacement && (wasMain || audible)) pendingAudioRestore.current = { id: replacement.id, audioToken };
    if (replacement) choose(replacement.id);
    update(remaining);
    await run(async () => {
      await close(id);
      if (
        replacement &&
        (wasMain || audible) &&
        token === generation.current &&
        audioToken === audioIntent.current &&
        activeId.current === replacement.id &&
        current.current.some((stream) => stream.id === replacement.id)
      )
        if (!waitingRef.current[replacement.id]) await api.sessionListen(replacement.id);
        else autoAudioRestore.current = { audioToken };
    });
    if ((wasMain || audible) && pendingAudioRestore.current?.audioToken === audioToken)
      pendingAudioRestore.current = null;
    setStates((prior) => {
      const next = { ...prior };
      delete next[id];
      return next;
    });
  };
  useEffect(() => {
    for (const stream of current.current)
      if (state(stream.id).status === "playing") playedSessions.current.add(stream.id);
    if (!adaptive) return;
    const next = { ...waitingRef.current };
    let changed = false;
    for (const stream of current.current) {
      const playback = state(stream.id);
      if (playback.status === "offline" && !next[stream.id]) {
        next[stream.id] = { phase: "offline", since: libraryVersion.current };
        changed = true;
        if (playedSessions.current.has(stream.id) && playback.mute === false && playback.volume !== 0)
          autoAudioRestore.current = { audioToken: audioIntent.current };
      } else if (
        next[stream.id] &&
        !reviveRequests.current.has(stream.id) &&
        ["playing", "error", "reconnecting"].includes(playback.status)
      ) {
        delete next[stream.id];
        if (playback.status === "playing") reviveAttempts.current.delete(stream.id);
        changed = true;
      }
    }
    if (changed) updateWaiting(next);
    // Keep the current Main when a stream returns. Only a hidden Main needs a
    // replacement, chosen from existing sessions without reopening playback.
    const available = current.current.filter((stream) => !next[stream.id] && knownSessions.current.has(stream.id));
    const active = current.current.find((stream) => stream.id === activeId.current);
    const replacement = next[activeId.current]
      ? available.find((stream) => state(stream.id).status === "playing") || available[0]
      : active;
    if (replacement && replacement.id !== activeId.current) choose(replacement.id);
    const restore = autoAudioRestore.current;
    if (replacement && !next[replacement.id] && restore) {
      autoAudioRestore.current = null;
      if (restore.audioToken === audioIntent.current) {
        const token = generation.current;
        void run(async () => {
          if (
            token === generation.current &&
            restore.audioToken === audioIntent.current &&
            activeId.current === replacement.id &&
            !waitingRef.current[replacement.id]
          )
            await api.sessionListen(replacement.id);
        });
      }
    }
  }, [adaptive, playbackStatus, streams, waiting]);
  useEffect(() => {
    if (!adaptive || !api.sessionRevive) return;
    for (const stream of current.current) {
      const hidden = waitingRef.current[stream.id];
      if (
        !hidden ||
        hidden.since >= libraryVersion.current ||
        state(stream.id).status !== "offline" ||
        sourceRequests.current.has(stream.id) ||
        reviveRequests.current.has(stream.id)
      )
        continue;
      const streamer = library.find((item) => item.channels.some((channel) => matchesChannel(stream, channel)));
      const channels = streamer?.channels.filter((channel) => !channel.metadataStale) || [];
      const channel =
        stream.playbackSelection === "auto"
          ? preferredPlaybackChannel(
              channels.filter((item) => categoryIsVisible(item) || matchesChannel(stream, item)),
              { liveOnly: true, priority: settings.playbackPlatformPriority },
            )
          : channels.find((channel) => matchesChannel(stream, channel) && (channel.isLive || channel.live));
      if (!channel) continue;
      const previous = reviveAttempts.current.get(stream.id);
      if (previous && Date.now() - previous < 10000) continue;
      reviveAttempts.current.set(stream.id, Date.now());
      const request = Symbol("revive");
      const token = generation.current;
      reviveRequests.current.set(stream.id, request);
      updateWaiting({ ...waitingRef.current, [stream.id]: { phase: "returning", since: libraryVersion.current } });
      void (async () => {
        try {
          const result = await api.sessionRevive(stream.id, {
            platform: channel.platform,
            login: channel.login || channel.slug,
          });
          if (token !== generation.current || reviveRequests.current.get(stream.id) !== request) return;
          if (result?.revived && current.current.some((item) => item.id === stream.id && sameChannel(item, stream))) {
            const next = {
              ...enrich({ ...channel, streamer }),
              id: stream.id,
              playbackSelection: stream.playbackSelection,
            };
            update(current.current.map((item) => (item.id === stream.id ? next : item)));
          }
        } catch (error) {
          if (token === generation.current && reviveRequests.current.get(stream.id) === request) onError(error.message);
        } finally {
          if (reviveRequests.current.get(stream.id) === request) {
            reviveRequests.current.delete(stream.id);
            if (waitingRef.current[stream.id])
              updateWaiting({
                ...waitingRef.current,
                [stream.id]: { ...waitingRef.current[stream.id], phase: "offline" },
              });
          }
        }
      })();
    }
  }, [adaptive, library, waiting, settings.playbackPlatformPriority, categoryIsVisible]);
  return {
    streams: roster,
    adaptive,
    waitingCount,
    liveCount: roster.filter(
      (stream) =>
        !stream.waiting &&
        (state(stream.id).status === "playing" || (!stream.metadataStale && (stream.isLive || stream.live))),
    ).length,
    allOffline,
    selected,
    companions,
    watching,
    state,
    player: selected ? state(selected.id) : primaryState,
    open,
    openGroup,
    source,
    back,
    resume: () => {
      if (current.current.length) {
        setWatching(true);
        void api.sessionMain(activeId.current).catch((error) => onError(error.message));
      }
    },
    stop,
    add,
    control,
    promote,
    remove,
    mute: (id) => {
      if (!current.current.some((stream) => stream.id === id)) return;
      if (!state(id).mute) return control("mute", undefined, id);
      audioIntent.current++;
      return run(() => api.sessionListen(id));
    },
  };
}
