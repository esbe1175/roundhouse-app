// Actual chat/settings components in an isolated headless browser. Chat rooms
// are fixture snapshots; no sockets, accounts, OAuth or sends leave this test.
const { chromium, expect } = require("@playwright/test");
const esbuild = require("esbuild");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const entry = `
import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import StreamChat from "../standalone/renderer/src/components/StreamChat.jsx";
import SettingsPanel from "../standalone/renderer/src/components/SettingsPanel.jsx";
import {APP_THEME} from "../standalone/shared/theme.mjs";
Object.entries(APP_THEME).forEach(([key,value])=>document.documentElement.style.setProperty(key,value));
window.fixtureFeed=0;window.fixtureAdded=[];window.fixtureLinked=[];window.fixtureSends=0;
window.roundhouse={sendChat:async()=>{window.fixtureSends++;throw new Error("Fixture cannot send chat");}};
const initial={
 channels:[{platform:"twitch",login:"alt",id:"2"},{platform:"kick",login:"main",id:"1"}],
 accounts:[{platform:"kick",connected:true},{platform:"twitch",connected:true,scopes:["user:write:chat"]}],
 settings:{},videoPlatform:"twitch"
};
function Fixture(){
 const [state,setState]=useState(initial),[open,setOpen]=useState(false);
 window.fixtureState=state;
 window.fixturePatch=patch=>setState(prior=>({...prior,...patch}));
 window.fixtureAppend=()=>{window.fixtureFeed++;setState(prior=>({...prior,channels:prior.channels.map(channel=>({...channel}))}));};
 return <><StreamChat channels={state.channels} accounts={state.accounts} settings={state.settings}
   preferredPlatform={state.videoPlatform} api={window.roundhouse}
   onAddPlatform={platform=>window.fixtureAdded.push(platform)} onLinkAccount={platform=>window.fixtureLinked.push(platform)}/>
   <button className="fixture-settings" onClick={()=>setOpen(true)}>Settings</button>
   <SettingsPanel open={open} onClose={()=>setOpen(false)} settings={state.settings}
   onChange={patch=>{setState(prior=>({...prior,settings:{...prior.settings,...patch}}));return Promise.resolve(patch);}}
   onPlayer={()=>{}}/></>;
}
createRoot(document.getElementById("root")).render(<Fixture/>);
`;

const roomHook = `
import {useMemo} from "react";
export default function useChatRooms(api,channels){
 const identity=channels.map(channel=>channel.platform+":"+channel.login).join("|");
 const feed=window.fixtureFeed;
 return useMemo(()=>({identity,
    readers:channels.map(channel=>({channel,visible:()=>true,reconcile:message=>message})),
   rooms:channels.map(channel=>({status:"Live",nativeEmotes:[],thirdParty:{},announcement:null,
     messages:Array.from({length:feed},(_,index)=>({id:String(index),key:channel.platform+":"+index,
       platform:channel.platform,channel:channel.login,name:"FixtureViewer",text:"Fixture message "+index,
       timestamp:100000+index,badges:[],emotes:"",emoteRanges:[]}))}))
 }),[identity,feed]);
}
`;

