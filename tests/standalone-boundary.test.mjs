import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve, relative } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const app = resolve(root, "standalone");
async function sources(directory) {
  const files = [];
  for (const item of await readdir(directory, { withFileTypes: true })) {
    if (item.name === "out") continue;
    const path = resolve(directory, item.name);
    if (item.isDirectory()) files.push(...await sources(path));
    else if (/\.(?:mjs|js|jsx|scss|css|html)$/.test(item.name)) files.push(path);
  }
  return files;
}

test("the independent application imports only its own source and generic libraries", async () => {
  for (const path of await sources(app)) {
    const source = await readFile(path, "utf8");
    for (const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*|\brequire\s*\()['"]([^'"]+)['"]/g)) {
      const specifier = match[1];
      if (!specifier.startsWith(".")) continue;
      const target = resolve(dirname(path), specifier.split("?")[0]);
      const name = relative(root, target).replaceAll("\\", "/");
      assert.match(
        name,
        /^(?:standalone|native|resources)\//i,
        `Import outside the application and its resources in ${relative(root, path)}: ${specifier}`,
      );
    }
  }
});

test("the default package points to the independent app and its own source license", async () => {
  const packageInfo = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
  const independent = JSON.parse(await readFile(resolve(app, "package.json"), "utf8"));
  assert.equal(packageInfo.main, "./standalone/out/main/index.js");
  assert.equal(packageInfo.license, "MIT");
  assert.equal(independent.license, "MIT");
  const license = await readFile(resolve(app, "LICENSE"), "utf8");
  assert.match(license, /^MIT License/);
  assert.equal(await readFile(resolve(root, "LICENSE"), "utf8"), license);
  assert.match(packageInfo.scripts.build, /standalone\/electron\.vite\.config\.mjs/);
  assert.equal(packageInfo.scripts["test:desktop"], "node tests/standalone-desktop.cjs");
});
