import test from "node:test";
import assert from "node:assert/strict";
import { ACCENT_DEFAULT, ACCENT_PRESETS, accentForeground, isAccentColor } from "../standalone/shared/accent.mjs";
import { APP_THEME } from "../standalone/shared/theme.mjs";

test("accent colors accept exact RGB hex without CSS expressions or alpha channels", () => {
  for (const color of ["#000000", "#ffffff", "#Ab12Cd", ACCENT_DEFAULT]) assert.equal(isAccentColor(color), true);
  for (const color of [
    null,
    undefined,
    123,
    {},
    [],
    "red",
    "#fff",
    "#000000ff",
    "#12345g",
    " #123456",
    "#123456\n",
    "#000000;--bg-primary:red",
    "var(--black)",
  ]) {
    assert.equal(isAccentColor(color), false, String(color));
  }
});

test("every preset is valid and the green reset matches the application default", () => {
  assert.equal(ACCENT_DEFAULT, APP_THEME["--text-accent"]);
  assert.equal(ACCENT_PRESETS[0].color, ACCENT_DEFAULT);
  assert.deepEqual(
    ACCENT_PRESETS.map(({ name }) => name),
    ["Green", "Blue", "Purple", "Amber", "Coral", "White"],
  );
  assert.ok(ACCENT_PRESETS.every(({ color }) => isAccentColor(color)));
});

test("accent foreground keeps dark, light, saturated and threshold colors readable", () => {
  const dark = APP_THEME["--black"];
  const light = APP_THEME["--white"];
  assert.equal(accentForeground("#000000"), light);
  assert.equal(accentForeground("#ffffff"), dark);
  assert.equal(accentForeground("#ff0000"), dark);
  assert.equal(accentForeground("#00ff00"), dark);
  assert.equal(accentForeground("#0000ff"), light);
  assert.equal(accentForeground("#757575"), light);
  assert.equal(accentForeground("#767676"), dark);
  assert.equal(accentForeground("#FFFFFF"), dark);
  assert.equal(accentForeground("invalid"), accentForeground(ACCENT_DEFAULT));
});
