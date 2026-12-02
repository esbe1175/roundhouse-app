import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { BackgroundApp } from "../standalone/main/background-app.mjs";

function fixture(options = {}) {
  const trays = [],
    startup = [],
    errors = [],
    notificationChanges = [],
    windowCalls = [];
  let current = null,
    creates = 0,
    quits = 0;
  const window = {
    isDestroyed: () => false,
    isMinimized: () => true,
    restore: () => windowCalls.push("restore"),
    show: () => windowCalls.push("show"),
    focus: () => windowCalls.push("focus"),
  };
  class Tray extends EventEmitter {
    constructor(icon) {
      super();
      this.icon = icon;
      trays.push(this);
    }
    setToolTip(value) {
      this.tooltip = value;
    }
    setContextMenu(value) {
      this.menu = value;
    }
    setImage(value) {
      this.icon = value;
      this.imageChanges = (this.imageChanges || 0) + 1;
    }
    isDestroyed() {
      return !!this.destroyed;
    }
    destroy() {
      this.destroyed = true;
    }
  }
  const app = {
    isPackaged: false,
    setLoginItemSettings: (value) => startup.push(value),
    quit: () => quits++,
    ...options.app,
  };
  const controller = new BackgroundApp({
    Tray,
    Menu: { buildFromTemplate: (value) => value },
    icon: "fixture-icon",
    getWindow: () => current,
    createWindow: async () => {
      creates++;
      current = window;
      return current;
    },
    onNotificationsEnabled: (value) => notificationChanges.push(value),
    onError: (error) => errors.push(error),
    platform: "win32",
    background: false,
    ...options,
    app,
  });
  return {
    controller,
    trays,
    startup,
    errors,
    window,
    windowCalls,
    notificationChanges,
    get creates() {
      return creates;
    },
    get quits() {
      return quits;
    },
    setWindow(value) {
      current = value;
    },
  };
}

test("tray stays available, opens the existing window and offers notification and quit actions", async () => {
  const f = fixture();
  f.setWindow(f.window);
  assert.deepEqual(f.controller.start({ closeToTray: false }), {
    trayAvailable: true,
    startWithWindowsAvailable: false,
  });
  assert.equal(f.trays.length, 1);
  const tray = f.trays[0];
  assert.equal(tray.icon, "fixture-icon");
  assert.equal(tray.tooltip, "Roundhouse");
  assert.deepEqual(
    tray.menu.map(({ label, type }) => label || type),
    ["Open Roundhouse", "Go-live notifications", "separator", "Quit"],
  );
  assert.equal(tray.menu[1].checked, true);
  assert.equal(f.controller.shouldKeepRunning(), false);
  tray.menu[0].click();
  await f.controller.opening;
  assert.equal(f.creates, 0);
  assert.deepEqual(f.windowCalls, ["restore", "show", "focus"]);
  tray.menu[1].click({ checked: false });
  await Promise.resolve();
  assert.deepEqual(f.notificationChanges, [false]);
  f.controller.sync({ closeToTray: true, goLiveNotifications: false });
  assert.equal(tray.menu[1].checked, false);
  assert.equal(f.controller.shouldKeepRunning(), true);
  tray.menu[3].click();
  assert.equal(f.quits, 1);
  f.controller.start({});
  assert.equal(f.trays.length, 1, "Starting twice reuses the original tray");
});

test("single and double tray clicks serialize window creation", async () => {
  let release,
    creates = 0;
  const ready = new Promise((resolve) => (release = resolve));
  const f = fixture({
    createWindow: async () => {
      creates++;
      await ready;
      return f.window;
    },
  });
  f.controller.start({});
  f.trays[0].emit("click");
  f.trays[0].emit("double-click");
  const first = f.controller.show();
  assert.equal(first, f.controller.show());
  await Promise.resolve();
  assert.equal(creates, 1);
  release();
  assert.equal(await first, f.window);
  assert.deepEqual(f.windowCalls, ["restore", "show", "focus"]);
});

