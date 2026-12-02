// Headless regression for the actual owned-document portal and viewer activity
// hook. Only named native APIs are fixture data; no Electron window, network,
// account profile or operating-system pointer is used.
const { chromium, expect } = require("@playwright/test");
const esbuild = require("esbuild");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const pressControl = require("./overlay-control-press.cjs");

const entry = `
import React, {useRef, useState} from "react";
import {createRoot} from "react-dom/client";
import WatchLayout from "../standalone/renderer/src/components/WatchLayout.jsx";
import PlatformSelector from "../standalone/renderer/src/components/PlatformSelector.jsx";
import useViewerActivity from "../standalone/renderer/src/useViewerActivity.js";
import {getVideoOverlayWindow} from "../standalone/renderer/src/components/VideoOverlay.jsx";
window.fixtureOverlayState=()=>({present:!!getVideoOverlayWindow(),closed:getVideoOverlayWindow()?.closed,title:getVideoOverlayWindow()?.document.title});
window.fixtureCalls=[];
window.fixtureRegions=[];
window.fixtureRegionHistory=[];
window.fixtureNativePoint={clientX:40,clientY:40,appFocused:true};
window.fixturePointerMode="immediate";
window.fixturePointerCalls=0;
window.roundhouse={
  bounds: async()=>{}, sessionBounds:async()=>{},
  videoOverlayRegions:async(regions)=>{
    window.fixtureRegions=regions;
    window.fixtureRegionHistory.push({regions,at:performance.now()});
  },
  videoPointer:()=>{
    window.fixturePointerCalls++;
    return window.fixturePointerMode==="delayed"
      ?new Promise(resolve=>{window.fixtureResolvePointer=resolve;})
      :Promise.resolve({...window.fixtureNativePoint});
  }
};
const streams=[{id:"primary",name:"Main",platform:"kick"},{id:"secondary",name:"Companion",platform:"twitch"}];
const initial={primary:{status:"playing",volume:80,mute:false},secondary:{status:"playing",volume:80,mute:true}};
function Fixture(){
  const stage=useRef(null),heading=useRef(null);
  const [mainId,setMain]=useState("primary"),[statuses,setStatuses]=useState(initial);
  const [platform,setPlatform]=useState("kick"),[cinema,setCinema]=useState(false);
  window.fixtureSetPlayerSnapshot=(id,patch)=>setStatuses(prior=>({...prior,[id]:{...prior[id],...patch}}));
  const main=streams.find(stream=>stream.id===mainId);
  const activity=useViewerActivity(stage,streams.map(stream=>({...statuses[stream.id],id:stream.id})),true);
  const control=(action,value,id=mainId)=>{
    window.fixtureCalls.push({type:"control",action,id});
    if(action==="mute")setStatuses(prior=>({...prior,[id]:{...prior[id],mute:!prior[id].mute}}));
  };
  const promote=id=>{window.fixtureCalls.push({type:"promote",id});setMain(id);};
  const title=<div className={"rh-watch-heading "+(activity.visible?"is-visible":"")}
    ref={heading} aria-hidden={!activity.visible} inert={!activity.visible?"":undefined}>
    <strong>{main.name}</strong>
    <PlatformSelector value={platform} onChange={setPlatform} ariaLabel="Watch platform"
      options={[{value:"kick",label:"Kick"},{value:"twitch",label:"Twitch"}]}/>
  </div>;
  return <div ref={stage} className={"rh-stage "+(cinema?"is-cinema":"")} data-controls-visible={activity.visible}>
    <WatchLayout main={main} companions={streams.filter(stream=>stream.id!==mainId)}
      player={statuses[mainId]} state={id=>statuses[id]} api={window.roundhouse}
      alignment="right" ratio={0.7} onRatio={()=>{}} obscured={false}
      onControl={control} onPromote={promote} controlsVisible={activity.visible}
      heading={title} headingRef={heading} onCinema={()=>setCinema(!cinema)}
      cinema={cinema} fullscreen={cinema}/>
  </div>;
}
createRoot(document.getElementById("root")).render(<Fixture/>);
`;

