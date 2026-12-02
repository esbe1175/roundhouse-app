import { app, BrowserWindow, ipcMain, screen, shell, Tray, Menu, Notification, nativeTheme } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PlatformAccounts } from "./services/platform-accounts.mjs";
import { Player } from "./player.mjs";
import { PlayerSessions } from "./player/player-sessions.mjs";
import preferences, { saveSettings } from "./settings.mjs";
import { validatePlatformOperation, validateChannelLogin, PLATFORM_REGISTRY } from "../shared/platforms.mjs";
import { APP_THEME } from "../shared/theme.mjs";
import { syncOverlayFullscreen, syncVideoOverlay } from "./video-overlay.mjs";
import { MultiviewGroups } from "./services/multiview-groups.mjs";
import { KickRealtime } from "./services/kick-realtime.mjs";
import { MULTIVIEW_LIMIT } from "../shared/multiview-layout.mjs";
import { LiveMonitor } from "./services/live-monitor.mjs";
import { BackgroundApp } from "./background-app.mjs";

const appId = app.isPackaged ? "local.roundhouse.app" : "local.roundhouse.dev";
app.setName("Roundhouse");
app.setAppUserModelId(appId);
let window;
let quitting = false;
let releasingWindow = null;
let pendingNotification = null;
let libraryRefreshTimer;
const icons = app.isPackaged ? join(process.resourcesPath, "icons") : join(app.getAppPath(), "resources", "icons");
const notificationIcon = join(icons, "Roundhouse-256.png");
const windowIcon = process.platform === "win32" ? join(icons, "win", "Roundhouse.ico") : notificationIcon;
const trayIcon = () => {
  if (process.platform !== "win32" || nativeTheme.shouldUseHighContrastColors) return windowIcon;
  const darkShell = nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ?? nativeTheme.shouldUseDarkColors;
  return join(icons, "win", `Roundhouse-Tray-${darkShell ? "Light" : "Dark"}.ico`);
};
let videoOverlay = null;
let videoOverlayRects = [];
let videoOverlayModal = false;
let videoOverlayWasModal = false;
let closingWindow = false;
const disposeVideoOverlay = () => {
  const child = videoOverlay;
  videoOverlay = null;
  videoOverlayRects = [];
  videoOverlayModal = false;
  videoOverlayWasModal = false;
  // A renderer reload replaces the portal owner. Force disposal without the
  // user-close handler, which correctly closes the whole app for Alt+F4.
  if (child && !child.isDestroyed()) child.destroy();
};
const videoOverlayHost = () =>
  require(
    app.isPackaged
      ? join(process.resourcesPath, "native/roundhouse_host.node")
      : join(app.getAppPath(), "native/build/Release/roundhouse_host.node"),
  );
