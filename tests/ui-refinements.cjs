// Real built CSS preserves the renderer's component-before-main.scss ordering.
// This is a headless source-component fixture, not a native playback capture.
const { chromium, expect } = require("@playwright/test");
const esbuild = require("esbuild");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const entry = `
import React,{useRef,useState} from "react";
import {createRoot} from "react-dom/client";
import WatchLayout from "../standalone/renderer/src/components/WatchLayout.jsx";
import PlatformSelector from "../standalone/renderer/src/components/PlatformSelector.jsx";
import {Composer} from "../standalone/renderer/src/components/StreamChat.jsx";
import useViewerActivity from "../standalone/renderer/src/useViewerActivity.js";
import {APP_THEME} from "../standalone/shared/theme.mjs";
Object.entries(APP_THEME).forEach(([key,value])=>document.documentElement.style.setProperty(key,value));
window.fixtureRegions=[];window.fixtureControls=[];
window.roundhouse={bounds:async()=>{},sessionBounds:async()=>{},
videoOverlayRegions:async(regions)=>{window.fixtureRegions=regions;},
videoPointer:async()=>({clientX:400,clientY:350,appFocused:true}),
sendChat:async()=>{throw new Error("This fixture never sends chat");}};
const main={id:"primary",name:"Main",platform:"kick"},other={id:"secondary",name:"Companion",platform:"twitch"};
const qualities=[{id:"0",label:"1080p60"},{id:"1",label:"720p60"}];
function Fixture(){
const stage=useRef(null),heading=useRef(null);
const [quality,setQuality]=useState("auto");
const primary={id:"primary",status:"playing",volume:80,mute:false,quality,qualities};
const secondary={id:"secondary",status:"playing",volume:80,mute:true};
const activity=useViewerActivity(stage,[primary,secondary],true);
const control=(action,value)=>{window.fixtureControls.push({action,value});if(action==="quality")setQuality(value);};
return <div className="rh-app"><div className="rh-watch">
<div className="rh-stage" ref={stage} data-controls-visible={activity.visible}>
<WatchLayout main={main} companions={[other]} player={primary} state={()=>secondary} api={window.roundhouse}
alignment="left" ratio={0.74} onRatio={()=>{}} obscured={false} onControl={control}
onPromote={()=>{}} controlsVisible={activity.visible} headingRef={heading}
heading={<div ref={heading} className={"rh-watch-heading "+(activity.visible?"is-visible":"")}>
<div className="rh-stream-heading"><strong>Main</strong><small>Fixture stream title</small></div>
<PlatformSelector value="kick" ariaLabel="Watch platform" options={[{value:"kick",label:"Kick"}]}/></div>}/>
</div>
<aside className="stream-chat fixture-chat">
<div className="stream-chat-toolbar"><strong>Chat</strong></div><div className="fixture-messages"/>
<div className="stream-chat-sendbar"><div className="stream-chat-composers">
<Composer channel={{platform:"kick",login:"fixture"}} connected active catalog={[]} reply={null}
onReplyClear={()=>{}} api={window.roundhouse} options={[{value:"kick",label:"Kick"}]}
onTargetChange={()=>{}} onCycle={()=>{}}/>
</div></div></aside>
</div></div>;
}
createRoot(document.getElementById("root")).render(<Fixture/>);
`;

