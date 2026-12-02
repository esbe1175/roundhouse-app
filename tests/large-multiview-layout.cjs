// Actual renderer layout and overlay portals, with synthetic frames and a
// recording native-bounds API. No Electron, MPV, account requests or chat sends.
const { chromium, expect } = require("@playwright/test");
const esbuild = require("esbuild");
const sass = require("sass-embedded");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const entry = `
import React,{useRef,useState} from "react";
import {createRoot} from "react-dom/client";
import WatchLayout from "../standalone/renderer/src/components/WatchLayout.jsx";
import PlatformSelector from "../standalone/renderer/src/components/PlatformSelector.jsx";
import {APP_THEME} from "../standalone/shared/theme.mjs";
Object.entries(APP_THEME).forEach(([key,value])=>document.documentElement.style.setProperty(key,value));
const names=["Buddha","xQc","AnthonyZ","Ludwig","Sodapoppin","MoonMoon","Poke"];
const streams=names.map((name,index)=>({id:index?"stream-"+index:"primary",name,platform:index%2?"twitch":"kick"}));
window.fixtureBounds={};window.fixtureBoundsHistory=[];window.fixtureCalls=[];window.fixtureRatios=[];
const record=(id,payload)=>{window.fixtureBounds[id]=payload;window.fixtureBoundsHistory.push({id,...payload});};
window.roundhouse={bounds:async payload=>record("primary",payload),sessionBounds:async(id,payload)=>record(id,payload),
videoOverlayRegions:async()=>{},videoPointer:async()=>({clientX:-1000,clientY:-1000,appFocused:true}),
sessionOpen:async()=>{throw new Error("Layout must never restart playback");}};
const initial={count:7,alignment:"left",ratio:.65,mainId:"primary",order:streams.map(stream=>stream.id),suspended:false,obscured:false,cinema:false};
function Fixture(){
const heading=useRef(null);
const [config,setConfig]=useState(initial),[muted,setMuted]=useState({});
window.fixtureConfigure=patch=>setConfig(prior=>({...prior,...patch}));
window.fixtureConfig=config;
const present=config.order.slice(0,config.count).map(id=>streams.find(stream=>stream.id===id));
const main=present.find(stream=>stream.id===config.mainId)||present[0];
const status=id=>({status:"playing",mute:muted[id]??id!==main.id,volume:80,quality:"auto",lowLatency:true,
qualities:[{id:"0",label:"1080p60"},{id:"1",label:"720p60"}]});
const control=(action,value,id=main.id)=>{window.fixtureCalls.push({action,value,id});if(action==="mute")setMuted(prior=>({...prior,[id]:!(prior[id]??id!==main.id)}));};
return <div className={"rh-app fixture-app "+(config.cinema?"is-cinema":"")}>
<header className="fixture-title">Roundhouse</header><div className="rh-watch">
<div className="rh-stage">
<WatchLayout main={main} companions={present.filter(stream=>stream.id!==main.id)} player={status(main.id)}
state={status} api={window.roundhouse} alignment={config.alignment} ratio={config.ratio}
onRatio={(ratio,commit)=>{window.fixtureRatios.push({ratio,commit:!!commit});setConfig(prior=>({...prior,ratio}));}}
onControl={control} onPromote={id=>{window.fixtureCalls.push({action:"promote",id});setConfig(prior=>({...prior,mainId:id}));}}
obscured={config.obscured} controlsVisible headingRef={heading} suspended={config.suspended}
onCinema={()=>setConfig(prior=>({...prior,cinema:!prior.cinema}))} cinema={config.cinema}
onFullscreen={()=>{}} heading={<div ref={heading} className="rh-watch-heading is-visible">
<button className="rhui-btn rhui-btn-sm">Following</button>
<div className="rh-stream-heading"><strong>{main.name}</strong><small>Live stream — main channel</small></div>
<PlatformSelector value={main.platform} ariaLabel="Watch platform" options={[{value:main.platform,label:main.platform==="kick"?"Kick":"Twitch"}]}/>
</div>}/></div>
<aside className="fixture-chat"><strong>Chat</strong><p>Fixture messages</p></aside>
</div></div>;
}
createRoot(document.getElementById("root")).render(<Fixture/>);
`;

