// Playwright normally disables Electron/Chromium's production occlusion policy.
// Keep that policy for this isolated fixture so an owned modal can expose a
// parent-renderer RAF deadlock instead of hiding it behind test-only switches.
const { app } = require("electron");

if (app && process.env.ROUNDHOUSE_TEST_REAL_OCCLUSION === "1") {
  const masked = new Set([
    "disable-background-timer-throttling",
    "disable-backgrounding-occluded-windows",
    "disable-renderer-backgrounding",
  ]);
  const append = app.commandLine.appendSwitch.bind(app.commandLine);
  global.standaloneFixtureSuppressedOcclusionSwitches = [];
  for (const name of masked) app.commandLine.removeSwitch(name);
  app.commandLine.appendSwitch = (name, value) => {
    if (masked.has(name)) global.standaloneFixtureSuppressedOcclusionSwitches.push(name);
    else append(name, value);
  };
}
