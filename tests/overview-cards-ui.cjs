// Real overview cards with controlled image responses in an isolated browser.
// Every channel and image is a fixture; no account or chat action is performed.
const { chromium, expect } = require("@playwright/test");
const esbuild = require("esbuild");
const sass = require("sass-embedded");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const entry = `
import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import StreamerLibrary from "../standalone/renderer/src/components/StreamerLibrary.jsx";
import {APP_THEME} from "../standalone/shared/theme.mjs";
import {EMPTY_LIBRARY_VISIBILITY,updateCategoryRule,updateHiddenStreamer} from "../standalone/shared/library-visibility.mjs";
Object.entries(APP_THEME).forEach(([key,value])=>document.documentElement.style.setProperty(key,value));
const svg=(color,index)=>'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="640" height="360" fill="'+color+'"/><path d="M0 310 180 130 320 210 460 40 640 200V360H0Z" fill="#ffffff" opacity=".08"/><rect x="28" y="42" width="420" height="18" fill="#ffffff" opacity=".15"/><text x="28" y="286" fill="#ffffff" font-size="34" font-family="sans-serif">Live preview '+index+'</text></svg>');
const names=["NorthernlightsLongName","Beta","Gamma","Delta","Epsilon","Zeta","Eta","Theta","Iota","Kappa"];
const initial=names.map((name,index)=>({id:'creator-'+index,name,isLive:true,viewers:11000-index*970,title:'Exploring the next chapter with everyone | Live stream title',category:index%2?'Just Chatting':'Grand Theft Auto V (GTA)',thumbnailCandidates:[index?svg(['#374852','#44385e','#3f5143'][index%3],index):'https://fixture.invalid/old.svg'],channels:[{id:String(index+100),platform:index%2?'twitch':'kick',login:'streamer_'+index,isLive:true,liveCheckedAt:1}]}));
function Fixture(){const [streamers,setStreamers]=useState(initial.map(row=>({...row,channels:row.channels.map(channel=>({...channel,category:row.category}))})));const [visibility,setVisibility]=useState(EMPTY_LIBRARY_VISIBILITY);
window.roundhouse.setCategoryRule=async(name,mode)=>updateCategoryRule(visibility,name,mode);
window.roundhouse.setStreamerHidden=async(id,hidden)=>updateHiddenStreamer(visibility,streamers.find(row=>row.id===id),hidden);
window.fixturePreview=(urls,newIdentity)=>setStreamers(prior=>prior.map(streamer=>streamer.name!==names[0]?streamer:{...streamer,...(newIdentity?{id:newIdentity,channels:[{id:newIdentity,platform:'kick',login:newIdentity,isLive:true}]}:{}),thumbnailCandidates:urls}));
window.fixtureRefresh=()=>setStreamers(prior=>prior.map((streamer,index)=>({...streamer,viewers:index?20000+index:1,channels:streamer.channels.map(channel=>({...channel,liveCheckedAt:(channel.liveCheckedAt||0)+1}))})).reverse());
window.fixtureMetadata=()=>setStreamers(prior=>prior.map(streamer=>({...streamer,viewers:(streamer.viewers||0)+1})));
window.fixtureLink=()=>setStreamers(prior=>prior.map(streamer=>streamer.name!==names[0]?streamer:{...streamer,id:streamer.id+'+twitch:linked',channels:[...streamer.channels,{id:'linked',platform:'twitch',login:'linked',isLive:true}]}));
window.fixtureStatus=(name,isLive)=>setStreamers(prior=>prior.map(streamer=>streamer.name!==name?streamer:{...streamer,isLive,channels:streamer.channels.map(channel=>({...channel,isLive}))}));
window.fixtureSimulcast=()=>setStreamers(prior=>prior.map(streamer=>streamer.name!=="Gamma"?streamer:{...streamer,channels:[...streamer.channels,{id:"alternative",platform:"twitch",login:"alternative",category:"StarCraft",isLive:true}]}));
return <main className="rh-app"><div className="rh-overview"><StreamerLibrary streamers={streamers} visibility={visibility} onVisibility={setVisibility} query="" refreshing={false} updated={null} onOpen={()=>{}} onAccounts={()=>{}} onChanged={async()=>{}}/></div></main>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);
`;