const fixtureCSS = `
.fixture-app{display:flex;flex-direction:column;width:100vw;height:100vh;background:var(--bg-primary)}
.fixture-title{height:36px;flex:none;border-bottom:1px solid var(--border-primary);padding:8px 12px;font-weight:700}
.fixture-chat{width:344px;flex:none;padding:16px;background:var(--bg-primary);border-left:1px solid var(--border-primary)}
.fixture-chat p{color:var(--text-tertiary);font-size:12px}
.fixture-app.is-cinema .fixture-title{display:none}
.rh-video{background:linear-gradient(145deg,#244057,#101a28 45%,#285546 90%)}
.rh-other-tile[data-stream-id="stream-1"] .rh-video{background:linear-gradient(135deg,#28504f,#182128 50%,#768176)}
.rh-other-tile[data-stream-id="stream-2"] .rh-video{background:linear-gradient(150deg,#765e47,#232d38 55%,#304d5b)}
.rh-other-tile[data-stream-id="stream-3"] .rh-video{background:linear-gradient(145deg,#624768,#172730 60%,#34445c)}
.rh-other-tile[data-stream-id="stream-4"] .rh-video{background:linear-gradient(160deg,#60533e,#111e2c 50%,#345456)}
.rh-other-tile[data-stream-id="stream-5"] .rh-video{background:linear-gradient(145deg,#385774,#272232 55%,#376759)}
.rh-other-tile[data-stream-id="stream-6"] .rh-video{background:linear-gradient(165deg,#446651,#18232f 50%,#675643)}
`;

