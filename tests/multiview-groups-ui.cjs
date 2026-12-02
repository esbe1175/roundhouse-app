// End-to-end group workflow through the actual App, modal and stream deck.
// Named APIs use an in-memory backend retained across renderer reloads; this
// headless fixture never opens Electron, accounts, media or real chat sockets.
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
  const listeners = {
    Player: new Set(),
    Session: new Set(),
    Accounts: new Set(),
    Settings: new Set(),
    Fullscreen: new Set(),
  };
  const emit = (name, value) => listeners[name].forEach((callback) => callback(value));
  const idle = { status: "idle", pause: false, mute: false, volume: 80, qualities: [], quality: "auto" };
  const sessions = new Map([["primary", idle]]);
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
    "sessionMain",
    "sessionClose",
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
        if (name === "sessionClose") sessions.delete(args[0]);
        return result;
      });
  const publish = (id, value) => {
    const state = { ...idle, ...value, id };
    sessions.set(id, state);
    emit(id === "primary" ? "Player" : "Session", state);
  };
  api.openPlatform = async (platform, login) => {
    const result = await window.fixtureNamedApi("openPlatform", [platform, login]);
    publish("primary", { status: result.status, mute: false });
  };
  api.sessionOpen = async (id, channel) => {
    const result = await window.fixtureNamedApi("sessionOpen", [id, channel]);
    publish(id, { status: result.status, mute: true });
  };
  api.sessionListen = async (id) => {
    await window.fixtureNamedApi("sessionListen", [id]);
    for (const [key, value] of sessions) publish(key, { ...value, mute: key !== id });
  };
  api.stop = async () => {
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
  window.roundhouse = api;
  // Readers stay mounted, but a fixture socket never connects or transmits.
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
  const channel = (id, platform, login) => ({
    id,
    platform,
    login,
    name: login,
    isLive: true,
    title: `${login} title`,
  });
  const streamers = [
    { id: "alpha", name: "Alpha", isLive: true, viewers: 300, channels: [channel("101", "kick", "alpha_main")] },
    {
      id: "beta",
      name: "Beta",
      isLive: true,
      viewers: 200,
      channels: [channel("204", "kick", "beta_kick"), channel("202", "twitch", "beta_tv")],
    },
    { id: "gamma", name: "Gamma", isLive: true, viewers: 100, channels: [channel("303", "kick", "gamma_main")] },
    { id: "delta", name: "Delta", isLive: true, viewers: 90, channels: [channel("404", "kick", "delta_main")] },
    { id: "epsilon", name: "Epsilon", isLive: true, viewers: 80, channels: [channel("505", "twitch", "epsilon_tv")] },
    { id: "zeta", name: "Zeta", isLive: true, viewers: 70, channels: [channel("606", "kick", "zeta_main")] },
    { id: "eta", name: "Eta", isLive: true, viewers: 60, channels: [channel("707", "twitch", "eta_tv")] },
    { id: "theta", name: "Theta", isLive: true, viewers: 50, channels: [channel("808", "kick", "theta_main")] },
  ];
  for (const [index, streamer] of streamers.entries()) {
    const color = ["#374852", "#44385e", "#3f5143"][index % 3];
    streamer.thumbnail =
      "data:image/svg+xml," +
      encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="640" height="360" fill="${color}"/><path d="M0 310 180 130 320 210 460 40 640 200V360H0Z" fill="#ffffff" opacity=".08"/><text x="28" y="286" fill="#ffffff" font-size="34" font-family="sans-serif">${streamer.name} preview</text></svg>`,
      );
    streamer.title = "Exploring the next chapter with everyone | Live stream title";
    streamer.category = index % 2 ? "Just Chatting" : "Grand Theft Auto V (GTA)";
  }
  const backing = { settings: { ...PREFERENCE_DEFAULTS }, groups: [], calls: [] };
  const copy = (value) => (value === undefined ? null : JSON.parse(JSON.stringify(value)));
  const namedApi = async (name, args) => {
    if (!["bounds", "sessionBounds", "videoOverlayRegions", "videoPointer"].includes(name))
      backing.calls.push({ name, args: copy(args) });
    if (name === "accounts") return [];
    if (name === "settings") return copy(backing.settings);
    if (name === "library") return { streamers: copy(streamers), errors: {} };
    if (name === "multiviewGroups") return copy(backing.groups);
    if (name === "saveMultiviewGroup") {
      const group = validateMultiviewGroup(args[0]);
      backing.groups.push({ ...group, id: `fixture-group-${backing.groups.length + 1}` });
      return copy(backing.groups);
    }
    if (name === "removeMultiviewGroup") {
      backing.groups = backing.groups.filter((group) => group.id !== args[0]);
      return copy(backing.groups);
    }
    if (name === "saveSettings") {
      Object.assign(backing.settings, args[0]);
      return copy(backing.settings);
    }
    if (name === "chatHistory") return { roomId: null, messages: [] };
    if (name === "chatEmotes") return [];
    if (name === "videoPointer") return { clientX: 400, clientY: 350, appFocused: true };
    if (name === "openPlatform" || name === "sessionOpen") {
      const target = name === "openPlatform" ? { platform: args[0], login: args[1] } : args[1];
      const followed = streamers
        .flatMap((streamer) => streamer.channels)
        .find((candidate) => candidate.platform === target.platform && candidate.login === target.login);
      assert.ok(followed, "Playback uses an exact platform identity from the saved group");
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
  const folder = path.resolve(".cache", `multiview-groups-ui-${Date.now()}`);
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
  const componentCss = fs.readFileSync(bundle.replace(/\.js$/, ".css"), "utf8");
  const assets = path.resolve("standalone/out/renderer/assets");
  const builtCss = fs.readdirSync(assets).find((name) => name.endsWith(".css"));
  const css = `${fs.readFileSync(path.join(assets, builtCss), "utf8")}\n${componentCss}\n${sass.compile(path.resolve("standalone/renderer/src/styles/main.scss")).css}`;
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
    let popup = page.waitForEvent("popup");
    await page.goto("http://localhost/roundhouse-fixture");
    let overlay = await popup;
    await overlay.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByRole("button", { name: "Watch Alpha", exact: true })).toBeVisible();
    const search = page.getByRole("textbox", { name: "Find in library", exact: true });
    const filters = page.getByRole("group", { name: "Filter platforms", exact: true });
    const groupsToggle = page.getByRole("button", { name: "Multiview groups", exact: true });
    const drawer = page.getByRole("region", { name: "Multiview groups", exact: true });
    const grid = page.locator(".rh-grid").first();
    await expect(groupsToggle).toHaveCount(0);
    const checkOverviewLayout = async (width, screenshot) => {
      await page.setViewportSize({ width, height: 900 });
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
        .toBe(true);
      const boxes = await page.evaluate(() => {
        const box = (selector) => {
          const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
          return { x, y, width, height };
        };
        return {
          title: box(".rh-overview-heading h1"),
          search: box(".rh-overview-search"),
          refresh: box('.rh-overview-heading [aria-label="Refresh"]'),
          filters: box(".rh-library-filters"),
          live: box(".rh-library-live"),
          updated: box(".rh-last-sync"),
          add: box(".rh-library-add"),
          bar: box(".rh-library-bar"),
          grid: box(".rh-grid"),
        };
      });
      assert.ok(boxes.search.width >= 250, `Search keeps useful input space at ${width}px`);
      assert.ok(boxes.add.x >= boxes.updated.x + boxes.updated.width, "Add streamer follows the update time");
      assert.ok(boxes.filters.x + boxes.filters.width <= boxes.live.x, "Platform filters precede Live now");
      assert.ok(boxes.grid.y >= boxes.bar.y + boxes.bar.height, "Stream tiles follow the controls");
      if (width > 700) {
        assert.ok(boxes.title.x + boxes.title.width < boxes.search.x, "Search follows Following");
        assert.ok(boxes.search.x + boxes.search.width < boxes.refresh.x, "Search precedes Refresh");
        assert.ok(
          Math.abs(boxes.search.y + boxes.search.height / 2 - (boxes.title.y + boxes.title.height / 2)) < 2,
          "Following and search share a centered heading row",
        );
      }
      await expect(page.getByRole("combobox", { name: "Sort streamers", exact: true })).toHaveCount(0);
      await page.screenshot({ path: path.resolve("artifacts", `${screenshot}-${width}.png`) });
      return boxes;
    };
    for (const width of [1812, 1440, 700]) await checkOverviewLayout(width, "standalone-following-controls");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.keyboard.press("Control+k");
    await expect(search).toBeFocused();
    await search.fill("beta_tv");
    await expect(page.locator(".rh-streamer-card")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Watch Beta", exact: true })).toBeVisible();
    await search.fill("");
    await filters.getByRole("button", { name: "Twitch", exact: true }).click();
    await expect(page.locator(".rh-streamer-card")).toHaveCount(3);
    await expect(page.getByRole("button", { name: "Watch Alpha", exact: true })).toHaveCount(0);
    await filters.getByRole("button", { name: "All platforms", exact: true }).click();
    await expect(page.locator(".rh-streamer-card")).toHaveCount(8);
    await page.getByRole("button", { name: "Add streamer", exact: true }).click();
    const addDialog = overlay.getByRole("dialog", { name: "Add streamer", exact: true });
    await expect(addDialog).toBeVisible();
    await addDialog.getByRole("button", { name: "Close streamer dialog", exact: true }).click();
    await expect(addDialog).not.toBeVisible();
    const refreshBefore = backing.calls.filter((call) => call.name === "library").length;
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect
      .poll(() => backing.calls.filter((call) => call.name === "library").length)
      .toBeGreaterThan(refreshBefore);
    await page.getByRole("button", { name: "Watch Alpha", exact: true }).click();
    const wake = async () => {
      await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointermove", { clientX: 400, clientY: 350 })));
      await expect(page.locator(".rh-stage")).toHaveAttribute("data-controls-visible", "true");
    };
    await wake();
    await overlay.getByRole("button", { name: "Open multiview", exact: true }).click();
    let pane = overlay.getByRole("dialog", { name: /Multiview/ });
    await expect(pane).toBeVisible();
    let betaRow = pane.getByRole("article", { name: "Add Beta", exact: true });
    await expect(betaRow).toHaveCount(1);
    await expect(betaRow.getByRole("group", { name: "Beta sources", exact: true }).getByRole("button")).toHaveCount(4);
    const autoBeta = () => pane.getByRole("button", { name: "Add Beta automatically", exact: true });
    await expect(autoBeta()).toHaveAttribute("title", "Auto: Kick");
    await expect(betaRow.getByRole("button", { name: "Add Beta on YouTube", exact: true })).toBeDisabled();
    await overlay.screenshot({ path: path.resolve("artifacts", "standalone-multiview-sources.png") });
    const beforeAuto = backing.calls.length;
    await autoBeta().click();
    await expect(pane.getByRole("button", { name: "Remove Beta", exact: true })).toBeVisible();
    assert.deepEqual(
      backing.calls.slice(beforeAuto).find((call) => call.name === "sessionOpen").args[1],
      {
        platform: "kick",
        login: "beta_kick",
      },
      "Auto prefers the live Kick identity without listing Beta twice",
    );
    await expect(betaRow).toHaveCount(0);
    await pane.getByRole("button", { name: "Remove Beta", exact: true }).click();
    await expect(betaRow).toHaveCount(1);

    // Refresh an offline preferred identity, then verify Auto falls back to the
    // linked live source while keeping its disabled platform button available.
    streamers[1].channels[0].isLive = false;
    await pane.getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("button", { name: "Following library", exact: true }).click();
    await page.getByRole("button", { name: "Return to stream", exact: true }).click();
    await wake();
    await overlay.getByRole("button", { name: "Open multiview", exact: true }).click();
    await expect(autoBeta()).toHaveAttribute("title", "Auto: Twitch");
    await expect(betaRow.getByRole("button", { name: "Add Beta on Kick", exact: true })).toBeDisabled();
    await overlay.screenshot({ path: path.resolve("artifacts", "standalone-multiview-sources-fallback.png") });
    const beforeFallback = backing.calls.length;
    await autoBeta().click();
    await expect(pane.getByRole("button", { name: "Remove Beta", exact: true })).toBeVisible();
    assert.deepEqual(backing.calls.slice(beforeFallback).find((call) => call.name === "sessionOpen").args[1], {
      platform: "twitch",
      login: "beta_tv",
    });
    await pane.getByRole("button", { name: "Remove Beta", exact: true }).click();
    streamers[1].channels[0].isLive = true;
    await pane.getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("button", { name: "Following library", exact: true }).click();
    await page.getByRole("button", { name: "Return to stream", exact: true }).click();
    await wake();
    await overlay.getByRole("button", { name: "Open multiview", exact: true }).click();
    betaRow = pane.getByRole("article", { name: "Add Beta", exact: true });
    await expect(betaRow).toHaveCount(1);
    await expect(autoBeta()).toHaveAttribute("title", "Auto: Kick");
    await expect(pane.getByRole("button", { name: "Add Beta on Kick", exact: true })).toBeVisible();
    await expect(pane.getByRole("button", { name: "Add Beta on Twitch", exact: true })).toBeVisible();
    await pane.getByRole("button", { name: "Add Beta on Twitch", exact: true }).click();
    await pane.getByRole("button", { name: "Add Gamma on Kick", exact: true }).click();
    await pane.getByRole("button", { name: "Make Beta main", exact: true }).click();
    await pane.getByRole("button", { name: "Main on bottom", exact: true }).click();
    await pane.getByRole("button", { name: "Save group", exact: true }).click();
    await pane.getByRole("textbox", { name: "Multiview group name", exact: true }).fill("Evening");
    await pane.getByRole("button", { name: "Save", exact: true }).click();
    await expect(pane.getByText("Saved", { exact: true })).toBeVisible();
    assert.equal(backing.groups.length, 1);
    const saved = backing.groups[0];
    assert.equal(saved.main, "twitch:beta_tv", "Saving follows the promoted main platform identity");
    assert.equal(saved.alignment, "bottom");
    assert.equal(saved.ratio, 0.65);
    assert.deepEqual(saved.channels, [
      { platform: "twitch", login: "beta_tv", channelId: "202", name: "Beta" },
      { platform: "kick", login: "alpha_main", channelId: "101", name: "Alpha" },
      { platform: "kick", login: "gamma_main", channelId: "303", name: "Gamma" },
    ]);
    await pane.getByRole("button", { name: "Done", exact: true }).click();
    const libraryCalls = () => backing.calls.filter((call) => call.name === "library").length;
    streamers[2].channels[0].isLive = false;
    streamers[2].isLive = false;
    let libraryBeforeReturn = libraryCalls();
    await page.getByRole("button", { name: "Following library", exact: true }).click();
    await expect.poll(libraryCalls).toBeGreaterThan(libraryBeforeReturn);
    await expect(groupsToggle.locator(":scope > svg").first()).toHaveAttribute("data-icon", "view-grid");
    await expect(groupsToggle.locator(":scope > svg").first()).toHaveAttribute("data-icon-source", "iconoir");
    await expect(groupsToggle.locator(":scope > svg").last()).toHaveAttribute("data-icon", "nav-arrow-right");
    const groupButton = page.getByRole("button", { name: "Open multiview group Evening", exact: true });
    await expect(groupsToggle).toHaveAttribute("aria-expanded", "false");
    await expect(groupButton).not.toBeVisible();
    for (const width of [1812, 1440, 700]) {
      const closed = await checkOverviewLayout(width, "standalone-following-groups-closed");
      const toggleBox = await groupsToggle.boundingBox();
      assert.ok(toggleBox.x >= closed.live.x + closed.live.width, "Multiview groups follows Live now");
      await groupsToggle.click();
      await expect(groupsToggle).toHaveAttribute("aria-expanded", "true");
      await expect(drawer).toBeVisible();
      const openedGrid = await grid.boundingBox();
      const drawerBox = await drawer.boundingBox();
      assert.ok(openedGrid.y > closed.grid.y, "The group drawer pushes the stream tiles down");
      assert.ok(openedGrid.y >= drawerBox.y + drawerBox.height, "Groups and stream tiles occupy separate rows");
      await expect(drawer.locator(".rh-saved-groups > article")).toHaveCount(1);
      await expect(drawer.locator(".rh-grid, .rh-streamer-card")).toHaveCount(0);
      await expect(grid.locator(".rh-streamer-card")).toHaveCount(7);
      assert.ok(
        Math.abs(drawerBox.x - closed.grid.x) < 1 && Math.abs(drawerBox.width - closed.grid.width) < 1,
        "The drawer shares the full stream area width",
      );
      await page.screenshot({ path: path.resolve("artifacts", `standalone-following-groups-open-${width}.png`) });
      await groupsToggle.click();
      await expect(drawer).not.toBeVisible();
      await expect.poll(async () => (await grid.boundingBox()).y).toBe(closed.grid.y);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await groupsToggle.click();
    await expect(groupButton).toContainText("2/3 live");
    await expect(groupButton.locator('[data-live="false"]')).toHaveCount(1);
    const start = backing.calls.length;
    await groupButton.click();
    await expect(page.locator(".rh-watch-layout")).toHaveAttribute("data-alignment", "bottom");
    await wake();
    await expect(overlay.locator(".rh-watch-heading .rh-stream-heading strong")).toHaveText("Beta");
    await expect(overlay.locator(".rh-other-heading strong")).toHaveText(["Alpha"]);
    await expect.poll(() => backing.calls.slice(start).filter((call) => call.name === "sessionListen").length).toBe(1);
    const opened = backing.calls.slice(start);
    assert.equal(opened.filter((call) => call.name === "stop").length, 1);
    assert.deepEqual(opened.find((call) => call.name === "sessionMain").args, ["primary"]);
    assert.deepEqual(opened.find((call) => call.name === "openPlatform").args, ["twitch", "beta_tv"]);
    assert.deepEqual(
      opened.filter((call) => call.name === "sessionOpen").map((call) => call.args[1]),
      [
        { platform: "kick", login: "alpha_main" },
        { platform: "kick", login: "gamma_main" },
      ],
    );
    assert.ok(
      opened.findIndex((call) => call.name === "sessionMain") <
        opened.findIndex((call) => call.name === "openPlatform"),
    );
    assert.deepEqual(opened.find((call) => call.name === "sessionListen").args, ["primary"]);
    streamers[2].channels[0].isLive = true;
    streamers[2].isLive = true;
    libraryBeforeReturn = libraryCalls();
    await page.getByRole("button", { name: "Following library", exact: true }).click();
    await expect.poll(libraryCalls).toBeGreaterThan(libraryBeforeReturn);
    await expect(groupsToggle).toHaveAttribute("aria-expanded", "false");
    await groupsToggle.click();
    await expect(groupButton).toContainText("3/3 live");
    const playbackBeforeResume = backing.calls.filter((call) =>
      ["openPlatform", "sessionOpen"].includes(call.name),
    ).length;
    await page.getByRole("button", { name: "Return to stream", exact: true }).click();
    await expect(page.locator(".rh-watch-layout")).toBeVisible();
    assert.equal(
      backing.calls.filter((call) => ["openPlatform", "sessionOpen"].includes(call.name)).length,
      playbackBeforeResume,
      "Resuming the mini player retains every existing native session",
    );
    streamers[2].channels[0].isLive = false;
    streamers[2].isLive = false;
    libraryBeforeReturn = libraryCalls();
    await page.getByRole("button", { name: "Following library", exact: true }).click();
    await expect.poll(libraryCalls).toBeGreaterThan(libraryBeforeReturn);
    await groupsToggle.click();
    await expect(groupButton).toContainText("2/3 live");
    // Returning focus/visibility to an already open overview also refreshes it.
    streamers[2].channels[0].isLive = true;
    streamers[2].isLive = true;
    libraryBeforeReturn = libraryCalls();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(libraryCalls).toBeGreaterThan(libraryBeforeReturn);
    await expect(groupButton).toContainText("3/3 live");
    streamers[2].channels[0].isLive = false;
    streamers[2].isLive = false;
    libraryBeforeReturn = libraryCalls();
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect.poll(libraryCalls).toBeGreaterThan(libraryBeforeReturn);
    await expect(groupButton).toContainText("2/3 live");
    libraryBeforeReturn = libraryCalls();
    await page.getByRole("button", { name: "Following library", exact: true }).click();
    await expect.poll(libraryCalls).toBeGreaterThan(libraryBeforeReturn);
    await overlay.close();
    popup = page.waitForEvent("popup");
    await page.reload();
    overlay = await popup;
    await overlay.setViewportSize({ width: 1440, height: 900 });
    pane = overlay.getByRole("dialog", { name: /Multiview/ });
    await expect(groupsToggle).toBeVisible();
    await expect(groupsToggle).toHaveAttribute("aria-expanded", "false");
    await groupsToggle.click();
    await expect(groupButton).toContainText("2/3 live");
    await page.getByRole("button", { name: "Delete multiview group Evening", exact: true }).click();
    await expect(drawer).not.toBeVisible();
    await expect(groupsToggle).toHaveCount(0);
    assert.deepEqual(backing.groups, []);
    await overlay.close();
    popup = page.waitForEvent("popup");
    await page.reload();
    overlay = await popup;
    await overlay.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByRole("button", { name: "Watch Alpha", exact: true })).toBeVisible();
    await expect(drawer).not.toBeVisible();
    await expect(groupsToggle).toHaveCount(0);
    pane = overlay.getByRole("dialog", { name: /Multiview/ });

    // The seven-stream workflow shares the real modal, deck and saved group
    // model. Both platforms remain explicit even for a dual-platform streamer.
    streamers[2].channels[0].isLive = true;
    streamers[2].isLive = true;
    libraryBeforeReturn = libraryCalls();
    await page.getByRole("button", { name: "Following library", exact: true }).click();
    await expect.poll(libraryCalls).toBeGreaterThan(libraryBeforeReturn);
    await page.getByRole("button", { name: "Watch Alpha", exact: true }).click();
    await wake();
    await overlay.getByRole("button", { name: "Open multiview", exact: true }).click();
    await pane.getByRole("button", { name: "Add Beta on Twitch", exact: true }).click();
    await pane.getByRole("button", { name: "Add Gamma on Kick", exact: true }).click();
    await pane.getByRole("button", { name: "Add Delta on Kick", exact: true }).click();
    await expect(pane.getByRole("button", { name: "Main on left", exact: true })).toBeVisible();
    await pane.getByRole("button", { name: "Add Epsilon on Twitch", exact: true }).click();
    await expect(pane.getByRole("heading", { name: "Layout", exact: true })).toBeVisible();
    const layoutOptions = pane.getByRole("group", { name: "Multiview layout", exact: true });
    await expect(layoutOptions.getByRole("button")).toHaveCount(2);
    await expect(pane.getByRole("button", { name: "Main on left", exact: true })).toHaveCount(0);
    const sides = pane.getByRole("button", { name: "Sides", exact: true });
    const rows = pane.getByRole("button", { name: "Rows", exact: true });
    // Previously saved bottom alignment remains Rows when the fifth is added.
    await expect(rows).toHaveAttribute("aria-pressed", "true");
    await sides.click();
    await expect(sides).toHaveAttribute("aria-pressed", "true");
    await pane.getByRole("button", { name: "Add Zeta on Kick", exact: true }).click();
    await pane.getByRole("button", { name: "Add Eta on Twitch", exact: true }).click();
    await expect(pane.locator(".rh-mv-count")).toHaveText("7/7");
    await expect(pane.getByText("7-stream limit reached.", { exact: true })).toBeVisible();
    await expect(pane.locator(".rh-mv-add")).toHaveCount(0);
    await expect(pane.getByRole("button", { name: "Add Theta on Kick", exact: true })).toHaveCount(0);
    await expect(sides.locator(".rh-mv-preview-others").first().locator("i")).toHaveCount(3);
    await expect(sides.locator(".rh-mv-preview-others").last().locator("i")).toHaveCount(3);
    await pane.getByRole("button", { name: "Make Beta main", exact: true }).click();
    await rows.click();
    await expect(rows).toHaveAttribute("aria-pressed", "true");
    await pane.getByRole("button", { name: "Save group", exact: true }).click();
    await pane.getByRole("textbox", { name: "Multiview group name", exact: true }).fill("Brick boys");
    await pane.getByRole("button", { name: "Save", exact: true }).click();
    await expect(pane.getByText("Saved", { exact: true })).toBeVisible();
    const seven = backing.groups[0];
    assert.equal(seven.name, "Brick boys");
    assert.equal(seven.channels.length, 7);
    assert.equal(seven.alignment, "top");
    assert.equal(seven.main, "twitch:beta_tv");
    assert.deepEqual(
      seven.channels.map(({ platform, login }) => ({ platform, login })),
      [
        { platform: "twitch", login: "beta_tv" },
        { platform: "kick", login: "alpha_main" },
        { platform: "kick", login: "gamma_main" },
        { platform: "kick", login: "delta_main" },
        { platform: "twitch", login: "epsilon_tv" },
        { platform: "kick", login: "zeta_main" },
        { platform: "twitch", login: "eta_tv" },
      ],
    );
    await pane.getByRole("button", { name: "Done", exact: true }).click();
    streamers[2].channels[0].isLive = false;
    streamers[2].isLive = false;
    libraryBeforeReturn = libraryCalls();
    await page.getByRole("button", { name: "Following library", exact: true }).click();
    await expect.poll(libraryCalls).toBeGreaterThan(libraryBeforeReturn);
    const sevenButton = page.getByRole("button", { name: "Open multiview group Brick boys", exact: true });
    await expect(groupsToggle).toHaveAttribute("aria-expanded", "false");
    await groupsToggle.click();
    await expect(sevenButton).toContainText("6/7 live");
    await expect(sevenButton.locator(".rh-group-channels > span")).toHaveCount(7);
    await expect(sevenButton.locator('[data-live="false"]')).toHaveCount(1);
    await expect(sevenButton.locator(".mv-platform-logo.kick")).toHaveCount(4);
    await expect(sevenButton.locator(".mv-platform-logo.twitch")).toHaveCount(3);
    await expect(
      sevenButton.locator(".rh-group-channels > span").filter({ hasText: "Beta" }).locator(":scope > svg"),
    ).toHaveCount(1);
    // Reopen from persisted identities, not whichever sources are preferred now.
    const beforeSeven = backing.calls.length;
    await sevenButton.click();
    await expect(page.locator(".rh-watch-layout")).toHaveAttribute("data-alignment", "top");
    await wake();
    await expect(overlay.locator(".rh-watch-heading .rh-stream-heading strong")).toHaveText("Beta");
    await expect(overlay.locator(".rh-other-heading strong")).toHaveCount(5);
    await expect
      .poll(() => backing.calls.slice(beforeSeven).filter((call) => call.name === "sessionListen").length)
      .toBe(1);
    const sevenOpened = backing.calls.slice(beforeSeven);
    assert.deepEqual(sevenOpened.find((call) => call.name === "openPlatform").args, ["twitch", "beta_tv"]);
    assert.deepEqual(
      sevenOpened.filter((call) => call.name === "sessionOpen").map((call) => call.args[1]),
      seven.channels.slice(1).map(({ platform, login }) => ({ platform, login })),
    );
    assert.equal(sevenOpened.filter((call) => call.name === "stop").length, 1);
    assert.equal(sevenOpened.filter((call) => call.name === "sessionOpen").length, 6);
    await page.getByRole("button", { name: "Following library", exact: true }).click();
    const opensBeforeSevenResume = backing.calls.filter((call) =>
      ["openPlatform", "sessionOpen"].includes(call.name),
    ).length;
    await page.getByRole("button", { name: "Return to stream", exact: true }).click();
    await expect(page.locator(".rh-watch-layout")).toBeVisible();
    await wake();
    await expect(overlay.locator(".rh-other-heading strong")).toHaveCount(5);
    assert.equal(
      backing.calls.filter((call) => ["openPlatform", "sessionOpen"].includes(call.name)).length,
      opensBeforeSevenResume,
    );
    assert.equal(backing.calls.filter((call) => call.name === "sendChat").length, 0);
    assert.deepEqual(errors, []);
    console.log(
      "Following: responsive heading/search and controls, search/filter/add/refresh actions, separate group drawer, exact dual-platform save/launch, mini resume, seven-stream cap and Sides/Rows chooser, live counts, reload and deletion passed",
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