const preview = (color) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><rect width="640" height="360" fill="${color}"/><path d="M0 310 180 130 320 210 460 40 640 200V360H0Z" fill="#ffffff" opacity=".08"/><text x="28" y="286" fill="#ffffff" font-size="34" font-family="sans-serif">Live preview</text></svg>`;

module.exports = async () => {
  const folder = path.resolve(".cache", `overview-cards-${Date.now()}`);
  fs.mkdirSync(folder, { recursive: true });
  const bundle = path.join(folder, "fixture.js");
  await esbuild.build({
    stdin: { contents: entry, resolveDir: path.resolve("tests"), loader: "jsx" },
    outfile: bundle,
    bundle: true,
    jsx: "automatic",
    plugins: [
      {
        name: "fixture-overlay",
        setup(build) {
          build.onLoad({ filter: /[\\/]VideoOverlay\.jsx$/ }, () => ({
            contents:
              "export const useVideoOverlay=()=>null;export function ModalOverlay({children}){return children;}",
            loader: "jsx",
          }));
        },
      },
    ],
  });
  const assets = path.resolve("standalone/out/renderer/assets");
  const compiledCss = fs.readdirSync(assets).find((name) => name.endsWith(".css"));
  const css = [
    fs.readFileSync(path.join(assets, compiledCss), "utf8"),
    fs.readFileSync(bundle.replace(/\.js$/, ".css"), "utf8"),
    sass.compile(path.resolve("standalone/renderer/src/styles/main.scss")).css,
  ].join("\n");
  const browser = await chromium.launch({
    headless: true,
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  try {
    const context = await browser.newContext({ viewport: { width: 1812, height: 1000 } });
    const held = new Map();
    const failures = new Set();
    const recovered = new Set();
    await context.route(/^https?:/, async (route) => {
      const name = new URL(route.request().url()).pathname;
      if (name === "/old.svg") return route.fulfill({ contentType: "image/svg+xml", body: preview("#3f5143") });
      if (name.startsWith("/failed") && !recovered.has(name)) {
        failures.add(name);
        return route.fulfill({ status: 503, body: "Fixture unavailable" });
      }
      if (name.endsWith(".svg")) {
        held.set(name, route);
        return;
      }
      return route.abort();
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(`<style>${css}</style><div id="root"></div>`);
    await page.evaluate(() => {
      window.fixtureImageLoads = [];
      const OriginalImage = window.Image;
      window.Image = class extends OriginalImage {
        set src(url) {
          window.fixtureImageLoads.push(url);
          super.src = url;
        }
        get src() {
          return super.src;
        }
      };
      window.roundhouse = {
        sendChat: async () => {
          throw new Error("Fixture never sends chat.");
        },
      };
    });
    await page.addScriptTag({ path: bundle });
    const card = page.locator(".rh-streamer-card").filter({
      has: page.getByRole("button", {
        name: "Channels for NorthernlightsLongName",
        exact: true,
        includeHidden: true,
      }),
    });
    const image = card.locator(".rh-thumbnail > img");
    await expect(image).toHaveAttribute("src", "https://fixture.invalid/old.svg");
    await expect.poll(() => image.evaluate((node) => node.complete && node.naturalWidth > 0)).toBe(true);
    const categoryLabel = card.locator(".rh-card-category");
    await expect(categoryLabel).toHaveCSS("appearance", "none");
    await expect(categoryLabel).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(card.locator(".rh-live")).toHaveCSS("border-radius", "999px");
    const livePlatform = card.locator('.rh-platform-pill[data-inactive="false"]');
    await expect(livePlatform).toHaveCSS("border-radius", "5px");
    await expect(livePlatform).toHaveCSS("border-top-width", "1px");
    const initialOrder = await page.locator(".rh-grid").first().locator(".rh-card-identity strong").allTextContents();
    const originalImage = await image.elementHandle();
    await page.evaluate(() => window.fixtureRefresh());
    await expect
      .poll(() => page.locator(".rh-grid").first().locator(".rh-card-identity strong").allTextContents())
      .toEqual(initialOrder);
    assert.equal(
      await originalImage.evaluate((node) => node.isConnected),
      true,
      "Metadata refresh preserves the displayed image element",
    );
    await page.evaluate(() => window.fixtureLink());
    await expect(image).toHaveAttribute("src", "https://fixture.invalid/old.svg");
    assert.equal(
      await originalImage.evaluate((node) => node.isConnected),
      true,
      "Linked identity discovery preserves the displayed image element",
    );
    await expect(
      card.getByRole("button", { name: "Channels for NorthernlightsLongName on YouTube", exact: true }),
    ).toHaveAttribute("title", "Add YouTube channel");
    for (const width of [1812, 1440, 700]) {
      await page.setViewportSize({ width, height: 1000 });
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
        .toBe(true);
      const dimensions = await card.evaluate((node) => {
        const frame = node.getBoundingClientRect();
        return {
          width: frame.width,
          height: frame.height,
          footer: node.querySelector(".rh-card-details").getBoundingClientRect().height,
          avatar: node.querySelector(".rh-avatar").getBoundingClientRect().width,
        };
      });
      assert.ok(
        dimensions.width > dimensions.height * 1.2,
        `Cards stay rectangular at ${width}px (${JSON.stringify(dimensions)})`,
      );
      assert.ok(dimensions.footer <= 75, "The compact details leave the preview dominant");
      assert.equal(dimensions.avatar, 34);
      await page.screenshot({ path: path.resolve("artifacts", `standalone-overview-cards-${width}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    const request = async (names, identity) => {
      await page.evaluate(
        ({ names, identity }) =>
          window.fixturePreview(
            names.map((name) => `https://fixture.invalid/${name}.svg`),
            identity,
          ),
        { names, identity },
      );
    };
    const release = async (name, color) => {
      await expect.poll(() => held.has(`/${name}.svg`)).toBe(true);
      const route = held.get(`/${name}.svg`);
      held.delete(`/${name}.svg`);
      await route.fulfill({ contentType: "image/svg+xml", body: preview(color) });
    };
    await request(["delayed"]);
    await expect.poll(() => held.has("/delayed.svg")).toBe(true);
    const pendingAttempts = await page.evaluate(
      () => window.fixtureImageLoads.filter((url) => url.endsWith("/delayed.svg")).length,
    );
    await page.evaluate(() => window.fixtureMetadata());
    await page.evaluate(() => window.fixtureRefresh());
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(
      await page.evaluate(() => window.fixtureImageLoads.filter((url) => url.endsWith("/delayed.svg")).length),
      pendingAttempts,
      "Unrelated metadata snapshots leave a pending preview load intact",
    );
    await expect(image).toHaveAttribute("src", "https://fixture.invalid/old.svg");
    await expect(card.locator(".rh-stream-placeholder")).toHaveCount(0);
    await page.screenshot({ path: path.resolve("artifacts", "standalone-overview-refresh-held.png") });
    await release("delayed", "#513f44");
    await expect(image).toHaveAttribute("src", "https://fixture.invalid/delayed.svg");
    await expect.poll(() => image.evaluate((node) => node.complete && node.naturalWidth > 0)).toBe(true);
    await request(["failed-only"]);
    await expect.poll(() => failures.has("/failed-only.svg")).toBe(true);
    await expect(image).toHaveAttribute("src", "https://fixture.invalid/delayed.svg");
    recovered.add("/failed-only.svg");
    await page.evaluate(() => window.fixtureRefresh());
    await expect.poll(() => held.has("/failed-only.svg")).toBe(true);
    await expect(image).toHaveAttribute("src", "https://fixture.invalid/delayed.svg");
    await release("failed-only", "#4f3c54");
    await expect(image).toHaveAttribute("src", "https://fixture.invalid/failed-only.svg");
    await request(["failed-preferred", "fallback"]);
    await expect.poll(() => held.has("/fallback.svg")).toBe(true);
    await expect(image).toHaveAttribute("src", "https://fixture.invalid/failed-only.svg");
    await release("fallback", "#374852");
    await expect(image).toHaveAttribute("src", "https://fixture.invalid/fallback.svg");
    const preferredAttempts = await page.evaluate(
      () => window.fixtureImageLoads.filter((url) => url.endsWith("/failed-preferred.svg")).length,
    );
    await page.evaluate(() => window.fixtureMetadata());
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(
      await page.evaluate(() => window.fixtureImageLoads.filter((url) => url.endsWith("/failed-preferred.svg")).length),
      preferredAttempts,
      "Metadata-only snapshots do not retry a settled preferred-provider failure",
    );
    recovered.add("/failed-preferred.svg");
    await page.evaluate(() => window.fixtureRefresh());
    await expect.poll(() => held.has("/failed-preferred.svg")).toBe(true);
    await expect(image).toHaveAttribute("src", "https://fixture.invalid/fallback.svg");
    await release("failed-preferred", "#3f5143");
    await expect(image).toHaveAttribute("src", "https://fixture.invalid/failed-preferred.svg");
    await request(["slow"]);
    await expect.poll(() => held.has("/slow.svg")).toBe(true);
    await request(["latest"]);
    await release("latest", "#44385e");
    await expect(image).toHaveAttribute("src", "https://fixture.invalid/latest.svg");
    await page.evaluate(() => window.fixtureStatus("NorthernlightsLongName", false));
    await expect(card).toHaveClass(/rh-offline/);
    await expect(image).toHaveAttribute("src", "https://fixture.invalid/latest.svg");
    await page.evaluate(() => window.fixtureStatus("NorthernlightsLongName", true));
    await expect(card).not.toHaveClass(/rh-offline/);
    await expect(image).toHaveAttribute("src", "https://fixture.invalid/latest.svg");
    await release("slow", "#6e433e");
    await page.waitForLoadState("networkidle");
    await expect(image).toHaveAttribute("src", "https://fixture.invalid/latest.svg");
    await request(["other-creator"], "other_creator");
    await card.scrollIntoViewIfNeeded();
    await expect.poll(() => held.has("/other-creator.svg")).toBe(true);
    await expect(image).toHaveCount(0);
    await expect(card.locator(".rh-stream-placeholder")).toHaveCount(1);
    await release("other-creator", "#375258");
    await expect(image).toHaveAttribute("src", "https://fixture.invalid/other-creator.svg");
    await card.getByRole("button", { name: "Channels for NorthernlightsLongName on YouTube", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Channels for NorthernlightsLongName", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("YouTube channels are not available yet.", { exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Close streamer dialog" }).click();

    await page.getByRole("button", { name: "Categories", exact: true }).click();
    const categories = page.getByRole("dialog", { name: "Categories", exact: true });
    const categoryInput = categories.getByRole("textbox", { name: "Category name" });
    const categoryField = categories.locator(".rh-category-search");
    await expect(categoryInput).toHaveCSS("appearance", "none");
    await expect(categoryInput).toHaveCSS("border-top-width", "0px");
    await categories.getByRole("button", { name: "Close categories" }).focus();
    const unfocusedBorder = await categoryField.evaluate((field) => getComputedStyle(field).borderTopColor);
    await categoryInput.focus();
    await expect(categoryField).not.toHaveCSS("border-top-color", unfocusedBorder);
    await categories.getByRole("button", { name: "Just Chatting", exact: true }).click();
    await categories.getByRole("button", { name: "Follow category", exact: true }).click();
    await expect(categories.locator(".rh-category-rule-name")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await categories.getByRole("button", { name: "Close categories" }).click();
    const followed = page.getByRole("region", { name: "Followed categories" });
    await expect(followed.getByRole("button", { name: "Watch Beta", exact: true })).toBeVisible();
    await followed.getByRole("button", { name: "Just Chatting", exact: true }).first().click();
    await expect(categoryInput).toHaveValue("Just Chatting");
    await categories.getByRole("button", { name: "Hide category", exact: true }).click();
    await categories.getByRole("button", { name: "Close categories" }).click();
    await expect(followed).toHaveCount(0);
    const hidden = page.locator(".rh-hidden-section");
    await expect(hidden).not.toHaveAttribute("open", "");
    await hidden.locator("summary").click();
    await expect(hidden.getByText("Hidden category · Just Chatting").first()).toBeVisible();
    await expect(hidden.getByRole("button", { name: "Watch Beta", exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Options for Gamma", exact: true }).click();
    await page.getByRole("menuitem", { name: "Hide streamer", exact: true }).click();
    await expect(hidden.getByRole("button", { name: "Watch Gamma", exact: true })).toBeVisible();
    await expect(hidden.getByText("Hidden streamer", { exact: true })).toBeVisible();
    await hidden.getByRole("button", { name: "Options for Gamma", exact: true }).click();
    await page.getByRole("menuitem", { name: "Unhide streamer", exact: true }).click();
    await expect(hidden.getByRole("button", { name: "Watch Gamma", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Watch Gamma", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Categories", exact: true }).click();
    await categories.getByRole("button", { name: "Remove rule for Just Chatting", exact: true }).click();
    await categories.getByRole("button", { name: "Close categories" }).click();
    await expect(hidden).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Watch Beta", exact: true })).toBeVisible();
    const gamma = page.locator(".rh-streamer-card").filter({
      has: page.getByRole("button", { name: "Watch Gamma", exact: true }),
    });
    await page.evaluate(() => window.fixtureSimulcast());
    await expect(gamma.locator(".rh-thumbnail > img")).toBeVisible();
    await gamma.getByRole("button", { name: "Grand Theft Auto V (GTA)", exact: true }).click();
    await categories.getByRole("button", { name: "Hide category", exact: true }).click();
    await categories.getByRole("button", { name: "Close categories" }).click();
    await expect(gamma.getByRole("button", { name: "StarCraft", exact: true })).toBeVisible();
    await expect(gamma.locator(".rh-thumbnail > img")).toHaveCount(0);
    assert.deepEqual(errors, []);
    console.log(
      "Overview cards: stable refresh order and linked identities, compact responsive layout, accessible platform actions, and delayed/failed/out-of-order thumbnail continuity passed.",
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