const updateWindowThrottling = () => {
  if (!window || window.isDestroyed()) return;
  // Native video and the owned overlay can occlude Chromium's parent surface.
  // Its animation frames still drive player bounds and overlay input regions.
  // Throttle only when the actual application window is hidden or minimized.
  const backgrounded = !window.isVisible() || window.isMinimized();
  for (const contents of [window.webContents, videoOverlay?.webContents]) {
    if (contents && !contents.isDestroyed() && contents.getBackgroundThrottling() !== backgrounded)
      contents.setBackgroundThrottling(backgrounded);
  }
};
const positionVideoOverlay = () => {
  if (!videoOverlay || videoOverlay.isDestroyed() || !window || window.isDestroyed()) return;
  syncVideoOverlay({
    owner: window,
    overlay: videoOverlay,
    rects: videoOverlayRects,
    modal: videoOverlayModal,
    wasModal: videoOverlayWasModal,
    host: videoOverlayHost(),
  });
  videoOverlayWasModal = videoOverlayModal;
};
const refreshVideoOverlayFullscreen = () => {
  if (!videoOverlay || videoOverlay.isDestroyed() || !window || window.isDestroyed()) return;
  syncOverlayFullscreen({ owner: window, overlay: videoOverlay, host: videoOverlayHost(), force: true });
};
const platforms = new PlatformAccounts();
const multiviewGroups = new MultiviewGroups();
const player = new Player({
  resolveStream: (platform, login, options) => platforms.resolveStream(platform, login, { ...options, parent: window }),
});
const sessions = new PlayerSessions((id) => {
  const child = new Player(player.account, id);
  child.window = window;
  child.watchPointer();
  return child;
});
const send = (event, payload) => {
  if (window && !window.isDestroyed()) window.webContents.send(event, payload);
};
const kickRealtime = new KickRealtime({
  account: platforms.kick,
  onEvent: (event) => send("roundhouse:kick-chat", event),
});
const notifications = new Set();
const monitor = new LiveMonitor({
  platforms,
  enabled: () => preferences.get("goLiveNotifications") === true,
  notify: ({ title, body, channel }) => {
    if (!Notification.isSupported()) return;
    const notification = new Notification({ title, body, icon: notificationIcon, timeoutType: "default" });
    notifications.add(notification);
    notification.once("close", () => notifications.delete(notification));
    notification.once("failed", () => notifications.delete(notification));
    notification.once("click", () => {
      pendingNotification = channel;
      void background.show().then(() => send("roundhouse:notification", null));
    });
    // Keep a small number of native objects alive without retaining a history
    // of every broadcast for the lifetime of a background process.
    if (notifications.size > 32) notifications.delete(notifications.values().next().value);
    notification.show();
  },
});
const background = new BackgroundApp({
  app,
  Tray,
  Menu,
  icon: trayIcon,
  nativeTheme,
  getWindow: () => (releasingWindow ? null : window),
  createWindow: async () => {
    await releasingWindow;
    return createWindow();
  },
  onNotificationsEnabled: (enabled) => saveSettings({ goLiveNotifications: enabled }),
});
const settingsSnapshot = () => ({ ...preferences.store, background: background.capabilities() });
const refreshLibrary = async () => {
  const library = await platforms.library();
  monitor.sync(library);
  return library;
};
const scheduleLibraryRefresh = () => {
  clearTimeout(libraryRefreshTimer);
  libraryRefreshTimer = setTimeout(async () => {
    try {
      await refreshLibrary();
    } catch {
      /* Keep monitoring known follows during an outage. */
    }
    if (!quitting) scheduleLibraryRefresh();
  }, 300000);
  libraryRefreshTimer.unref();
};
const stopPlayers = async () => {
  await Promise.all([player.stop(), sessions.stop()]);
  sessions.updateGlow(player, preferences.store);
};
const sessionId = (id) => {
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw new Error("Invalid stream session.");
  return id;
};
const validate = (method, args) => validatePlatformOperation(method, args);
const methods = {
  multiviewGroups: (...args) => {
    if (args.length) throw new Error("Invalid multiview group request.");
    return multiviewGroups.list();
  },
  saveMultiviewGroup: (...args) => {
    if (args.length !== 1) throw new Error("Invalid multiview group request.");
    return multiviewGroups.save(args[0]);
  },
  removeMultiviewGroup: (...args) => {
    if (args.length !== 1) throw new Error("Invalid multiview group request.");
    return multiviewGroups.remove(args[0]);
  },
  multiviewGroupSources: (...args) => {
    if (args.length !== 1 || typeof args[0] !== "string") throw new Error("Invalid multiview group request.");
    const group = multiviewGroups.list().find((entry) => entry.id === args[0]);
    if (!group) throw new Error("This multiview group no longer exists.");
    return platforms.multiviewSources(group, preferences.get("playbackPlatformPriority"));
  },
  videoOverlayRegions: (rects, modal = false) => {
    if (
      typeof modal !== "boolean" ||
      !Array.isArray(rects) ||
      rects.length > 16 ||
      rects.some(
        (rect) =>
          !rect ||
          typeof rect !== "object" ||
          Object.keys(rect).sort().join(",") !== "height,width,x,y" ||
          !Object.values(rect).every(
            (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100000,
          ),
      )
    )
      throw new Error("Invalid video overlay regions.");
    videoOverlayRects = rects;
    videoOverlayModal = modal;
    positionVideoOverlay();
  },
  accounts: () => platforms.accounts(),
  accountLogin: (platform) => {
    validate("platformLogin", [platform]);
    return platforms.login(platform, window);
  },
  accountPlaybackLogin: (...args) => {
    validate("platformLogin", args);
    return platforms.loginPlayback(args[0], window);
  },
  accountDisconnect: async (platform) => {
    validate("platformDisconnect", [platform]);
    await Promise.all([
      ...(player.platform === platform ? [player.stop()] : []),
      ...[...sessions.players].filter(([, child]) => child.platform === platform).map(([id]) => sessions.close(id)),
    ]);
    return platforms.disconnect(platform);
  },
  library: () => refreshLibrary(),
  setCategoryRule: (...args) => {
    if (args.length !== 2 || typeof args[0] !== "string" || args[0].length > 150)
      throw new Error("Invalid category rule.");
    return platforms.setCategoryRule(...args);
  },
  setStreamerHidden: (...args) => {
    if (args.length !== 2 || typeof args[1] !== "boolean") throw new Error("Invalid streamer visibility.");
    validate("platformRemoveStreamer", [args[0]]);
    return platforms.setStreamerHidden(...args);
  },
  takeNotification: (...args) => {
    if (args.length) throw new Error("Invalid notification request.");
    const channel = pendingNotification;
    pendingNotification = null;
    return channel;
  },
  searchChannels: (platform, query) => {
    validate("platformSearch", [platform, query]);
    return platforms.search(platform, query);
  },
  followChannel: (platform, login) => {
    validate("platformFollow", [platform, login]);
    return platforms.follow(platform, login);
  },
  unfollowChannel: (platform, id) => {
    validate("platformUnfollow", [platform, id]);
    return platforms.unfollow(platform, id);
  },
  unfollowStreamer: (id) => {
    validate("platformRemoveStreamer", [id]);
    return platforms.removeStreamer(id);
  },
  linkStreamers: (ids) => {
    validate("platformLink", [ids]);
    return platforms.link(ids);
  },
  unlinkStreamer: (id) => {
    validate("platformUnlink", [id]);
    return platforms.unlink(id);
  },
  openPlatform: (platform, login) => {
    validate("platformOpen", [{ platform, login }]);
    if (!player.slug && sessions.players.size >= MULTIVIEW_LIMIT)
      throw new Error(`Up to ${MULTIVIEW_LIMIT} streams can be watched at once.`);
    // A fresh main stream owns audio; an earlier multiview role may have muted
    // this physical player even though the user never muted the new stream.
    player.audio.initializeVolume(preferences.get("volume"));
    sessions.selectMain("primary", player, preferences.store);
    return player.open({ platform, login });
  },
  stop: () => stopPlayers(),
  control: (action, value) => player.control(action, value),
  bounds: (rect) => player.setBounds(rect),
  videoPointer: (...args) => {
    if (args.length) throw new Error("Video pointer does not accept arguments.");
    if (!window || window.isDestroyed() || !window.isVisible() || window.isMinimized()) return null;
    // A quick DOM hover can return to the last sampled MPV coordinate between
    // player polls. Separators request a fresh point only while highlighted.
    const bounds = window.getContentBounds(),
      point = screen.getCursorScreenPoint(),
      zoom = window.webContents.getZoomFactor();
    return {
      clientX: (point.x - bounds.x) / zoom,
      clientY: (point.y - bounds.y) / zoom,
      appFocused: window.isFocused() || !!(videoOverlay && !videoOverlay.isDestroyed() && videoOverlay.isFocused()),
    };
  },
  fullscreen: (value) => {
    if (typeof value !== "boolean") throw new Error("Invalid fullscreen state.");
    window.setFullScreen(value);
  },
  sessionOpen: (id, channel) => {
    sessionId(id);
    if (!channel || typeof channel !== "object") throw new Error("Invalid stream channel.");
    validateChannelLogin(channel.platform, channel.login);
    return sessions.open(id, channel, true, Boolean(player.slug));
  },
  sessionSource: (...args) => {
    const [id, channel, automatic] = args;
    if (
      args.length !== 3 ||
      typeof automatic !== "boolean" ||
      !channel ||
      typeof channel !== "object" ||
      Array.isArray(channel) ||
      Object.keys(channel).sort().join(",") !== "login,platform" ||
      !PLATFORM_REGISTRY.some(({ id: platform, playback }) => platform === channel.platform && playback)
    )
      throw new Error("Invalid stream source request.");
    validateChannelLogin(channel.platform, channel.login);
    const priority = JSON.stringify(preferences.get("playbackPlatformPriority"));
    return sessions.changeSource(sessionId(id), channel, player, {
      automatic,
      isAllowed: () =>
        !automatic ||
        (preferences.get("autoSwitchPlatform") === true &&
          JSON.stringify(preferences.get("playbackPlatformPriority")) === priority),
    });
  },
  sessionRevive: (...args) => {
    const [id, channel] = args;
    if (
      args.length !== 2 ||
      !channel ||
      typeof channel !== "object" ||
      Array.isArray(channel) ||
      Object.keys(channel).sort().join(",") !== "login,platform" ||
      !PLATFORM_REGISTRY.some(({ id: platform, playback }) => platform === channel.platform && playback)
    )
      throw new Error("Invalid stream revival request.");
    validateChannelLogin(channel.platform, channel.login);
    return sessions.revive(sessionId(id), channel, player);
  },
  sessionClose: async (id) => {
    sessionId(id);
    if (id === "primary") return player.stop();
    await sessions.close(id);
  },
  sessionStopAll: async () => {
    const audible = [...sessions.players.values()].some((child) => child.state.mute === false);
    await sessions.stop();
    sessions.updateGlow(player, preferences.store);
    if (audible && player.slug) await sessions.listen("primary", player);
  },
  sessionControl: (id, action, value) => sessions.get(sessionId(id)).control(action, value),
  sessionBounds: (id, rect) => sessions.get(sessionId(id)).setBounds(rect),
  sessionListen: (id) => sessions.listen(sessionId(id), player),
  sessionMain: (...args) => {
    if (args.length !== 1) throw new Error("Invalid main stream request.");
    return sessions.selectMain(sessionId(args[0]), player, preferences.store);
  },
  sendChat: (input) => {
    validate("platformSendChat", [input]);
    return platforms.sendChat(input);
  },
  chatHistory: (platform, login) => {
    validateChannelLogin(platform, login);
    return platforms.chatHistory(platform, login);
  },
  kickChatParticipants: (...args) => {
    if (args.length !== 1) throw new Error("Invalid Kick chat participant request.");
    return platforms.kick.chatParticipants(validateChannelLogin("kick", args[0]));
  },
  kickChatSubscribe: (...args) => {
    if (args.length !== 1) throw new Error("Invalid Kick chat subscription.");
    return kickRealtime.subscribe(validateChannelLogin("kick", args[0]));
  },
  kickChatUnsubscribe: (...args) => {
    if (args.length !== 1) throw new Error("Invalid Kick chat subscription.");
    return kickRealtime.unsubscribe(validateChannelLogin("kick", args[0]));
  },
  chatEmotes: (input) => {
    validate("platformChatEmotes", [input]);
    return platforms.chatEmotes(input);
  },
  settings: () => settingsSnapshot(),
  saveSettings: (patch) => {
    saveSettings(patch);
    return settingsSnapshot();
  },
  openExternal: async (url) => {
    const target = new URL(url);
    if (target.protocol !== "https:" || target.username || target.password) throw new Error("Invalid web link.");
    await shell.openExternal(target.href);
  },
};

function trusted(event) {
  if (closingWindow || releasingWindow) return false;
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame)
    return false;
  const url = event.senderFrame.url;
  if (process.env.NODE_ENV === "development" && process.env.ELECTRON_RENDERER_URL) {
    try {
      return new URL(url).origin === new URL(process.env.ELECTRON_RENDERER_URL).origin;
    } catch {
      return false;
    }
  }
  return url === pathToFileURL(join(app.getAppPath(), "standalone/out/renderer/index.html")).href;
}
ipcMain.handle("roundhouse:operation", async (event, method, args) => {
  try {
    if (!trusted(event)) throw new Error("Untrusted application request.");
    if (
      typeof method !== "string" ||
      !Object.hasOwn(methods, method) ||
      !Array.isArray(args) ||
      args.length > 4 ||
      JSON.stringify(args).length > 100000
    )
      throw new Error("Invalid application operation.");
    const value = await methods[method](...args);
    if (Array.isArray(value?.streamers)) monitor.sync(value);
    return { ok: true, value: JSON.parse(JSON.stringify(value ?? null)) };
  } catch (error) {
    return { ok: false, error: { message: error.message, code: error.code, status: error.status } };
  }
});
ipcMain.on("roundhouse:window", (event, action) => {
  if (!trusted(event)) return;
  if (action === "minimize") window.minimize();
  if (action === "maximize") window.isMaximized() ? window.unmaximize() : window.maximize();
  if (action === "close") window.close();
});
let monitoredAccounts = "";
platforms.listeners.add((accounts) => {
  send("roundhouse:accounts", accounts);
  monitor.sync(platforms.currentLibrary);
  const identities = accounts.map(({ platform, user }) => `${platform}:${user?.id || ""}`).join("|");
  if (identities !== monitoredAccounts) {
    monitoredAccounts = identities;
    if (monitor.running) void refreshLibrary().catch(() => {});
  }
});
platforms.libraryListeners.add((library) => {
  monitor.sync(library);
  send("roundhouse:library", library);
});
preferences.onDidAnyChange(() => {
  sessions.updateGlow(player, preferences.store);
  background.sync(preferences.store);
  send("roundhouse:settings", settingsSnapshot());
});