const close = (actual, expected, label, tolerance = 1.1) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} versus ${expected}`);
const inside = (inner, outer, label) => {
  assert.ok(inner.width > 0 && inner.height > 0, `${label} has nonzero size`);
  assert.ok(
    inner.x >= outer.x - 1 &&
      inner.y >= outer.y - 1 &&
      inner.x + inner.width <= outer.x + outer.width + 1 &&
      inner.y + inner.height <= outer.y + outer.height + 1,
    `${label} fits inside its owner: ${JSON.stringify({ inner, outer })}`,
  );
};

module.exports = async () => {
  const folder = path.resolve(".cache", `large-multiview-${Date.now()}`);
  fs.mkdirSync(folder, { recursive: true });
  const bundle = path.join(folder, "fixture.js");
  await esbuild.build({
    stdin: { contents: entry, resolveDir: path.resolve("tests"), loader: "jsx" },
    outfile: bundle,
    bundle: true,
    jsx: "automatic",
    loader: { ".png": "dataurl" },
  });
  // Retain production component-before-main.scss cascade ordering.
  const renderer = path.resolve("standalone/out/renderer");
  const html = fs.readFileSync(path.join(renderer, "index.html"), "utf8");
  const cssPath = path.resolve(renderer, html.match(/href="([^"]+\.css)"/)[1]);
  assert.ok(cssPath.startsWith(`${renderer}${path.sep}`));
  // The last build supplies the generated DaisyUI rules. Overlay the current
  // source components/theme/main styles so geometry does not depend on it.
  const css =
    fs.readFileSync(cssPath, "utf8") +
    fs.readFileSync(bundle.replace(/\.js$/, ".css"), "utf8") +
    fs.readFileSync(path.resolve("standalone/renderer/src/styles/theme.css"), "utf8") +
    sass.compile(path.resolve("standalone/renderer/src/styles/main.scss"), { style: "expanded" }).css;
  const browser = await chromium.launch({
    headless: true,
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  const errors = [];
  let phase = "mount";
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    context.setDefaultTimeout(10000);
    await context.route(/^https?:/, (route) => route.abort());
    context.on("page", (child) => child.on("pageerror", (error) => errors.push(error.message)));
    const page = await context.newPage();
    await page.setContent(`<style>${css}\n${fixtureCSS}</style><div id="root"></div>`);
    const popup = page.waitForEvent("popup", { timeout: 10000 }).catch((error) => ({ error }));
    await page.addScriptTag({ path: bundle });
    const overlay = await popup;
    if (overlay.error) throw overlay.error;
    await overlay.setViewportSize({ width: 1440, height: 900 });
    await expect(overlay.getByRole("toolbar", { name: "Playback controls" })).toBeVisible();

    const configure = async (patch) => {
      await page.evaluate((patch) => window.fixtureConfigure(patch), patch);
      await expect.poll(() => page.evaluate(() => window.fixtureConfig)).toMatchObject(patch);
    };
    const sample = () =>
      page.evaluate(() => {
        const box = (node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return { x, y, width, height };
        };
        const layout = document.querySelector(".rh-watch-layout");
        return {
          config: window.fixtureConfig,
          native: window.fixtureBounds,
          layout: box(layout),
          centered: layout.dataset.centeredMain,
          tiles: [...layout.querySelectorAll(".rh-main-tile,.rh-other-tile")].map((node) => ({
            id: node.dataset.streamId,
            main: node.classList.contains("rh-main-tile"),
            box: box(node),
            video: box(node.querySelector(".rh-video")),
            side: node.parentElement.dataset.streamSide,
          })),
          groups: [...layout.querySelectorAll(".rh-other-streams")].map((node) => ({
            side: node.dataset.streamSide,
            box: box(node),
            count: node.querySelectorAll(".rh-other-tile").length,
          })),
        };
      });
    const checkBounds = async (count) => {
      await expect
        .poll(async () => {
          const current = await sample();
          return (
            current.tiles.length === count &&
            current.tiles.every((tile) => {
              const native = current.native[tile.id];
              return (
                native?.visible &&
                ["x", "y", "width", "height"].every((key) => Math.abs(native[key] - tile.video[key]) < 1)
              );
            })
          );
        })
        .toBe(true);
      const current = await sample();
      assert.equal(current.tiles.length, count);
      assert.equal(
        new Set(current.tiles.map((tile) => tile.id)).size,
        count,
        "Every player retains a unique session ID",
      );
      assert.deepEqual(
        Object.entries(current.native)
          .filter(([, bounds]) => bounds.visible)
          .map(([id]) => id)
          .sort(),
        current.tiles.map((tile) => tile.id).sort(),
        "Only streams in the visible layout have visible native bounds",
      );
      const viewport = page.viewportSize();
      inside(current.layout, { x: 0, y: 0, ...viewport }, "Layout");
      for (const tile of current.tiles) {
        inside(tile.box, current.layout, tile.id);
        inside(tile.video, tile.box, `${tile.id} native surface`);
        assert.equal(current.native[tile.id].overlayComposited, true);
        for (const key of ["x", "y", "width", "height"])
          close(current.native[tile.id][key], tile.video[key], `${tile.id} native ${key}`);
      }
      for (let first = 0; first < count; first++)
        for (let next = first + 1; next < count; next++) {
          const a = current.tiles[first].box,
            b = current.tiles[next].box;
          const overlapWidth = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
          const overlapHeight = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
          assert.ok(overlapWidth <= 0.1 || overlapHeight <= 0.1, "Native player rectangles never overlap");
        }
      if (count > 4) {
        assert.equal(current.centered, "true");
        assert.deepEqual(
          current.groups.map((group) => group.count),
          [Math.ceil((count - 1) / 2), Math.floor((count - 1) / 2)],
        );
        const vertical = ["left", "right"].includes(current.config.alignment);
        const main = current.tiles.find((tile) => tile.main).box;
        const axis = vertical ? "width" : "height",
          position = vertical ? "x" : "y";
        close(current.groups[0].box[axis], current.groups[1].box[axis], "Opposite side balance");
        close(main[axis], (current.layout[axis] - 12) * current.config.ratio, "Central main share");
        assert.ok(current.groups[0].box[position] < main[position] && current.groups[1].box[position] > main[position]);
      } else assert.equal(current.centered, "false");
      // The real child-window portal owns each stream's controls. Check both
      // their geometry and elementFromPoint, so another rail cannot cover them.
      await expect.poll(() => overlay.locator(".rh-other-heading").count()).toBe(count - 1);
      const rails = await overlay.evaluate(() =>
        [...document.querySelectorAll(".rh-video-overlay-anchor")].flatMap((anchor) =>
          [...anchor.querySelectorAll(".rh-other-heading,.rh-watch-heading,.rh-video-controls")].map((rail) => {
            const box = (node) => {
              const { x, y, width, height } = node.getBoundingClientRect();
              return { x, y, width, height };
            };
            return {
              id: anchor.dataset.streamId,
              box: box(rail),
              owner: box(anchor),
              buttons: [...rail.querySelectorAll("button")]
                .filter((button) => button.getBoundingClientRect().width > 0)
                .map((button) => {
                  const rect = button.getBoundingClientRect();
                  return {
                    box: box(button),
                    name: button.getAttribute("aria-label") || button.textContent,
                    reachable: button.contains(
                      document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
                    ),
                  };
                }),
            };
          }),
        ),
      );
      for (const rail of rails) {
        const owner = current.tiles.find((tile) => tile.id === rail.id);
        assert.ok(owner, `${rail.id} portal belongs to a current stream`);
        for (const key of ["x", "y", "width", "height"])
          close(rail.owner[key], owner.box[key], `${rail.id} portal ${key}`);
        inside(rail.box, rail.owner, `${rail.id} rail`);
        for (const button of rail.buttons) {
          inside(button.box, rail.box, `${rail.id} ${button.name}`);
          assert.ok(button.reachable, `${rail.id} ${button.name} is not covered by another rail`);
        }
      }
      assert.deepEqual(errors, []);
      return current;
    };
    const screenshot = async (name) => {
      await page.evaluate(() => document.activeElement?.blur());
      await page.mouse.move(-100, -100);
      // A headless browser does not composite separate window screenshots.
      // Copy the actual portal DOM at its measured position for one screenshot.
      const markup = await overlay.evaluate(() =>
        [...document.querySelectorAll(".rh-video-overlay-anchor")].map((node) => node.outerHTML).join(""),
      );
      await page.evaluate((markup) => {
        const capture = document.createElement("div");
        capture.id = "fixture-capture";
        capture.inert = true;
        capture.innerHTML = markup;
        document.body.append(capture);
        for (const node of capture.children) {
          node.style.position = "fixed";
          node.style.background = "transparent";
          node.style.overflow = "visible";
        }
      }, markup);
      fs.mkdirSync(path.resolve("artifacts"), { recursive: true });
      await page.screenshot({ path: path.resolve("artifacts", name) });
      await page.evaluate(() => document.getElementById("fixture-capture").remove());
    };

    for (const mode of [
      { width: 1440, height: 900, cinema: false },
      { width: 1920, height: 1080, cinema: true },
    ]) {
      await page.setViewportSize({ width: mode.width, height: mode.height });
      await overlay.setViewportSize({ width: mode.width, height: mode.height });
      for (const alignment of ["left", "top"])
        for (const count of [5, 6, 7]) {
          phase = `${count} ${alignment} ${mode.width}x${mode.height}`;
          await configure({
            count,
            alignment,
            cinema: mode.cinema,
            ratio: 0.65,
            mainId: "primary",
            order: ["primary", "stream-1", "stream-2", "stream-3", "stream-4", "stream-5", "stream-6"],
          });
          await checkBounds(count);
          if (count === 7 && mode.cinema)
            await screenshot(`standalone-multiview-seven-${alignment === "left" ? "sides" : "rows"}.png`);
          const near = page.getByRole("separator", {
            name: `Main stream size: ${alignment === "left" ? "left" : "top"}`,
            exact: true,
          });
          const far = page.getByRole("separator", {
            name: `Main stream size: ${alignment === "left" ? "right" : "bottom"}`,
            exact: true,
          });
          await near.press(alignment === "left" ? "ArrowLeft" : "ArrowUp");
          close((await sample()).config.ratio, 0.68, "Before-side keyboard grows main", 0.0001);
          await far.press(alignment === "left" ? "ArrowRight" : "ArrowDown");
          close((await sample()).config.ratio, 0.71, "After-side keyboard grows main", 0.0001);
          await checkBounds(count);
          // Promotion changes only the main identity: the existing native
          // sessions receive new bounds; the fixture has no playback-open path.
          await overlay.getByRole("button", { name: "Make xQc main", exact: true }).click();
          await expect(page.locator(".rh-main-tile")).toHaveAttribute("data-stream-id", "stream-1");
          await checkBounds(count);
          await configure({
            order: ["stream-1", "primary", "stream-3", "stream-2", "stream-4", "stream-5", "stream-6"],
          });
          await checkBounds(count);
        }
    }
    for (const alignment of ["right", "bottom"]) {
      phase = `saved ${alignment} orientation`;
      await configure({ count: 7, alignment, ratio: 0.65 });
      await checkBounds(7);
    }
    // Pair dragging is measured against only the neighboring two tracks.
    phase = "adjacent pair pointer sizing";
    await configure({
      alignment: "left",
      mainId: "primary",
      ratio: 0.65,
      order: ["primary", "stream-1", "stream-2", "stream-3", "stream-4", "stream-5", "stream-6"],
    });
    const pair = page.getByRole("separator", { name: "Size between xQc and AnthonyZ", exact: true });
    const before = await sample(),
      first = before.tiles.find((tile) => tile.id === "stream-1").box,
      third = before.tiles.find((tile) => tile.id === "stream-3").box;
    const pairBox = await pair.boundingBox();
    await page.mouse.move(pairBox.x + pairBox.width / 2, pairBox.y + pairBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(pairBox.x + pairBox.width / 2, pairBox.y + pairBox.height / 2 + 40);
    await page.mouse.up();
    const after = await checkBounds(7);
    close(after.tiles.find((tile) => tile.id === "stream-1").box.height - first.height, 40, "Pair follows pointer");
    close(after.tiles.find((tile) => tile.id === "stream-3").box.height, third.height, "Other track unaffected");
    const weightRatio =
      after.tiles.find((tile) => tile.id === "stream-1").box.height /
      after.tiles.find((tile) => tile.id === "stream-2").box.height;
    phase = "both main boundaries pointer sizing";
    for (const [label, delta] of [
      ["left", -30],
      ["right", 30],
    ]) {
      const divider = page.getByRole("separator", { name: `Main stream size: ${label}`, exact: true });
      const previous = await sample(),
        box = await divider.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + delta, box.y + box.height / 2);
      await page.mouse.up();
      const next = await checkBounds(7);
      close(
        next.tiles.find((tile) => tile.main).box.width - previous.tiles.find((tile) => tile.main).box.width,
        60,
        "Both main edges grow balanced center",
      );
      close(
        (await page.evaluate(() => window.fixtureRatios.at(-1))).ratio,
        next.config.ratio,
        "Pointer release commits final value",
        0.0001,
      );
      assert.equal((await page.evaluate(() => window.fixtureRatios.at(-1))).commit, true);
    }
    phase = "suspend, pending promotion, resume";
    await configure({ suspended: true });
    await expect(page.locator(".rh-watch-layout")).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => Object.values(window.fixtureBounds).every((bounds) => bounds.visible === false)))
      .toBe(true);
    const hiddenAt = await page.evaluate(() => window.fixtureBoundsHistory.length);
    await configure({ mainId: "stream-4" });
    assert.equal(
      await page.evaluate(
        (start) => window.fixtureBoundsHistory.slice(start).some((bounds) => bounds.visible),
        hiddenAt,
      ),
      false,
      "Pending promotion does not expose hidden sessions",
    );
    await configure({ suspended: false });
    await checkBounds(7);
    await configure({ mainId: "primary" });
    const restored = await checkBounds(7);
    close(
      restored.tiles.find((tile) => tile.id === "stream-1").box.height /
        restored.tiles.find((tile) => tile.id === "stream-2").box.height,
      weightRatio,
      "Track weights survive suspension/promotion",
      0.0001,
    );
    phase = "minimum main control width and disabled divider";
    await page.setViewportSize({ width: 1440, height: 900 });
    await overlay.setViewportSize({ width: 1440, height: 900 });
    await configure({ alignment: "left", cinema: false, ratio: 284 / (1440 - 344 - 12) });
    const minimum = await checkBounds(7);
    close(minimum.tiles.find((tile) => tile.main).box.width, 284, "Main controls at 284px");
    for (const alignment of ["left", "top"])
      for (const ratio of [0.2, 0.8]) {
        phase = `ratio endpoint ${alignment} ${ratio}`;
        await configure({ alignment, ratio });
        await checkBounds(7);
      }
    await configure({ alignment: "left", ratio: minimum.config.ratio });
    await configure({ obscured: true });
    const disabled = page.getByRole("separator", { name: "Main stream size: left", exact: true });
    await expect(disabled).toHaveAttribute("tabindex", "-1");
    const prior = (await sample()).config.ratio;
    await disabled.dispatchEvent("keydown", { key: "ArrowLeft" });
    close((await sample()).config.ratio, prior, "Obscured divider ignores keys", 0.0001);
    await configure({ obscured: false });
    for (const alignment of ["left", "right", "top", "bottom"]) {
      phase = `legacy four streams ${alignment}`;
      await configure({ count: 4, alignment, ratio: 0.65 });
      const legacy = await checkBounds(4);
      assert.equal(legacy.groups.length, 1, "Four streams retain one companion group");
      const main = legacy.tiles.find((tile) => tile.main).box,
        other = legacy.groups[0].box;
      const vertical = ["left", "right"].includes(alignment),
        axis = vertical ? "x" : "y";
      assert.equal(main[axis] < other[axis], ["left", "top"].includes(alignment));
      const divider = page.getByRole("separator", { name: "Main stream size", exact: true });
      await divider.press(vertical ? "ArrowRight" : "ArrowDown");
      close(
        (await sample()).config.ratio,
        ["left", "top"].includes(alignment) ? 0.68 : 0.62,
        "Legacy divider direction",
        0.0001,
      );
    }
    assert.deepEqual(errors, []);
    console.log(
      "Large multiview: 5/6/7 Sides/Rows, exact native bounds, portal controls, pointer/keyboard dividers, promotion/reorder, suspension and four-stream compatibility passed",
    );
  } catch (error) {
    console.error(`Large multiview fixture failed during ${phase}; renderer errors: ${JSON.stringify(errors)}`);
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
