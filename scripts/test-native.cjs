const { spawnSync } = require("node:child_process");
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
// This focused route uses hidden windows only: no MPV, desktop capture or focus.
const overlay = spawnSync(require("electron"), ["tests/native-overlay.cjs"], {
  env,
  stdio: "inherit",
  timeout: 15000,
});
if (overlay.status !== 0) {
  console.error(overlay.error || "Hidden overlay integration test failed");
  process.exit(overlay.status || 1);
}
if (env.ROUNDHOUSE_TEST_OVERLAY_ONLY === "1") process.exit(0);
for (const scale of ["1", "1.5"]) {
  const result = spawnSync(require("electron"), ["tests/native-host.cjs"], {
    env: { ...env, ROUNDHOUSE_TEST_SCALE: scale },
    stdio: "inherit",
    timeout: 30000,
  });
  if (result.status !== 0) {
    console.error(result.error || "Native integration test failed");
    process.exit(result.status || 1);
  }
}
const fullscreen = spawnSync(require("electron"), ["tests/fullscreen-visibility.cjs"], {
  env,
  stdio: "inherit",
  timeout: 30000,
});
if (fullscreen.status !== 0) {
  console.error(fullscreen.error || "Fullscreen visibility integration test failed");
  process.exit(fullscreen.status || 1);
}
