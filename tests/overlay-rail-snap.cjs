const assert = require("node:assert/strict");
const { expect } = require("@playwright/test");

// Check actual production CSS through reveal/hide frames, including the child
// document and anchor ancestors. Native window show/hide is covered separately.
module.exports = async ({ page, overlay }) => {
  await overlay.evaluate(() => {
    window.fixtureRailFrames = [];
    const selectors = [
      "html",
      "body",
      ".rh-main-tile.rh-video-overlay-anchor",
      ".rh-other-tile.rh-video-overlay-anchor",
      ".rh-watch-heading",
      ".rh-video-controls",
      ".rh-other-heading",
    ];
    const sample = () => {
      window.fixtureRailFrames.push({
        animations: document.getAnimations().length,
        nodes: selectors.map((selector) => {
          const node = document.querySelector(selector),
            style = getComputedStyle(node),
            rect = node.getBoundingClientRect();
          return {
            selector,
            box: [rect.x, rect.y, rect.width, rect.height],
            opacity: style.opacity,
            visibility: style.visibility,
            transform: style.transform,
            translate: style.translate,
            scale: style.scale,
            transition: style.transitionDuration,
            animation: style.animationName,
          };
        }),
      });
      if (window.fixtureRailFrames.length < 32) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  for (let cycle = 0; cycle < 3; cycle++) {
    for (const inside of [false, true]) {
      await page.evaluate(
        (inside) =>
          window.dispatchEvent(
            new PointerEvent("pointermove", {
              clientX: inside ? 400 : -1000,
              clientY: inside ? 350 : -1000,
            }),
          ),
        inside,
      );
      await expect(page.locator(".rh-stage")).toHaveAttribute("data-controls-visible", String(inside));
      await page.waitForTimeout(50);
    }
  }
  await expect.poll(() => overlay.evaluate(() => window.fixtureRailFrames.length)).toBe(32);
  const frames = await overlay.evaluate(() => window.fixtureRailFrames);
  for (const frame of frames) {
    assert.equal(frame.animations, 0, "No CSS animation starts during control reveal or hide");
    for (const node of frame.nodes) {
      assert.ok(["0", "1"].includes(node.opacity), `${node.selector} changes opacity in one step`);
      assert.equal(node.transform, "none");
      assert.equal(node.translate, "none");
      assert.equal(node.scale, "none");
      assert.equal(node.transition, "0s");
      assert.equal(node.animation, "none");
    }
  }
  for (const first of frames[0].nodes) {
    const nodes = frames.map((frame) => frame.nodes.find((node) => node.selector === first.selector));
    assert.equal(
      new Set(nodes.map((node) => JSON.stringify(node.box))).size,
      1,
      `${first.selector} never shifts or shrinks`,
    );
    if (first.selector.startsWith(".rh-")) {
      assert.ok(
        nodes.some((node) => node.visibility === "hidden"),
        `${first.selector}: hidden phase sampled`,
      );
      assert.ok(
        nodes.some((node) => node.visibility === "visible"),
        `${first.selector}: visible phase sampled`,
      );
    }
  }
  console.log("Production CSS: 32 reveal/hide frames retain fixed rail/ancestor geometry without fade or slide");
};
