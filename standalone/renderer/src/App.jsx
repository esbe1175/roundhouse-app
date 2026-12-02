import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import AccountsPanel from "./components/AccountsPanel";
import StreamerLibrary, { selectStream } from "./components/StreamerLibrary";
import SettingsPanel from "./components/SettingsPanel";
import PlayerView from "./components/PlayerView";
import WatchLayout from "./components/WatchLayout";
import MultiviewPanel from "./components/MultiviewPanel";
import MultiviewGroups from "./components/MultiviewGroups";
import useStreamDeck from "./useStreamDeck";
import StreamChat from "./components/StreamChat";
import Icon from "./components/Icon";
import PlatformIcon from "./components/PlatformIcon";
import PlatformSelector from "./components/PlatformSelector";
import { getVideoOverlayWindow, ModalOverlay } from "./components/VideoOverlay";
import StreamerChannels from "./components/StreamerChannels";
import useViewerActivity from "./useViewerActivity";
import useSeparatorHover from "./useSeparatorHover";
import { channelKey, PLATFORM_REGISTRY } from "../../shared/platforms.mjs";
import { creatorChatChannels } from "../../shared/creator-identities.mjs";
import { ACCENT_DEFAULT, accentForeground } from "../../shared/accent.mjs";
import { multiviewChannelKey, multiviewGroupChannel, resolveMultiviewGroup } from "../../shared/multiview-groups.mjs";
import { watchTitle } from "../../shared/watch-title.mjs";

