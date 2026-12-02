// Actual chat, reader adapters, settings and notification hook. All packets,
// account summaries and explicit Send clicks stay inside this headless fixture.
const { chromium, expect } = require("@playwright/test");
const esbuild = require("esbuild");
const sass = require("sass-embedded");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const entry = `
import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import StreamChat from "../standalone/renderer/src/components/StreamChat.jsx";
import SettingsPanel from "../standalone/renderer/src/components/SettingsPanel.jsx";
import {APP_THEME} from "../standalone/shared/theme.mjs";
import {PREFERENCE_DEFAULTS} from "../standalone/shared/preferences.mjs";
import {normalizeChatMessage} from "../standalone/shared/chat.mjs";
Object.entries(APP_THEME).forEach(([key,value])=>document.documentElement.style.setProperty(key,value));
window.fixtureDefaults=PREFERENCE_DEFAULTS;
window.fixtureNormalizeKick=payload=>normalizeChatMessage("kick",payload,"kick_stream");
const originalChannels=[{platform:"kick",id:"123",login:"kick_stream"},{platform:"twitch",id:"456",login:"twitch_stream"}];
window.fixtureOriginalChannels=originalChannels;
const originalAccounts=[{platform:"kick",connected:true,user:{id:"500",username:"KickMe",displayName:"KickMe"}},
{platform:"twitch",connected:true,scopes:["user:write:chat"],user:{id:"600",username:"TwitchMe",displayName:"TwitchMe"}}];
window.fixtureOriginalAccounts=originalAccounts;
function Fixture(){
const [settings,setSettings]=useState({...PREFERENCE_DEFAULTS,chatPlatformPriority:["twitch","kick","youtube"]});
const [accounts,setAccounts]=useState(originalAccounts),[open,setOpen]=useState(false);
const [channels,setChannels]=useState(originalChannels);
window.fixtureChangeChannels=setChannels;
window.fixtureChangeAccounts=next=>{setAccounts(next);window.fixtureAccountListeners.forEach(callback=>callback(next));};
return <div className="rh-app"><button className="fixture-settings" onClick={()=>setOpen(true)}>Settings</button>
<div className="fixture-chat"><StreamChat channels={channels} accounts={accounts} settings={settings} api={window.roundhouse}/></div>
<SettingsPanel open={open} settings={settings} onClose={()=>setOpen(false)}
onChange={patch=>{window.fixtureSettingsChanges.push(patch);setSettings(prior=>({...prior,...patch}));}}/>
</div>;
}
createRoot(document.getElementById("root")).render(<Fixture/>);
`;

function installFixture() {
  window.fixtureSockets = [];
  window.fixtureProtocolWrites = [];
  window.fixtureSends = [];
  window.fixtureLinks = [];
  window.fixtureSettingsChanges = [];
  window.fixtureAccountListeners = new Set();
  window.fixtureKickListeners = new Set();
  window.fixtureKickSubscriptions = new Set();
  window.fixtureKickOperations = [];
  window.fixtureHistoryCalls = 0;
  window.fixtureSounds = [];
  window.fixtureAudioContexts = 0;
  let clockOffset = 0;
  const currentTime = performance.now.bind(performance);
  Object.defineProperty(performance, "now", { value: () => currentTime() + clockOffset });
  window.fixtureAdvance = (milliseconds) => (clockOffset += milliseconds);
  const kickParent = {
    original_message: { id: "parent-kick", content: "Kick parent content" },
    original_sender: { id: "500", username: "KickMe" },
  };
  window.fixtureKickParent = kickParent;
  window.fixtureHistory = [
    {
      id: "history-1",
      content: "History @KickMe",
      created_at: new Date(Date.now() - 3600000).toISOString(),
      sender: { id: "901", username: "HistoryViewer" },
      metadata: kickParent,
    },
  ];
  window.fixtureInitialHistory = structuredClone(window.fixtureHistory);
  const emitKick = (packet) => window.fixtureKickListeners.forEach((callback) => callback(packet));
  window.roundhouse = {
    chatHistory: async () => {
      window.fixtureHistoryCalls++;
      return { roomId: "fixture-room", channelId: "123", messages: structuredClone(window.fixtureHistory) };
    },
    kickChatParticipants: async (login) =>
      login === "kick_stream" ? [{ login: "quiet_kick", name: "Quiet Kick" }] : [],
    chatEmotes: async () => [],
    onAccounts: (callback) => {
      window.fixtureAccountListeners.add(callback);
      return () => window.fixtureAccountListeners.delete(callback);
    },
    onKickChat: (callback) => {
      window.fixtureKickListeners.add(callback);
      return () => window.fixtureKickListeners.delete(callback);
    },
    kickChatSubscribe: async (login) => {
      window.fixtureKickOperations.push({ operation: "subscribe", login });
      window.fixtureKickSubscriptions.add(login);
      queueMicrotask(() => emitKick({ login, kind: "status", status: "Live" }));
      return { login, subscribed: true };
    },
    kickChatUnsubscribe: async (login) => {
      window.fixtureKickOperations.push({ operation: "unsubscribe", login });
      window.fixtureKickSubscriptions.delete(login);
      return { login, subscribed: false };
    },
    sendChat: async (payload) => window.fixtureSends.push(structuredClone(payload)),
    openExternal: async (url) => window.fixtureLinks.push(url),
  };
  window.AudioContext = class FixtureAudioContext {
    state = "running";
    destination = {};
    constructor() {
      window.fixtureAudioContexts++;
    }
    get currentTime() {
      return performance.now() / 1000;
    }
    resume() {
      this.state = "running";
      return Promise.resolve();
    }
    close() {
      this.state = "closed";
      return Promise.resolve();
    }
    createOscillator() {
      return {
        frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
        disconnect() {},
        start(at) {
          window.fixtureSounds.push({ at, clock: performance.now() });
        },
        stop() {},
      };
    }
    createGain() {
      return {
        gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
        disconnect() {},
      };
    }
  };
  window.WebSocket = class FixtureSocket extends EventTarget {
    static OPEN = 1;
    readyState = 0;
    constructor(url) {
      super();
      if (!url.includes("twitch.tv")) throw new Error("Kick sockets must stay in the main process");
      this.url = url;
      window.fixtureSockets.push(this);
      setTimeout(() => {
        if (this.readyState === 3) return;
        this.readyState = 1;
        this.dispatchEvent(new Event("open"));
      }, 0);
    }
    message(data) {
      this.dispatchEvent(new MessageEvent("message", { data }));
    }
    send(data) {
      window.fixtureProtocolWrites.push(data);
      if (data.startsWith("NICK ")) this.message(":fixture 001 viewer :Welcome\r\n");
      else if (data.startsWith("JOIN ")) this.message(`@room-id=456 :fixture ROOMSTATE ${data.slice(5)}\r\n`);
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.dispatchEvent(new Event("close"));
    }
  };
  window.fixturePacketKick = (event, payload) => {
    const login = "kick_stream";
    if (!window.fixtureKickSubscriptions.has(login)) throw new Error("Fixture Kick subscription is not ready");
    // The main broker strips provider envelopes before delivering to renderer.
    const data = event === "ChatMessageEvent" ? window.fixtureNormalizeKick(payload) : structuredClone(payload);
    emitKick({ login, kind: "packet", event: `App\\Events\\${event}`, data });
  };
  window.fixtureEmitKick = (payload) => window.fixturePacketKick("ChatMessageEvent", payload);
  window.fixtureEmitTwitch = (line) => {
    const socket = window.fixtureSockets.findLast((item) => item.url.includes("twitch.tv") && item.readyState === 1);
    if (!socket) throw new Error("Fixture Twitch socket is not ready");
    socket.message(`${line}\r\n`);
  };
  window.fixtureReconnectKick = () => {
    const login = "kick_stream";
    if (!window.fixtureKickSubscriptions.has(login)) throw new Error("Fixture Kick subscription is not ready");
    emitKick({ login, kind: "status", status: "Reconnecting" });
    setTimeout(() => emitKick({ login, kind: "status", status: "Live" }), 0);
  };
  window.fixtureSourceCount = () =>
    window.fixtureSockets.filter((socket) => socket.readyState === 1).length + window.fixtureKickSubscriptions.size;
}

