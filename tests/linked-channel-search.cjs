// Actual linked-channel components with fixture IPC only. No user profile,
// authorization, chat sends, native window, or network request is used.
const { chromium, expect } = require("@playwright/test");
const esbuild = require("esbuild");
const sass = require("sass-embedded");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const entry = `
import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import StreamerChannels from "../standalone/renderer/src/components/StreamerChannels.jsx";
import {APP_THEME} from "../standalone/shared/theme.mjs";
Object.entries(APP_THEME).forEach(([key,value])=>document.documentElement.style.setProperty(key,value));
const channel=(platform,id,login,name)=>({platform,id,login,name});
const target={id:"kick:801",name:"PetaOSRS",channels:[channel("kick","801","peta","PetaOSRS")]};
const follows=[target,
{id:"twitch:101+youtube:201",name:"Peta Live",channels:[channel("twitch","101","petaosrs","Peta Live"),channel("youtube","201","petavideos","Peta Videos")]},
{id:"twitch:102",name:"Aardvark",channels:[channel("twitch","102","aardvark","Aardvark")]},
{id:"twitch:103",name:"Peta Alternate",channels:[channel("twitch","103","peta_alt","Peta Alternate")]},
{id:"kick:802",name:"Kick Candidate",channels:[channel("kick","802","kickcandidate","Kick Candidate")]},
{id:"kick:803+twitch:104",name:"Peta Conflict",channels:[channel("kick","803","peta_conflict","Peta Conflict"),channel("twitch","104","peta_conflict","Peta Conflict")]}
];
const verified=(platform,id,login,name,identityId="5f0000000000000000000001")=>({
...channel(platform,id,login,name),identitySource:"7tv",identityId,identityPlatformId:id});
const verifiedTarget={id:"7tv:5f0000000000000000000001",name:"PetaOSRS",channels:[
verified("kick","801","peta","PetaOSRS"),verified("twitch","701","peta_verified","Peta Twitch"),
{...channel("kick","804","peta_extra","Peta Extra"),identitySource:"profile"},channel("twitch","702","peta_backup","Peta Backup")
]};
const verifiedFollows=[verifiedTarget,...follows.slice(1),
{id:"7tv:5f0000000000000000000002",name:"Peta Different Creator",channels:[
verified("twitch","703","peta_different","Peta Different Creator","5f0000000000000000000002")
]}];
function Fixture(){
const [sevenTV,setSevenTV]=useState(false);
window.fixtureUseVerified=()=>setSevenTV(true);
return <div className="rh-app"><StreamerChannels streamer={sevenTV?verifiedTarget:target}
streamers={sevenTV?verifiedFollows:follows} onClose={()=>window.fixtureClosed++}
onChanged={async()=>{window.fixtureChanged++;}} onSelectIdentity={()=>{}}
onWatch={(streamer,channel)=>window.fixtureWatched.push({streamer:streamer.id,channel})}/></div>;
}
createRoot(document.getElementById("root")).render(<Fixture/>);
`;