const geometryStyles = `
:root{--bg-primary:#141414;--bg-secondary:#202020;--bg-tertiary:#282828;--bg-active:#303030;
--text-primary:#eee;--text-secondary:#ddd;--text-accent:#fa9;--border-primary:#444;--border-secondary:#555}
*{box-sizing:border-box}body{margin:0;background:#111;color:#eee;font:14px sans-serif}
.rh-stage{display:flex;position:relative;margin:20px;width:1100px;height:620px}
.rh-stage.is-cinema{margin:0;width:1280px;height:720px}
.rh-video{position:relative;min-width:0;min-height:0;background:#121212}
.rh-watch-heading{position:absolute;inset:0 0 auto;height:40px;display:flex;align-items:center;gap:16px;
padding:0 10px;opacity:0;pointer-events:none;background:#222b}
.rh-watch-heading.is-visible{opacity:1;pointer-events:auto}
.rh-watch-heading strong{flex:1}
.rh-video-controls{position:absolute;inset:auto 0 0;height:48px;display:flex;align-items:center;gap:8px;
padding:8px;opacity:0;pointer-events:none;background:#222b}
.rh-video-controls.is-visible{opacity:1;pointer-events:auto}
.rh-video-spacer{flex:1}.rh-video-controls input{width:80px}.rh-video-quality{display:flex}
button,select{color:#eee;background:#333;border:1px solid #555;border-radius:3px;min-height:28px}
button{cursor:pointer}svg{flex:none}
`;

