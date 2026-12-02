// Actual mini-player component with named native snapshots, in headless Chrome.
// This never opens Electron, a stream, an account profile or a real chat.
const { chromium, expect } = require("@playwright/test");
const esbuild = require("esbuild");
const sass = require("sass-embedded");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const entry = `
import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import PlayerView from "../standalone/renderer/src/components/PlayerView.jsx";
import {APP_THEME} from "../standalone/shared/theme.mjs";
Object.entries(APP_THEME).forEach(([key,value])=>document.documentElement.style.setProperty(key,value));
window.fixtureResumes=0;window.fixtureBounds=[];window.fixtureControls=[];
window.roundhouse={bounds:async bounds=>window.fixtureBounds.push(bounds),
sessionBounds:async(id,bounds)=>window.fixtureBounds.push({...bounds,id})};
function Fixture(){
const [player,setPlayer]=useState({status:"playing",videoClick:37,ambientGlow:true,
ambientColors:["#ff0000","#00ff00","#0000ff"],qualities:[]});
const [obscured,setObscured]=useState(false),[sessionId,setSessionId]=useState("mini-fixture");
window.fixturePatch=patch=>setPlayer(prior=>({...prior,...patch}));
window.fixtureObscure=setObscured;window.fixtureSession=setSessionId;
return <div className="rh-mini-player"><button className="rh-mini-label">Fixture stream</button>
<PlayerView api={window.roundhouse} player={player} sessionId={sessionId} mini obscured={obscured}
onResume={()=>window.fixtureResumes++} onControl={action=>window.fixtureControls.push(action)}/></div>;
}
createRoot(document.getElementById("root")).render(<Fixture/>);
`;

module.exports = async () => {
  const folder = path.resolve(".cache", `miniplayer-${Date.now()}`);
  fs.mkdirSync(folder, { recursive: true });
  const bundle = path.join(folder, "fixture.js");
  await esbuild.build({
    stdin: { contents: entry, resolveDir: path.resolve("tests"), loader: "jsx" },
    outfile: bundle,
    bundle: true,
    jsx: "automatic",
    loader: { ".png": "dataurl" },
  });
  const css = sass.compile(path.resolve("standalone/renderer/src/styles/main.scss")).css;
  const browser = await chromium.launch({
    headless: true,
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await context.route(/^https?:/, (route) => route.abort());
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(`<style>${css}</style><div id="root"></div>`);
    await page.addScriptTag({ path: bundle });
    const content = page.getByRole("button", { name: "Return to stream", exact: true });
    await expect(content).toBeVisible();
    await expect(page.locator(".rh-mini-player")).toHaveCSS("border-radius", "0px");
    await expect(content).toHaveCSS("border-radius", "0px");
    await expect(page.locator(".rh-ambient")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.fixtureBounds.length)).toBeGreaterThan(0);
    const fit = await page.evaluate(() => {
      const wrapper = document.querySelector(".rh-mini-player").getBoundingClientRect();
      const label = document.querySelector(".rh-mini-label").getBoundingClientRect();
      const video = document.querySelector(".rh-video").getBoundingClientRect();
      return {
        left: video.left - wrapper.left,
        right: wrapper.right - video.right,
        top: video.top - label.bottom,
        bottom: wrapper.bottom - video.bottom,
        ratio: video.width / video.height,
      };
    });
    assert.deepEqual(
      { left: fit.left, right: fit.right, top: fit.top, bottom: fit.bottom },
      { left: 1, right: 1, top: 0, bottom: 1 },
      "Video fills the square-edged container up to its border",
    );
    assert.ok(Math.abs(fit.ratio - 16 / 9) < 0.001, "The mini content keeps the stream aspect ratio");
    const bounds = await page.evaluate(() => window.fixtureBounds.at(-1));
    assert.equal(bounds.miniPlayer, true);
    assert.equal(bounds.borderRadius, 0, "Native video has the same square corners as its container");
    assert.equal(await page.evaluate(() => window.fixtureResumes), 0, "Mount never replays old video clicks");
    await content.click();
    await expect.poll(() => page.evaluate(() => window.fixtureResumes)).toBe(1);
    await content.press("Enter");
    await expect.poll(() => page.evaluate(() => window.fixtureResumes)).toBe(2);
    await page.evaluate(() => window.fixturePatch({ videoClick: 38 }));
    await expect.poll(() => page.evaluate(() => window.fixtureResumes)).toBe(3);
    await page.evaluate(() => window.fixturePatch({ videoClick: 38 }));
    await page.evaluate(() => window.fixtureObscure(true));
    await page.evaluate(() => window.fixturePatch({ videoClick: 39 }));
    await page.evaluate(() => window.fixtureObscure(false));
    assert.equal(await page.evaluate(() => window.fixtureResumes), 3, "Duplicate/obscured snapshots never resume");
    await page.evaluate(() => window.fixturePatch({ videoClick: 40 }));
    await expect.poll(() => page.evaluate(() => window.fixtureResumes)).toBe(4);
    await page.evaluate(() => window.fixtureSession("different-session"));
    assert.equal(await page.evaluate(() => window.fixtureResumes), 4, "Changing native sessions resets the baseline");
    await page.evaluate(() => window.fixturePatch({ videoClick: 41, status: "error" }));
    await expect.poll(() => page.evaluate(() => window.fixtureResumes)).toBe(5);
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.fixtureControls), ["retry"]);
    assert.equal(await page.evaluate(() => window.fixtureResumes), 5, "Retry controls do not resume accidentally");
    assert.deepEqual(errors, []);
    console.log("Mini player: square flush fit, no glow, single native/DOM click and keyboard resume checks passed");
  } finally {
    await browser.close();
  }
};

if (require.main === module)
  module.exports().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
