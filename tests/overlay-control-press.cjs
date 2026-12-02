const { expect } = require("@playwright/test");
const assert = require("node:assert/strict");

// Exercise the actual portal press/release path while Windows temporarily
// reports neither owner document focused. The parent must keep its input
// regions until release, including beyond the normal idle deadline.
module.exports = async ({ page, overlayPage, button, regions, actionCount }) => {
  const box = await button.boundingBox();
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const before = await actionCount();
  await overlayPage.evaluate(() => {
    window.standaloneFixtureFocusDescriptor = Object.getOwnPropertyDescriptor(document, "hasFocus");
    Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
  });
  let held = false;
  try {
    await overlayPage.mouse.move(point.x, point.y);
    await overlayPage.mouse.down();
    held = true;
    await page.evaluate(() => {
      document.dispatchEvent(new MouseEvent("mouseleave"));
      window.dispatchEvent(new Event("blur"));
    });
    await page.waitForTimeout(2150);
    await expect(page.locator(".rh-stage")).toHaveAttribute("data-controls-visible", "true");
    await expect(button).toBeVisible();
    assert.equal(await button.evaluate((node) => !!node.closest("[inert]")), false);
    const active = await regions();
    assert.ok(
      active.some(
        (rect) =>
          point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height,
      ),
      "Pressed control remains in an active native overlay region",
    );
    assert.equal(await actionCount(), before, "A held press has not invoked its click action");
    await overlayPage.mouse.up();
    held = false;
    await expect.poll(actionCount).toBe(before + 1);
    await page.waitForTimeout(80);
    assert.equal(await actionCount(), before + 1, "Release invokes the real action exactly once");
  } finally {
    if (held) await overlayPage.mouse.up().catch(() => {});
    await overlayPage.evaluate(() => {
      const descriptor = window.standaloneFixtureFocusDescriptor;
      if (descriptor) Object.defineProperty(document, "hasFocus", descriptor);
      else delete document.hasFocus;
      delete window.standaloneFixtureFocusDescriptor;
    });
  }
};
