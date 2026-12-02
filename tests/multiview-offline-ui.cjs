// Actual App/deck recovery using in-memory library and native session fixtures.
// No account, playback, or chat request reaches a platform.
const { chromium, expect } = require("@playwright/test");
const esbuild = require("esbuild");
const sass = require("sass-embedded");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const entry = `
import React from "react";
import {createRoot} from "react-dom/client";
import App from "../standalone/renderer/src/App.jsx";
import {APP_THEME} from "../standalone/shared/theme.mjs";
Object.entries(APP_THEME).forEach(([key,value])=>document.documentElement.style.setProperty(key,value));
createRoot(document.getElementById("root")).render(<App/>);
`;

function installFixture() {
  const listeners = Object.fromEntries(
    ["Player", "Session", "Accounts", "Settings", "Fullscreen", "Library"].map((name) => [name, new Set()]),
  );
  const emit = (name, value) => listeners[name].forEach((callback) => callback(value));
  const idle = { status: "idle", pause: false, mute: false, volume: 80, qualities: [], quality: "auto" };
  const sessions = new Map([["primary", idle]]);
  let preferredVolume = 80;
  const versions = new Map();
  const invalidate = (id) => {
    const version = (versions.get(id) || 0) + 1;
    versions.set(id, version);
    return version;
  };
  const publish = (id, value) => {
    const state = { ...idle, ...value, id };
    sessions.set(id, state);
    emit(id === "primary" ? "Player" : "Session", state);
  };
  const api = {};
  for (const name of Object.keys(listeners))
    api[`on${name}`] = (callback) => {
      listeners[name].add(callback);
      return () => listeners[name].delete(callback);
    };
  for (const name of [
    "accounts",
    "settings",
    "library",
    "multiviewGroups",
    "saveMultiviewGroup",
    "removeMultiviewGroup",
    "saveSettings",
    "chatHistory",
    "chatEmotes",
    "bounds",
    "sessionBounds",
    "videoOverlayRegions",
    "videoPointer",
    "sendChat",
    "minimize",
    "maximize",
    "close",
  ])
    api[name] = (...args) =>
      window.fixtureNamedApi(name, args).then((result) => {
        if (name === "settings" || name === "saveSettings") preferredVolume = result.volume;
        if (name === "saveSettings") emit("Settings", result);
        return result;
      });
  api.openPlatform = async (platform, login) => {
    invalidate("primary");
    publish("primary", { status: "loading", mute: preferredVolume === 0, volume: preferredVolume, platform, login });
    const result = await window.fixtureNamedApi("openPlatform", [platform, login]);
    publish("primary", { status: result.status, mute: result.mute, volume: result.volume, platform, login });
  };
  api.sessionOpen = async (id, channel) => {
    invalidate(id);
    const result = await window.fixtureNamedApi("sessionOpen", [id, channel]);
    publish(id, { status: result.status, mute: true, volume: result.volume, ...channel });
  };
  api.sessionRevive = async (id, channel) => {
    if (!sessions.has(id)) return { revived: false };
    const version = invalidate(id);
    publish(id, { ...sessions.get(id), status: "loading", mute: true });
    const result = await window.fixtureNamedApi("sessionRevive", [id, channel]);
    // Mirrors the main process: removal/Stop supersedes a pending lookup.
    if (versions.get(id) !== version || !sessions.has(id)) return { revived: false };
    // MPV's file-loaded event can arrive either side of the IPC reply.
    if (sessions.get(id).status === "playing" || window.fixtureHoldPlaying === id) return result;
    publish(id, { ...sessions.get(id), ...channel, status: result.revived ? "playing" : "offline", mute: true });
    return result;
  };
  api.sessionSource = async (id, channel, automatic) => {
    invalidate(id);
    const result = await window.fixtureNamedApi("sessionSource", [id, channel, automatic]);
    if (result.switched) publish(id, { ...sessions.get(id), ...channel, status: "playing" });
    return result;
  };
  api.sessionMain = async (id) => {
    await window.fixtureNamedApi("sessionMain", [id]);
    window.fixtureMainId = id;
  };
  api.sessionClose = async (id) => {
    invalidate(id);
    sessions.delete(id);
    await window.fixtureNamedApi("sessionClose", [id]);
  };
  api.sessionListen = async (id) => {
    await window.fixtureNamedApi("sessionListen", [id]);
    for (const [key, value] of sessions) publish(key, { ...value, mute: key !== id });
  };
  const control = async (id, action, value) => {
    await window.fixtureNamedApi(
      id === "primary" ? "control" : "sessionControl",
      id === "primary" ? [action, value] : [id, action, value],
    );
    if (action === "mute" && sessions.has(id))
      publish(id, { ...sessions.get(id), mute: value === undefined ? !sessions.get(id).mute : value });
  };
  api.control = (action, value) => control("primary", action, value);
  api.sessionControl = (id, action, value) => control(id, action, value);
  api.stop = async () => {
    for (const id of versions.keys()) invalidate(id);
    sessions.clear();
    publish("primary", idle);
    await window.fixtureNamedApi("stop", []);
  };
  api.fullscreen = async (value) => {
    await window.fixtureNamedApi("fullscreen", [value]);
    emit("Fullscreen", value);
  };
  window.fixtureLibrary = (value) => emit("Library", value);
  window.fixtureState = (id, value) => publish(id, { ...sessions.get(id), ...value });
  window.fixtureSessions = () => Object.fromEntries(sessions);
  // Drive the real refresh callback without spending fifteen seconds per tick.
  const intervals = new Map();
  const nativeInterval = window.setInterval.bind(window);
  const nativeClear = window.clearInterval.bind(window);
  window.setInterval = (callback, delay, ...args) => {
    const id = nativeInterval(callback, delay, ...args);
    intervals.set(id, { callback, delay });
    return id;
  };
  window.clearInterval = (id) => {
    intervals.delete(id);
    nativeClear(id);
  };
  window.fixturePollPeriods = () => [...intervals.values()].map((entry) => entry.delay);
  window.fixturePoll = () =>
    [...intervals.values()].filter((entry) => entry.delay === 15000).forEach((entry) => entry.callback());
  window.roundhouse = api;
  window.WebSocket = class FixtureSocket extends EventTarget {
    static OPEN = 1;
    readyState = 0;
    send() {
      throw new Error("Fixture sockets cannot send.");
    }
    close() {
      this.readyState = 3;
    }
  };
}

