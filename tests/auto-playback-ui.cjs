// Actual App/deck workflow with fixture library events and native session APIs.
// All playback, accounts and chat stay in-memory; no platform request is sent.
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
  const sourceVersions = new Map();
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
        if (name === "saveSettings") emit("Settings", result);
        return result;
      });
  const publish = (id, value) => {
    const state = { ...idle, ...value, id };
    sessions.set(id, state);
    emit(id === "primary" ? "Player" : "Session", state);
  };
  api.openPlatform = async (platform, login) => {
    const result = await window.fixtureNamedApi("openPlatform", [platform, login]);
    publish("primary", { status: result.status, mute: false, platform, login });
  };
  api.sessionOpen = async (id, channel) => {
    const result = await window.fixtureNamedApi("sessionOpen", [id, channel]);
    publish(id, { status: result.status, mute: true, ...channel });
  };
  api.sessionSource = async (id, channel, automatic) => {
    const version = (sourceVersions.get(id) || 0) + 1;
    sourceVersions.set(id, version);
    const result = await window.fixtureNamedApi("sessionSource", [id, channel, automatic]);
    // The main process abandons a preflight superseded by a newer source choice.
    if (sourceVersions.get(id) !== version) return { switched: false };
    if (result.switched) publish(id, { ...sessions.get(id), status: "playing", ...channel });
    return result;
  };
  api.sessionMain = async (id) => {
    await window.fixtureNamedApi("sessionMain", [id]);
    window.fixtureMainId = id;
  };
  api.sessionClose = async (id) => {
    sourceVersions.set(id, (sourceVersions.get(id) || 0) + 1);
    await window.fixtureNamedApi("sessionClose", [id]);
    sessions.delete(id);
  };
  api.sessionListen = async (id) => {
    await window.fixtureNamedApi("sessionListen", [id]);
    for (const [key, value] of sessions) publish(key, { ...value, mute: key !== id });
  };
  api.stop = async () => {
    for (const [id, version] of sourceVersions) sourceVersions.set(id, version + 1);
    await window.fixtureNamedApi("stop", []);
    sessions.clear();
    publish("primary", idle);
  };
  api.fullscreen = async (value) => {
    await window.fixtureNamedApi("fullscreen", [value]);
    emit("Fullscreen", value);
  };
  api.control = (...args) => window.fixtureNamedApi("control", args);
  api.sessionControl = (...args) => window.fixtureNamedApi("sessionControl", args);
  window.fixtureLibrary = (value) => emit("Library", value);
  window.fixtureState = (id, value) => publish(id, { ...sessions.get(id), ...value });
  window.fixtureSessions = () => Object.fromEntries(sessions);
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
      channels: [
        { ...channel("301", "kick", "gamma_kick", true), category: "Fortnite" },
        channel("302", "twitch", "gamma_tv", true),
      ],
    },
  ];
  const backing = {
    settings: { ...PREFERENCE_DEFAULTS, autoSwitchPlatform: false },
    visibility: { categoryRules: [], hiddenStreamers: [] },
    groups: [],
    calls: [],
    refuseUpgrade: false,
    deferUpgrades: false,
    pendingUpgrades: [],
  };
  const copy = (value) => (value === undefined ? null : JSON.parse(JSON.stringify(value)));
  const namedApi = async (name, args) => {
    if (!["bounds", "sessionBounds", "videoOverlayRegions", "videoPointer"].includes(name))
      backing.calls.push({ name, args: copy(args) });
    if (name === "accounts") return [];
    if (name === "settings") return copy(backing.settings);
    if (name === "library") return { streamers: copy(streamers), visibility: copy(backing.visibility), errors: {} };
    if (name === "multiviewGroups") return copy(backing.groups);
    if (name === "saveMultiviewGroup") {
      backing.groups.push({ ...validateMultiviewGroup(args[0]), id: `auto-fixture-${backing.groups.length + 1}` });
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
    if (["openPlatform", "sessionOpen", "sessionSource"].includes(name)) {
      const target = name === "openPlatform" ? { platform: args[0], login: args[1] } : args[1];
      const followed = streamers
        .flatMap((streamer) => streamer.channels)
        .find((candidate) => candidate.platform === target.platform && candidate.login === target.login);
      assert.ok(followed, "Playback uses an explicit linked platform identity");
      if (name === "sessionSource") {
        if (args[2] && backing.deferUpgrades)
          return new Promise((resolve) => backing.pendingUpgrades.push({ id: args[0], resolve }));
        return { switched: !args[2] || (followed.isLive && !backing.refuseUpgrade) };
      }
      return { status: followed.isLive ? "playing" : "offline" };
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
  const folder = path.resolve(".cache", `auto-playback-ui-${Date.now()}`);
  fs.mkdirSync(folder, { recursive: true });
  const bundle = path.join(folder, "fixture.js");
  await esbuild.build({
    stdin: { contents: entry, resolveDir: path.resolve("tests"), loader: "jsx" },
    outfile: bundle,
    bundle: true,
    jsx: "automatic",
    loader: { ".png": "dataurl" },
  });
  const css = `${fs.readFileSync(bundle.replace(/\.js$/, ".css"), "utf8")}\n${sass.compile(path.resolve("standalone/renderer/src/styles/main.scss")).css}`;
  const fixtureHtml = `<style>${css}</style><div id="root"></div><script src="/fixture.js"></script>`;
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
    await page.goto("http://localhost/roundhouse-auto-fixture");
    const overlay = await popup;
    await overlay.setViewportSize({ width: 1440, height: 900 });
    const wake = async () => {
      await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointermove", { clientX: 400, clientY: 350 })));
      await expect(page.locator(".rh-stage")).toHaveAttribute("data-controls-visible", "true");
    };
    const pane = overlay.getByRole("dialog", { name: /Multiview/ });
    const openPane = async () => {
      await wake();
      await overlay.getByRole("button", { name: "Open multiview", exact: true }).click();
      await expect(pane).toBeVisible();
    };
    const source = (name) => pane.getByRole("combobox", { name: `Playback source for ${name}`, exact: true });
    const row = (name) => pane.locator(".rh-mv-stream").filter({ has: overlay.getByText(name, { exact: true }) });
    const platformLabel = (name) => row(name).locator(".rh-mv-stream-name > span");
    const libraryEvent = async (errors = {}) =>
      page.evaluate((data) => window.fixtureLibrary(data), {
        streamers: copy(streamers),
        visibility: copy(backing.visibility),
        errors,
      });
    const kickLive = (live, stale = false) => {
      for (const streamer of streamers.slice(0, 2))
        Object.assign(streamer.channels[0], { isLive: live, metadataStale: stale });
    };
    const switches = () => backing.calls.filter((call) => call.name === "sessionSource");
    const quiet = async () => {
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.waitForTimeout(150);
    };
    const settings = overlay.getByRole("dialog", { name: "Settings", exact: true });
    const openSettings = async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await settings.getByRole("tab", { name: "Playback", exact: true }).click();
    };
    const closeSettings = () => settings.getByRole("button", { name: "Close settings", exact: true }).click();
    const openSaved = async () => {
      await page.getByRole("button", { name: "Following library", exact: true }).click();
      const groupsToggle = page.getByRole("button", { name: "Multiview groups", exact: true });
      await expect(groupsToggle).toHaveAttribute("aria-expanded", "false");
      await groupsToggle.click();
      await expect(page.getByRole("region", { name: "Multiview groups", exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Open multiview group Automatic", exact: true }).click();
      await expect
        .poll(() => backing.calls.filter((call) => call.name === "sessionListen").at(-1)?.args[0])
        .toBe("primary");
      await openPane();
    };

    await page.getByRole("button", { name: "Watch Gamma", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.fixtureSessions().primary.platform)).toBe("kick");
    await wake();
    const watchPlatform = overlay.getByRole("combobox", { name: "Watch platform", exact: true });
    const watchOptions = overlay.getByRole("listbox", { name: "Watch platform", exact: true });
    const autoOption = watchOptions.getByRole("option", { name: "Auto", exact: true });
    const kickOption = watchOptions.getByRole("option", { name: "Kick", exact: true });
    await expect(watchPlatform).toHaveAttribute("data-value", "auto");
    await watchPlatform.click();
    await expect(autoOption).toHaveAttribute("aria-selected", "true");
    await expect(kickOption).toHaveAttribute("aria-selected", "false");
    const sameSourceSwitches = switches().length;
    await kickOption.click();
    await expect(watchPlatform).toHaveAttribute("data-value", "kick");
    await watchPlatform.click();
    await expect(kickOption).toHaveAttribute("aria-selected", "true");
    await autoOption.click();
    await expect(watchPlatform).toHaveAttribute("data-value", "auto");
    assert.equal(switches().length, sameSourceSwitches, "Selecting the current source or Auto keeps the player");
    await page.getByRole("button", { name: "Following library", exact: true }).click();

    backing.visibility.categoryRules = [{ name: "Fortnite", mode: "hide" }];
    await libraryEvent();
    await openSettings();
    const upgradeToggle = settings.getByRole("checkbox", { name: /Automatically switch Auto streams/ });
    await upgradeToggle.click();
    await expect(upgradeToggle).toBeChecked();
    await closeSettings();
    await page.getByRole("button", { name: "Watch Gamma", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.fixtureSessions().primary.platform)).toBe("twitch");
    await quiet();
    assert.equal(switches().length, sameSourceSwitches, "Auto cannot upgrade to a hidden live category");
    await wake();
    await watchPlatform.click();
    await kickOption.click();
    await expect(watchPlatform).toHaveAttribute("data-value", "kick");
    await expect.poll(() => page.evaluate(() => window.fixtureSessions().primary.platform)).toBe("kick");
    await watchPlatform.click();
    await autoOption.click();
    await expect(watchPlatform).toHaveAttribute("data-value", "auto");
    await expect.poll(() => page.evaluate(() => window.fixtureSessions().primary.platform)).toBe("twitch");
    await openSettings();
    await upgradeToggle.click();
    await expect(upgradeToggle).not.toBeChecked();
    await closeSettings();
    await page.getByRole("button", { name: "Following library", exact: true }).click();

    await page.getByRole("button", { name: "Watch Alpha", exact: true }).click();
    await openPane();
    await source("Alpha").selectOption("auto");
    await expect(source("Alpha")).toHaveValue("auto");
    await pane.getByRole("button", { name: "Add Beta automatically", exact: true }).click();
    await pane.getByRole("button", { name: "Add Gamma on Twitch", exact: true }).click();
    await expect(source("Beta")).toHaveValue("auto");
    await expect(source("Gamma")).toHaveValue("twitch");
    await pane.getByRole("button", { name: "Save group", exact: true }).click();
    await pane.getByRole("textbox", { name: "Multiview group name", exact: true }).fill("Automatic");
    await pane.getByRole("button", { name: "Save", exact: true }).click();
    await expect(pane.getByText("Saved", { exact: true })).toBeVisible();
    assert.deepEqual(
      backing.groups[0].channels.map(({ selection }) => selection),
      ["auto", "auto", undefined],
    );
    assert.equal(backing.groups[0].main, "twitch:alpha_tv");
    const betaId = backing.calls.find((call) => call.name === "sessionOpen" && call.args[1].login === "beta_tv")
      .args[0];
    const gammaId = backing.calls.find((call) => call.name === "sessionOpen" && call.args[1].login === "gamma_tv")
      .args[0];

    // A newly live preferred source stays opt-in. Promote a UUID session first
    // so an upgrade must retain both Main ownership and companion audio intent.
    kickLive(true);
    const disabledBefore = switches().length;
    await libraryEvent();
    await quiet();
    assert.equal(switches().length, disabledBefore);
    await pane.getByRole("button", { name: "Make Beta main", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.fixtureMainId)).toBe(betaId);
    await expect.poll(() => page.evaluate((id) => window.fixtureSessions()[id]?.mute, betaId)).toBe(false);
    await pane.getByRole("button", { name: "Done", exact: true }).click();
    kickLive(true, true);
    await libraryEvent({ kick: "Fixture metadata unavailable" });
    await openSettings();
    await expect(upgradeToggle).not.toBeChecked();
    await upgradeToggle.click();
    await expect.poll(() => backing.settings.autoSwitchPlatform).toBe(true);
    await expect(upgradeToggle).toBeChecked();
    await closeSettings();
    await quiet();
    assert.equal(switches().length, disabledBefore, "Stale metadata cannot trigger an automatic upgrade");

    backing.refuseUpgrade = true;
    await page.evaluate((id) => {
      window.fixtureState("primary", { pause: true, volume: 37 });
      window.fixtureState(id, { status: "error", volume: 62 });
    }, betaId);
    kickLive(true);
    await libraryEvent();
    await quiet();
    assert.equal(switches().length, disabledBefore, "Paused and errored sessions cannot automatically change sources");
    await page.evaluate((id) => {
      window.fixtureState("primary", { pause: false });
      window.fixtureState(id, { status: "playing" });
    }, betaId);
    await expect.poll(() => switches().length).toBe(disabledBefore + 2);
    await openPane();
    await expect(platformLabel("Alpha")).toHaveText(/Twitch/);
    await expect(platformLabel("Beta")).toHaveText(/Twitch/);
    await expect(source("Alpha")).toHaveValue("auto");
    await expect(source("Beta")).toHaveValue("auto");
    assert.equal(await page.evaluate(() => window.fixtureMainId), betaId);
    const refusedBeforeChatter = switches().length;
    for (let tick = 0; tick < 5; tick++) {
      await page.evaluate(
        ({ id, tick }) => {
          for (const key of ["primary", id])
            window.fixtureState(key, {
              cacheAhead: tick / 10,
              pointerX: tick * 11,
              pointerActivity: tick,
              ambientColors: [[tick, tick, tick]],
              volume: key === "primary" ? 37 : 62,
            });
        },
        { id: betaId, tick },
      );
      await quiet();
    }
    assert.equal(
      switches().length,
      refusedBeforeChatter,
      "MPV cache, pointer, glow and audio events cannot repeatedly retry a refused Auto source",
    );
    // A fresh offline-to-live event retries after main-process preflight has
    // rejected a no-longer-live candidate, retaining the old playing source.
    kickLive(false);
    await libraryEvent();
    await quiet();
    backing.refuseUpgrade = false;
    kickLive(true);
    const beforeUpgrade = backing.calls.length;
    await libraryEvent();
    await expect.poll(() => switches().length).toBe(disabledBefore + 4);
    await expect(platformLabel("Alpha")).toHaveText(/Kick/);
    await expect(platformLabel("Beta")).toHaveText(/Kick/);
    await expect(platformLabel("Gamma")).toHaveText(/Twitch/);
    const upgradeCalls = backing.calls.slice(beforeUpgrade);
    assert.deepEqual(
      upgradeCalls
        .filter((call) => call.name === "sessionSource")
        .map((call) => call.args)
        .sort((a, b) => a[0].localeCompare(b[0])),
      [
        [betaId, { platform: "kick", login: "beta_kick" }, true],
        ["primary", { platform: "kick", login: "alpha_kick" }, true],
      ].sort((a, b) => a[0].localeCompare(b[0])),
    );
    assert.equal(
      upgradeCalls.some((call) => ["stop", "sessionMain", "sessionListen", "sessionClose"].includes(call.name)),
      false,
    );
    const native = await page.evaluate(() => ({ main: window.fixtureMainId, sessions: window.fixtureSessions() }));
    assert.equal(native.main, betaId);
    assert.equal(native.sessions[betaId].mute, false);
    assert.equal(native.sessions.primary.mute, true);
    assert.equal(native.sessions[gammaId].mute, true);
    assert.equal(native.sessions.primary.volume, 37);
    assert.equal(native.sessions[betaId].volume, 62);

    // Lower-priority live sources and transient offline updates cannot downgrade.
    const afterUpgrade = switches().length;
    kickLive(false);
    await libraryEvent();
    await quiet();
    assert.equal(switches().length, afterUpgrade);
    await expect(platformLabel("Alpha")).toHaveText(/Kick/);
    await pane.getByRole("button", { name: "Done", exact: true }).click();
    await openSettings();
    await upgradeToggle.click();
    await expect.poll(() => backing.settings.autoSwitchPlatform).toBe(false);
    await expect(upgradeToggle).not.toBeChecked();
    await closeSettings();
    kickLive(true);
    await libraryEvent();
    const reopenStart = backing.calls.length;
    await openSaved();
    await expect(source("Alpha")).toHaveValue("auto");
    await expect(source("Beta")).toHaveValue("auto");
    await expect(source("Gamma")).toHaveValue("twitch");
    assert.deepEqual(backing.calls.slice(reopenStart).find((call) => call.name === "openPlatform").args, [
      "kick",
      "alpha_kick",
    ]);
    assert.deepEqual(
      backing.calls
        .slice(reopenStart)
        .filter((call) => call.name === "sessionOpen")
        .map((call) => call.args[1]),
      [
        { platform: "kick", login: "beta_kick" },
        { platform: "twitch", login: "gamma_tv" },
      ],
    );

    await pane.getByRole("button", { name: "Done", exact: true }).click();
    await openSettings();
    await settings.getByRole("button", { name: "Move Twitch up in playback priority", exact: true }).click();
    await expect.poll(() => backing.settings.playbackPlatformPriority[0]).toBe("twitch");
    await closeSettings();
    const priorityStart = backing.calls.length;
    await openSaved();
    assert.deepEqual(backing.calls.slice(priorityStart).find((call) => call.name === "openPlatform").args, [
      "twitch",
      "alpha_tv",
    ]);
    await expect(source("Alpha")).toHaveValue("auto");
    await expect(source("Beta")).toHaveValue("auto");
    await expect(source("Gamma")).toHaveValue("twitch");

    // Manual selection of the current Twitch source supersedes an in-flight
    // Auto upgrade, including main-process preflight and the saved selection.
    await pane.getByRole("button", { name: "Done", exact: true }).click();
    kickLive(false);
    await libraryEvent();
    await openSettings();
    await settings.getByRole("button", { name: "Move Kick up in playback priority", exact: true }).click();
    await expect.poll(() => backing.settings.playbackPlatformPriority[0]).toBe("kick");
    await upgradeToggle.click();
    await expect(upgradeToggle).toBeChecked();
    await closeSettings();
    await openPane();
    backing.deferUpgrades = true;
    kickLive(true);
    await libraryEvent();
    await expect.poll(() => backing.pendingUpgrades.length).toBe(2);
    const manualStart = backing.calls.length;
    await source("Alpha").selectOption("twitch");
    await expect(source("Alpha")).toHaveValue("twitch");
    assert.deepEqual(backing.calls.slice(manualStart).find((call) => call.name === "sessionSource").args, [
      "primary",
      { platform: "twitch", login: "alpha_tv" },
      false,
    ]);
    backing.deferUpgrades = false;
    for (const pending of backing.pendingUpgrades) pending.resolve({ switched: true });
    await expect(platformLabel("Beta")).toHaveText(/Kick/);
    await quiet();
    await expect(platformLabel("Alpha")).toHaveText(/Twitch/);
    await expect(source("Alpha")).toHaveValue("twitch");
    await expect(source("Beta")).toHaveValue("auto");
    assert.equal(await page.evaluate(() => window.fixtureSessions().primary.platform), "twitch");

    // Both keeping Main and reusing an existing companion must cancel the old
    // source preflight when an explicit platform is opened from Following.
    for (const name of ["Alpha", "Beta"]) {
      await pane.getByRole("button", { name: "Done", exact: true }).click();
      kickLive(false);
      await libraryEvent();
      await openSaved();
      const retainedId =
        name === "Alpha"
          ? "primary"
          : backing.calls.filter((call) => call.name === "sessionOpen" && call.args[1].login === "beta_tv").at(-1)
              .args[0];
      backing.deferUpgrades = true;
      const pendingStart = backing.pendingUpgrades.length;
      kickLive(true);
      await libraryEvent();
      await expect.poll(() => backing.pendingUpgrades.length).toBe(pendingStart + 2);
      await pane.getByRole("button", { name: "Done", exact: true }).click();
      await page.getByRole("button", { name: "Following library", exact: true }).click();
      await page.getByRole("button", { name: `Channels for ${name}`, exact: true }).click();
      const details = overlay.getByRole("dialog", { name: `Channels for ${name}`, exact: true });
      const explicitOpen = backing.calls.length;
      await details.getByRole("button", { name: `Watch ${name.toLowerCase()}_tv on Twitch`, exact: true }).click();
      await openPane();
      await expect(source(name)).toHaveValue("twitch");
      assert.deepEqual(backing.calls.slice(explicitOpen).find((call) => call.name === "sessionSource").args, [
        retainedId,
        { platform: "twitch", login: `${name.toLowerCase()}_tv` },
        false,
      ]);
      backing.deferUpgrades = false;
      for (const pending of backing.pendingUpgrades.slice(pendingStart)) pending.resolve({ switched: true });
      await quiet();
      await expect(platformLabel(name)).toHaveText(/Twitch/);
      await expect(source(name)).toHaveValue("twitch");
      assert.equal(await page.evaluate((id) => window.fixtureSessions()[id]?.platform, retainedId), "twitch");
      assert.equal(await page.evaluate(() => window.fixtureMainId), retainedId);
      if (name === "Beta") await expect(pane.locator(".rh-mv-stream")).toHaveCount(1);
    }
    assert.equal(
      backing.calls.some((call) => call.name === "sendChat"),
      false,
    );
    assert.deepEqual(errors, []);
    console.log(
      "Auto playback: watch selector, saved selection/live priority, opt-in/stale/playing guards, no MPV-triggered request storm, audio preservation, pending manual-source/Watch races and no downgrade passed",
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
