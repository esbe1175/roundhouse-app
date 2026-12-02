// This file doubles as an early Electron bootstrap so the real main-process
// lifecycle is exercised without network access, OS startup changes or toasts.
if (process.versions.electron) {
  const { app, BrowserWindow, session, Tray, Notification, shell } = require("electron");
  const childProcess = require("node:child_process");
  const fixture = (global.roundhouseBackgroundFixture = {
    trays: [],
    spawned: [],
    network: [],
    notifications: [],
    startup: [],
    external: [],
    windows: [],
    taskbar: [],
  });
  const setAppUserModelId = app.setAppUserModelId;
  app.setAppUserModelId = function (id) {
    fixture.appId = id;
    return setAppUserModelId.call(this, id);
  };
  const setAppDetails = BrowserWindow.prototype.setAppDetails;
  BrowserWindow.prototype.setAppDetails = function (details) {
    fixture.taskbar.push({ ...details, visible: this.isVisible() });
    return setAppDetails.call(this, details);
  };
  const rememberTray = Tray.prototype.setToolTip;
  Tray.prototype.setToolTip = function (tooltip) {
    if (!fixture.trays.includes(this)) fixture.trays.push(this);
    return rememberTray.call(this, tooltip);
  };
  Notification.prototype.show = function () {
    fixture.notifications.push(true);
  };
  app.setLoginItemSettings = (settings) => fixture.startup.push(settings);
  shell.openExternal = async (url) => fixture.external.push(url);
  childProcess.spawn = (file) => {
    fixture.spawned.push(String(file));
    throw new Error("Background lifecycle fixture must never start a player.");
  };
  require("node:module").syncBuiltinESMExports();
  globalThis.fetch = async (url) => {
    fixture.network.push(String(url));
    return new Response(JSON.stringify({ data: [], channels: [] }), {
      headers: { "Content-Type": "application/json" },
    });
  };
  globalThis.WebSocket = class {
    constructor(url) {
      fixture.network.push(String(url));
      throw new Error("Background lifecycle fixture never opens a platform socket.");
    }
  };
  const observedSessions = new WeakSet();
  const intercept = (browser) => {
    if (observedSessions.has(browser)) return browser;
    observedSessions.add(browser);
    browser.fetch = globalThis.fetch;
    browser.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (details, callback) => {
      fixture.network.push(details.url);
      callback({ cancel: true });
    });
    return browser;
  };
  const partition = session.fromPartition.bind(session);
  session.fromPartition = (...args) => intercept(partition(...args));
  app.on("ready", () => intercept(session.defaultSession));
  app.on("browser-window-created", (_event, window) => fixture.windows.push(window));
} else {
  const { _electron: electron, expect } = require("@playwright/test");
  const assert = require("node:assert/strict");
  const fs = require("node:fs");
  const path = require("node:path");

  module.exports = async () => {
    const profile = path.resolve(".cache", `standalone-background-${Date.now()}`);
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(
      path.join(profile, "roundhouse-preferences.json"),
      JSON.stringify({ closeToTray: true, goLiveNotifications: false, startWithWindows: false, volume: 47 }),
    );
    const env = { ...process.env, ROUNDHOUSE_TWITCH_CLIENT_ID: "", ROUNDHOUSE_YOUTUBE_CLIENT_ID: "" };
    delete env.ELECTRON_RUN_AS_NODE;
    const application = await electron.launch({
      args: ["-r", __filename, ".", `--user-data-dir=${profile}`, "--background"],
      env,
    });
    const snapshot = () =>
      application.evaluate(({ BrowserWindow, app }) => ({
        windows: BrowserWindow.getAllWindows().length,
        trays: global.roundhouseBackgroundFixture.trays.filter((tray) => !tray.isDestroyed()).length,
        profile: app.getPath("userData"),
        spawned: global.roundhouseBackgroundFixture.spawned,
        notifications: global.roundhouseBackgroundFixture.notifications,
        startup: global.roundhouseBackgroundFixture.startup,
        external: global.roundhouseBackgroundFixture.external,
        network: global.roundhouseBackgroundFixture.network,
      }));
    const open = async (viaTray = true) => {
      await application.evaluate(({ app }, viaTray) => {
        if (viaTray) global.roundhouseBackgroundFixture.trays[0].emit("click");
        else app.emit("activate");
      }, viaTray);
      await expect.poll(async () => (await snapshot()).windows).toBe(2);
      const page = await application.firstWindow();
      await expect(page.locator(".rh-overview")).toBeVisible();
      return page;
    };
    const expectRenderersReleased = () =>
      expect
        .poll(
          () =>
            application.evaluate(({ webContents }) =>
              webContents.getAllWebContents().map((contents) => ({ id: contents.id, type: contents.getType() })),
            ),
          { timeout: 15000 },
        )
        .toEqual([]);
    try {
      await expect.poll(async () => (await snapshot()).trays).toBe(1);
      assert.deepEqual(await snapshot(), {
        windows: 0,
        trays: 1,
        profile,
        spawned: [],
        notifications: [],
        startup: [],
        external: [],
        network: [],
      });
      await expectRenderersReleased();
      let page = await open();
      if (process.platform === "win32") {
        const shell = await application.evaluate(({ app }) => ({
          appPath: app.getAppPath(),
          exe: process.execPath,
          appId: global.roundhouseBackgroundFixture.appId,
          details: global.roundhouseBackgroundFixture.taskbar,
        }));
        assert.equal(shell.appId, "local.roundhouse.dev");
        const icon = path.join(shell.appPath, "resources", "icons", "win", "Roundhouse.ico");
        assert.ok(fs.existsSync(icon));
        assert.deepEqual(shell.details, [
          {
            appId: shell.appId,
            appIconPath: icon,
            relaunchCommand: `"${shell.exe}" "${shell.appPath}"`,
            relaunchDisplayName: "Roundhouse Development",
            visible: false,
          },
        ]);
      }
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      assert.equal((await page.evaluate(() => window.roundhouse.settings())).volume, 47);
      await page.evaluate(() => window.roundhouse.saveSettings({ volume: 39, goLiveNotifications: false }));
      const firstOwner = await application.evaluate(
        ({ BrowserWindow }) => BrowserWindow.getAllWindows().find((item) => !item.getParentWindow()).id,
      );
      await page.evaluate(() => window.roundhouse.close());
      await expect.poll(async () => (await snapshot()).windows).toBe(0);
      await expectRenderersReleased();
      assert.equal(
        application.process().exitCode,
        null,
        "Closing releases every renderer while the main monitor stays alive",
      );
      assert.equal((await snapshot()).trays, 1);
      page = await open(false);
      assert.equal((await page.evaluate(() => window.roundhouse.settings())).volume, 39);
      assert.notEqual(
        await application.evaluate(
          ({ BrowserWindow }) => BrowserWindow.getAllWindows().find((item) => !item.getParentWindow()).id,
        ),
        firstOwner,
      );

      // A tray click delivered during asynchronous teardown must reopen a new
      // owner, rather than briefly showing the owner about to be destroyed.
      const closingId = await application.evaluate(({ BrowserWindow }) => {
        const owner = BrowserWindow.getAllWindows().find((item) => !item.getParentWindow());
        const id = owner.id;
        owner.close();
        global.roundhouseBackgroundFixture.trays[0].emit("click");
        global.roundhouseBackgroundFixture.trays[0].emit("double-click");
        return id;
      });
      await expect
        .poll(() =>
          application.evaluate(({ BrowserWindow }, id) => {
            const owners = BrowserWindow.getAllWindows().filter((item) => !item.getParentWindow());
            return owners.length === 1 && owners[0].id !== id && owners[0].isVisible();
          }, closingId),
        )
        .toBe(true);
      await expect.poll(async () => (await snapshot()).windows).toBe(2);
      page = await application.firstWindow();
      await expect(page.locator(".rh-overview")).toBeVisible();
      assert.equal((await page.evaluate(() => window.roundhouse.settings())).volume, 39);
      await page.evaluate(() => window.roundhouse.close());
      await expect.poll(async () => (await snapshot()).windows).toBe(0);
      await expectRenderersReleased();
      const final = await snapshot();
      assert.equal(final.trays, 1);
      assert.deepEqual(final.spawned, []);
      assert.deepEqual(final.notifications, []);
      assert.deepEqual(final.startup, []);
      assert.deepEqual(final.external, []);
      assert.deepEqual(final.network, []);
      assert.deepEqual(errors, []);
      const footprint = await application.evaluate(({ app }) =>
        app.getAppMetrics().map(({ type, memory }) => ({
          type,
          workingSetMB: Math.round(memory.workingSetSize / 1024),
        })),
      );
      console.log(
        "Background lifecycle: windowless startup, complete window teardown, tray/activate reopen, racing tray clicks, persistent preferences and no player/network/notification/startup actions passed.",
      );
      console.log("Windowless background process metrics (MB):", JSON.stringify(footprint));
    } finally {
      await application.close();
    }
  };

  if (require.main === module)
    module.exports().catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