module.exports = async () => {
  const folder = path.resolve(".cache", `ui-refinements-${Date.now()}`);
  fs.mkdirSync(folder, { recursive: true });
  const renderer = path.resolve("standalone/out/renderer");
  const html = fs.readFileSync(path.join(renderer, "index.html"), "utf8");
  const cssReference = html.match(/href="([^"]+\.css)"/)[1];
  const cssPath = path.resolve(renderer, cssReference);
  assert.ok(cssPath.startsWith(`${renderer}${path.sep}`));
  const css = fs.readFileSync(cssPath, "utf8");
  assert.ok(
    css.includes("--rail-background") && css.includes("96%"),
    "Build current styles before UI refinement checks",
  );
  const bundle = path.join(folder, "fixture.js");
  await esbuild.build({
    stdin: { contents: entry, resolveDir: path.resolve("tests"), loader: "jsx" },
    outfile: bundle,
    bundle: true,
    jsx: "automatic",
    loader: { ".png": "dataurl" },
    plugins: [
      {
        name: "expose-actual-composer",
        setup(build) {
          build.onLoad({ filter: /[\\/]StreamChat\.jsx$/ }, (args) => ({
            contents: `${fs.readFileSync(args.path, "utf8")}\nexport {Composer};`,
            loader: "jsx",
            resolveDir: path.dirname(args.path),
          }));
        },
      },
    ],
  });
  const browser = await chromium.launch({
    headless: true,
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  let phase = "opening fixture page";
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    context.setDefaultTimeout(10000);
    context.setDefaultNavigationTimeout(10000);
    await context.route(/^https?:/, (route) => route.abort());
    context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
    const page = await context.newPage();
    await page.setContent(
      `<style>${css}</style><style>.fixture-chat{width:344px;flex:none}.fixture-messages{flex:1;min-height:0}</style><div id="root"></div>`,
    );
    phase = "mounting source components and owned overlay";
    const popup = page.waitForEvent("popup", { timeout: 10000 });
    // Observe failures immediately: a renderer exception before window.open
    // otherwise leaves popup acquisition waiting without useful diagnostics.
    const popupResult = popup.catch((error) => ({ error }));
    await page.addScriptTag({ path: bundle });
    const overlay = await popupResult;
    if (overlay.error) throw overlay.error;
    phase = "sampling fixed rail geometry";
    // Production resizes the owned window to its parent client rectangle.
    await overlay.setViewportSize({ width: 1280, height: 720 });
    await expect(overlay.locator(".rh-other-heading")).toBeVisible();
    await require("./overlay-rail-snap.cjs")({ page, overlay });
    phase = "checking composer focus";
    const editor = page.getByRole("textbox", { name: "Kick chat message", exact: true });
    await editor.click();
    await expect(editor).toHaveCSS("outline-style", "none");
    await expect(editor).toHaveCSS("box-shadow", "none");
    const outer = page.locator(".stream-chat-editor");
    const focusBorder = await outer.evaluate((node) => getComputedStyle(node).borderColor);
    assert.notEqual(focusBorder, "rgba(0, 0, 0, 0)", "Outer composer identifies focus");
    await editor.fill("Fixture draft");
    const destination = page.getByRole("combobox", { name: "Send chat to", exact: true });
    await destination.focus();
    await page.keyboard.press("Tab");
    await expect(editor).toBeFocused();
    assert.equal(await editor.evaluate((node) => node.matches(":focus-visible")), true);
    await expect(editor).toHaveCSS("outline-style", "none");
    assert.equal(await outer.evaluate((node) => getComputedStyle(node).borderColor), focusBorder);
    fs.mkdirSync(path.resolve("artifacts"), { recursive: true });
    await outer.screenshot({ path: path.resolve("artifacts/standalone-composer-focus.png") });
    await editor.blur();
    await expect(outer).toHaveCSS("border-color", "rgba(0, 0, 0, 0)");
    phase = "checking quality mouse and keyboard controls";

    const wake = async () => {
      await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointermove", { clientX: 400, clientY: 350 })));
      await expect(page.locator(".rh-stage")).toHaveAttribute("data-controls-visible", "true");
    };
    await wake();
    const rail = overlay.getByRole("toolbar", { name: "Playback controls" });
    const colors = await overlay.evaluate(() =>
      [".rh-watch-heading", ".rh-other-heading", ".rh-video-controls"].map(
        (selector) => getComputedStyle(document.querySelector(selector)).backgroundColor,
      ),
    );
    assert.equal(new Set(colors).size, 1, "Every rail uses the same theme background");
    assert.ok(colors[0].includes("0.96"), `Rails retain 96% alpha: ${colors[0]}`);
    const quality = rail.getByRole("combobox", { name: "Video quality", exact: true });
    await quality.click();
    await expect(quality).toHaveCSS("outline-style", "none");
    const menu = overlay.getByRole("listbox", { name: "Video quality", exact: true });
    await expect(menu).toBeVisible();
    await menu.getByRole("option", { name: "720p60", exact: true }).click();
    await expect(quality).toHaveAttribute("data-value", "1");
    await expect(quality).toHaveText("720p60");
    await quality.press("ArrowUp");
    await expect(menu).toBeVisible();
    await quality.press("ArrowUp");
    await expect(menu.getByRole("option", { name: "1080p60", exact: true })).toHaveClass(/is-active/);
    await quality.press("Enter");
    await expect(quality).toHaveAttribute("data-value", "0");
    await quality.press("ArrowUp");
    await expect(menu).toBeVisible();
    await quality.press("ArrowUp");
    await expect(menu.getByRole("option", { name: "Auto", exact: true })).toHaveClass(/is-active/);
    await quality.press("Escape");
    await expect(menu).not.toBeVisible();
    await expect(quality).toHaveAttribute("data-value", "0");
    assert.equal(await quality.evaluate((node) => node.matches(":focus-visible")), true);
    await expect(quality).toHaveCSS("outline-width", "2px");
    phase = "checking retained quality menu and input regions";
    await quality.press("Enter");
    await page.waitForTimeout(2150);
    await expect(menu).toBeVisible();
    await expect(page.locator(".rh-stage")).toHaveAttribute("data-controls-visible", "true");
    const menuBox = await menu.boundingBox();
    assert.ok(
      menuBox.x >= 0 && menuBox.y >= 0 && menuBox.x + menuBox.width <= 1280 && menuBox.y + menuBox.height <= 720,
      "The quality menu remains entirely inside the owning app client area",
    );
    const regions = await page.evaluate(() => window.fixtureRegions);
    assert.ok(
      regions.some(
        (rect) =>
          rect.x <= menuBox.x &&
          rect.y <= menuBox.y &&
          rect.x + rect.width >= menuBox.x + menuBox.width &&
          rect.y + rect.height >= menuBox.y + menuBox.height,
      ),
      "Native overlay input regions cover the complete custom quality menu",
    );
    await overlay.screenshot({
      path: path.resolve("artifacts/standalone-quality-menu.png"),
      clip: {
        x: 0,
        y: Math.max(0, menuBox.y - 16),
        width: Math.min(1280, menuBox.x + menuBox.width + 16),
        height: 720 - Math.max(0, menuBox.y - 16),
      },
    });
    await quality.press("Escape");
    assert.deepEqual(await page.evaluate(() => window.fixtureControls), [
      { action: "quality", value: "1" },
      { action: "quality", value: "0" },
    ]);
    assert.deepEqual(errors, []);
    console.log(
      "Production styles: composer focus, unified 96% rails and custom quality mouse/keyboard/idle/input-region checks passed",
    );
  } catch (error) {
    console.error(`UI refinement fixture failed while ${phase}. Renderer errors: ${JSON.stringify(errors)}`);
    throw error;
  } finally {
    await browser.close();
  }
};

if (require.main === module)
  module.exports().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
