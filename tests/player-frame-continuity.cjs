const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { expect } = require("@playwright/test");

// Observe actual DWM pixels while unrelated chat/control updates arrive. A
// steady source makes a transient black native surface distinguishable from
// video content, without retaining any additional desktop screenshots.
module.exports = async ({ app, page, overlayPage, capture, wakeViewer, points, incoming }) => {
  const phases = [];
  const controls = overlayPage.getByRole("toolbar", { name: "Playback controls", includeHidden: true });
  const stage = page.locator(".rh-stage");
  const video = await stage.boundingBox();
  const center = { x: video.x + video.width * 0.8, y: video.y + video.height * 0.5 };
  const mutations = () =>
    app.evaluate(() =>
      (global.standaloneFixtureHostHandles || [])
        .map(({ id, native }) => ({
          id,
          ...native.geometry(),
        }))
        .filter((host) => host.width > 0),
    );
  const setQuality = async (value) => {
    // Each measured phase deliberately leaves the native cursor outside. Wake
    // both pointer sources before setup instead of racing that exit sample.
    await wakeViewer();
    const label =
      value === "auto"
        ? "Auto"
        : await page.evaluate(
            ({ id, value }) =>
              window.standaloneFixtureStates[id].qualities.find((quality) => String(quality.id) === value).label,
            { id: await page.locator(".rh-main-tile").getAttribute("data-stream-id"), value },
          );
    const selector = controls.getByRole("combobox", { name: "Video quality", exact: true });
    await selector.focus();
    await expect(selector).toBeFocused();
    await selector.click();
    await overlayPage
      .getByRole("listbox", { name: "Video quality", exact: true })
      .getByRole("option", { name: label, exact: true })
      .click();
    await expect(selector).toHaveAttribute("data-value", value);
    await page.waitForTimeout(2000);
  };
  for (const [label, quality] of [
    ["auto", "auto"],
    ["fixed", "0"],
  ]) {
    await setQuality(quality);
    await page.evaluate(() => document.activeElement.blur());
    await overlayPage.evaluate(() => document.activeElement.blur());
    await app.evaluate(() => {
      global.standaloneFixtureNativeBounds = [];
    });
    const before = await mutations();
    const loadsBefore = await app.evaluate(
      () => global.standaloneFixtureCommands.filter((item) => item.command[0] === "loadfile").length,
    );
    const samplesPromise = capture({
      app,
      page,
      points,
      frames: 32,
      intervalMs: 70,
      auditOutput: path.resolve(".cache", `player-frame-bad-${label}.png`),
    });
    const activityPromise = (async () => {
      for (let index = 0; index < 22; index++) {
        incoming(index, label);
        if (index === 0 || index === 5) await page.mouse.move(center.x + (index % 2), center.y);
        await page.waitForTimeout(65);
      }
      // The native pointer relay exercises the idle path without creating a
      // Chromium mouseleave, matching a real mouse moving into a video HWND.
      await app.evaluate(() => {
        global.standaloneFixtureCursor = { x: -10000, y: -10000 };
      });
    })();
    const [samples] = await Promise.all([samplesPromise, activityPromise]);
    const calls = await app.evaluate(() => global.standaloneFixtureNativeBounds);
    const after = await mutations();
    const loadsAfter = await app.evaluate(
      () => global.standaloneFixtureCommands.filter((item) => item.command[0] === "loadfile").length,
    );
    const nativeUpdates = after.map((host) => {
      const previous = before.find((item) => item.id === host.id);
      return {
        id: host.id,
        ...Object.fromEntries(
          ["positionUpdates", "regionUpdates", "visibilityUpdates", "paintCount", "eraseCount", "suppressedErases"].map(
            (key) => [
              key,
              Number.isFinite(host[key]) && Number.isFinite(previous?.[key]) ? host[key] - previous[key] : null,
            ],
          ),
        ),
      };
    });
    const last = new Map();
    let duplicates = 0;
    for (const call of calls) {
      const signature = JSON.stringify(call.args);
      if (last.get(call.host) === signature) duplicates++;
      last.set(call.host, signature);
    }
    const invalidFrames = samples.frames.filter((frame) =>
      Object.values(frame.pixels).some((pixel) => Math.max(...pixel) < 100),
    );
    phases.push({
      label,
      nativeCalls: calls.length,
      duplicates,
      invalidFrames: invalidFrames.length,
      nativeUpdates,
      duplicateUpdates: calls.filter((call) => call.duplicate).map((call) => call.updates),
      playbackLoads: loadsAfter - loadsBefore,
      frames: samples.frames.map((frame) => ({
        at: frame.at,
        pixels: frame.pixels,
        ownedWindows: frame.ownedWindows,
        points: frame.points,
        viewport: frame.viewport,
        ownPixels: frame.ownPixels,
      })),
    });
    fs.writeFileSync(path.resolve(".cache", "player-frame-continuity.json"), JSON.stringify(phases, null, 2));
    if (process.env.ROUNDHOUSE_TEST_FRAME_AUDIT !== "1")
      assert.equal(
        invalidFrames.length,
        0,
        `${label} playback retains each steady-color native stream across chat/control updates`,
      );
    assert.equal(loadsAfter, loadsBefore, `${label} steady-frame phase is not interrupted by a quality restart`);
  }
  fs.writeFileSync(path.resolve(".cache", "player-frame-continuity.json"), JSON.stringify(phases, null, 2));
  console.log(
    "Player frame continuity:",
    phases.map(({ label, nativeCalls, duplicates, invalidFrames }) => ({
      label,
      nativeCalls,
      duplicates,
      invalidFrames,
    })),
  );
  if (process.env.ROUNDHOUSE_TEST_FRAME_AUDIT !== "1")
    for (const phase of phases)
      for (const update of phase.duplicateUpdates)
        for (const key of ["positionUpdates", "regionUpdates", "visibilityUpdates"])
          assert.equal(
            update[key],
            0,
            `${phase.label} identical native arguments produce no ${key} during chat/control updates`,
          );
  await setQuality("auto");
};