module.exports = async ({ hookOverride } = {}) => {
  const folder = path.resolve(".cache", `overlay-pointer-${Date.now()}`);
  fs.mkdirSync(folder, { recursive: true });
  const bundle = path.join(folder, "fixture.js");
  await esbuild.build({
    stdin: { contents: entry, resolveDir: path.resolve("tests"), loader: "jsx" },
    outfile: bundle,
    bundle: true,
    jsx: "automatic",
    loader: { ".png": "dataurl" },
    plugins: hookOverride
      ? [
          {
            name: "negative-control",
            setup(build) {
              build.onLoad({ filter: /[\\/]useViewerActivity\.js$/ }, () => ({
                contents: fs.readFileSync(hookOverride, "utf8"),
                loader: "jsx",
                resolveDir: path.resolve("standalone/renderer/src"),
              }));
            },
          },
        ]
      : [],
  });
  const browser = await chromium.launch({
    headless: true,
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  const errors = [];
  let debugPage, debugOverlay;
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await context.route(/^https?:/, (route) => route.abort());
    context.on("page", (child) => child.on("pageerror", (error) => errors.push(error.message)));
    const page = await context.newPage();
    debugPage = page;
    await page.setContent(
      `<style>${geometryStyles}\n${fs.readFileSync(bundle.replace(/\.js$/, ".css"), "utf8")}</style><div id="root"></div>`,
    );
    const popup = page.waitForEvent("popup");
    await page.addScriptTag({ path: bundle });
    const overlayPage = await popup;
    await overlayPage.setViewportSize({ width: 1280, height: 720 });
    debugOverlay = overlayPage;
    await expect(overlayPage).toHaveTitle("Roundhouse video controls");
    const stage = page.locator(".rh-stage");
    const count = (type) =>
      page.evaluate((type) => window.fixtureCalls.filter((call) => call.type === type).length, type);
    const regions = () => page.evaluate(() => window.fixtureRegions);
    const button = (name) => overlayPage.getByRole("button", { name, exact: true });
    const show = async () => {
      await page.evaluate(() => {
        window.fixturePointerMode = "immediate";
        window.fixtureNativePoint = { clientX: 40, clientY: 80, appFocused: true };
        window.dispatchEvent(new Event("focus"));
        window.dispatchEvent(new PointerEvent("pointermove", { clientX: 40, clientY: 80 }));
      });
      await expect(stage).toHaveAttribute("data-controls-visible", "true");
    };
    const press = async (name, type = "control") => {
      await show();
      await expect(button(name)).toBeVisible();
      const historyStart = await page.evaluate(() => window.fixtureRegionHistory.length);
      await pressControl({ page, overlayPage, button: button(name), regions, actionCount: () => count(type) });
      assert.equal(
        await page.evaluate(
          (start) => window.fixtureRegionHistory.slice(start).some((item) => !item.regions.length),
          historyStart,
        ),
        false,
        "Input regions never disappear during a held overlay press",
      );
    };
    await press("Unmute Companion");
    await expect(button("Mute Companion")).toBeVisible();
    // A descendant stopping propagation cannot run before portal press capture.
    await button("Mute Companion").evaluate((node) =>
      node.addEventListener("pointerdown", (event) => event.stopPropagation(), { once: true }),
    );
    await press("Mute Companion");
    await press("Make Companion main", "promote");
    await expect(overlayPage.locator(".rh-watch-heading strong")).toHaveText("Companion");
    await press("Make Main main", "promote");
    await expect(overlayPage.locator(".rh-watch-heading strong")).toHaveText("Main");
    await expect(overlayPage.locator(".rh-other-heading")).toHaveCSS("transition-duration", "0s");
    await expect(overlayPage.locator(".rh-other-heading")).toHaveCSS("transform", "none");
    console.log("Overlay mute/promote holds and capture-phase forwarding passed");

    await show();
    await button("Cinema").click();
    await expect(stage).toHaveClass(/is-cinema/);
    await expect(stage).toHaveCSS("width", "1280px");
    await press("Unmute Companion");
    // Inactive child hover is sufficient to keep the bottom rail present.
    const rail = overlayPage.getByRole("toolbar", { name: "Playback controls" });
    const railBox = await rail.boundingBox();
    await overlayPage.evaluate(() =>
      Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false }),
    );
    await page.evaluate(
      (point) => {
        window.fixtureNativePoint = { ...point, appFocused: true };
      },
      { clientX: railBox.x + railBox.width / 2, clientY: railBox.y + railBox.height / 2 },
    );
    await overlayPage.mouse.move(railBox.x + railBox.width / 2, railBox.y + railBox.height / 2);
    await page.evaluate(() => {
      document.dispatchEvent(new MouseEvent("mouseleave"));
      window.dispatchEvent(new Event("blur"));
    });
    const pointerChecks = await page.evaluate(() => window.fixturePointerCalls);
    await page.evaluate(() =>
      window.fixtureSetPlayerSnapshot("primary", {
        pointerX: -500,
        pointerY: -500,
        pointerActivity: 1,
        hoverInside: false,
      }),
    );
    await expect.poll(() => page.evaluate(() => window.fixturePointerCalls)).toBeGreaterThan(pointerChecks);
    await page.evaluate(() =>
      window.fixtureSetPlayerSnapshot("primary", {
        pointerX: 40,
        pointerY: 80,
        pointerActivity: 2,
        hoverInside: true,
      }),
    );
    await page.waitForTimeout(2150);
    await expect(stage).toHaveAttribute("data-controls-visible", "true");
    await expect(rail).toBeVisible();
    await button("Mute").click();
    console.log("Cinematic inactive-child rail hover and real mute click passed");

    // A fresh native pointer in video legitimately leaves rails and idles away.
    await overlayPage.evaluate(() => document.activeElement?.blur());
    await page.evaluate(() => {
      window.fixtureNativePoint = { clientX: 500, clientY: 350, appFocused: true };
      window.fixtureSetPlayerSnapshot("primary", {
        pointerX: 500,
        pointerY: 350,
        pointerActivity: 3,
        hoverInside: true,
      });
    });
    await expect(stage).toHaveAttribute("data-controls-visible", "false", { timeout: 3500 });
    await expect.poll(regions).toEqual([]);
    // Leaving the application bounds hides immediately without waiting idle.
    await show();
    await page.evaluate(() => {
      window.fixtureNativePoint = { clientX: -1000, clientY: -1000, appFocused: true };
      document.dispatchEvent(new MouseEvent("mouseleave"));
    });
    await expect(stage).toHaveAttribute("data-controls-visible", "false");
    await expect.poll(regions).toEqual([]);

    // Actual keyboard-opened selector protects rails despite focus handoff.
    await show();
    const selector = overlayPage.getByRole("combobox", { name: "Watch platform" });
    await selector.focus();
    await selector.press("Enter");
    await expect(selector).toHaveAttribute("aria-expanded", "true");
    await page.evaluate(() => {
      window.fixtureNativePoint = { clientX: 1279, clientY: 719, appFocused: true };
      document.dispatchEvent(new MouseEvent("mouseleave"));
      window.dispatchEvent(new Event("blur"));
    });
    await page.waitForTimeout(2150);
    await expect(stage).toHaveAttribute("data-controls-visible", "true");
    await expect(selector).toHaveAttribute("aria-expanded", "true");
    await selector.press("Escape");
    await expect(selector).toHaveAttribute("aria-expanded", "false");
    await overlayPage.evaluate(() => document.activeElement?.blur());

    // A fresh pointer event invalidates an older unresolved boundary response.
    await page.evaluate(() => {
      window.fixturePointerMode = "delayed";
      window.dispatchEvent(new Event("blur"));
    });
    await expect.poll(() => page.evaluate(() => typeof window.fixtureResolvePointer)).toBe("function");
    const unmute = button("Mute Companion");
    const unmuteBox = await unmute.boundingBox();
    await overlayPage.mouse.move(unmuteBox.x + unmuteBox.width / 2, unmuteBox.y + unmuteBox.height / 2);
    await overlayPage.mouse.down();
    await page.evaluate(() => {
      const resolve = window.fixtureResolvePointer;
      delete window.fixtureResolvePointer;
      window.fixturePointerMode = "immediate";
      window.fixtureNativePoint = { clientX: 40, clientY: 80, appFocused: true };
      resolve({ clientX: -1000, clientY: -1000, appFocused: false });
    });
    await page.waitForTimeout(100);
    await expect(stage).toHaveAttribute("data-controls-visible", "true");
    await overlayPage.mouse.up();
    await expect(button("Unmute Companion")).toBeVisible();

    // Confirmed external app blur releases a swallowed press and hides rails.
    await show();
    const mute = button("Unmute Companion"),
      muteBox = await mute.boundingBox();
    const beforeCancel = await count("control");
    await overlayPage.mouse.move(muteBox.x + muteBox.width / 2, muteBox.y + muteBox.height / 2);
    await overlayPage.mouse.down();
    await page.evaluate(() => {
      window.fixtureNativePoint = { clientX: -1000, clientY: -1000, appFocused: false };
      window.dispatchEvent(new Event("blur"));
    });
    await expect(stage).toHaveAttribute("data-controls-visible", "false");
    await expect.poll(regions).toEqual([]);
    await overlayPage.mouse.up();
    assert.equal(await count("control"), beforeCancel, "App switch cancels the held action");
    await show();
    await overlayPage.mouse.move(muteBox.x + muteBox.width / 2, muteBox.y + muteBox.height / 2);
    await overlayPage.mouse.down();
    await overlayPage.evaluate(() => {
      document.activeElement?.blur();
      window.dispatchEvent(new PointerEvent("pointercancel", { clientX: -1000, clientY: -1000 }));
    });
    await expect(stage).toHaveAttribute("data-controls-visible", "false");
    await expect.poll(regions).toEqual([]);
    await overlayPage.mouse.up();
    assert.equal(await count("control"), beforeCancel, "Pointer cancellation does not invoke its click action");
    assert.deepEqual(errors, []);
    console.log("Overlay menu, stale-boundary response, external blur and pointer cancellation passed");
  } catch (error) {
    console.error(
      "Headless fixture diagnostics",
      JSON.stringify({
        errors,
        main: await debugPage?.evaluate(() => ({
          calls: window.fixtureCalls,
          regions: window.fixtureRegions,
          visible: document.querySelector(".rh-stage")?.dataset.controlsVisible,
        })),
        child: await debugOverlay?.evaluate(() =>
          [...document.querySelectorAll("button")].map((node) => ({
            label: node.getAttribute("aria-label"),
            inert: !!node.closest("[inert]"),
            visible: getComputedStyle(node).visibility,
          })),
        ),
      }),
    );
    throw error;
  } finally {
    await browser.close();
  }
};