module.exports = async () => {
  const { validateMultiviewGroup } = await import(
    pathToFileURL(path.resolve("standalone/shared/multiview-groups.mjs"))
  );
  const { PREFERENCE_DEFAULTS } = await import(pathToFileURL(path.resolve("standalone/shared/preferences.mjs")));
  const channel = (id, platform, login, isLive) => ({
    id,
    platform,
    login,
    name: login,
    isLive,
    title: `${login} title`,
  });
  const streamers = [
    {
      id: "alpha",
      name: "Alpha",
      isLive: true,
      viewers: 300,
      channels: [channel("101", "kick", "alpha_kick", false), channel("102", "twitch", "alpha_tv", true)],
    },
    {
      id: "beta",
      name: "Beta",
      isLive: true,
      viewers: 200,
      channels: [channel("201", "kick", "beta_kick", false), channel("202", "twitch", "beta_tv", true)],
    },
    {
      id: "gamma",
      name: "Gamma",
      isLive: true,
      viewers: 100,
      channels: [channel("301", "kick", "gamma_kick", true), channel("302", "twitch", "gamma_tv", true)],
    },
  ];
  const backing = {
    settings: { ...PREFERENCE_DEFAULTS, autoSwitchPlatform: false },
    groups: [],
    calls: [],
    pending: [],
    pendingSaves: [],
    pendingOpens: [],
  };
  const copy = (value) => (value === undefined ? null : JSON.parse(JSON.stringify(value)));
  const namedApi = async (name, args) => {
    if (!["bounds", "sessionBounds", "videoOverlayRegions", "videoPointer"].includes(name))
      backing.calls.push({ name, args: copy(args) });
    if (name === "accounts") return [];
    if (name === "settings") return copy(backing.settings);
    if (name === "library") return { streamers: copy(streamers), errors: {} };
    if (name === "multiviewGroups") return copy(backing.groups);
    if (name === "saveMultiviewGroup") {
      backing.groups.push({ ...validateMultiviewGroup(args[0]), id: `offline-fixture-${backing.groups.length + 1}` });
      if (backing.deferSaves)
        return new Promise((resolve) => backing.pendingSaves.push({ resolve: () => resolve(copy(backing.groups)) }));
      return copy(backing.groups);
    }
    if (name === "removeMultiviewGroup") return [];
    if (name === "saveSettings") {
      Object.assign(backing.settings, args[0]);
      return copy(backing.settings);
    }
    if (name === "chatHistory") return { roomId: null, messages: [] };
    if (name === "chatEmotes") return [];
    if (name === "videoPointer") return { clientX: 400, clientY: 350, appFocused: true };
    if (["openPlatform", "sessionOpen", "sessionSource", "sessionRevive"].includes(name)) {
      const target = name === "openPlatform" ? { platform: args[0], login: args[1] } : args[1];
      const followed = streamers
        .flatMap((streamer) => streamer.channels)
        .find((entry) => entry.platform === target.platform && entry.login === target.login);
      assert.ok(followed, "Playback recovery must use a linked platform identity");
      if (name === "sessionRevive") return new Promise((resolve) => backing.pending.push({ id: args[0], resolve }));
      if (name === "sessionSource") return { switched: true };
      if (name === "openPlatform" && target.login === backing.deferOpenLogin)
        return new Promise((resolve) => backing.pendingOpens.push({ resolve }));
      return {
        status: followed.isLive ? "playing" : "offline",
        mute: backing.settings.volume === 0,
        volume: backing.settings.volume,
      };
    }
    if (name === "sendChat") throw new Error("This test never sends chat.");
    if (
      [
        "stop",
        "sessionListen",
        "sessionMain",
        "sessionClose",
        "fullscreen",
        "bounds",
        "sessionBounds",
        "videoOverlayRegions",
        "control",
        "sessionControl",
      ].includes(name)
    )
      return null;
    throw new Error(`Unexpected fixture API ${name}`);
  };
  const folder = path.resolve(".cache", `multiview-offline-ui-${Date.now()}`);
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(path.resolve("artifacts"), { recursive: true });
  const bundle = path.join(folder, "fixture.js");
  await esbuild.build({
    stdin: { contents: entry, resolveDir: path.resolve("tests"), loader: "jsx" },
    outfile: bundle,
    bundle: true,
    jsx: "automatic",
    loader: { ".png": "dataurl" },
  });
  const css = `${fs.readFileSync(bundle.replace(/\.js$/, ".css"), "utf8")}\n${sass.compile(path.resolve("standalone/renderer/src/styles/main.scss")).css}`;
  const fixtureHtml = `<meta charset="utf-8"><style>${css}</style><div id="root"></div><script src="/fixture.js"></script>`;
  const browser = await chromium.launch({
    headless: true,
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.exposeFunction("fixtureNamedApi", namedApi);
    await context.addInitScript(installFixture);
    await context.route(/^https?:/, (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === "localhost")
        return route.fulfill({
          contentType: url.pathname === "/fixture.js" ? "text/javascript" : "text/html",
          body: url.pathname === "/fixture.js" ? fs.readFileSync(bundle, "utf8") : fixtureHtml,
        });
      if (url.hostname === "7tv.io")
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ emotes: [] }) });
      return route.abort();
    });
    context.on("page", (child) => child.on("pageerror", (error) => errors.push(error.message)));
    const page = await context.newPage();
    const popup = page.waitForEvent("popup");
    await page.goto("http://localhost/roundhouse-offline-fixture");
    const overlay = await popup;
    await overlay.setViewportSize({ width: 1440, height: 900 });
    const pane = overlay.getByRole("dialog", { name: /Multiview/ });
    const wake = async () => {
      await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointermove", { clientX: 400, clientY: 350 })));
      await expect(page.locator(".rh-stage")).toHaveAttribute("data-controls-visible", "true");
    };
    const openPane = async () => {
      await wake();
      await overlay.getByRole("button", { name: "Open multiview", exact: true }).click();
      await expect(pane).toBeVisible();
    };
    const row = (name) => pane.locator(".rh-mv-stream").filter({ has: overlay.getByText(name, { exact: true }) });
    const source = (name) => pane.getByRole("combobox", { name: `Playback source for ${name}`, exact: true });
    const libraryEvent = (errors = {}) =>
      page.evaluate((value) => window.fixtureLibrary(value), { streamers: copy(streamers), errors });
    const setLive = (index, platform, value, stale = false) => {
      const streamer = streamers[index];
      Object.assign(
        streamer.channels.find((item) => item.platform === platform),
        { isLive: value, metadataStale: stale },
      );
      streamer.isLive = streamer.channels.some((item) => item.isLive);
    };
    const calls = (name) => backing.calls.filter((call) => call.name === name);
    const quiet = async () => {
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.waitForTimeout(150);
    };
    const state = (id, value) => page.evaluate(({ id, value }) => window.fixtureState(id, value), { id, value });
    const sessions = () => page.evaluate(() => window.fixtureSessions());
    const complete = async (pending) => {
      pending.resolve({ revived: true });
      await expect.poll(async () => (await sessions())[pending.id]?.status).toBe("playing");
    };
    const mainIs = (id) => expect.poll(() => page.evaluate(() => window.fixtureMainId)).toBe(id);
    const videos = page.locator(".rh-watch-layout .rh-video");
    const titleIs = async (value) => {
      await expect(page).toHaveTitle(`${value} — Roundhouse`);
      await expect(page.locator(".rh-title-stream")).toHaveText(value);
      await expect(page.locator(".rh-title-stream")).toHaveAttribute("title", `${value} — Roundhouse`);
    };
    const offlineCountIs = async (count) => {
      for (const surface of [page, overlay]) await expect(surface.locator(".rh-watch-waiting-count")).toHaveCount(0);
      const control = overlay.locator(".rh-multiview-control");
      await expect(control).toHaveCount(1);
      await expect(control.locator(':scope > button[aria-label="Open multiview"]')).toHaveCount(1);
      const status = control.locator(":scope > .rh-multiview-offline-count");
      await expect(status).toHaveCount(count ? 1 : 0);
      if (count) {
        await expect(status).toHaveText(`${count} offline`);
        await expect(status).toHaveAttribute("title", /return automatically when they go live/i);
      }
    };
    const checkOfflineToolbar = async () => {
      await wake();
      const status = overlay.locator(".rh-multiview-offline-count");
      await expect(status).toBeVisible();
      const boxes = await overlay.locator(".rh-multiview-control").evaluate((control) => {
        const button = control.querySelector("button").getBoundingClientRect();
        const status = control.querySelector(".rh-multiview-offline-count");
        const bounds = status.getBoundingClientRect();
        const heading = control.closest(".rh-watch-heading").getBoundingClientRect();
        return {
          button: { right: button.right, centerY: button.y + button.height / 2 },
          status: { x: bounds.x, right: bounds.right, centerY: bounds.y + bounds.height / 2 },
          headingRight: heading.right,
          position: getComputedStyle(status).position,
        };
      });
      assert.equal(boxes.position, "static", "Offline status stays in the toolbar flow");
      assert.ok(boxes.status.x >= boxes.button.right, "Offline count follows the Multiview button without overlap");
      assert.ok(Math.abs(boxes.status.centerY - boxes.button.centerY) < 1, "Offline count and Multiview share a row");
      assert.ok(boxes.status.right <= boxes.headingRight, "Offline count fits within the playback heading");
    };

    await page.getByRole("button", { name: "Watch Alpha", exact: true }).click();
    await openPane();
    await source("Alpha").selectOption("auto");
    await pane.getByRole("button", { name: "Add Beta on Twitch", exact: true }).click();
    await pane.getByRole("button", { name: "Add Gamma on Twitch", exact: true }).click();
    const betaId = calls("sessionOpen").find((call) => call.args[1].login === "beta_tv").args[0];
    const gammaId = calls("sessionOpen").find((call) => call.args[1].login === "gamma_tv").args[0];
    await expect(videos).toHaveCount(3);
    await titleIs("Multiview: 3/3, Alpha, Beta, Gamma");
    await offlineCountIs(0);
    await expect.poll(() => page.evaluate(() => window.fixturePollPeriods())).toContain(15000);
    const pollsBefore = calls("library").length;
    await page.evaluate(() => window.fixturePoll());
    await expect.poll(() => calls("library").length).toBeGreaterThan(pollsBefore);
    assert.equal(
      backing.settings.autoSwitchPlatform,
      false,
      "Offline recovery polling is independent of Auto source upgrades",
    );

    // The native offline status hides Main and promotes an existing live
    // session. Library metadata alone must not hide a working native player.
    setLive(0, "twitch", false);
    await libraryEvent();
    await quiet();
    await expect(videos).toHaveCount(3);
    const offlineStart = backing.calls.length;
    await state("primary", { status: "offline" });
    await mainIs(betaId);
    await expect(videos).toHaveCount(2);
    await expect(page.locator('.rh-other-tile[data-stream-id="primary"]')).toHaveCount(0);
    await expect(row("Alpha").locator(".rh-mv-waiting-status")).toHaveText("Offline");
    await expect(row("Alpha").locator(".rh-mv-waiting-status")).toHaveAttribute(
      "title",
      /return automatically when they go live/i,
    );
    await expect(row("Alpha")).not.toContainText(/return when live|return automatically/i);
    await offlineCountIs(1);
    await expect(row("Alpha").getByRole("button", { name: /^(Mute|Unmute) Alpha$/ })).toBeDisabled();
    await expect(row("Alpha").getByRole("button", { name: "Make Alpha main", exact: true })).toBeDisabled();
    await expect(source("Alpha")).toBeEnabled();
    await expect(pane.locator(".rh-mv-stream")).toHaveCount(3);
    await expect(pane.locator(".rh-mv-count")).toHaveText("3/7");
    await expect.poll(async () => (await sessions())[betaId]?.mute).toBe(false);
    await titleIs("Multiview: 2/3, Beta, Alpha, Gamma");
    assert.equal(
      backing.calls
        .slice(offlineStart)
        .some((call) => ["openPlatform", "sessionOpen", "sessionClose", "stop"].includes(call.name)),
      false,
      "Automatic promotion retains all native sessions",
    );
    await pane.getByRole("button", { name: "Save group", exact: true }).click();
    await pane.getByRole("textbox", { name: "Multiview group name", exact: true }).fill("Waiting roster");
    await pane.getByRole("button", { name: "Save", exact: true }).click();
    await expect(pane.getByText("Saved", { exact: true })).toBeVisible();
    assert.deepEqual(backing.groups[0].channels.map((item) => item.login).sort(), ["alpha_tv", "beta_tv", "gamma_tv"]);
    assert.equal(backing.groups[0].channels.find((item) => item.login === "alpha_tv").selection, "auto");
    assert.equal(backing.groups[0].main, "twitch:beta_tv");
    await titleIs("Waiting roster: 2/3, Beta, Alpha, Gamma");
    await overlay.screenshot({ path: path.resolve("artifacts", "standalone-multiview-offline.png") });
    await page.screenshot({ path: path.resolve("artifacts", "standalone-multiview-offline-player.png") });
    await pane.getByRole("button", { name: "Done", exact: true }).click();
    await checkOfflineToolbar();
    await overlay.screenshot({ path: path.resolve("artifacts", "standalone-multiview-offline-toolbar.png") });
    await page.setViewportSize({ width: 900, height: 700 });
    await overlay.setViewportSize({ width: 900, height: 700 });
    await checkOfflineToolbar();
    await overlay.screenshot({ path: path.resolve("artifacts", "standalone-multiview-offline-toolbar-narrow.png") });
    await page.setViewportSize({ width: 1440, height: 900 });
    await overlay.setViewportSize({ width: 1440, height: 900 });
    await openPane();

    // Auto can revive on its preferred live linked source, even with source
    // upgrades disabled. Pending/loading recovery remains outside the layout.
    setLive(0, "kick", true);
    await libraryEvent();
    await expect.poll(() => backing.pending.length).toBe(1);
    await expect(row("Alpha").locator(".rh-mv-waiting-status")).toHaveText("Returning…");
    await expect(row("Alpha")).not.toContainText(/return when live|return automatically/i);
    await offlineCountIs(1);
    assert.deepEqual(calls("sessionRevive").at(-1).args, ["primary", { platform: "kick", login: "alpha_kick" }]);
    await expect(videos).toHaveCount(2);
    for (let tick = 0; tick < 3; tick++) {
      await libraryEvent();
      await state("primary", { cacheAhead: tick, pointerActivity: tick });
    }
    await quiet();
    assert.equal(calls("sessionRevive").length, 1, "Library and MPV chatter do not duplicate a pending revival");
    await page.evaluate(() => window.roundhouse.saveSettings({ autoSwitchPlatform: true }));
    const sourceCallsBeforeEarlyPlaying = calls("sessionSource").length;
    await state("primary", { status: "playing", platform: "kick", login: "alpha_kick", mute: true });
    await expect(videos).toHaveCount(2);
    await quiet();
    assert.equal(
      calls("sessionRevive").length,
      1,
      "A playing event arriving before the IPC reply cannot restart recovery",
    );
    assert.equal(
      calls("sessionSource").length,
      sourceCallsBeforeEarlyPlaying,
      "A pending revival cannot trigger a second Auto source lookup",
    );
    await complete(backing.pending[0]);
    await expect(videos).toHaveCount(3);
    await offlineCountIs(0);
    await page.evaluate(() => window.roundhouse.saveSettings({ autoSwitchPlatform: false }));
    await mainIs(betaId);
    await expect(source("Alpha")).toHaveValue("auto");
    await expect(row("Alpha")).toContainText("Kick");
    assert.equal((await sessions()).primary.mute, true, "A returning companion must not steal audio");
    assert.equal((await sessions())[betaId].mute, false);

    // Stale live metadata cannot start recovery. An explicit Twitch selection
    // must also stay waiting while only its linked Kick account is live.
    setLive(2, "twitch", true, true);
    setLive(2, "kick", true, true);
    await libraryEvent({ twitch: "Fixture metadata unavailable", kick: "Fixture metadata unavailable" });
    await state(gammaId, { status: "offline" });
    await quiet();
    assert.equal(calls("sessionRevive").length, 1);
    await expect(videos).toHaveCount(2);
    setLive(2, "twitch", false);
    setLive(2, "kick", true);
    await libraryEvent();
    await quiet();
    assert.equal(calls("sessionRevive").length, 1);
    setLive(2, "twitch", true);
    await libraryEvent();
    await expect.poll(() => backing.pending.length).toBe(2);
    assert.deepEqual(calls("sessionRevive").at(-1).args, [gammaId, { platform: "twitch", login: "gamma_tv" }]);
    await page.evaluate((id) => {
      window.fixtureHoldPlaying = id;
    }, gammaId);
    backing.pending[1].resolve({ revived: true });
    await quiet();
    await expect(videos).toHaveCount(2);
    assert.equal(
      (await sessions())[gammaId].status,
      "loading",
      "An IPC success reply alone does not reveal a loading session",
    );
    await state(gammaId, { status: "playing" });
    await page.evaluate(() => {
      window.fixtureHoldPlaying = undefined;
    });
    await expect(videos).toHaveCount(3);
    await mainIs(betaId);
    assert.equal((await sessions())[gammaId].mute, true);

    // Every selection remains available when no native session is live. The
    // first return receives Main and restores the previous audible intent.
    for (const [index, streamer] of streamers.entries())
      for (const channel of streamer.channels) setLive(index, channel.platform, false);
    await libraryEvent();
    await state("primary", { status: "offline" });
    await state(gammaId, { status: "offline" });
    await state(betaId, { status: "offline" });
    await expect(videos).toHaveCount(0);
    await expect(page.getByText("Waiting for streams", { exact: true })).toBeVisible();
    await expect(page.locator(".rh-watch-waiting")).toHaveText("Waiting for streams");
    await expect(page.locator(".rh-watch-waiting")).toHaveAttribute("title", /return automatically when they go live/i);
    await expect(pane).not.toContainText(/return when live|return automatically/i);
    await offlineCountIs(3);
    await expect(page.locator(".rh-chat-pane")).toBeVisible();
    await expect(pane.locator(".rh-mv-stream")).toHaveCount(3);
    await titleIs("Waiting roster: 0/3, Beta, Alpha, Gamma");
    await pane.getByRole("button", { name: "Done", exact: true }).click();
    await checkOfflineToolbar();
    await page.screenshot({ path: path.resolve("artifacts", "standalone-multiview-waiting.png") });
    await overlay.screenshot({ path: path.resolve("artifacts", "standalone-multiview-waiting-toolbar.png") });
    await openPane();
    setLive(2, "twitch", true);
    await libraryEvent();
    await expect.poll(() => backing.pending.length).toBe(3);
    await expect(videos).toHaveCount(0);
    await complete(backing.pending[2]);
    await mainIs(gammaId);
    await expect(videos).toHaveCount(1);
    await expect.poll(async () => (await sessions())[gammaId]?.mute).toBe(false);
    await titleIs("Waiting roster: 1/3, Gamma, Alpha, Beta");

    // A user mute while the only live stream is Main survives another period
    // with everything offline; returning playback must never unmute by itself.
    await row("Gamma").getByRole("button", { name: "Mute Gamma", exact: true }).click();
    await expect.poll(async () => (await sessions())[gammaId]?.mute).toBe(true);
    setLive(2, "twitch", false);
    await libraryEvent();
    await state(gammaId, { status: "offline" });
    await expect(videos).toHaveCount(0);
    const listensBeforeMutedReturn = calls("sessionListen").length;
    setLive(0, "kick", true);
    await libraryEvent();
    await expect.poll(() => backing.pending.length).toBe(4);
    await complete(backing.pending[3]);
    await mainIs("primary");
    await expect(videos).toHaveCount(1);
    assert.equal((await sessions()).primary.mute, true);
    assert.equal(
      calls("sessionListen").length,
      listensBeforeMutedReturn,
      "All-muted intent survives all-offline recovery",
    );

    // Removing a waiting selection while its lookup is pending cannot append
    // it back into the roster when that lookup completes.
    setLive(1, "twitch", true);
    await libraryEvent();
    await expect.poll(() => backing.pending.length).toBe(5);
    await pane.getByRole("button", { name: "Remove Beta", exact: true }).click();
    backing.pending[4].resolve({ revived: true });
    await quiet();
    await expect(pane.locator(".rh-mv-stream")).toHaveCount(2);
    await expect(row("Beta")).toHaveCount(0);
    assert.equal((await sessions())[betaId], undefined);

    // Stop invalidates pending revival and returns to the library, including
    // its native fixture session guard, so a late result cannot reopen video.
    setLive(2, "twitch", true);
    await libraryEvent();
    await expect.poll(() => backing.pending.length).toBe(6);
    await pane.getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("button", { name: "Following library", exact: true }).click();
    await page.getByRole("button", { name: "Close mini player", exact: true }).click();
    backing.pending[5].resolve({ revived: true });
    await quiet();
    await expect(page.locator(".rh-mini-player")).toHaveCount(0);
    await expect(page.locator(".rh-watch-layout")).toHaveCount(0);
    assert.deepEqual(Object.keys(await sessions()), ["primary"]);
    assert.equal((await sessions()).primary.status, "idle");

    // A saved offline Main does not hold back its already-live companion, and
    // all three selections survive opening the group again.
    setLive(0, "kick", false);
    setLive(1, "twitch", false);
    await libraryEvent();
    await page.getByRole("button", { name: "Multiview groups", exact: true }).click();
    const opensBeforeSaved = calls("sessionOpen").length;
    await page.getByRole("button", { name: "Open multiview group Waiting roster", exact: true }).click();
    await expect.poll(() => calls("sessionOpen").length).toBe(opensBeforeSaved + 2);
    const reopenedGamma = calls("sessionOpen")
      .filter((call) => call.args[1].login === "gamma_tv")
      .at(-1).args[0];
    await mainIs(reopenedGamma);
    await expect(videos).toHaveCount(1);
    await openPane();
    await expect(pane.locator(".rh-mv-stream")).toHaveCount(3);
    await expect(source("Alpha")).toHaveValue("auto");
    await expect(source("Beta")).toHaveValue("twitch");
    await expect(row("Beta")).toContainText(/offline|waiting/i);
    await titleIs("Waiting roster: 1/3, Gamma, Beta, Alpha");

    // Watching an existing waiting selection from Following is an explicit
    // source action and must invalidate its pending native revival as well.
    setLive(1, "twitch", true);
    await libraryEvent();
    await expect.poll(() => backing.pending.length).toBe(7);
    const waitingBetaId = backing.pending[6].id;
    await pane.getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("button", { name: "Following library", exact: true }).click();
    const explicitWatchStart = backing.calls.length;
    await page.getByRole("button", { name: "Watch Beta", exact: true }).click();
    await mainIs(waitingBetaId);
    await expect(videos).toHaveCount(1);
    assert.deepEqual(backing.calls.slice(explicitWatchStart).find((call) => call.name === "sessionSource").args, [
      waitingBetaId,
      { platform: "twitch", login: "beta_tv" },
      false,
    ]);
    backing.pending[6].resolve({ revived: true });
    await quiet();
    await openPane();
    await expect(pane.locator(".rh-mv-stream")).toHaveCount(1);
    await expect(row("Beta")).toBeVisible();
    await titleIs("Beta");

    // Saving uses the watch that started it. A delayed persistence reply may
    // update saved groups, but cannot rename a newer single-stream watch.
    const beginDeferredSave = async (name) => {
      await pane.getByRole("button", { name: "Save group", exact: true }).click();
      await pane.getByRole("textbox", { name: "Multiview group name", exact: true }).fill(name);
      await pane.getByRole("button", { name: "Save", exact: true }).click();
    };
    backing.deferSaves = true;
    await pane.getByRole("button", { name: "Add Gamma on Twitch", exact: true }).click();
    await beginDeferredSave("Delayed Watch");
    await expect.poll(() => backing.pendingSaves.length).toBe(1);
    await pane.getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("button", { name: "Following library", exact: true }).click();
    await page.getByRole("button", { name: "Watch Gamma", exact: true }).click();
    await titleIs("Gamma");
    backing.pendingSaves[0].resolve();
    await quiet();
    await titleIs("Gamma");
    assert.ok(
      backing.groups.some((group) => group.name === "Delayed Watch"),
      "The stale save still persists its group",
    );

    // Stop also supersedes the save's title intent while allowing persistence
    // to finish and leaving the following library usable.
    await openPane();
    await pane.getByRole("button", { name: "Add Beta on Twitch", exact: true }).click();
    await beginDeferredSave("Delayed Stop");
    await expect.poll(() => backing.pendingSaves.length).toBe(2);
    await pane.getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("button", { name: "Following library", exact: true }).click();
    await page.getByRole("button", { name: "Close mini player", exact: true }).click();
    backing.pendingSaves[1].resolve();
    await quiet();
    await expect(page).toHaveTitle("Roundhouse");
    await expect(page.locator(".rh-title-stream")).toHaveCount(0);
    await expect(page.locator(".rh-mini-player")).toHaveCount(0);
    assert.ok(backing.groups.some((group) => group.name === "Delayed Stop"));
    backing.deferSaves = false;

    const openSavedRoster = async () => {
      const toggle = page.getByRole("button", { name: "Multiview groups", exact: true });
      if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
      await page.getByRole("button", { name: "Open multiview group Waiting roster", exact: true }).click();
    };

    // A persisted zero volume is an explicit silent startup. Opening an
    // entirely offline saved group must preserve it through the first return.
    for (const [index, streamer] of streamers.entries())
      for (const channel of streamer.channels) setLive(index, channel.platform, false);
    await page.evaluate(() => window.roundhouse.saveSettings({ volume: 0 }));
    await libraryEvent();
    const listensBeforeSilentGroup = calls("sessionListen").length;
    await openSavedRoster();
    await expect(page.getByText("Waiting for streams", { exact: true })).toBeVisible();
    await expect
      .poll(async () => Object.values(await sessions()).map((entry) => entry.status))
      .toEqual(["offline", "offline", "offline"]);
    assert.equal(calls("sessionListen").length, listensBeforeSilentGroup);
    setLive(2, "twitch", true);
    await libraryEvent();
    await expect.poll(() => backing.pending.length).toBe(8);
    await complete(backing.pending[7]);
    await mainIs(backing.pending[7].id);
    await expect(videos).toHaveCount(1);
    await quiet();
    assert.equal(
      (await sessions())[backing.pending[7].id].mute,
      true,
      "The first live return preserves persisted zero-volume mute",
    );
    assert.equal((await sessions())[backing.pending[7].id].volume, 0);
    assert.equal(calls("sessionListen").length, listensBeforeSilentGroup);

    // A primary lookup that never reached playing can finish offline after
    // the user muted a live companion. Its old initial audio state must not
    // be treated as an audible stream ending and undo the newer mute.
    await page.getByRole("button", { name: "Following library", exact: true }).click();
    await page.getByRole("button", { name: "Close mini player", exact: true }).click();
    await page.evaluate(() => window.roundhouse.saveSettings({ volume: 80 }));
    setLive(1, "twitch", true);
    await libraryEvent();
    backing.deferOpenLogin = "beta_tv";
    const startupOpensBefore = calls("sessionOpen").length;
    await openSavedRoster();
    await expect.poll(() => backing.pendingOpens.length).toBe(1);
    await expect.poll(() => calls("sessionOpen").length).toBe(startupOpensBefore + 2);
    const startupGammaId = calls("sessionOpen")
      .filter((call) => call.args[1].login === "gamma_tv")
      .at(-1).args[0];
    await openPane();
    await pane.getByRole("button", { name: "Make Gamma main", exact: true }).click();
    await mainIs(startupGammaId);
    await expect.poll(async () => (await sessions())[startupGammaId]?.mute).toBe(false);
    await row("Gamma").getByRole("button", { name: "Mute Gamma", exact: true }).click();
    await expect.poll(async () => (await sessions())[startupGammaId]?.mute).toBe(true);
    const listensBeforeLateOffline = calls("sessionListen").length;
    backing.deferOpenLogin = null;
    backing.pendingOpens[0].resolve({ status: "offline", mute: false, volume: 80 });
    await quiet();
    await mainIs(startupGammaId);
    assert.equal(
      (await sessions())[startupGammaId].mute,
      true,
      "A never-playing primary cannot undo a newer user mute",
    );
    assert.equal(calls("sessionListen").length, listensBeforeLateOffline);
    assert.equal(
      backing.calls.some((call) => call.name === "sendChat"),
      false,
    );
    assert.deepEqual(errors, []);
    console.log(
      "Multiview offline: retained roster, no-restart promotion, hidden pending recovery, linked source policy, stale/pending guards, persisted/user audio intent, late startup/save races, removal/Stop races, saved groups and independent refresh passed",
    );
  } finally {
    await browser.close();
  }
};

if (require.main === module)
  module.exports().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
