const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const asar = require("@electron/asar");
const resources = path.resolve("dist/win-unpacked/resources");
const archive = path.join(resources, "app.asar");
const files = asar.listPackage(archive);
assert.ok(
  files.some((file) => /[/\\]standalone[/\\]out[/\\]main[/\\]index\.js$/.test(file)),
  "Independent main bundle missing",
);
assert.ok(
  files.every((file) =>
    /^[/\\](?:package\.json$|node_modules(?:[/\\]|$)|standalone(?:[/\\]out(?:[/\\]|$)|$))/.test(file),
  ),
  "Unexpected source or assets included in app archive",
);
assert.ok(!files.some((file) => /(^|[/\\])\.env($|\.)/.test(file)), "Environment file included in archive");
assert.ok(
  !files.some((file) => /(^|[/\\])(?:tests|\.cache|\.git)([/\\]|$)/.test(file)),
  "Development data included in archive",
);
const secrets = fs.existsSync(".env")
  ? Object.entries(require("dotenv").parse(fs.readFileSync(".env")))
      .filter(
        ([key, value]) =>
          !["ROUNDHOUSE_TWITCH_CLIENT_ID", "ROUNDHOUSE_YOUTUBE_CLIENT_ID", "ROUNDHOUSE_YOUTUBE_CLIENT_SECRET"].includes(
            key,
          ) && value.length > 8,
      )
      .map(([, value]) => value)
  : [];
const bytes = fs.readFileSync(archive);
const metadata = JSON.parse(asar.extractFile(archive, "package.json").toString());
assert.equal(metadata.main.replaceAll("\\", "/"), "standalone/out/main/index.js");
assert.equal(metadata.license, "MIT");
const allowedResources = new Set([
  "app.asar",
  "app.asar.unpacked",
  "elevate.exe",
  "icons",
  "licenses",
  "mpv",
  "native",
  "player",
  "README.md",
]);
assert.ok(
  fs.readdirSync(resources).every((name) => allowedResources.has(name)),
  "Unexpected packaged resources",
);
for (const value of secrets)
  assert.ok(!bytes.includes(Buffer.from(value)), "Private environment value found in archive");
for (const file of [
  "mpv/mpv.exe",
  "native/roundhouse_host.node",
  "player/ambient.lua",
  "README.md",
  "licenses/Roundhouse-MIT.txt",
  "licenses/THIRD_PARTY_NOTICES.md",
  "licenses/components/mpv-Copyright.txt",
  "licenses/components/daisyUI-MIT.txt",
  "licenses/components/Tailwind-CSS-MIT.txt",
  "licenses/components/Iconoir-MIT.txt",
  "licenses/components/Iconoir-SOURCES.md",
  "licenses/generated/NPM_NOTICES.md",
  "licenses/generated/Electron-LICENSE.txt",
])
  assert.ok(fs.existsSync(path.resolve("dist/win-unpacked/resources", file)), `Missing packaged resource: ${file}`);
for (const file of [
  "icons/Roundhouse-256.png",
  "icons/win/Roundhouse.ico",
  "icons/win/Roundhouse-Tray-Light.ico",
  "icons/win/Roundhouse-Tray-Dark.ico",
])
  assert.deepEqual(
    fs.readFileSync(path.resolve("dist/win-unpacked/resources", file)),
    fs.readFileSync(path.resolve("resources", file)),
    `Packaged icon differs from the current asset: ${file}`,
  );
assert.equal(
  fs.readFileSync("dist/win-unpacked/resources/licenses/Roundhouse-MIT.txt", "utf8"),
  fs.readFileSync("standalone/LICENSE", "utf8"),
);
assert.equal(
  fs.readFileSync("dist/win-unpacked/resources/licenses/THIRD_PARTY_NOTICES.md", "utf8"),
  fs.readFileSync("standalone/THIRD_PARTY_NOTICES.md", "utf8"),
);
assert.equal(
  fs.readFileSync("dist/win-unpacked/resources/licenses/components/Iconoir-MIT.txt", "utf8"),
  fs.readFileSync("standalone/licenses/Iconoir-MIT.txt", "utf8"),
);
assert.equal(
  fs.readFileSync("dist/win-unpacked/resources/licenses/components/Iconoir-SOURCES.md", "utf8"),
  fs.readFileSync("standalone/renderer/src/assets/ICON_SOURCES.md", "utf8"),
);
const npmNotices = fs.readFileSync("dist/win-unpacked/resources/licenses/generated/NPM_NOTICES.md", "utf8");
assert.ok(npmNotices.includes("## iconoir-react@7.12.1"), "Missing pinned Iconoir React notice");
assert.ok(
  npmNotices.includes(fs.readFileSync("node_modules/iconoir-react/LICENSE", "utf8").trim()),
  "Missing complete Iconoir React license",
);
assert.ok(fs.existsSync(path.resolve("dist/win-unpacked/LICENSES.chromium.html")), "Missing Chromium license notices");
assert.ok(fs.existsSync(path.resolve("dist/win-unpacked/LICENSE.electron.txt")), "Missing Electron license");
console.log(
  "PASS: Roundhouse bundles, component notices and player resources verified. Private configuration and development files excluded.",
);