module.exports = async () => {
  const folder = path.resolve(".cache", `linked-channel-search-${Date.now()}`);
  fs.mkdirSync(folder, { recursive: true });
  const bundle = path.join(folder, "fixture.js");
  await esbuild.build({
    stdin: { contents: entry, resolveDir: path.resolve("tests"), loader: "jsx" },
    outfile: bundle,
    bundle: true,
    jsx: "automatic",
    loader: { ".png": "dataurl" },
  });
  const browser = await chromium.launch({
    headless: true,
    executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await page.route(/^https?:/, (route) => route.abort());
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(
      `<style>${fs.readFileSync(bundle.replace(/\.js$/, ".css"), "utf8")}\n${sass.compile(path.resolve("standalone/renderer/src/styles/main.scss")).css}</style><div id="root"></div>`,
    );
    await page.evaluate(() => {
      window.fixtureLinks = [];
      window.fixtureSearches = [];
      window.fixtureFollows = [];
      window.fixtureUnlinks = [];
      window.fixtureUnfollows = [];
      window.fixtureUnfollowedStreamers = [];
      window.fixtureWatched = [];
      window.fixtureClosed = 0;
      window.fixtureChanged = 0;
      window.roundhouse = {
        linkStreamers: async (keys) => {
          window.fixtureLinks.push(keys);
        },
        searchChannels: (platform, query) => {
          window.fixtureSearches.push({ platform, query });
          return new Promise((resolve) => {
            window.fixtureResolveSearch = resolve;
          });
        },
        followChannel: async (...args) => {
          window.fixtureFollows.push(args);
          if (window.fixtureFollowResult) return window.fixtureFollowResult;
          throw new Error("No remote following in this fixture");
        },
        unlinkStreamer: async (id) => window.fixtureUnlinks.push(id),
        unfollowChannel: async (...args) => window.fixtureUnfollows.push(args),
        unfollowStreamer: async (id) => window.fixtureUnfollowedStreamers.push(id),
      };
    });
    await page.addScriptTag({ path: bundle });
    const dialog = page.getByRole("dialog", { name: "Channels for PetaOSRS", exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Add channel", exact: true }).click();
    const suggestions = dialog.getByRole("region", { name: "Channels in following", exact: true });
    const names = suggestions.locator("article strong");
    await expect(names).toHaveText(["Peta Live", "Peta Alternate", "Peta Conflict", "Aardvark"]);
    assert.deepEqual(
      await page.evaluate(() => window.fixtureSearches),
      [],
      "Local suggestions require no platform request",
    );
    assert.deepEqual(
      await page.evaluate(() => window.fixtureLinks),
      [],
      "Ranking never links an identity automatically",
    );
    const input = dialog.getByRole("textbox", { name: "Find streamer", exact: true });
    await input.fill("PeTa");
    await expect(names).toHaveText(["Peta Live", "Peta Alternate", "Peta Conflict"]);
    await input.fill("_ALT");
    await expect(names).toHaveText(["Peta Alternate"]);
    await input.fill("AaRD");
    await expect(names).toHaveText(["Aardvark"]);
    await input.fill("Peta");
    await suggestions.getByRole("button", { name: "Link Peta Live", exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => window.fixtureLinks))
      .toEqual([["kick:801", "twitch:101", "youtube:201"]]);
    assert.deepEqual(
      await page.evaluate(() => window.fixtureFollows),
      [],
      "Existing linked groups retain all their identities without re-following",
    );

    // Remote searches remain explicit and obsolete query replies cannot replace
    // the current local suggestions or appear as valid search results.
    await input.fill("Peta");
    await dialog.getByRole("button", { name: "Find", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.fixtureSearches.length)).toBe(1);
    await input.fill("aard");
    await page.evaluate(() =>
      window.fixtureResolveSearch([{ platform: "twitch", id: "900", login: "old_query", name: "Obsolete Search" }]),
    );
    await expect(names).toHaveText(["Aardvark"]);
    await expect(dialog.getByText("Obsolete Search", { exact: true })).toHaveCount(0);
    await input.fill("peta");
    await dialog.getByRole("button", { name: "Find", exact: true }).click();
    await page.evaluate(() =>
      window.fixtureResolveSearch([
        { platform: "twitch", id: "101", login: "petaosrs", name: "Peta Live" },
        { platform: "twitch", id: "901", login: "peta_new", name: "Peta New" },
      ]),
    );
    const searchResults = dialog.getByRole("region", { name: "Channel search results", exact: true });
    await expect(searchResults.locator("article strong")).toHaveText(["Peta New"]);
    await expect(suggestions.locator("article strong")).toHaveText(["Peta Live", "Peta Alternate", "Peta Conflict"]);
    await dialog
      .getByRole("group", { name: "Add channel platform", exact: true })
      .getByRole("button", { name: "YouTube", exact: true })
      .click();
    await expect(input).toHaveCount(0);
    await expect(dialog.getByText("YouTube channels are not available yet.", { exact: true })).toBeVisible();

    // 7TV owns verified channel relationships. Manual additions retain their
    // own actions, including extra accounts on an already-present platform.
    await page.evaluate(() => window.fixtureUseVerified());
    const linked = dialog.locator(".rh-linked-channels > article");
    await expect(linked).toHaveCount(4);
    const linkedRow = (name) => linked.filter({ has: page.getByText(name, { exact: true }) });
    for (const name of ["PetaOSRS", "Peta Twitch"]) {
      const protectedChannel = linkedRow(name);
      await expect(protectedChannel.locator(".rh-channel-verified")).toHaveText("7TV");
      await expect(protectedChannel.locator(".rh-channel-verified svg")).toHaveCount(1);
      await expect(protectedChannel.locator(".rh-channel-verified")).toHaveAttribute(
        "title",
        "Linked by 7TV. This connection cannot be removed.",
      );
      await expect(protectedChannel.getByRole("button", { name: /^Separate / })).toHaveCount(0);
      await expect(protectedChannel.getByRole("button", { name: /^Remove / })).toHaveCount(0);
      await expect(protectedChannel.getByRole("button", { name: /^Watch / })).toBeEnabled();
    }
    for (const [name, platform] of [
      ["Peta Extra", "Kick"],
      ["Peta Backup", "Twitch"],
    ]) {
      const manualChannel = linkedRow(name);
      await expect(manualChannel.getByText("7TV", { exact: true })).toHaveCount(0);
      await expect(
        manualChannel.getByRole("button", { name: `Separate ${platform} channel`, exact: true }),
      ).toBeEnabled();
      await expect(
        manualChannel.getByRole("button", { name: `Remove ${platform} channel from library`, exact: true }),
      ).toBeEnabled();
    }
    const profileMatch = linkedRow("Peta Extra").getByText("Profile match", { exact: true });
    await expect(profileMatch).toBeVisible();
    await expect(profileMatch).toHaveAttribute(
      "title",
      "Matched from public creator profiles. This connection can be changed.",
    );
    const profileMatchIcon = profileMatch.locator("svg");
    await expect(profileMatchIcon).toHaveCount(1);
    await expect(profileMatchIcon).toHaveAttribute("data-icon", "link");
    await expect(profileMatchIcon).toHaveAttribute("data-icon-source", "iconoir");
    await expect(profileMatchIcon).toHaveAttribute("aria-hidden", "true");
    await expect(linkedRow("Peta Backup").getByText("Profile match", { exact: true })).toHaveCount(0);
    const removeStreamer = dialog.getByRole("button", { name: "Remove from Following", exact: true });
    await expect(removeStreamer).toBeEnabled();
    const artifactDirectory = path.resolve("artifacts");
    fs.mkdirSync(artifactDirectory, { recursive: true });
    await dialog.screenshot({ path: path.join(artifactDirectory, "standalone-linked-channels-7tv.png") });
    await linkedRow("Peta Extra")
      .getByRole("button", { name: "Remove Kick channel from library", exact: true })
      .click();
    await expect.poll(() => page.evaluate(() => window.fixtureUnfollows)).toEqual([["kick", "804"]]);
    assert.deepEqual(await page.evaluate(() => window.fixtureUnlinks), ["7tv:5f0000000000000000000001"]);
    assert.deepEqual(await page.evaluate(() => window.fixtureLinks.at(-1)), ["kick:801", "twitch:701", "twitch:702"]);
    for (const name of ["PetaOSRS", "Peta Twitch"])
      await expect(linkedRow(name).locator(".rh-channel-verified")).toHaveText("7TV");

    await dialog.getByRole("button", { name: "Add channel", exact: true }).click();
    const addPlatforms = dialog.getByRole("group", { name: "Add channel platform", exact: true });
    await expect(addPlatforms.getByRole("button")).toHaveText(["Kick", "Twitch", "YouTube"]);
    await addPlatforms.getByRole("button", { name: "Twitch", exact: true }).click();
    await expect(input).toBeVisible();
    await input.fill("PeTa");
    await expect(suggestions.locator("article strong")).toHaveText(["Peta Live", "Peta Alternate", "Peta Conflict"]);
    await expect(dialog.getByText("Peta Different Creator", { exact: true })).toHaveCount(0);
    const beforeAdding = await page.evaluate(() => window.fixtureLinks.length);
    await suggestions.getByRole("button", { name: "Link Peta Alternate", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.fixtureLinks.length)).toBe(beforeAdding + 1);
    assert.deepEqual(await page.evaluate(() => window.fixtureLinks.at(-1)), [
      "kick:801",
      "twitch:701",
      "kick:804",
      "twitch:702",
      "twitch:103",
    ]);
    assert.deepEqual(
      await page.evaluate(() => window.fixtureFollows),
      [],
      "Explicit local extra channels need no re-follow",
    );

    await input.fill("peta_new");
    await dialog.getByRole("button", { name: "Find", exact: true }).click();
    await page.evaluate(() => {
      const extra = { platform: "twitch", id: "905", login: "peta_new", name: "Peta New Explicit" };
      window.fixtureFollowResult = { streamers: [{ id: "twitch:905", name: extra.name, channels: [extra] }] };
      window.fixtureResolveSearch([extra]);
    });
    await searchResults.getByRole("button", { name: "Link channel", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.fixtureFollows)).toEqual([["twitch", "peta_new"]]);
    await expect
      .poll(() => page.evaluate(() => window.fixtureLinks.at(-1)))
      .toEqual(["kick:801", "twitch:701", "kick:804", "twitch:702", "twitch:905"]);
    await expect(dialog.getByRole("alert")).toHaveCount(0);

    await removeStreamer.click();
    await expect
      .poll(() => page.evaluate(() => window.fixtureUnfollowedStreamers))
      .toEqual(["7tv:5f0000000000000000000001"]);
    assert.equal(await page.evaluate(() => window.fixtureClosed), 1);
    assert.deepEqual(
      await page.evaluate(() => window.fixtureUnfollows),
      [["kick", "804"]],
      "Removing the streamer uses the group operation instead of removing a verified connection",
    );
    assert.deepEqual(errors, []);
    console.log(
      "Linked-channel filtering/ranking, stale remote results, protected 7TV identities, editable profile matches, explicit same-platform extras and whole-streamer removal pass.",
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