async function createWindow() {
  closingWindow = false;
  window = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 840,
    minHeight: 560,
    title: "Roundhouse",
    frame: false,
    show: false,
    backgroundColor: APP_THEME["--bg-primary"],
    icon: windowIcon,
    autoHideMenuBar: true,
    webPreferences: {
      backgroundThrottling: false,
      preload: join(__dirname, "../preload/index.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (process.platform === "win32") {
    // Explorer can use a shortcut's icon for the taskbar group. Publish the
    // shell icon before showing the window, separately from its HWND icon.
    window.setAppDetails({
      appId,
      appIconPath: windowIcon,
      relaunchCommand: app.isPackaged ? `"${process.execPath}"` : `"${process.execPath}" "${app.getAppPath()}"`,
      relaunchDisplayName: app.isPackaged ? "Roundhouse" : "Roundhouse Development",
    });
  }
  player.window = window;
  player.watchPointer();
  const taskbarCreatedMessage = videoOverlayHost().taskbarCreatedMessage;
  // Explorer can restart or recreate its taskbar after a display change. Its
  // fullscreen marks then need a fresh Shell connection, without focus changes.
  if (Number.isInteger(taskbarCreatedMessage) && taskbarCreatedMessage > 0)
    window.hookWindowMessage(taskbarCreatedMessage, refreshVideoOverlayFullscreen);
  window.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url === "about:blank" && frameName === "RoundhouseVideoOverlay" && !videoOverlay)
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          parent: window,
          frame: false,
          transparent: true,
          backgroundColor: "#00000000",
          show: false,
          resizable: false,
          skipTaskbar: true,
          hasShadow: false,
          title: "Roundhouse video controls",
          webPreferences: { backgroundThrottling: false },
        },
      };
    void methods.openExternal(url).catch(() => {});
    return { action: "deny" };
  });
  window.webContents.on("did-create-window", (child, details) => {
    if (details.frameName !== "RoundhouseVideoOverlay") return;
    videoOverlay = child;
    updateWindowThrottling();
    child.setMenu(null);
    child.on("show", refreshVideoOverlayFullscreen);
    child.on("focus", refreshVideoOverlayFullscreen);
    if (Number.isInteger(taskbarCreatedMessage) && taskbarCreatedMessage > 0)
      child.hookWindowMessage(taskbarCreatedMessage, refreshVideoOverlayFullscreen);
    child.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    child.webContents.on("will-navigate", (event) => event.preventDefault());
    child.on("close", (event) => {
      if (!closingWindow && !window.isDestroyed()) {
        event.preventDefault();
        window.close();
      }
    });
    child.on("closed", () => {
      if (videoOverlay !== child) return;
      videoOverlay = null;
      videoOverlayRects = [];
      videoOverlayModal = false;
      videoOverlayWasModal = false;
    });
    positionVideoOverlay();
  });
  window.webContents.on("did-start-navigation", (_event, url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) kickRealtime.dispose();
    if (isMainFrame && !isInPlace && url === window.webContents.getURL()) disposeVideoOverlay();
  });
  window.webContents.on("render-process-gone", () => kickRealtime.dispose());
  window.webContents.on("will-navigate", (event, url) => {
    event.preventDefault();
    void methods.openExternal(url).catch(() => {});
  });
  window.on("enter-full-screen", () => send("roundhouse:fullscreen", true));
  window.on("leave-full-screen", () => send("roundhouse:fullscreen", false));
  window.on("focus", () => {
    refreshVideoOverlayFullscreen();
    if (videoOverlayModal && videoOverlay && !videoOverlay.isDestroyed() && videoOverlay.isVisible())
      videoOverlay.focus();
  });
  for (const event of [
    "show",
    "hide",
    "minimize",
    "restore",
    "move",
    "resize",
    "enter-full-screen",
    "leave-full-screen",
  ])
    window.on(event, () => {
      updateWindowThrottling();
      positionVideoOverlay();
      player.setBounds(player.rect);
      for (const session of sessions.players.values()) session.setBounds(session.rect);
    });
  window.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    if (!background.shouldKeepRunning(preferences.store)) {
      app.quit();
      return;
    }
    if (releasingWindow) return;
    closingWindow = true;
    const owner = window;
    owner.hide();
    clearInterval(player.hoverTimer);
    clearInterval(player.ambientTimer);
    kickRealtime.dispose();
    disposeVideoOverlay();
    // Stop native sessions before destroying their parent. The renderer and its
    // timers/DOM/glow/chat are then released entirely; only main monitors remain.
    releasingWindow = Promise.allSettled([stopPlayers(), platforms.twitchPlayback.persistSession()]).finally(() => {
      if (!owner.isDestroyed()) owner.destroy();
      if (window === owner) window = null;
      releasingWindow = null;
    });
  });
  if (process.env.NODE_ENV === "development" && process.env.ELECTRON_RENDERER_URL)
    await window.loadURL(process.env.ELECTRON_RENDERER_URL);
  else await window.loadFile(join(app.getAppPath(), "standalone/out/renderer/index.html"));
  return window;
}
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();
else
  app.whenReady().then(async () => {
    background.start(preferences.store);
    monitor.start();
    scheduleLibraryRefresh();
    if (!process.argv.includes("--background") || !background.shouldKeepRunning(preferences.store))
      await background.show();
    try {
      await refreshLibrary();
    } catch {
      /* The window can display account or network failures. */
    }
  });
app.on("second-instance", () => {
  void background.show();
});
app.on("activate", () => {
  void background.show();
});
app.on("window-all-closed", () => {
  if (!quitting && !background.shouldKeepRunning(preferences.store)) app.quit();
});
app.on("before-quit", (event) => {
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  clearTimeout(libraryRefreshTimer);
  monitor.dispose();
  background.dispose();
  for (const notification of notifications) notification.close();
  notifications.clear();
  kickRealtime.dispose();
  closingWindow = true;
  disposeVideoOverlay();
  Promise.allSettled([platforms.closeLogin(), stopPlayers()]).finally(() => app.quit());
});
