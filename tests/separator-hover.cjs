const { expect } = require("@playwright/test");
const assert = require("node:assert/strict");

// Chromium can keep :hover latched after a native HWND receives the pointer.
// Update only the real player's mocked OS coordinates after establishing DOM
// hover, so a synthetic DOM mouseleave cannot accidentally hide the regression.
module.exports = async ({ app, page }) => {
  await page.evaluate(() => {
    window.standaloneFixtureSeparatorTrace = [];
    window.standaloneFixtureSeparatorEventCount = 0;
    window.addEventListener("roundhouse:native-pointermove", (event) => {
      window.standaloneFixtureSeparatorEventCount++;
      window.standaloneFixtureSeparatorTrace.push({ at: performance.now(), event: event.detail });
      if (window.standaloneFixtureSeparatorTrace.length > 20) window.standaloneFixtureSeparatorTrace.shift();
    });
  });
  const nativeCenter = await page.locator(".rh-video").first().boundingBox();
  const moveNative = (point) =>
    app.evaluate(({ BrowserWindow }, location) => {
      const main = BrowserWindow.fromId(global.standaloneFixtureMainId);
      const content = main.getContentBounds(),
        zoom = main.webContents.getZoomFactor();
      global.standaloneFixtureCursor = { x: content.x + location.x * zoom, y: content.y + location.y * zoom };
      global.standaloneFixtureSeparatorRequested = { location, zoom, content, at: performance.now() };
    }, point);
  const main = page.getByRole("separator", { name: "Main stream size", exact: true });
  const chat = page.getByRole("separator", { name: "Chat width", exact: true });
  const companion = page.getByRole("separator", { name: /^Size between/ }).first();
  for (const divider of [main, chat, companion]) {
    await expect(divider).toBeVisible();
    await moveNative({ x: nativeCenter.x + nativeCenter.width / 2, y: nativeCenter.y + nativeCenter.height / 2 });
    await expect(divider).toHaveAttribute("data-hovered", "false");
    await page.waitForTimeout(130);
    const inactive = await divider.evaluate((node) => getComputedStyle(node).backgroundColor);
    const box = await divider.boundingBox();
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    // A return to the same sampled point can generate no Player notification.
    // Hold only this isolated fixture's player relay briefly to force that path;
    // the fresh named pointer operation still reads the genuine mocked OS point.
    const eventsBefore = await page.evaluate(() => window.standaloneFixtureSeparatorEventCount);
    await app.evaluate(() => {
      global.standaloneFixtureHoldPointerRelay = true;
    });
    try {
      await moveNative(point);
      await page.mouse.move(point.x, point.y);
      await expect(divider).toHaveAttribute("data-hovered", "true");
      await page.evaluate(() => document.activeElement.blur());
      await moveNative({ x: nativeCenter.x + nativeCenter.width / 2, y: nativeCenter.y + nativeCenter.height / 2 });
      await expect(divider).toHaveAttribute("data-hovered", "false");
      assert.equal(
        await page.evaluate(() => window.standaloneFixtureSeparatorEventCount),
        eventsBefore,
        "Fast same-coordinate return is handled even without a fresh player pointer notification",
      );
    } finally {
      await app.evaluate(() => {
        global.standaloneFixtureHoldPointerRelay = false;
      });
    }
    assert.equal(
      await divider.evaluate((node) => node.matches(":hover")),
      true,
      "Native-only pointer regression retains Chromium's stale hover state",
    );
    await expect.poll(() => divider.evaluate((node) => getComputedStyle(node).backgroundColor)).toBe(inactive);
  }
  await app.evaluate(() => {
    global.standaloneFixtureCursor = { x: -10000, y: -10000 };
  });
  console.log(
    "PASS: main, chat and companion separator hover clears on native-only pointer movement with Chromium hover still latched.",
  );
};
