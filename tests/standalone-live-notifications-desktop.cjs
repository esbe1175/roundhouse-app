// Reuse the isolated native lifecycle bootstrap and provide only fixture Kick
// metadata. The real main monitor and native Notification options are exercised
// while no renderer, player, authorization browser or chat room exists.
if (process.versions.electron) {
  require("./standalone-background-desktop.cjs");
  const { Notification } = require("electron");
  const fixture = (global.roundhouseLiveNotificationFixture = {
    live: false,
    requests: [],
    unexpected: [],
    notifications: [],
    nativeNotifications: [],
    pollTimers: [],
    title: "A brand new fixture broadcast",
    startedAt: "2026-11-06T12:00:00Z",
  });
  const schedule = globalThis.setTimeout;
  globalThis.setTimeout = (callback, milliseconds, ...args) => {
    const timer = schedule(callback, milliseconds, ...args);
    if (milliseconds === 10000) fixture.pollTimers.push({ timer, callback: () => callback(...args) });
    return timer;
  };
  Notification.isSupported = () => true;
  Notification.prototype.show = function () {
    fixture.notifications.push({ title: this.title, body: this.body });
    fixture.nativeNotifications.push(this);
  };
  globalThis.fetch = async (address, options = {}) => {
    const url = new URL(address);
    const match = url.pathname.match(/^\/api\/v2\/channels\/(fixture_streamer|already_live)(\/info)?$/);
    fixture.requests.push({ path: url.pathname, method: options.method || "GET", live: fixture.live });
    if (url.origin !== "https://kick.com" || !match || (options.method && options.method !== "GET")) {
      fixture.unexpected.push({ url: url.href, method: options.method || "GET" });
      throw new Error("Unexpected request in background live-notification fixture.");
    }
    const login = match[1],
      current = login === "fixture_streamer",
      live = current ? fixture.live : true;
    return new Response(
      JSON.stringify({
        id: current ? 42 : 43,
        slug: login,
        user: { id: current ? 99 : 100, username: current ? "FixtureStreamer" : "AlreadyLive" },
        livestream: live
          ? {
              is_live: true,
              session_title: current ? fixture.title : "Already running when Roundhouse started",
              started_at: current ? fixture.startedAt : "2026-11-06T11:00:00Z",
            }
          : null,
      }),
      { headers: { "Content-Type": "application/json" } },
    );
  };
} else {
  const { _electron: electron, expect } = require("@playwright/test");
  const assert = require("node:assert/strict");
  const fs = require("node:fs");
  const path = require("node:path");

  module.exports = async () => {
    const profile = path.resolve(".cache", `standalone-live-notifications-${Date.now()}`);
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(
      path.join(profile, "roundhouse-preferences.json"),
      JSON.stringify({
        closeToTray: true,
        goLiveNotifications: true,
        startWithWindows: false,
      }),
    );
    fs.writeFileSync(
      path.join(profile, "roundhouse-standalone-library.json"),
      JSON.stringify({
        follows: ["fixture_streamer", "already_live"].map((login, index) => ({
          platform: "kick",
          id: login,
          login,
          slug: login,
          name: index ? "AlreadyLive" : "FixtureStreamer",
          channelId: 42 + index,
          userId: 99 + index,
          isLive: false,
          live: false,
          avatar: null,
          thumbnail: null,
          liveThumbnail: null,
          offlineThumbnail: null,
          title: "Saved metadata is not a current title",
          viewers: null,
          startedAt: null,
        })),
        // Exact negative identity cache entries keep unrelated public matching
        // out of this narrowly scoped lifecycle fixture.
        creatorIdentities: [99, 100].map((id) => ({ key: `kick:${id}`, identity: null, checkedAt: Date.now() })),
      }),
    );
    const env = { ...process.env, ROUNDHOUSE_TWITCH_CLIENT_ID: "", ROUNDHOUSE_YOUTUBE_CLIENT_ID: "" };
    delete env.ELECTRON_RUN_AS_NODE;
    const application = await electron.launch({
      args: ["-r", __filename, ".", `--user-data-dir=${profile}`, "--background"],
      env,
    });
    const snapshot = () =>
      application.evaluate(({ BrowserWindow, app, webContents }) => ({
        windows: BrowserWindow.getAllWindows().length,
        renderers: app.getAppMetrics().filter(({ type }) => /^(tab|renderer)$/i.test(type)).length,
        metrics: app
          .getAppMetrics()
          .map(({ pid, type, name, memory }) => ({
            pid,
            type,
            name,
            workingSetMB: Math.round((memory?.workingSetSize || 0) / 1024),
          })),
        contents: webContents
          .getAllWebContents()
          .map((contents) => ({ type: contents.getType(), url: contents.getURL(), pid: contents.getOSProcessId() })),
        trays: global.roundhouseBackgroundFixture.trays.filter((tray) => !tray.isDestroyed()).length,
        requests: global.roundhouseLiveNotificationFixture.requests,
        unexpected: global.roundhouseLiveNotificationFixture.unexpected,
        notifications: global.roundhouseLiveNotificationFixture.notifications,
        spawned: global.roundhouseBackgroundFixture.spawned,
        blockedNetwork: global.roundhouseBackgroundFixture.network,
        startup: global.roundhouseBackgroundFixture.startup,
        external: global.roundhouseBackgroundFixture.external,
      }));
    try {
      // Initial hydration and the first real monitor poll both run offline for
      // our target; a different already-live channel must not cause a flood.
      await expect
        .poll(
          async () =>
            (await snapshot()).requests.filter(({ path }) => path === "/api/v2/channels/fixture_streamer/info").length,
          { timeout: 10000 },
        )
        .toBeGreaterThanOrEqual(2);
      let state = await snapshot();
      assert.equal(state.windows, 0);
      assert.deepEqual(state.contents, [], "No renderer webContents exist during windowless startup");
      assert.equal(state.trays, 1);
      assert.deepEqual(state.notifications, []);
      await application.evaluate(() => {
        global.roundhouseLiveNotificationFixture.live = true;
      });
      // This deliberately uses the production ten-second cadence, rather than
      // replacing the monitor timer or calling a fixture notification method.
      await expect
        .poll(async () => (await snapshot()).notifications, { timeout: 20000 })
        .toEqual([
          {
            title: "FixtureStreamer just went live on Kick",
            body: "A brand new fixture broadcast",
          },
        ]);
      await application.evaluate(() => new Promise((resolve) => setImmediate(() => setImmediate(resolve))));
      // The first transition used a real production interval. Replay only the
      // next scheduled poll to verify same-session de-duplication without an
      // extra ten-second delay, still traversing the actual adapter/monitor.
      await application.evaluate(() => {
        const poll = global.roundhouseLiveNotificationFixture.pollTimers.at(-1);
        clearTimeout(poll.timer);
        poll.callback();
      });
      await expect
        .poll(
          async () =>
            (await snapshot()).requests.filter(
              ({ path, live }) => path === "/api/v2/channels/fixture_streamer/info" && live,
            ).length,
        )
        .toBeGreaterThanOrEqual(2);
      await application.evaluate(() => new Promise((resolve) => setImmediate(() => setImmediate(resolve))));
      state = await snapshot();
      assert.equal(
        state.notifications.length,
        1,
        "Repeated checks and publishing the same broadcast emit one native notification",
      );
      assert.equal(state.windows, 0, "A background live notification does not recreate any renderer");
      assert.deepEqual(state.contents, [], "A background notification leaves every renderer webContents released");
      assert.ok(state.requests.some(({ path, live }) => path.endsWith("/fixture_streamer/info") && live));
      assert.ok(state.requests.every(({ method }) => method === "GET"));
      assert.deepEqual(state.unexpected, []);
      assert.deepEqual(state.spawned, []);
      assert.deepEqual(state.blockedNetwork, []);
      assert.deepEqual(state.startup, []);
      assert.deepEqual(state.external, []);
      console.log(
        "Background live notifications: real Kick monitor polling with zero windows/webContents, quiet startup including an already-live channel, exact Windows notification title/body and one notification per broadcast passed.",
      );
      console.log("Windowless live monitor Chromium process metrics:", JSON.stringify(state.metrics));
    } catch (error) {
      console.error("Background notification fixture diagnostics:", JSON.stringify(await snapshot().catch(() => null)));
      throw error;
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