module.exports = async () => {
  const folder = path.resolve(".cache", `chat-replies-attention-${Date.now()}`);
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
  const browser = await chromium.launch({
    headless: true,
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 1080 } });
    await context.route(/^https?:/, (route) =>
      route.request().resourceType() === "image"
        ? route.fulfill({
            contentType: "image/png",
            body: Buffer.from(
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=",
              "base64",
            ),
          })
        : route.fulfill({ contentType: "application/json", body: JSON.stringify({ emotes: [] }) }),
    );
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(
      `<style>${css}</style><style>.fixture-settings{position:absolute;right:24px;top:24px}.fixture-chat{width:620px;height:calc(100vh - 36px);margin:18px}.fixture-chat>.stream-chat{height:100%}</style><div id="root"></div>`,
    );
    await page.evaluate(installFixture);
    await page.addScriptTag({ path: bundle });
    const row = (id) => page.locator(`.stream-chat-message[data-message-id="${id}"]`);
    const soundCount = () => page.evaluate(() => window.fixtureSounds.length);
    const kick = async (
      id,
      text,
      { senderId = "902", sender = "KickViewer", parent = false, metadata, timestamp = Date.now() } = {},
    ) => {
      await page.evaluate(
        ({ id, text, senderId, sender, parent, metadata, timestamp }) =>
          window.fixtureEmitKick({
            id,
            content: text,
            created_at: new Date(timestamp).toISOString(),
            sender: { id: senderId, username: sender },
            ...(parent ? { metadata: window.fixtureKickParent } : metadata ? { metadata } : {}),
          }),
        { id, text, senderId, sender, parent, metadata, timestamp },
      );
      await expect(row(id)).toBeVisible();
    };
    const twitch = async (
      id,
      text,
      {
        senderId = "903",
        sender = "TwitchViewer",
        parent = false,
        parentId = "600",
        parentName = "TwitchMe",
        parentBody = "Twitch parent content",
        emotes = "",
        timestamp = Date.now(),
      } = {},
    ) => {
      const escapeTag = (value) => value.replace(/\\/g, "\\\\").replace(/;/g, "\\:").replace(/ /g, "\\s");
      const tags = [`id=${id}`, `user-id=${senderId}`, `display-name=${sender}`, `tmi-sent-ts=${timestamp}`];
      if (emotes) tags.push(`emotes=${emotes}`);
      if (parent)
        tags.push(
          `reply-parent-msg-id=parent-twitch`,
          `reply-parent-user-id=${parentId}`,
          `reply-parent-user-login=${parentName.toLowerCase()}`,
          `reply-parent-display-name=${parentName}`,
          `reply-parent-msg-body=${escapeTag(parentBody)}`,
        );
      await page.evaluate(
        (line) => window.fixtureEmitTwitch(line),
        `@${tags.join(";")} :${sender.toLowerCase()}!viewer@fixture PRIVMSG #twitch_stream :${text}`,
      );
      await expect(row(id)).toBeVisible();
    };
    const attention = async (id, expected) =>
      expected
        ? expect(row(id)).toHaveAttribute("data-attention", expected)
        : expect(row(id)).not.toHaveAttribute("data-attention");
    const settings = async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("tab", { name: "Chat", exact: true }).click();
      return page.getByRole("dialog", { name: "Settings", exact: true });
    };
    const closeSettings = () => page.getByRole("button", { name: "Close settings", exact: true }).click();
    const destination = page.getByRole("combobox", { name: "Send chat to", exact: true });
    const choose = async (label) => {
      await destination.click();
      await page.getByRole("option", { name: label, exact: true }).click();
    };
    await expect.poll(() => page.evaluate(() => window.fixtureHistoryCalls)).toBeGreaterThanOrEqual(2);
    await expect.poll(() => page.evaluate(() => window.fixtureSourceCount())).toBe(2);
    assert.deepEqual(
      await page.evaluate(() => window.fixtureKickOperations),
      [{ operation: "subscribe", login: "kick_stream" }],
      "Kick live delivery uses the named main-process subscription",
    );
    assert.equal(
      await page.evaluate(() => window.fixtureSockets.every((socket) => socket.url.includes("twitch.tv"))),
      true,
      "Only public Twitch IRC creates renderer sockets",
    );
    assert.deepEqual(
      await page.evaluate(() => ({
        highlightMentions: window.fixtureDefaults.highlightMentions,
        highlightReplies: window.fixtureDefaults.highlightReplies,
        mentionSound: window.fixtureDefaults.mentionSound,
        replySound: window.fixtureDefaults.replySound,
      })),
      { highlightMentions: true, highlightReplies: true, mentionSound: false, replySound: false },
    );

    // Provider clocks can disagree by hours, and reconnect history can arrive
    // after live chat. The displayed conversation follows local admission;
    // timestamps describe that receipt and existing rows never move or recolor.
    await settings();
    const orderingSettings = page.getByRole("dialog", { name: "Settings", exact: true });
    await orderingSettings.getByRole("checkbox", { name: "Message times", exact: true }).check();
    await orderingSettings.getByRole("checkbox", { name: "Alternating chat rows", exact: true }).check();
    await closeSettings();
    await page.locator(".fixture-chat").evaluate((element) => (element.style.width = "360px"));
    const arrivalStart = Date.now();
    const arrivalIds = ["arrival-a", "arrival-b", "arrival-c", "arrival-d", "arrival-e", "arrival-f"];
    const serverTimes = [
      arrivalStart - 3600000,
      arrivalStart - 86400000,
      arrivalStart - 86400000,
      arrivalStart + 3600000,
      arrivalStart - 172800000,
      arrivalStart + 5000,
    ];
    const renderedIds = () =>
      page
        .locator(".stream-chat-message")
        .evaluateAll((articles) => articles.map((article) => article.dataset.messageId));
    const arrivalRows = page.locator('.stream-chat-message[data-message-id^="arrival-"]');
    const assertArrivalOrder = async (expected) =>
      expect
        .poll(() => arrivalRows.evaluateAll((articles) => articles.map((article) => article.dataset.messageId)))
        .toEqual(expected);
    const arrivalTones = new Map();
    for (let index = 0; index < arrivalIds.length; index++) {
      const id = arrivalIds[index];
      await (index % 2 ? twitch : kick)(id, `Received ${id}`, { timestamp: serverTimes[index] });
      await assertArrivalOrder(arrivalIds.slice(0, index + 1));
      await expect(row(id)).not.toHaveAttribute("data-moderation");
      await expect(row(id).locator(".stream-chat-deletion-toggle")).toHaveCount(0);
      const receipt = Date.parse(await row(id).locator("time").getAttribute("dateTime"));
      assert.ok(
        receipt >= arrivalStart && receipt <= Date.now(),
        "Displayed time is local receipt, not the skewed provider clock",
      );
      arrivalTones.set(id, await row(id).getAttribute("data-row-tone"));
      for (const [existing, tone] of arrivalTones) await expect(row(existing)).toHaveAttribute("data-row-tone", tone);
      if (index) assert.notEqual(arrivalTones.get(id), arrivalTones.get(arrivalIds[index - 1]));
    }
    await page.evaluate((serverTime) => {
      for (const [platform, id] of [
        ["twitch", "arrival-g"],
        ["kick", "arrival-h"],
        ["twitch", "arrival-i"],
        ["kick", "arrival-j"],
      ]) {
        if (platform === "kick")
          window.fixtureEmitKick({
            id,
            content: `Received ${id}`,
            created_at: new Date(serverTime).toISOString(),
            sender: { id: "902", username: "KickViewer" },
          });
        else
          window.fixtureEmitTwitch(
            `@id=${id};user-id=903;display-name=TwitchViewer;tmi-sent-ts=${serverTime} :twitchviewer!viewer@fixture PRIVMSG #twitch_stream :Received ${id}`,
          );
      }
    }, arrivalStart - 259200000);
    await expect(arrivalRows).toHaveCount(10);
    const burstOrder = await arrivalRows.evaluateAll((articles) =>
      articles.map((article) => article.dataset.messageId),
    );
    assert.deepEqual(
      burstOrder.slice(0, arrivalIds.length),
      arrivalIds,
      "Batched sources append behind the already displayed conversation",
    );
    assert.deepEqual([...burstOrder.slice(arrivalIds.length)].sort(), [
      "arrival-g",
      "arrival-h",
      "arrival-i",
      "arrival-j",
    ]);
    for (let index = 0; index < burstOrder.length; index++) {
      const id = burstOrder[index],
        tone = await row(id).getAttribute("data-row-tone");
      if (arrivalTones.has(id)) assert.equal(tone, arrivalTones.get(id));
      arrivalTones.set(id, tone);
      if (index)
        assert.notEqual(
          tone,
          arrivalTones.get(burstOrder[index - 1]),
          "Fast mixed-platform rows alternate as displayed",
        );
    }
    const beforeHistory = await renderedIds();
    const historyCallsBeforeOrder = await page.evaluate(() => window.fixtureHistoryCalls);
    await page.evaluate((serverTime) => {
      window.fixtureHistory = [
        {
          id: "arrival-a",
          content: "Duplicate history must not replace the existing body",
          created_at: new Date(serverTime - 3600000).toISOString(),
          sender: { id: "902", username: "KickViewer" },
        },
        {
          id: "history-late-earlier",
          content: "Recovered older history",
          created_at: new Date(serverTime - 604800000).toISOString(),
          sender: { id: "901", username: "HistoryViewer" },
        },
        {
          id: "history-late-middle",
          content: "Recovered interleaved history",
          created_at: new Date(serverTime - 43200000).toISOString(),
          sender: { id: "901", username: "HistoryViewer" },
        },
        {
          id: "history-late-future",
          content: "Recovered future-clock history",
          created_at: new Date(serverTime + 604800000).toISOString(),
          sender: { id: "901", username: "HistoryViewer" },
        },
      ];
      window.fixtureReconnectKick();
    }, arrivalStart);
    await expect.poll(() => page.evaluate(() => window.fixtureHistoryCalls)).toBeGreaterThan(historyCallsBeforeOrder);
    const recovered = ["history-late-earlier", "history-late-middle", "history-late-future"];
    for (const id of recovered) await expect(row(id)).toBeVisible();
    await expect.poll(renderedIds).toEqual([...beforeHistory, ...recovered]);
    await expect(row("arrival-a")).toContainText("Received arrival-a");
    for (const [id, tone] of arrivalTones) await expect(row(id)).toHaveAttribute("data-row-tone", tone);
    for (const id of recovered) {
      const receipt = Date.parse(await row(id).locator("time").getAttribute("dateTime"));
      assert.ok(
        receipt >= arrivalStart && receipt <= Date.now(),
        "Recovered history receives its local admission time",
      );
    }
    const beforePausedArrival = await renderedIds();
    await page.locator(".stream-chat-timeline [data-virtuoso-scroller]").dispatchEvent("wheel", { deltaY: -1 });
    await expect(page.locator(".stream-chat-resume")).toBeVisible();
    await page.evaluate((serverTime) => {
      window.fixtureEmitKick({
        id: "arrival-paused-kick",
        content: "Paused old-clock Kick",
        created_at: new Date(serverTime).toISOString(),
        sender: { id: "902", username: "KickViewer" },
      });
      window.fixtureEmitTwitch(
        `@id=arrival-paused-twitch;user-id=903;display-name=TwitchViewer;tmi-sent-ts=${serverTime} :twitchviewer!viewer@fixture PRIVMSG #twitch_stream :Paused old-clock Twitch`,
      );
    }, arrivalStart - 2592000000);
    await expect(page.locator(".stream-chat-resume")).toHaveText(/2 new/);
    await expect.poll(renderedIds).toEqual(beforePausedArrival);
    await expect(row("arrival-paused-kick")).toHaveCount(0);
    await expect(row("arrival-paused-twitch")).toHaveCount(0);
    await page.locator(".stream-chat-resume").click();
    for (const id of ["arrival-paused-kick", "arrival-paused-twitch"]) await expect(row(id)).toBeVisible();
    const afterPausedArrival = await renderedIds();
    assert.deepEqual(
      afterPausedArrival.slice(0, beforePausedArrival.length),
      beforePausedArrival,
      "Resuming adds old-clock live packets at the bottom without inserting into the frozen conversation",
    );
    assert.deepEqual(afterPausedArrival.slice(beforePausedArrival.length), [
      "arrival-paused-kick",
      "arrival-paused-twitch",
    ]);
    for (const [id, tone] of arrivalTones) await expect(row(id)).toHaveAttribute("data-row-tone", tone);
    const orderingArtifacts = path.resolve("artifacts");
    fs.mkdirSync(orderingArtifacts, { recursive: true });
    await page.mouse.move(1000, 1000);
    await page
      .locator(".fixture-chat")
      .screenshot({ path: path.join(orderingArtifacts, "standalone-chat-arrival-order.png") });

    // Adding a linked source preserves the paused survivor. Its initial history
    // and live packets wait below the frozen conversation until explicit resume.
    await page.evaluate(() =>
      window.fixtureChangeChannels(window.fixtureOriginalChannels.filter((channel) => channel.platform === "twitch")),
    );
    await expect.poll(() => page.evaluate(() => window.fixtureSourceCount())).toBe(1);
    const survivingIds = await renderedIds();
    assert.ok(survivingIds.length > 0);
    const survivingReceipts = new Map();
    for (const id of survivingIds) survivingReceipts.set(id, await row(id).locator("time").getAttribute("dateTime"));
    await page.locator(".stream-chat-timeline [data-virtuoso-scroller]").dispatchEvent("wheel", { deltaY: -1 });
    await expect(page.locator(".stream-chat-resume")).toBeVisible();
    await page.evaluate(() => {
      window.fixtureHistory = [
        ...window.fixtureInitialHistory,
        {
          id: "linked-source-history-older",
          content: "New source old history",
          created_at: new Date(Date.now() - 2592000000).toISOString(),
          sender: { id: "901", username: "HistoryViewer" },
        },
        {
          id: "linked-source-history-future",
          content: "New source future history",
          created_at: new Date(Date.now() + 2592000000).toISOString(),
          sender: { id: "901", username: "HistoryViewer" },
        },
      ];
      window.fixtureChangeChannels(window.fixtureOriginalChannels);
    });
    await expect.poll(() => page.evaluate(() => window.fixtureSourceCount())).toBe(2);
    await page.evaluate(() =>
      window.fixtureEmitKick({
        id: "linked-source-live",
        content: "New source old-clock live",
        created_at: new Date(Date.now() - 2592000000).toISOString(),
        sender: { id: "902", username: "KickViewer" },
      }),
    );
    await expect(page.locator(".stream-chat-resume")).toHaveText(/4 new/);
    await expect.poll(renderedIds).toEqual(survivingIds);
    for (const [id, receipt] of survivingReceipts)
      await expect(row(id).locator("time")).toHaveAttribute("dateTime", receipt);
    const linkedSourceIds = [
      "history-1",
      "linked-source-history-older",
      "linked-source-history-future",
      "linked-source-live",
    ];
    for (const id of linkedSourceIds) await expect(row(id)).toHaveCount(0);
    await page.locator(".stream-chat-resume").click();
    for (const id of linkedSourceIds) await expect(row(id)).toBeVisible();
    const linkedSourceOrder = await renderedIds();
    assert.deepEqual(
      linkedSourceOrder.slice(0, survivingIds.length),
      survivingIds,
      "New linked-source history and live packets append behind the paused survivor",
    );
    assert.deepEqual([...linkedSourceOrder.slice(survivingIds.length)].sort(), [...linkedSourceIds].sort());
    for (const [id, receipt] of survivingReceipts)
      await expect(row(id).locator("time")).toHaveAttribute("dateTime", receipt);

    await settings();
    await orderingSettings.getByRole("checkbox", { name: "Message times", exact: true }).uncheck();
    await orderingSettings.getByRole("checkbox", { name: "Alternating chat rows", exact: true }).uncheck();
    await closeSettings();
    await page.locator(".fixture-chat").evaluate((element) => (element.style.width = "620px"));

    await attention("history-1", "mention reply");
    await kick("kick-reply", "Direct reply", { parent: true });
    await twitch("twitch-reply", "Direct reply", { parent: true });
    await kick("kick-mention", "Hello @KiCkMe!");
    await twitch("twitch-mention", "Hello @TWITCHME!");
    await attention("kick-reply", "reply");
    await attention("twitch-reply", "reply");
    await attention("kick-mention", "mention");
    await attention("twitch-mention", "mention");
    await expect(row("kick-reply").locator(".stream-chat-message-reply")).toContainText("KickMe");
    await expect(row("kick-reply").locator(".stream-chat-message-reply")).toHaveAttribute(
      "title",
      /Kick parent content/,
    );
    await expect(row("twitch-reply").locator(".stream-chat-message-reply")).toContainText("TwitchMe");
    await expect(row("twitch-reply").locator(".stream-chat-message-reply")).toHaveAttribute(
      "title",
      /Twitch parent content/,
    );
    await kick("kick-self", "@KickMe", { senderId: "500", sender: "KickMe", parent: true });
    await twitch("twitch-self", "@TwitchMe", { senderId: "600", sender: "TwitchMe", parent: true });
    await kick("kick-other-platform", "@TwitchMe");
    await twitch("twitch-other-platform", "@KickMe");
    await kick("kick-lookalike", "@KickMeExtra");
    await twitch("twitch-lookalike", "@TwitchMe_extra");
    await kick("kick-wrong-parent", "Other recipient", {
      metadata: {
        original_message: { id: "other-parent", content: "Other" },
        original_sender: { id: "999", username: "KickMe" },
      },
    });
    await twitch("twitch-wrong-parent", "Other recipient", { parent: true, parentId: "999" });
    for (const id of [
      "kick-self",
      "twitch-self",
      "kick-other-platform",
      "twitch-other-platform",
      "kick-lookalike",
      "twitch-lookalike",
      "kick-wrong-parent",
      "twitch-wrong-parent",
    ])
      await attention(id, null);
    assert.equal(
      await soundCount(),
      0,
      "Notification audio defaults to off, including history and live mentions/replies",
    );
    assert.equal(await page.evaluate(() => window.fixtureAudioContexts), 0);

    // Reply actions select the original platform while preserving both drafts.
    await kick("kick-source", "Kick original", { sender: "KickOriginal" });
    await twitch("twitch-source", "Twitch original", { sender: "TwitchOriginal" });
    await choose("Kick");
    const kickEditor = page.getByRole("textbox", { name: "Kick chat message", exact: true });
    const twitchEditor = page.getByRole("textbox", { name: "Twitch chat message", exact: true });
    const usernames = page.getByRole("listbox", { name: "Username suggestions", exact: true });
    await kickEditor.fill("@twitchorig");
    await expect(usernames).toHaveCount(0);
    await kickEditor.fill("Hi @kickori");
    await usernames.getByRole("option", { name: "@kickoriginal", exact: true }).click();
    await expect(kickEditor).toHaveAttribute("data-draft", "Hi @kickoriginal ");
    await kickEditor.fill("@quiet");
    await usernames.getByRole("option", { name: "@quiet_kick", exact: true }).click();
    await expect(kickEditor).toHaveAttribute("data-draft", "@quiet_kick ");
    await kickEditor.fill("Saved Kick draft");
    await choose("Twitch");
    await page.evaluate(() => window.fixtureEmitTwitch(":fixture 353 viewer = #twitch_stream :silenta silentb"));
    await twitchEditor.fill("@silent");
    await expect(usernames.getByRole("option")).toHaveCount(2);
    await twitchEditor.press("ArrowDown");
    await expect(usernames.getByRole("option", { name: "@silentb", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await twitchEditor.press("Enter");
    await expect(twitchEditor).toHaveAttribute("data-draft", "@silentb ");
    await expect.poll(() => page.evaluate(() => window.fixtureSends.length)).toBe(0);
    await twitchEditor.fill("@silenta");
    await twitchEditor.press("Tab");
    await expect(twitchEditor).toHaveAttribute("data-draft", "@silenta ");
    await expect(destination).toHaveAttribute("data-value", "twitch");
    const tabCaret = page.locator("[data-chat-tab-caret]");
    await expect(tabCaret).not.toBeVisible();
    await twitchEditor.fill("Saved Twitch draft");
    await twitchEditor.press("Tab");
    const [caretBox, editorBox] = await Promise.all([tabCaret.boundingBox(), twitchEditor.boundingBox()]);
    assert.ok(caretBox && editorBox, "An unhandled Tab displays the caret pulse");
    assert.ok(Object.values(caretBox).every(Number.isFinite));
    assert.ok(
      caretBox.x >= editorBox.x &&
        caretBox.y >= editorBox.y &&
        caretBox.x + caretBox.width <= editorBox.x + editorBox.width &&
        caretBox.y + caretBox.height <= editorBox.y + editorBox.height,
      "The caret pulse stays inside the composer",
    );
    await expect(twitchEditor).toBeFocused();
    await expect(twitchEditor).toHaveAttribute("data-draft", "Saved Twitch draft");
    await expect(destination).toHaveAttribute("data-value", "twitch");
    await expect(tabCaret).not.toBeVisible();
    await row("kick-source").hover();
    await row("kick-source").getByRole("button", { name: "Reply to KickOriginal", exact: true }).click();
    await expect(kickEditor).toBeFocused();
    await expect(kickEditor).toHaveAttribute("data-draft", "Saved Kick draft");
    await expect(page.locator(".stream-chat-composer:visible .stream-chat-reply")).toContainText("KickOriginal");
    await page.getByRole("button", { name: "Send Kick message", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.fixtureSends.length)).toBe(1);
    await expect(kickEditor).toBeFocused();
    await expect(kickEditor).toHaveAttribute("data-draft", "");
    await row("twitch-source").hover();
    await row("twitch-source").getByRole("button", { name: "Reply to TwitchOriginal", exact: true }).click();
    await expect(twitchEditor).toBeFocused();
    await expect(twitchEditor).toHaveAttribute("data-draft", "Saved Twitch draft");
    await page.getByRole("button", { name: "Send Twitch message", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.fixtureSends.length)).toBe(2);
    await expect(twitchEditor).toBeFocused();
    assert.deepEqual(await page.evaluate(() => window.fixtureSends), [
      {
        platform: "kick",
        channel: "kick_stream",
        content: "Saved Kick draft",
        replyTo: { id: "kick-source", content: "Kick original", platform: "kick", channel: "kick_stream" },
      },
      {
        platform: "twitch",
        channel: "twitch_stream",
        content: "Saved Twitch draft",
        replyTo: { id: "twitch-source", content: "Twitch original", platform: "twitch", channel: "twitch_stream" },
      },
    ]);
    await row("kick-source").hover();
    await row("kick-source").getByRole("button", { name: "Reply to KickOriginal", exact: true }).click();
    await expect(kickEditor).toBeFocused();
    await kickEditor.fill("Never sent");
    await page.getByRole("button", { name: "Cancel reply", exact: true }).click();
    await expect(page.locator(".stream-chat-reply")).toHaveCount(0);
    await expect(kickEditor).toBeFocused();
    await expect(kickEditor).toHaveAttribute("data-draft", "Never sent");
    assert.equal(await page.evaluate(() => window.fixtureSends.length), 2);

    const pane = await settings();
    await expect(pane.getByRole("checkbox", { name: "Highlight mentions", exact: true })).toBeChecked();
    await expect(pane.getByRole("checkbox", { name: "Highlight replies", exact: true })).toBeChecked();
    await expect(pane.getByRole("checkbox", { name: "Mention sound", exact: true })).not.toBeChecked();
    await expect(pane.getByRole("checkbox", { name: "Reply sound", exact: true })).not.toBeChecked();
    await pane.getByRole("checkbox", { name: "Highlight mentions", exact: true }).uncheck();
    await attention("kick-mention", null);
    await attention("kick-reply", "reply");
    await pane.getByRole("checkbox", { name: "Highlight replies", exact: true }).uncheck();
    await attention("kick-reply", null);
    await attention("twitch-reply", null);
    await pane.getByRole("checkbox", { name: "Mention sound", exact: true }).check();
    await closeSettings();
    assert.equal(await soundCount(), 0, "Enabling sound never replays an old timeline");
    await kick("sound-kick-mention", "@KickMe");
    await expect.poll(soundCount).toBe(1);
    await attention("sound-kick-mention", null);
    await twitch("sound-twitch-mention", "@TwitchMe");
    assert.equal(await soundCount(), 1, "Simultaneous platform alerts share one cooldown");
    await page.evaluate(() => window.fixtureAdvance(2100));
    await kick("sound-kick-mention", "@KickMe");
    assert.equal(await soundCount(), 1, "A repeated message ID is silent even after the cooldown");
    await twitch("reply-before-enable", "Direct reply", { parent: true });
    assert.equal(await soundCount(), 1, "Reply sound is independently opt-in");
    await settings();
    await pane.getByRole("checkbox", { name: "Reply sound", exact: true }).check();
    await closeSettings();
    assert.equal(await soundCount(), 1, "Changing preferences never replays previous live replies");
    await twitch("sound-twitch-reply", "Direct reply", { parent: true });
    await expect.poll(soundCount).toBe(2);
    await attention("sound-twitch-reply", null);
    await kick("same-burst-mention", "@KickMe");
    assert.equal(await soundCount(), 2);
    await page.evaluate(() => window.fixtureAdvance(2100));
    await twitch("sound-twitch-reply", "Direct reply", { parent: true });
    assert.equal(await soundCount(), 2);
    const historyBeforeReconnect = await page.evaluate(() => window.fixtureHistoryCalls);
    await page.evaluate(() => {
      window.fixtureHistory = [
        {
          id: "history-reconcile",
          content: "History @KickMe",
          created_at: new Date().toISOString(),
          sender: { id: "901", username: "HistoryViewer" },
          metadata: window.fixtureKickParent,
        },
      ];
      window.fixtureReconnectKick();
    });
    await expect.poll(() => page.evaluate(() => window.fixtureHistoryCalls)).toBeGreaterThan(historyBeforeReconnect);
    await expect(row("history-reconcile")).toBeVisible();
    assert.equal(await soundCount(), 2, "Reconnect history and reconciliation never emit live notification sounds");
    await page.evaluate(() => {
      window.fixtureChangeAccounts(
        window.fixtureOriginalAccounts.map((account) => ({
          ...account,
          user: { ...account.user, id: "9999", username: "SomeoneElse", displayName: "SomeoneElse" },
        })),
      );
    });
    await page.evaluate(() => window.fixtureChangeAccounts(window.fixtureOriginalAccounts));
    await settings();
    await pane.getByRole("checkbox", { name: "Highlight mentions", exact: true }).check();
    await pane.getByRole("checkbox", { name: "Highlight replies", exact: true }).check();
    await closeSettings();
    assert.equal(await soundCount(), 2, "Changing accounts and visual preferences cannot replay timeline audio");
    await kick("live-after-reconcile", "@KickMe");
    await expect.poll(soundCount).toBe(3);
    await attention("live-after-reconcile", "mention");
    await settings();
    await pane.getByRole("checkbox", { name: "Mention sound", exact: true }).uncheck();
    await pane.getByRole("checkbox", { name: "Reply sound", exact: true }).uncheck();
    await closeSettings();
    await page.evaluate(() => window.fixtureAdvance(2100));
    await kick("opted-out-live", "@KickMe", { parent: true });
    await attention("opted-out-live", "mention reply");
    assert.equal(await soundCount(), 3);
    // Hiding Send releases its width and keeps Enter replies available on both
    // destinations. These are explicit fixture actions, never real chat sends.
    assert.equal(await page.evaluate(() => window.fixtureDefaults.sendButton), true);
    await choose("Kick");
    const beforeWidth = (await kickEditor.boundingBox()).width;
    const sendWidth = (await page.getByRole("button", { name: "Send Kick message", exact: true }).boundingBox()).width;
    await settings();
    await expect(pane.getByRole("checkbox", { name: "Send button", exact: true })).toBeChecked();
    await pane.getByRole("checkbox", { name: "Send button", exact: true }).uncheck();
    await closeSettings();
    await expect(page.locator(".stream-chat-send")).toHaveCount(0);
    const afterWidth = (await kickEditor.boundingBox()).width;
    assert.ok(afterWidth - beforeWidth >= sendWidth, "A hidden Send button leaves no reserved space");
    await row("opted-out-live").hover();
    await row("opted-out-live").getByRole("button", { name: "Reply to KickViewer", exact: true }).click();
    await expect(kickEditor).toBeFocused();
    await expect(kickEditor).toHaveAttribute("data-draft", "Never sent");
    await kickEditor.fill("Hidden-button Kick reply");
    await kickEditor.press("Enter");
    await expect.poll(() => page.evaluate(() => window.fixtureSends.length)).toBe(3);
    await expect(kickEditor).toBeFocused();
    await row("sound-twitch-reply").hover();
    await row("sound-twitch-reply").getByRole("button", { name: "Reply to TwitchViewer", exact: true }).click();
    await expect(twitchEditor).toBeFocused();
    await twitchEditor.fill("Hidden-button Twitch reply");
    await twitchEditor.press("Enter");
    await expect.poll(() => page.evaluate(() => window.fixtureSends.length)).toBe(4);
    await expect(twitchEditor).toBeFocused();
    assert.deepEqual(await page.evaluate(() => window.fixtureSends.slice(2)), [
      {
        platform: "kick",
        channel: "kick_stream",
        content: "Hidden-button Kick reply",
        replyTo: { id: "opted-out-live", content: "@KickMe", platform: "kick", channel: "kick_stream" },
      },
      {
        platform: "twitch",
        channel: "twitch_stream",
        content: "Hidden-button Twitch reply",
        replyTo: { id: "sound-twitch-reply", content: "Direct reply", platform: "twitch", channel: "twitch_stream" },
      },
    ]);
    await settings();
    await pane.getByRole("checkbox", { name: "Send button", exact: true }).check();
    await closeSettings();
    await expect(page.locator(".stream-chat-send")).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Send Twitch message", exact: true })).toBeVisible();

    // Replacing only the selected source must drop its old reply binding, keep
    // the other platform's draft and retain the old channel's saved draft.
    await twitchEditor.fill("Retained Twitch draft");
    await choose("Kick");
    await kickEditor.fill("Saved old channel draft");
    await row("opted-out-live").hover();
    await row("opted-out-live").getByRole("button", { name: "Reply to KickViewer", exact: true }).click();
    await expect(page.locator(".stream-chat-reply")).toHaveCount(1);
    await page.evaluate(() =>
      window.fixtureChangeChannels(
        window.fixtureOriginalChannels.map((channel) =>
          channel.platform === "kick" ? { ...channel, login: "kick_changed" } : channel,
        ),
      ),
    );
    await expect(page.locator(".stream-chat-reply")).toHaveCount(0);
    await expect(kickEditor).toHaveAttribute("data-draft", "");
    await expect(page.getByRole("button", { name: "Send Kick message", exact: true })).toBeDisabled();
    await choose("Twitch");
    await expect(twitchEditor).toHaveAttribute("data-draft", "Retained Twitch draft");
    await twitchEditor.press("Enter");
    await expect.poll(() => page.evaluate(() => window.fixtureSends.length)).toBe(5);
    assert.deepEqual(await page.evaluate(() => window.fixtureSends.at(-1)), {
      platform: "twitch",
      channel: "twitch_stream",
      content: "Retained Twitch draft",
    });
    await page.evaluate(() => window.fixtureChangeChannels(window.fixtureOriginalChannels));
    await choose("Kick");
    await expect(kickEditor).toHaveAttribute("data-draft", "Saved old channel draft");
    await expect(page.locator(".stream-chat-reply")).toHaveCount(0);

    // Row shading belongs to each admitted message, not its current index in
    // a combined/filtered list. Incoming moderation must not recolor survivors.
    const toneIds = ["tone-kick-earlier", "tone-twitch-middle", "tone-kick-survivor", "tone-twitch-survivor"];
    await kick(toneIds[0], "Earlier Kick row [emote:123:Kappa] https://example.test/kick");
    await twitch(toneIds[1], "Kappa Middle Twitch row https://example.test/twitch", { emotes: "25:0-4" });
    await kick(toneIds[2], "Surviving Kick row");
    await twitch(toneIds[3], "Surviving Twitch row");
    const tones = new Map();
    for (const id of toneIds) tones.set(id, await row(id).getAttribute("data-row-tone"));
    assert.ok([...tones.values()].every((tone) => tone === "0" || tone === "1"));
    for (let index = 1; index < toneIds.length; index++)
      assert.notEqual(
        tones.get(toneIds[index]),
        tones.get(toneIds[index - 1]),
        "New live messages alternate their initial shade",
      );
    await kick("tone-kick-new", "New Kick row");
    await twitch("tone-twitch-new", "New Twitch row");
    for (const id of toneIds) await expect(row(id)).toHaveAttribute("data-row-tone", tones.get(id));
    for (const id of ["tone-kick-new", "tone-twitch-new"]) tones.set(id, await row(id).getAttribute("data-row-tone"));
    assert.equal(await page.evaluate(() => window.fixtureDefaults.moderatedMessages), "collapsed");
    await page.evaluate(() =>
      window.fixturePacketKick("MessageDeletedEvent", {
        message: { id: "tone-kick-earlier" },
        reason: "Fixture moderation reason",
      }),
    );
    await expect(row(toneIds[0])).toHaveAttribute("data-moderation", "deleted");
    await expect(row(toneIds[0]).locator(".stream-chat-deletion-toggle")).toHaveAttribute("aria-expanded", "false");
    await expect(row(toneIds[0])).toContainText("Deleted by moderator");
    await expect(row(toneIds[0])).toContainText("Fixture moderation reason");
    await expect(row(toneIds[0])).not.toContainText("Earlier Kick row");
    await expect(row(toneIds[0])).toHaveAttribute("data-row-tone", tones.get(toneIds[0]));
    for (const id of toneIds.slice(1)) await expect(row(id)).toHaveAttribute("data-row-tone", tones.get(id));
    await page.evaluate(() =>
      window.fixtureEmitTwitch("@target-msg-id=tone-twitch-middle :fixture CLEARMSG #twitch_stream :Middle Twitch row"),
    );
    await expect(row(toneIds[1])).toHaveAttribute("data-moderation", "deleted");
    await expect(row(toneIds[1]).locator(".stream-chat-deletion-toggle")).toHaveAttribute("aria-expanded", "false");
    await expect(row(toneIds[1])).not.toContainText("Middle Twitch row");
    await expect(row(toneIds[1])).toHaveAttribute("data-row-tone", tones.get(toneIds[1]));
    for (const [id, platform] of [
      [toneIds[0], "kick"],
      [toneIds[1], "twitch"],
    ]) {
      await row(id).locator(".stream-chat-deletion-toggle").click();
      await expect(row(id).locator(".stream-chat-deletion-toggle")).toHaveAttribute("aria-expanded", "true");
      await expect(row(id).locator(".stream-chat-text img[alt='Kappa']")).toBeVisible();
      await expect(row(id).locator(".stream-chat-text a")).toHaveAttribute("href", `https://example.test/${platform}`);
      await expect(row(id).locator(".stream-chat-text")).toHaveCSS("font-style", "italic");
      const opacity = await row(id)
        .locator(".stream-chat-text")
        .evaluate((element) => Number(getComputedStyle(element).opacity));
      assert.ok(opacity > 0 && opacity < 1, "Revealed moderated content remains readable and faded");
      await row(id).locator(".stream-chat-text a").click();
    }
    assert.deepEqual(await page.evaluate(() => window.fixtureLinks), [
      "https://example.test/kick",
      "https://example.test/twitch",
    ]);
    await settings();
    const deletedMessages = pane.getByRole("combobox", { name: "Deleted messages", exact: true });
    await expect(deletedMessages).toHaveValue("collapsed");
    await deletedMessages.selectOption("hidden");
    await closeSettings();
    for (const id of toneIds.slice(0, 2)) await expect(row(id)).toHaveCount(0);
    await settings();
    await deletedMessages.selectOption("visible");
    await closeSettings();
    for (const [id, text] of [
      [toneIds[0], "Earlier Kick row"],
      [toneIds[1], "Middle Twitch row"],
    ]) {
      await expect(row(id)).toHaveAttribute("data-moderation", "deleted");
      await expect(row(id)).toContainText(text);
      await expect(row(id)).toContainText("Deleted by moderator");
      await expect(row(id)).toHaveAttribute("data-row-tone", tones.get(id));
      await expect(row(id).locator(".stream-chat-text")).toHaveCSS("font-style", "italic");
    }
    await settings();
    await deletedMessages.selectOption("collapsed");
    await closeSettings();
    const survivors = [toneIds[2], toneIds[3], "tone-kick-new", "tone-twitch-new"];
    const assertSurvivorTones = async () => {
      for (const id of survivors) await expect(row(id)).toHaveAttribute("data-row-tone", tones.get(id));
    };
    await assertSurvivorTones();
    const views = page.getByRole("group", { name: "Chat view", exact: true });
    for (const platform of ["Kick", "Twitch", "All"]) {
      await views.getByRole("button", { name: platform, exact: true }).click();
      const filtered = platform === "All" ? survivors : survivors.filter((id) => id.includes(platform.toLowerCase()));
      for (const id of filtered) await expect(row(id)).toHaveAttribute("data-row-tone", tones.get(id));
    }
    await settings();
    await pane.getByRole("checkbox", { name: "Alternating chat rows", exact: true }).uncheck();
    await closeSettings();
    await expect(page.locator(".stream-chat")).not.toHaveClass(/is-striped/);
    await assertSurvivorTones();
    await settings();
    await pane.getByRole("checkbox", { name: "Alternating chat rows", exact: true }).check();
    await closeSettings();
    await expect(page.locator(".stream-chat")).toHaveClass(/is-striped/);
    await assertSurvivorTones();

    // User-targeted moderation cannot become a room-wide clear when optional
    // identifiers are absent. Every platform event retains the original row.
    await page.evaluate(() => {
      window.fixturePacketKick("UserBannedEvent", { reason: "Missing user" });
      window.fixtureEmitTwitch(":fixture CLEARMSG #twitch_stream :Missing message ID");
      window.fixtureEmitTwitch("@ban-duration=30 :fixture CLEARCHAT #twitch_stream :unseen_user");
    });
    await page.waitForTimeout(100);
    for (const id of survivors) await expect(row(id)).not.toHaveAttribute("data-moderation");
    const removals = [
      { id: "moderated-kick-timeout", platform: "kick", kind: "timeout", user: "970", label: "Removed after timeout" },
      { id: "moderated-twitch-ban", platform: "twitch", kind: "ban", user: "971", label: "Removed after ban" },
      { id: "moderated-kick-ban", platform: "kick", kind: "ban", user: "972", label: "Removed after ban" },
      {
        id: "moderated-twitch-timeout",
        platform: "twitch",
        kind: "timeout",
        user: "973",
        label: "Removed after timeout",
      },
    ];
    for (const removal of removals) {
      await (removal.platform === "kick" ? kick : twitch)(removal.id, `Original ${removal.id}`, {
        senderId: removal.user,
        sender: removal.id.replaceAll("-", "_"),
      });
      removal.tone = await row(removal.id).getAttribute("data-row-tone");
    }
    await page.evaluate(() => {
      window.fixturePacketKick("UserBannedEvent", {
        user: { id: "970", username: "moderated_kick_timeout" },
        permanent: false,
        duration_seconds: 30,
        reason: "Fixture timeout",
      });
      window.fixtureEmitTwitch("@target-user-id=971 :fixture CLEARCHAT #twitch_stream :moderated_twitch_ban");
      window.fixturePacketKick("UserBannedEvent", {
        user: { id: "972", username: "moderated_kick_ban" },
        permanent: true,
      });
      window.fixtureEmitTwitch(
        "@target-user-id=973;ban-duration=60 :fixture CLEARCHAT #twitch_stream :moderated_twitch_timeout",
      );
    });
    for (const removal of removals) {
      await expect(row(removal.id)).toHaveAttribute("data-moderation", removal.kind);
      await expect(row(removal.id)).toContainText(removal.label);
      await expect(row(removal.id)).not.toContainText(`Original ${removal.id}`);
      await row(removal.id).locator(".stream-chat-deletion-toggle").click();
      await expect(row(removal.id)).toContainText(`Original ${removal.id}`);
      await expect(row(removal.id)).toHaveAttribute("data-row-tone", removal.tone);
      await expect(row(removal.id).getByRole("button", { name: /^Reply to/ })).toHaveCount(0);
    }
    await expect(row("moderated-kick-timeout")).toContainText("Fixture timeout");
    for (const id of survivors) await expect(row(id)).not.toHaveAttribute("data-moderation");

    // Received replies have their own bounded preview above the full, wrapping
    // sender/body. Only this preview ellipsizes; hover actions never reflow text.
    await page.locator(".fixture-chat").evaluate((element) => (element.style.width = "300px"));
    const parentName = "ParentWithAnExtendedUnbrokenDisplayNameThatNeedsAnEllipsis";
    const parentTail = "ORIGINAL_CONTEXT_TAIL";
    const parentBody = `Kappa ${"A long original parent message remains available in the tooltip. ".repeat(4)}${parentTail}`;
    const actualTail = "ACTUAL_MESSAGE_TAIL";
    const actualBody = `${"This replying message wraps fully without truncation. ".repeat(4)}${actualTail}`;
    const narrowReplies = [
      { id: "narrow-kick-reply", sender: "KickSenderWithAnUnbrokenNameThatMustWrap", platform: "kick" },
      { id: "narrow-twitch-reply", sender: "TwitchSenderWithAnUnbrokenNameThatMustWrap", platform: "twitch" },
    ];
    await kick(narrowReplies[0].id, actualBody, {
      sender: narrowReplies[0].sender,
      metadata: {
        original_message: { id: "narrow-kick-parent", content: parentBody.replace("Kappa", "[emote:123:Kappa]") },
        original_sender: { id: "990", username: parentName },
      },
    });
    await twitch(narrowReplies[1].id, actualBody, {
      sender: narrowReplies[1].sender,
      parent: true,
      parentId: "991",
      parentName,
      parentBody,
    });
    const representativeBody =
      "This reply keeps the actual sender and entire message on their normal wrapping line. The parent context stays separate above it.";
    await kick("preview-example-kick", representativeBody, {
      sender: "ProphecyEU",
      metadata: {
        original_message: { id: "example-kick-parent", content: parentBody.replace("Kappa", "[emote:123:Kappa]") },
        original_sender: { id: "992", username: "Goddogema" },
      },
    });
    await twitch("preview-example-twitch", representativeBody, {
      sender: "MikanXR",
      parent: true,
      parentId: "993",
      parentName: "Goddogema",
      parentBody,
    });
    const layout = (message) =>
      message.evaluate((article) => {
        const preview = article.querySelector(".stream-chat-message-reply");
        const ellipsis = article.querySelector(".stream-chat-reply-preview");
        const line = article.querySelector(".stream-chat-line");
        const text = article.querySelector(".stream-chat-text");
        const name = article.querySelector(".stream-chat-name");
        const actions = article.querySelector(".stream-chat-row-actions");
        const timestamp = article.querySelector("time");
        const rect = (element) => {
          const value = element.getBoundingClientRect();
          return Object.fromEntries(["x", "y", "width", "height", "right", "bottom"].map((key) => [key, value[key]]));
        };
        const range = document.createRange();
        range.selectNodeContents(text);
        const textLines = Array.from(range.getClientRects(), (item) => ({
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
        }));
        const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
        let lastText;
        for (let current = walker.nextNode(); current; current = walker.nextNode())
          if (current.textContent.length) lastText = current;
        range.setStart(lastText, lastText.length - 1);
        range.setEnd(lastText, lastText.length);
        const nameRange = document.createRange();
        nameRange.selectNodeContents(name);
        const ellipsisStyle = getComputedStyle(ellipsis);
        const lineStyle = getComputedStyle(line);
        return {
          article: rect(article),
          preview: rect(preview),
          line: rect(line),
          actions: rect(actions),
          timestamp: timestamp ? rect(timestamp) : null,
          directChild: preview.parentElement === article,
          previewText: preview.textContent,
          title: preview.title,
          messageText: text.textContent,
          sender: name.textContent,
          textLines,
          tail: rect(range),
          senderLines: Array.from(nameRange.getClientRects(), (item) => item.y),
          ellipsis: {
            whiteSpace: ellipsisStyle.whiteSpace,
            overflow: ellipsisStyle.overflow,
            textOverflow: ellipsisStyle.textOverflow,
            scrollWidth: ellipsis.scrollWidth,
            clientWidth: ellipsis.clientWidth,
          },
          bodyStyle: {
            whiteSpace: lineStyle.whiteSpace,
            textOverflow: lineStyle.textOverflow,
            overflow: lineStyle.overflow,
          },
          actionsStyle: { position: getComputedStyle(actions).position, opacity: getComputedStyle(actions).opacity },
        };
      });
    const artifactDirectory = path.resolve("artifacts");
    fs.mkdirSync(artifactDirectory, { recursive: true });
    for (const timestamps of [true, false]) {
      await settings();
      await pane.getByRole("checkbox", { name: "Message times", exact: true }).setChecked(timestamps);
      await closeSettings();
      for (const reply of narrowReplies) {
        const message = row(reply.id);
        await message.scrollIntoViewIfNeeded();
        await page.mouse.move(1000, 1000);
        const before = await layout(message);
        assert.equal(before.directChild, true, "Received reply preview is independent of the actual sender/body");
        assert.equal(before.preview.height, 18, "Received reply preview occupies exactly one compact line");
        assert.ok(before.preview.bottom <= before.line.y, "Received reply context is above the actual message");
        assert.equal(before.preview.x, before.line.x, "Preview starts at the same column as user information");
        assert.deepEqual(
          {
            whiteSpace: before.ellipsis.whiteSpace,
            overflow: before.ellipsis.overflow,
            textOverflow: before.ellipsis.textOverflow,
          },
          { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
        );
        assert.ok(
          before.ellipsis.scrollWidth > before.ellipsis.clientWidth,
          "Long parent context is clipped by the preview only",
        );
        assert.equal(before.previewText, `${parentName}: ${parentBody}`);
        assert.equal(before.title, `Reply to ${parentName}: ${parentBody}`);
        assert.ok(!before.previewText.includes("[emote:"), "Native emote wire syntax is readable in the reply preview");
        assert.equal(before.messageText, actualBody, "The replying message retains every character");
        assert.equal(before.sender, reply.sender, "Actual sender names are never truncated");
        assert.ok(
          new Set(before.textLines.map((item) => item.y)).size > 2,
          "Actual message wraps across several complete lines",
        );
        assert.ok(new Set(before.senderLines).size > 1, "Long actual sender names can wrap instead of ellipsizing");
        assert.notEqual(before.bodyStyle.whiteSpace, "nowrap");
        assert.notEqual(before.bodyStyle.textOverflow, "ellipsis");
        assert.equal(before.bodyStyle.overflow, "visible");
        assert.ok(
          before.tail.right <= before.line.right && before.tail.bottom <= before.article.bottom,
          "Final message characters remain inside the wrapping row",
        );
        assert.equal(before.actionsStyle.position, "absolute", "Reply/copy actions reserve no message width");
        assert.equal(before.actionsStyle.opacity, "0");
        assert.equal(Boolean(before.timestamp), timestamps);
        if (timestamps)
          assert.equal(
            before.timestamp.y,
            before.line.y,
            "Time labels remain alongside the actual message, below reply context",
          );
        await message.hover();
        await expect(message.locator(".stream-chat-row-actions")).toHaveCSS("opacity", "1");
        const hovered = await layout(message);
        assert.equal(hovered.actionsStyle.opacity, "1");
        assert.equal(
          hovered.actions.y,
          hovered.line.y,
          "Reply/copy controls overlay the body line, leaving parent context clear",
        );
        assert.deepEqual(hovered.line, before.line, "Hovering actions never moves or narrows the message");
        assert.deepEqual(hovered.textLines, before.textLines, "Hovering actions never changes message wrapping");
      }
      await row("preview-example-twitch").scrollIntoViewIfNeeded();
      await page.mouse.move(1000, 1000);
      await expect(row("preview-example-twitch").locator(".stream-chat-row-actions")).toHaveCSS("opacity", "0");
      const firstExample = await row("preview-example-kick").boundingBox();
      const lastExample = await row("preview-example-twitch").boundingBox();
      await page.screenshot({
        path: path.join(artifactDirectory, `standalone-reply-preview-narrow${timestamps ? "" : "-no-times"}.png`),
        clip: {
          x: firstExample.x,
          y: firstExample.y,
          width: firstExample.width,
          height: lastExample.y + lastExample.height - firstExample.y,
        },
      });
    }

    // Reply context already names the parent. Strip only its repeated leading
    // mention from the rendered body; native emotes still use raw wire offsets.
    const replyTarget = "ParentLongName";
    const repeatedParent = "@pArEnTlOnGnAmE";
    const parentPrefixRows = [];
    for (const platform of ["kick", "twitch"]) {
      const id = `parent-prefix-${platform}`;
      const link = `https://example.test/${platform}-reply`;
      const rawBody = `${repeatedParent} ${platform === "kick" ? "[emote:123:Kappa]" : "Kappa"} ${link} @Other keep later @ParentLongName`;
      if (platform === "kick")
        await kick(id, rawBody, {
          metadata: {
            original_message: { id: "parent-prefix-kick-original", content: "Original parent context" },
            original_sender: { id: "9910", username: replyTarget },
          },
        });
      else {
        const start = Array.from(rawBody.slice(0, rawBody.indexOf("Kappa"))).length;
        await twitch(id, rawBody, {
          parent: true,
          parentId: "9911",
          parentName: replyTarget,
          parentBody: "Original parent context",
          emotes: `25:${start}-${start + 4}`,
        });
      }
      const message = row(id),
        body = message.locator(".stream-chat-text");
      await expect(message.locator(".stream-chat-message-reply strong")).toHaveText(replyTarget);
      await expect(message.locator(".stream-chat-message-reply")).toContainText("Original parent context");
      await expect(body).not.toContainText(repeatedParent);
      await expect(body).toContainText("@Other keep later @ParentLongName");
      await expect(body.locator("img[alt='Kappa']")).toBeVisible();
      await expect(body.locator("img[alt='Kappa']")).toHaveAttribute(
        "src",
        platform === "kick"
          ? "https://files.kick.com/emotes/123/fullsize"
          : "https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/2.0",
      );
      await expect(body.locator("a")).toHaveAttribute("href", link);
      await body.locator("a").click();
      parentPrefixRows.push(message);
      const unrelatedId = `unrelated-prefix-${platform}`;
      const unrelatedBody = `@Other ${platform === "kick" ? "[emote:123:Kappa]" : "Kappa"} later @ParentLongName`;
      if (platform === "kick")
        await kick(unrelatedId, unrelatedBody, {
          metadata: {
            original_message: { id: "parent-prefix-kick-original", content: "Original parent context" },
            original_sender: { id: "9910", username: replyTarget },
          },
        });
      else {
        const start = Array.from(unrelatedBody.slice(0, unrelatedBody.indexOf("Kappa"))).length;
        await twitch(unrelatedId, unrelatedBody, {
          parent: true,
          parentId: "9911",
          parentName: replyTarget,
          parentBody: "Original parent context",
          emotes: `25:${start}-${start + 4}`,
        });
      }
      await expect(row(unrelatedId).locator(".stream-chat-text")).toContainText("@Other");
      await expect(row(unrelatedId).locator(".stream-chat-text")).toContainText("later @ParentLongName");
      await expect(row(unrelatedId).locator(".stream-chat-text img[alt='Kappa']")).toBeVisible();
    }
    assert.deepEqual(await page.evaluate(() => window.fixtureLinks.slice(-2)), [
      "https://example.test/kick-reply",
      "https://example.test/twitch-reply",
    ]);
    await parentPrefixRows[0].scrollIntoViewIfNeeded();
    await parentPrefixRows[1].scrollIntoViewIfNeeded();
    await page.mouse.move(1000, 1000);
    const prefixStart = await parentPrefixRows[0].boundingBox(),
      prefixEnd = await parentPrefixRows[1].boundingBox();
    await page.screenshot({
      path: path.join(artifactDirectory, "standalone-reply-parent-prefix.png"),
      clip: {
        x: prefixStart.x,
        y: prefixStart.y,
        width: prefixStart.width,
        height: prefixEnd.y + prefixEnd.height - prefixStart.y,
      },
    });

    // Paused snapshots can outlive both bounded source buffers. Moderation
    // still updates those rows and hidden mode must preserve them for restore.
    await page.locator(".fixture-chat").evaluate((element) => (element.style.width = "620px"));
    const pausedRows = [
      { id: "paused-kick-deleted", platform: "kick", user: "980", kind: "deleted", label: "Deleted by moderator" },
      { id: "paused-twitch-timeout", platform: "twitch", user: "981", kind: "timeout", label: "Removed after timeout" },
      { id: "paused-kick-cleared", platform: "kick", user: "982", kind: "clear", label: "Chat cleared" },
      { id: "paused-twitch-cleared", platform: "twitch", user: "983", kind: "clear", label: "Chat cleared" },
    ];
    for (const item of pausedRows) {
      await (item.platform === "kick" ? kick : twitch)(item.id, `Retained ${item.id}`, {
        senderId: item.user,
        sender: item.id.replaceAll("-", "_"),
      });
      item.tone = await row(item.id).getAttribute("data-row-tone");
    }
    await page.locator(".stream-chat-timeline [data-virtuoso-scroller]").dispatchEvent("wheel", { deltaY: -1 });
    await expect(page.locator(".stream-chat-resume")).toBeVisible();
    await page.evaluate(() => {
      for (let index = 0; index < 620; index++) {
        window.fixtureEmitKick({
          id: `paused-fill-kick-${index}`,
          content: `New bounded Kick row ${index}`,
          created_at: new Date().toISOString(),
          sender: { id: "9900", username: "NewKickViewer" },
        });
        window.fixtureEmitTwitch(
          `@id=paused-fill-twitch-${index};user-id=9901;display-name=NewTwitchViewer;tmi-sent-ts=${Date.now()} :newtwitchviewer!viewer@fixture PRIVMSG #twitch_stream :New bounded Twitch row ${index}`,
        );
      }
    });
    await expect(page.locator(".stream-chat-resume")).toHaveText(/600 new/);
    for (const item of pausedRows) await expect(row(item.id)).toContainText(`Retained ${item.id}`);
    const inspectPausedTail = async () => {
      // Collapsing many long messages changes Virtuoso's measured range.
      // Navigate within the frozen snapshot without resuming live chat.
      await expect
        .poll(async () => {
          await page
            .locator(".stream-chat-timeline [data-virtuoso-scroller]")
            .evaluate((element) => (element.scrollTop = element.scrollHeight));
          return page
            .locator(".stream-chat-timeline")
            .evaluate(
              (element, id) => element.querySelector(`[data-message-id="${id}"]`)?.dataset.moderation,
              pausedRows.at(-1).id,
            );
        })
        .toBe("clear");
      await expect(page.locator(".stream-chat-resume")).toHaveText(/600 new/);
    };
    await page.evaluate(() => {
      window.fixturePacketKick("MessageDeletedEvent", { message: { id: "paused-kick-deleted" } });
      window.fixtureEmitTwitch(
        "@target-user-id=981;ban-duration=30 :fixture CLEARCHAT #twitch_stream :paused_twitch_timeout",
      );
    });
    for (const item of pausedRows.slice(0, 2)) {
      await expect(row(item.id)).toHaveAttribute("data-moderation", item.kind);
      await expect(row(item.id)).toContainText(item.label);
    }
    await page.evaluate(() => {
      window.fixturePacketKick("ChatroomClearEvent", {});
      window.fixtureEmitTwitch(":fixture CLEARCHAT #twitch_stream");
    });
    await inspectPausedTail();
    for (const item of pausedRows) {
      await expect(row(item.id)).toHaveAttribute("data-moderation", item.kind);
      await expect(row(item.id)).toContainText(item.label);
      await expect(row(item.id)).not.toContainText(`Retained ${item.id}`);
      await expect(row(item.id)).toHaveAttribute("data-row-tone", item.tone);
    }
    await settings();
    await deletedMessages.selectOption("hidden");
    await closeSettings();
    for (const item of pausedRows) await expect(row(item.id)).toHaveCount(0);
    await settings();
    await deletedMessages.selectOption("visible");
    await closeSettings();
    await inspectPausedTail();
    for (const item of pausedRows) {
      await expect(row(item.id)).toHaveAttribute("data-moderation", item.kind);
      await expect(row(item.id)).toContainText(`Retained ${item.id}`);
      await expect(row(item.id)).toHaveAttribute("data-row-tone", item.tone);
    }
    await settings();
    await deletedMessages.selectOption("collapsed");
    await closeSettings();
    await inspectPausedTail();
    for (const item of pausedRows) {
      await row(item.id).locator(".stream-chat-deletion-toggle").click();
      await expect(row(item.id)).toContainText(`Retained ${item.id}`);
    }
    await page.screenshot({ path: path.join(artifactDirectory, "standalone-chat-moderation.png") });
    assert.equal(await page.evaluate(() => window.fixtureSends.length), 5, "Visual reply checks never send messages");
    assert.equal(
      await page.evaluate(() => window.fixtureProtocolWrites.some((value) => value.startsWith("PRIVMSG "))),
      false,
      "Chat writes stay behind the explicit destination and Send API",
    );
    assert.deepEqual(errors, []);
    console.log(
      "Chat replies/attention: local arrival order/times, mixed-source alternating rows, append-only reconnect/paused chat, routed replies, optional Send/Enter, live-only sound, narrow previews, retained moderation/emotes/links and paused buffer eviction passed",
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