test("shell theme updates replace the tray image in place and release the listener on shutdown", () => {
  const nativeTheme = new EventEmitter();
  let dark = false;
  const f = fixture({ nativeTheme, icon: () => (dark ? "white.ico" : "black.ico") });
  f.controller.start({});
  const [tray] = f.trays;
  assert.equal(tray.icon, "black.ico");
  dark = true;
  nativeTheme.emit("updated");
  assert.equal(tray.icon, "white.ico");
  nativeTheme.emit("updated");
  assert.equal(tray.imageChanges, 1);
  f.controller.start({});
  assert.equal(f.trays.length, 1);
  assert.equal(nativeTheme.listenerCount("updated"), 1);
  f.controller.dispose();
  assert.equal(nativeTheme.listenerCount("updated"), 0);
});

test("Windows startup uses the packaged executable and background argument once per preference change", () => {
  const f = fixture({ app: { isPackaged: true } });
  const capabilities = f.controller.start({ startWithWindows: true });
  assert.equal(capabilities.startWithWindowsAvailable, true);
  assert.deepEqual(f.startup, [{ openAtLogin: true, path: process.execPath, args: ["--background"] }]);
  f.controller.sync({ startWithWindows: true, goLiveNotifications: false });
  assert.equal(f.startup.length, 1);
  f.controller.sync({ startWithWindows: false });
  assert.deepEqual(f.startup[1], { openAtLogin: false, path: process.execPath, args: ["--background"] });
});

test("development and other operating systems never change OS startup settings", () => {
  for (const options of [{ app: { isPackaged: false } }, { app: { isPackaged: true }, platform: "linux" }]) {
    const f = fixture(options);
    assert.equal(f.controller.start({ startWithWindows: true }).startWithWindowsAvailable, false);
    f.controller.sync({ startWithWindows: false });
    assert.deepEqual(f.startup, []);
  }
});

test("background startup keeps the tray alive until first Open even when close-to-tray is off", async () => {
  const f = fixture({ background: true });
  f.controller.start({ closeToTray: false });
  assert.equal(f.controller.shouldKeepRunning(), true);
  await f.controller.show();
  assert.equal(f.controller.shouldKeepRunning(), false);
  f.controller.sync({ closeToTray: true });
  assert.equal(f.controller.shouldKeepRunning(), true);
  f.controller.dispose();
  assert.equal(f.trays[0].destroyed, true);
  assert.equal(f.controller.shouldKeepRunning(), false);
  assert.equal(await f.controller.show(), null);
});

test("window creation failures are handled and a later Open can retry", async () => {
  const failed = new Error("fixture window failed");
  let attempts = 0;
  const f = fixture({
    createWindow: async () => {
      if (++attempts === 1) throw failed;
      return f.window;
    },
  });
  f.controller.start({});
  f.trays[0].emit("double-click");
  assert.equal(await f.controller.opening, null);
  assert.deepEqual(f.errors, [failed]);
  assert.equal(await f.controller.show(), f.window);
  assert.equal(attempts, 2);
});

test("tray failure prevents keeping an unreachable background process alive", () => {
  const f = fixture({
    Tray: class {
      constructor() {
        throw new Error("fixture tray unavailable");
      }
    },
    background: true,
  });
  assert.equal(f.controller.start({ closeToTray: true }).trayAvailable, false);
  assert.equal(f.controller.shouldKeepRunning(), false);
  assert.equal(f.errors.length, 1);
});

test("notification callbacks and shutdown during window creation do not produce unhandled failures", async () => {
  let release;
  const ready = new Promise((resolve) => (release = resolve));
  const f = fixture({
    createWindow: async () => {
      await ready;
      return f.window;
    },
    onNotificationsEnabled: async () => {
      throw new Error("fixture preference failed");
    },
  });
  f.controller.start({});
  f.trays[0].menu[1].click({ checked: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.errors.length, 1);
  const opening = f.controller.show();
  await Promise.resolve();
  f.controller.dispose();
  release();
  assert.equal(await opening, null);
  assert.deepEqual(f.windowCalls, []);
});