module.exports = async () => {
  const folder = path.resolve(".cache", `chat-destination-${Date.now()}`);
  fs.mkdirSync(folder, { recursive: true });
  const bundle = path.join(folder, "fixture.js");
  await esbuild.build({
    stdin: { contents: entry, resolveDir: path.resolve("tests"), loader: "jsx" },
    outfile: bundle,
    bundle: true,
    jsx: "automatic",
    plugins: [
      {
        name: "fixture-chat-rooms",
        setup(build) {
          build.onLoad({ filter: /[\\/]useChatRooms\.js$/ }, () => ({
            contents: roomHook,
            loader: "jsx",
            resolveDir: path.resolve("standalone/renderer/src/chat"),
          }));
        },
      },
    ],
  });
  const browser = await chromium.launch({
    headless: true,
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  try {
    const context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    await context.route(/^https?:/, (route) => route.abort());
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(`<style>${fs.readFileSync(bundle.replace(/\.js$/, ".css"), "utf8")}
      body{background:var(--bg-primary);color:var(--text-primary);font:14px sans-serif}
      .stream-chat{height:620px;width:360px}.rh-settings-dialog{width:450px;max-height:680px;overflow:auto;background:var(--bg-secondary);color:var(--text-primary)}
      button{color:inherit}.rh-chat-priority-actions>button{width:28px;height:28px;background:var(--bg-tertiary);border:0}
      .rh-chat-priority-actions>button:disabled{opacity:.3}
      </style><div id="root"></div>`);
    await page.addScriptTag({ path: bundle });
    const destination = () => page.getByRole("combobox", { name: "Send chat to", exact: true });
    const select = async (platform) => {
      await destination().click();
      await page.getByRole("option", { name: platform, exact: true }).click();
    };
    await expect(destination()).toHaveAttribute("data-value", "kick");
    await page.getByRole("textbox", { name: "Kick chat message", exact: true }).fill("Kick draft");
    await select("Twitch");
    const twitchEditor = page.getByRole("textbox", { name: "Twitch chat message", exact: true });
    await expect(twitchEditor).toBeFocused();
    await twitchEditor.fill("Twitch draft");
    await page.evaluate(() => {
      window.fixtureAppend();
      window.fixturePatch({ videoPlatform: "kick" });
    });
    await expect(destination()).toHaveAttribute("data-value", "twitch");
    await expect(twitchEditor).toHaveText("Twitch draft");
    await expect(twitchEditor).toBeFocused();
    await page.evaluate(() =>
      window.fixturePatch({
        accounts: [
          { platform: "kick", connected: true },
          { platform: "twitch", connected: false },
        ],
      }),
    );
    await expect(destination()).toHaveAttribute("data-value", "twitch");
    await expect(page.getByRole("button", { name: "Link Twitch to chat", exact: true })).toBeVisible();
    await page.evaluate(() =>
      window.fixturePatch({
        accounts: [
          { platform: "kick", connected: true },
          { platform: "twitch", connected: true, scopes: ["user:write:chat"] },
        ],
      }),
    );
    await expect(destination()).toHaveAttribute("data-value", "twitch");
    await page.evaluate(() =>
      window.fixturePatch({
        channels: window.fixtureState.channels.map((channel) => ({ ...channel, isLive: channel.platform === "kick" })),
      }),
    );
    await expect(destination()).toHaveAttribute("data-value", "twitch");

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "Playback", exact: true }).click();
    const playbackOrder = page.getByRole("list", { name: "Playback platform priority", exact: true });
    await expect(playbackOrder.getByRole("listitem")).toHaveCount(2);
    await expect(playbackOrder.getByRole("listitem").nth(0)).toContainText("Kick");
    const autoSwitch = page.getByRole("checkbox", { name: /^Automatically switch Auto streams/ });
    await expect(autoSwitch).not.toBeChecked();
    await page.getByRole("button", { name: "Move Twitch up in playback priority", exact: true }).click();
    await expect(playbackOrder.getByRole("listitem").nth(0)).toContainText("Twitch");
    await autoSwitch.check();
    assert.deepEqual(await page.evaluate(() => window.fixtureState.settings.playbackPlatformPriority), [
      "twitch",
      "kick",
    ]);
    assert.equal(await page.evaluate(() => window.fixtureState.settings.autoSwitchPlatform), true);
    await page.getByRole("tab", { name: "Chat", exact: true }).click();
    const order = page.getByRole("list", { name: "Chat destination priority", exact: true });
    const preferLiveChat = page.getByRole("checkbox", { name: /^Prefer live channel chat/ });
    await expect(preferLiveChat).toBeChecked();
    await preferLiveChat.uncheck();
    assert.equal(await page.evaluate(() => window.fixtureState.settings.preferLiveChat), false);
    await preferLiveChat.check();
    await expect(order.getByRole("listitem")).toHaveCount(3);
    await expect(order.getByRole("listitem").nth(0)).toContainText("Kick");
    await expect(order.getByRole("listitem").nth(2)).toContainText("Unavailable");
    await page.getByRole("button", { name: "Move Twitch up", exact: true }).click();
    await expect(order.getByRole("listitem").nth(0)).toContainText("Twitch");
    assert.deepEqual(await page.evaluate(() => window.fixtureState.settings.chatPlatformPriority), [
      "twitch",
      "kick",
      "youtube",
    ]);
    await page.getByRole("button", { name: "Move Kick up", exact: true }).click();
    await expect(order.getByRole("listitem").nth(0)).toContainText("Kick");
    await page.getByRole("button", { name: "Close settings", exact: true }).click();
    await expect(destination()).toHaveAttribute("data-value", "kick");
    await expect(page.getByRole("textbox", { name: "Kick chat message", exact: true })).toHaveText("Kick draft");

    await page.evaluate(() =>
      window.fixturePatch({ settings: { chatPlatformPriority: ["twitch", "kick", "youtube"] } }),
    );
    await expect(destination()).toHaveAttribute("data-value", "kick");
    await page.evaluate(() =>
      window.fixturePatch({ settings: { ...window.fixtureState.settings, preferLiveChat: false } }),
    );
    await expect(destination()).toHaveAttribute("data-value", "twitch");
    await page.evaluate(() =>
      window.fixturePatch({ settings: { ...window.fixtureState.settings, preferLiveChat: true } }),
    );
    await expect(destination()).toHaveAttribute("data-value", "kick");
    await page.evaluate(() =>
      window.fixturePatch({
        channels: window.fixtureState.channels.map((channel) => ({ ...channel, isLive: false })),
      }),
    );
    await expect(destination()).toHaveAttribute("data-value", "twitch");
    await page.evaluate(() =>
      window.fixturePatch({
        accounts: [
          { platform: "kick", connected: true },
          { platform: "twitch", connected: true, scopes: [] },
        ],
      }),
    );
    await expect(destination()).toHaveAttribute("data-value", "kick");
    await page.evaluate(() => window.fixturePatch({ accounts: [] }));
    await expect(destination()).toHaveAttribute("data-value", "twitch");
    await page.evaluate(() => window.fixturePatch({ channels: [{ platform: "kick", login: "main", id: "1" }] }));
    await expect(destination()).toHaveAttribute("data-value", "kick");
    await page.evaluate(() =>
      window.fixturePatch({
        channels: [
          { platform: "twitch", login: "alt", id: "2" },
          { platform: "kick", login: "main", id: "1" },
        ],
        accounts: [{ platform: "twitch", connected: true, scopes: ["user:write:chat"] }],
      }),
    );
    await expect(destination()).toHaveAttribute("data-value", "twitch");
    await select("Kick");
    await page.evaluate(() => {
      window.fixtureAppend();
      window.fixturePatch({ videoPlatform: "twitch" });
    });
    await expect(destination()).toHaveAttribute("data-value", "kick");
    await page.evaluate(() =>
      window.fixturePatch({
        channels: [
          { platform: "twitch", login: "nextalt", id: "4" },
          { platform: "kick", login: "next", id: "3" },
        ],
      }),
    );
    await expect(destination()).toHaveAttribute("data-value", "twitch");
    await select("YouTube");
    assert.deepEqual(await page.evaluate(() => window.fixtureAdded), ["youtube"]);
    await expect(destination()).toHaveAttribute("data-value", "twitch");
    assert.equal(await page.evaluate(() => window.fixtureSends), 0);
    assert.deepEqual(errors, []);
    console.log("Chat destination priority, settings reorder, fallbacks, and manual selection stability passed.");
  } finally {
    await browser.close();
  }
};

if (require.main === module)
  module.exports().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