const api = window.roundhouse;
const idle = { status: "idle", pause: false, mute: false, volume: 80, qualities: [], quality: "auto" };
export default function App() {
  const [accounts, setAccounts] = useState([]),
    [streamers, setStreamers] = useState([]),
    [libraryVisibility, setLibraryVisibility] = useState(undefined),
    [ready, setReady] = useState(false);
  const [accountsOpen, setAccountsOpen] = useState(false),
    [settingsOpen, setSettingsOpen] = useState(false),
    [settings, setSettings] = useState({ chatWidth: 360 });
  const [query, setQuery] = useState(""),
    [error, setError] = useState(""),
    [identityStatus, setIdentityStatus] = useState(""),
    [refreshing, setRefreshing] = useState(false),
    [updated, setUpdated] = useState(null);
  const [nativePlayer, setNativePlayer] = useState(idle);
  const [fullscreen, setFullscreen] = useState(false),
    [cinema, setCinema] = useState(false),
    [chatWidth, setChatWidth] = useState(360),
    [viewport, setViewport] = useState(window.innerWidth);
  const [multiviewOpen, setMultiviewOpen] = useState(false),
    [alignment, setAlignment] = useState("left"),
    [mainRatio, setMainRatio] = useState(0.65);
  const [linkingChannel, setLinkingChannel] = useState(null);
  const [groups, setGroups] = useState([]),
    [groupBusy, setGroupBusy] = useState(false),
    [groupsOpen, setGroupsOpen] = useState(false);
  const [activeGroupName, setActiveGroupName] = useState("");
  const groupLock = useRef(false);
  const groupIntent = useRef(0);
  const deck = useStreamDeck(api, streamers, nativePlayer, setError, settings, libraryVisibility);
  const { selected, companions, watching, player } = deck;
  const title = watchTitle({
    watching,
    streams: deck.streams,
    mainId: selected?.id,
    groupName: activeGroupName,
    liveCount: deck.liveCount,
  });
  const activeChatChannels = useMemo(
    () => creatorChatChannels(selected?.streamer.channels, selected),
    [selected?.streamer.channels, selected?.platform, selected?.login, selected?.slug],
  );
  const refreshLock = useRef(null),
    nativeDoubleClick = useRef(new Map()),
    divider = useRef(null),
    search = useRef(null),
    stage = useRef(null),
    heading = useRef(null);
  const obscured = accountsOpen || settingsOpen || multiviewOpen || Boolean(linkingChannel);
  const chatHover = useSeparatorHover(watching && !!selected && !obscured && !(fullscreen && !cinema));
  const linkingStreamer = streamers.find((streamer) =>
    streamer.channels.some((channel) => channelKey(channel) === linkingChannel?.identity),
  );
  useLayoutEffect(() => {
    const accent = settings.accentColor || ACCENT_DEFAULT;
    document.documentElement.style.setProperty("--text-accent", accent);
    document.documentElement.style.setProperty("--color-primary-content", accentForeground(accent));
  }, [settings.accentColor]);
  const activity = useViewerActivity(
    stage,
    [
      { ...player, id: selected?.id || "primary" },
      ...companions.map((stream) => ({ ...deck.state(stream.id), id: stream.id })),
    ],
    watching && !obscured,
  );
  const updateLibrary = useCallback((data) => {
    const { identities, ...errors } = data.errors || {};
    setStreamers(data.streamers);
    setLibraryVisibility(data.visibility);
    setUpdated(new Date());
    setError(Object.values(errors).filter(Boolean).join(" · "));
    setIdentityStatus(identities || "");
  }, []);
  const refresh = useCallback(() => {
    if (refreshLock.current) return refreshLock.current;
    setRefreshing(true);
    const pending = (async () => {
      try {
        const data = await api.library();
        updateLibrary(data);
        return data.streamers;
      } catch (failure) {
        setError(failure.message);
        return null;
      } finally {
        refreshLock.current = null;
        setRefreshing(false);
      }
    })();
    refreshLock.current = pending;
    return pending;
  }, [updateLibrary]);
  useEffect(() => {
    let active = true;
    const unsubscribers = [
      api.onPlayer(setNativePlayer),
      api.onFullscreen((value) => {
        setFullscreen(value);
        if (!value) setCinema(false);
      }),
      api.onAccounts((value) => {
        setAccounts(value);
        void refresh();
      }),
      api.onSettings(setSettings),
      api.onLibrary?.((data) => {
        if (active) updateLibrary(data);
      }),
    ];
    void Promise.all([api.accounts(), api.settings(), api.multiviewGroups()])
      .then(([value, prefs, savedGroups]) => {
        if (!active) return;
        setAccounts(value);
        setSettings(prefs);
        setGroups(savedGroups);
        setChatWidth(prefs.chatWidth || 360);
        setAlignment(prefs.multiviewAlignment || "left");
        setMainRatio(prefs.multiviewRatio || 0.65);
        setReady(true);
      })
      .catch((failure) => {
        if (active) {
          setError(failure.message);
          setReady(true);
        }
      });
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => {
      active = false;
      unsubscribers.forEach((unsubscribe) => unsubscribe?.());
      window.removeEventListener("resize", resize);
    };
  }, [refresh, updateLibrary]);
  useEffect(() => {
    if (!ready || (watching && !settings.autoSwitchPlatform && !deck.adaptive)) return;
    const refreshVisible = () => {
      if (!document.hidden) void refresh();
    };
    refreshVisible();
    const timer = setInterval(refreshVisible, settings.autoSwitchPlatform || deck.adaptive ? 15000 : 60000);
    window.addEventListener("focus", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [ready, watching, settings.autoSwitchPlatform, deck.adaptive, refresh]);
  useEffect(() => {
    document.title = title;
  }, [title]);
  const act = useCallback(async (callback) => {
    try {
      return await callback();
    } catch (failure) {
      setError(failure.message);
    }
  }, []);
  const control = (action, value, id) => deck.control(action, value, id);
  const open = async (channel) => {
    groupIntent.current++;
    setError("");
    setMultiviewOpen(false);
    setGroupsOpen(false);
    setActiveGroupName("");
    await deck.open(channel);
  };
  const notificationOpen = useRef(open);
  notificationOpen.current = open;
  useEffect(() => {
    if (!ready || !api.takeNotification) return;
    const consume = () => {
      void api
        .takeNotification()
        .then((channel) => {
          if (channel) return notificationOpen.current(channel);
        })
        .catch((failure) => setError(failure.message));
    };
    const unsubscribe = api.onNotification?.(consume);
    consume();
    return unsubscribe;
  }, [ready]);
  const back = () => {
    groupIntent.current++;
    setMultiviewOpen(false);
    if (watching) setGroupsOpen(false);
    if (!watching) void refresh();
    void deck.back();
  };
  const stop = () => {
    groupIntent.current++;
    setMultiviewOpen(false);
    setActiveGroupName("");
    deck.stop();
  };
  const changeSettings = (patch) => void act(async () => setSettings(await api.saveSettings(patch)));
  const saveGroup = async (name) => {
    const intent = groupIntent.current;
    const channels = [selected, ...deck.streams.filter((stream) => stream.id !== selected?.id)]
      .filter(Boolean)
      .map(multiviewGroupChannel);
    const saved = await api.saveMultiviewGroup({
      name,
      channels,
      main: multiviewChannelKey(channels[0]),
      alignment,
      ratio: mainRatio,
    });
    setGroups(saved);
    if (intent === groupIntent.current) setActiveGroupName(name);
  };
  const openGroup = async (group) => {
    if (groupLock.current) return;
    groupLock.current = true;
    const intent = ++groupIntent.current;
    setGroupBusy(true);
    setError("");
    setAlignment(group.alignment);
    setMainRatio(group.ratio);
    setMultiviewOpen(false);
    try {
      const { entries } = api.multiviewGroupSources
        ? await api.multiviewGroupSources(group.id)
        : resolveMultiviewGroup(group, (await refresh()) || streamers, settings.playbackPlatformPriority);
      if (intent !== groupIntent.current) return;
      const missing = entries.filter((entry) => entry.missing);
      if (missing.length)
        throw new Error(`Add ${missing.map((entry) => entry.name).join(", ")} to Following before opening this group.`);
      const refreshed = new Map(
        entries.filter((entry) => entry.streamer).map((entry) => [entry.streamer.id, entry.streamer]),
      );
      setStreamers((previous) => previous.map((streamer) => refreshed.get(streamer.id) || streamer));
      setActiveGroupName(group.name);
      await deck.openGroup(entries);
      setGroupsOpen(false);
    } catch (failure) {
      setError(failure.message);
    } finally {
      groupLock.current = false;
      setGroupBusy(false);
    }
  };
  const addPlatform = (platform) => {
    if (selected?.streamer.channels[0])
      setLinkingChannel({ identity: channelKey(selected.streamer.channels[0]), platform });
  };
  useEffect(() => {
    const count = player.videoDoubleClick || 0;
    const id = selected?.id || "primary";
    if (count <= (nativeDoubleClick.current.get(id) || 0)) return;
    nativeDoubleClick.current.set(id, count);
    if (watching && !obscured) void api.fullscreen(!fullscreen);
  }, [player.videoDoubleClick, selected?.id, watching, fullscreen, obscured]);
  const resizeChat = (value) => {
    const next = Math.max(260, Math.min(value, viewport - 470));
    setChatWidth(next);
  };
  useEffect(() => {
    const keys = (event) => {
      const dialogOpen =
        document.querySelector("dialog[open]") || getVideoOverlayWindow()?.document.querySelector("dialog[open]");
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" && !dialogOpen) {
        event.preventDefault();
        if (watching) back();
        requestAnimationFrame(() => search.current?.focus());
        return;
      }
      if (event.key === "Escape" && fullscreen && !dialogOpen) {
        void api.fullscreen(false);
        return;
      }
      if (
        !watching ||
        event.defaultPrevented ||
        event.target.closest('input,textarea,button,select,[contenteditable],[role="dialog"],dialog')
      )
        return;
      if (event.key === "m") control("mute");
      if (event.key === "f") void api.fullscreen(!fullscreen);
    };
    window.addEventListener("keydown", keys);
    const overlayKeys = (event) => keys(event.detail);
    window.addEventListener("roundhouse:overlay-key", overlayKeys);
    return () => {
      window.removeEventListener("keydown", keys);
      window.removeEventListener("roundhouse:overlay-key", overlayKeys);
    };
  }, [watching, fullscreen, player]);
  const currentWidth = Math.max(260, Math.min(chatWidth, viewport - 470));
  const accountError = accounts.some(
    (entry) =>
      entry.status !== "unconfigured" &&
      (entry.error || entry.requiresLogin || ["expired", "error"].includes(entry.status)),
  );
  const watchHeading = selected && (
    <div
      ref={heading}
      className={`rh-watch-heading ${activity.visible ? "is-visible" : ""}`}
      aria-hidden={!activity.visible}
      inert={!activity.visible ? "" : undefined}
    >
      <button className="rhui-btn rhui-btn-ghost rhui-btn-sm" aria-label="Following" title="Following" onClick={back}>
        <Icon kind="back" size={16} />
        <span>Following</span>
      </button>
      <div className="rh-stream-heading">
        <strong title={selected.name}>{selected.name}</strong>
        <small>{selected.title}</small>
      </div>
      <PlatformSelector
        ariaLabel="Watch platform"
        value={selected.playbackSelection || selected.platform}
        options={[
          {
            value: "auto",
            label: "Auto",
            iconPlatform: selected.platform,
            title: "Choose the best live source using playback priority",
          },
          ...PLATFORM_REGISTRY.map((platform) => {
            const channel = selected.streamer.channels.find((item) => item.platform === platform.id);
            return {
              value: platform.id,
              label: platform.label,
              inactive: !channel || !(channel.isLive || channel.live),
              title: !channel ? `Add ${platform.label} channel` : undefined,
            };
          }),
        ]}
        onChange={(value) => {
          if (value === "auto") void deck.source(selected.id, value);
          else if (
            selected.streamer.channels.some((channel) => channel.platform === value) &&
            PLATFORM_REGISTRY.find((platform) => platform.id === value)?.playback
          )
            void deck.source(selected.id, value);
          else addPlatform(value);
        }}
        size="xs"
      />
      <div className="rh-multiview-control">
        <button
          className="rhui-btn rhui-btn-ghost rhui-btn-sm"
          aria-label="Open multiview"
          title="Multiview"
          onClick={() => {
            setError("");
            setMultiviewOpen(true);
          }}
        >
          <Icon kind={deck.streams.length > 1 ? "edit" : "plus"} size={17} />
          <span>Multiview</span>
        </button>
        {deck.waitingCount > 0 && (
          <span
            className="rh-multiview-offline-count"
            role="status"
            title="Offline streams return automatically when they go live."
          >
            {deck.waitingCount} offline
          </span>
        )}
      </div>
    </div>
  );
  return (
    <div
      className={`rh-app ${fullscreen ? "is-fullscreen" : ""}`}
      style={{
        "--text-accent": settings.accentColor || ACCENT_DEFAULT,
        "--color-primary-content": accentForeground(settings.accentColor || ACCENT_DEFAULT),
      }}
    >
      {!fullscreen && (
        <header className="rh-titlebar">
          <span className="rh-brand">
            <span className="rh-brand-mark" aria-hidden="true" />
            Roundhouse
          </span>
          {watching && selected && (
            <span className="rh-title-stream" title={title}>
              {title.replace(/ — Roundhouse$/, "")}
            </span>
          )}
          <div className="rh-title-actions">
            <button aria-label="Linked accounts" onClick={() => setAccountsOpen(true)}>
              <Icon kind="accounts" size={17} />
              <span>Accounts</span>
              {accountError && (
                <span className="rh-account-alert" aria-label="Account authentication error">
                  <Icon kind="warning" size={12} />
                </span>
              )}
            </button>
            <button aria-label="Settings" onClick={() => setSettingsOpen(true)}>
              <Icon kind="settings" size={17} />
            </button>
          </div>
          <div className="rh-window-controls">
            <button aria-label="Minimize" onClick={() => api.minimize()}>
              <Icon kind="minus" size={14} />
            </button>
            <button aria-label="Maximize" onClick={() => api.maximize()}>
              <Icon kind="square" size={12} />
            </button>
            <button aria-label="Close" onClick={() => api.close()}>
              <Icon kind="close" size={14} />
            </button>
          </div>
        </header>
      )}
      <ModalOverlay>
        <AccountsPanel
          open={accountsOpen}
          accounts={accounts}
          onClose={() => setAccountsOpen(false)}
          onChanged={async () => {
            setAccounts(await api.accounts());
            await refresh();
          }}
        />
        <SettingsPanel
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          settings={settings}
          player={player}
          onChange={changeSettings}
          onPlayer={control}
        />
        <StreamerChannels
          streamer={linkingStreamer}
          streamers={streamers}
          initialPlatform={linkingChannel?.platform}
          onClose={() => setLinkingChannel(null)}
          onChanged={refresh}
          onSelectIdentity={(identity) => setLinkingChannel((current) => (current ? { ...current, identity } : null))}
          onWatch={(streamer, platform) => void open(selectStream(streamer, platform))}
          onAccounts={() => setAccountsOpen(true)}
        />
        <MultiviewPanel
          open={multiviewOpen}
          onClose={() => setMultiviewOpen(false)}
          primary={selected ? { ...selected, state: player } : null}
          companions={deck.streams
            .filter((stream) => stream.id !== selected?.id)
            .map((stream) => ({ ...stream, state: deck.state(stream.id) }))}
          streamers={streamers}
          alignment={alignment}
          error={error}
          onAlignment={(value) => {
            setAlignment(value);
            changeSettings({ multiviewAlignment: value });
          }}
          onAdd={deck.add}
          onSource={deck.source}
          playbackPlatformPriority={settings.playbackPlatformPriority}
          onMute={deck.mute}
          onPromote={deck.promote}
          onRemove={(id) => {
            if (deck.streams.length < 2) setMultiviewOpen(false);
            void deck.remove(id);
          }}
          onSaveGroup={saveGroup}
        />
      </ModalOverlay>
      <div className="rh-workspace">
        {!fullscreen && (
          <nav className="rh-rail" aria-label="Roundhouse">
            <button
              className={!watching ? "active" : ""}
              title="Following"
              aria-label="Following library"
              onClick={back}
            >
              <Icon kind="community" />
            </button>
            <span />
          </nav>
        )}
        {!ready ? (
          <main className="rh-loading" role="status">
            Opening Roundhouse…
          </main>
        ) : (
          <>
            {!watching && (
              <main className="rh-overview">
                <div className="rh-overview-heading">
                  <h1>Following</h1>
                  <label className="rh-overview-search">
                    <Icon kind="search" size={18} />
                    <input
                      ref={search}
                      aria-label="Find in library"
                      placeholder="Find a streamer…"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                    />
                    <kbd>Ctrl K</kbd>
                  </label>
                  <button
                    className="rhui-btn rhui-btn-ghost rhui-btn-sm"
                    disabled={refreshing}
                    onClick={refresh}
                    aria-label="Refresh"
                  >
                    <Icon kind="refresh" size={17} />
                    {refreshing ? "Refreshing…" : "Refresh"}
                  </button>
                </div>
                {error && (
                  <div className="rh-error" role="alert">
                    <span>{error}</span>
                    <button onClick={() => setAccountsOpen(true)}>Accounts</button>
                    <button aria-label="Dismiss error" onClick={() => setError("")}>
                      <Icon kind="close" size={14} />
                    </button>
                  </div>
                )}
                <StreamerLibrary
                  streamers={streamers}
                  visibility={libraryVisibility}
                  onVisibility={setLibraryVisibility}
                  query={query}
                  refreshing={refreshing}
                  updated={updated}
                  identityStatus={identityStatus}
                  playbackPlatformPriority={settings.playbackPlatformPriority}
                  onOpen={open}
                  onAccounts={() => setAccountsOpen(true)}
                  onChanged={refresh}
                  multiviewButton={
                    groups.length > 0 && (
                      <button
                        type="button"
                        className="rh-multiview-groups-toggle"
                        aria-label="Multiview groups"
                        aria-expanded={groupsOpen}
                        aria-controls="rh-multiview-groups-panel"
                        onClick={() => setGroupsOpen((value) => !value)}
                      >
                        <Icon kind="view-grid" size={16} />
                        <span>Multiview groups</span>
                        <small>{groups.length}</small>
                        <Icon kind="chevron" size={14} />
                      </button>
                    )
                  }
                  multiviewDrawer={
                    groupsOpen &&
                    groups.length > 0 && (
                      <MultiviewGroups
                        groups={groups}
                        streamers={streamers}
                        playbackPlatformPriority={settings.playbackPlatformPriority}
                        busy={groupBusy}
                        onOpen={(group) => void openGroup(group)}
                        onRemove={(id) =>
                          void act(async () => {
                            const remaining = await api.removeMultiviewGroup(id);
                            setGroups(remaining);
                            if (!remaining.length) setGroupsOpen(false);
                          })
                        }
                      />
                    )
                  }
                />
                {selected && (
                  <div className="rh-mini-player">
                    <button className="rh-mini-label" onClick={deck.resume}>
                      <PlatformIcon platform={selected.platform} monochrome />
                      {selected.name}
                      <Icon kind="expand" size={15} />
                    </button>
                    <button className="rh-mini-close" aria-label="Close mini player" onClick={stop}>
                      <Icon kind="close" size={14} />
                    </button>
                    {deck.allOffline ? (
                      <div className="rh-mini-waiting" role="status">
                        Waiting for streams
                      </div>
                    ) : (
                      <PlayerView
                        api={api}
                        sessionId={selected.id === "primary" ? undefined : selected.id}
                        player={player}
                        mini
                        obscured={obscured}
                        onControl={control}
                        onResume={deck.resume}
                      />
                    )}
                  </div>
                )}
              </main>
            )}
            {selected && (
              <main className="rh-watch" hidden={!watching}>
                <section
                  className="rh-stage"
                  ref={stage}
                  data-controls-visible={activity.visible}
                  onFocusCapture={activity.wake}
                >
                  {error && (
                    <div className="rh-error" role="alert">
                      {error}
                      <button aria-label="Dismiss error" onClick={() => setError("")}>
                        <Icon kind="close" size={14} />
                      </button>
                    </div>
                  )}
                  <WatchLayout
                    main={selected}
                    companions={companions}
                    allOffline={deck.allOffline}
                    player={player}
                    state={deck.state}
                    api={api}
                    alignment={alignment}
                    ratio={mainRatio}
                    obscured={obscured}
                    fullscreen={fullscreen}
                    onControl={control}
                    cinema={cinema}
                    controlsVisible={activity.visible}
                    heading={watchHeading}
                    headingRef={heading}
                    onPromote={deck.promote}
                    suspended={!watching}
                    onRatio={(value, commit) => {
                      setMainRatio(value);
                      if (commit) changeSettings({ multiviewRatio: value });
                    }}
                    onFullscreen={() => {
                      if (fullscreen && !cinema) void api.fullscreen(false);
                      else {
                        setCinema(false);
                        void api.fullscreen(true);
                      }
                    }}
                    onCinema={() => {
                      if (fullscreen && cinema) void api.fullscreen(false);
                      else {
                        setCinema(true);
                        void api.fullscreen(true);
                      }
                    }}
                  />
                </section>
                <>
                  <div
                    ref={chatHover.ref}
                    className="rh-chat-divider"
                    data-hovered={chatHover.hovered}
                    data-dragging={chatHover.dragging}
                    role="separator"
                    aria-label="Chat width"
                    aria-orientation="vertical"
                    aria-valuenow={currentWidth}
                    aria-valuemin={260}
                    aria-valuemax={viewport - 470}
                    tabIndex={0}
                    hidden={fullscreen && !cinema}
                    onPointerDown={(event) => {
                      if (event.button !== 0) return;
                      divider.current = { x: event.clientX, width: currentWidth };
                      event.currentTarget.setPointerCapture(event.pointerId);
                      chatHover.beginDrag(event);
                    }}
                    onPointerEnter={chatHover.move}
                    onPointerLeave={chatHover.move}
                    onPointerMove={(event) => {
                      chatHover.move(event);
                      if (divider.current && event.currentTarget.hasPointerCapture(event.pointerId))
                        resizeChat(divider.current.width + divider.current.x - event.clientX);
                    }}
                    onLostPointerCapture={() => {
                      divider.current = null;
                      chatHover.endDrag();
                      changeSettings({ chatWidth: currentWidth });
                    }}
                    onPointerCancel={(event) => {
                      divider.current = null;
                      chatHover.endDrag(event);
                    }}
                    onPointerUp={(event) => event.currentTarget.releasePointerCapture(event.pointerId)}
                    onKeyDown={(event) => {
                      if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
                        event.preventDefault();
                        resizeChat(currentWidth + (event.key === "ArrowLeft" ? 20 : -20));
                        changeSettings({
                          chatWidth: Math.max(
                            260,
                            Math.min(currentWidth + (event.key === "ArrowLeft" ? 20 : -20), viewport - 470),
                          ),
                        });
                      }
                    }}
                  />
                  <aside className="rh-chat-pane" hidden={fullscreen && !cinema} style={{ width: currentWidth }}>
                    <StreamChat
                      streamer={selected.streamer}
                      channels={activeChatChannels}
                      accounts={accounts}
                      settings={settings}
                      api={api}
                      onLinkAccount={() => setAccountsOpen(true)}
                      onAddPlatform={addPlatform}
                    />
                  </aside>
                </>
              </main>
            )}
          </>
        )}
      </div>
    </div>
  );
}
