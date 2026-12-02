const { expect } = require("@playwright/test");
const assert = require("node:assert/strict");

module.exports = async ({ application, page, overlayPage, settingsDialog }) => {
  await expect(settingsDialog.getByText("Advanced MPV video", { exact: true })).toHaveCount(0);
  await expect(overlayPage.getByRole("button", { name: "Video enhancements", exact: true })).toHaveCount(0);
  const rejected = await page.evaluate(async () => {
    const results = [];
    for (const operation of [
      () => window.roundhouse.saveSettings({ videoEnhancementEnabled: true }),
      () => window.roundhouse.control("videoEnhancementEnabled", true),
    ]) {
      try {
        await operation();
        results.push(false);
      } catch {
        results.push(true);
      }
    }
    return results;
  });
  assert.deepEqual(rejected, [true, true], "Retired filter preferences and player operations are unavailable");
  const settings = await page.evaluate(() => window.roundhouse.settings());
  assert.equal(
    Object.keys(settings).some((key) => key.startsWith("videoEnhancement")),
    false,
  );
  assert.deepEqual(
    await application.evaluate(() =>
      global.standaloneFixtureCommands.filter(
        ({ command }) =>
          command?.[0] === "set_property" && /^(?:c?scale(?:-antiring)?|deband(?:-.+)?)$/.test(command[1]),
      ),
    ),
    [],
    "Playback retains MPV's original scaling and debanding",
  );
};
