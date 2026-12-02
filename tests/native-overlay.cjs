// Hidden Windows-only check of the production overlay HWND configuration.
// No MPV, desktop capture, fullscreen, focus or show calls are needed for these
// attributes or the owned HWND's explicit Windows Shell fullscreen policy.
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const path = require("node:path");

app.setPath("userData", path.resolve(".cache", `native-overlay-${process.pid}`));
let window, overlay;
const closeWindow = async (target) => {
  if (!target || target.isDestroyed()) return;
  await new Promise((resolve) => {
    target.once("closed", resolve);
    target.close();
  });
};
app.whenReady().then(async () => {
  let status = 0;
  try {
    const host = require("../native/build/Release/roundhouse_host.node");
    window = new BrowserWindow({
      width: 640,
      height: 480,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    overlay = new BrowserWindow({
      parent: window,
      ...window.getContentBounds(),
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      resizable: false,
      skipTaskbar: true,
      hasShadow: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    // Complete hidden renderer startup before configuring and tearing down the
    // HWNDs; ending the process during initial creation races Chromium cleanup.
    await Promise.all([window.loadURL("about:blank"), overlay.loadURL("about:blank")]);
    const parentHandle = window.getNativeWindowHandle();
    const overlayHandle = overlay.getNativeWindowHandle();
    const { width, height } = window.getContentBounds();
    const rails = [0, 0, width, 32, 0, height - 40, width, 40];
    const parentBefore = host.geometry(0, 0, parentHandle);
    const overlayBefore = host.geometry(0, 0, overlayHandle);
    assert.equal(parentBefore.overlayTransitionsDisabled, false, "main window is not configured as an overlay");
    assert.ok(
      Number.isInteger(host.taskbarCreatedMessage) &&
        host.taskbarCreatedMessage >= 0xc000 &&
        host.taskbarCreatedMessage <= 0xffff,
      "Explorer restart notification is a registered Windows message",
    );
    assert.equal(overlayBefore.overlayFullscreenConfigured, false, "A fresh HWND has no cached fullscreen policy");
    const readPolicy = () => {
      const geometry = host.geometry(20, 16, overlayHandle);
      return {
        configured: geometry.overlayFullscreenConfigured,
        fullscreen: geometry.overlayFullscreen,
        updates: geometry.overlayFullscreenUpdates,
        nonRude: geometry.overlayNonRude,
        topmost: geometry.topmost,
      };
    };
    const assertHidden = () => {
      assert.equal(window.isVisible(), false);
      assert.equal(overlay.isVisible(), false);
      assert.equal(window.isFocused(), false);
      assert.equal(overlay.isFocused(), false);
      assert.equal(window.isFullScreen(), false);
      assert.equal(overlay.isFullScreen(), false);
    };
    const configurePolicy = (fullscreen, force = false) => {
      assert.equal(
        host.overlayFullscreen(overlayHandle, fullscreen, force),
        true,
        "Windows Shell accepts the requested overlay policy",
      );
      assertHidden();
      const state = readPolicy();
      assert.equal(state.configured, true);
      assert.equal(state.fullscreen, fullscreen);
      assert.equal(state.nonRude, !fullscreen, "Ordinary overlays explicitly opt out of shell fullscreen heuristics");
      assert.equal(
        state.topmost,
        overlayBefore.topmost,
        "Fullscreen shell registration never makes the overlay topmost",
      );
      return state;
    };
    const ordinary = configurePolicy(false);
    assert.equal(ordinary.updates, 1);
    assert.deepEqual(configurePolicy(false), ordinary, "Repeated ordinary policy does not call the Shell again");
    const fullscreen = configurePolicy(true);
    assert.equal(fullscreen.updates, ordinary.updates + 1);
    assert.deepEqual(
      configurePolicy(true),
      fullscreen,
      "Repeated hover/region updates retain the cached fullscreen mark",
    );
    const refreshed = configurePolicy(true, true);
    assert.equal(
      refreshed.updates,
      fullscreen.updates + 1,
      "A forced refresh restores the explicit mark after Explorer restart",
    );
    const restored = configurePolicy(false);
    assert.equal(restored.updates, refreshed.updates + 1, "Leaving fullscreen clears the explicit mark");
    host.overlayRegions(overlayHandle, rails);
    const initial = host.geometry(20, 16, overlayHandle);
    assert.equal(initial.overlayTransitionsDisabled, true, "owned overlay has no native transitions");
    assert.equal(initial.contains, true, "top rail retains its input region");
    assert.equal(host.geometry(20, height - 20, overlayHandle).contains, true, "bottom rail retains its input region");
    assert.equal(host.geometry(20, 200, overlayHandle).contains, false, "video between rails stays click-through");
    host.overlayRegions(overlayHandle, rails);
    assert.equal(
      host.geometry(20, 16, overlayHandle).overlayTransitionsDisabled,
      true,
      "repeated regions preserve setting",
    );
    host.overlayRegions(overlayHandle, []);
    assert.equal(host.geometry(20, 16, overlayHandle).contains, false, "hidden rail removes its input region");
    assert.equal(
      host.geometry(20, 16, overlayHandle).overlayTransitionsDisabled,
      true,
      "empty region retains no-animation setting",
    );
    assert.deepEqual(
      readPolicy(),
      restored,
      "Region and hover changes preserve cached shell policy without repeated COM calls",
    );
    assert.equal(
      host.geometry(0, 0, parentHandle).overlayTransitionsDisabled,
      parentBefore.overlayTransitionsDisabled,
      "main window animation policy is unchanged",
    );
    for (const key of [
      "overlayFullscreenConfigured",
      "overlayFullscreen",
      "overlayFullscreenUpdates",
      "overlayNonRude",
      "topmost",
    ])
      assert.equal(host.geometry(0, 0, parentHandle)[key], parentBefore[key], `Owner ${key} remains unchanged`);
    assertHidden();
    console.log(
      "PASS hidden native overlay: cached/forced fullscreen shell policy, DWM transitions, parent/focus unchanged, rail clipping intact",
    );
  } catch (error) {
    console.error(error);
    status = 1;
  } finally {
    // Let the child close before its owner, then finish that event-loop turn
    // before requesting process exit rather than forcing both destroys at once.
    await closeWindow(overlay);
    await closeWindow(window);
    await new Promise((resolve) => setImmediate(resolve));
    app.exit(status);
  }
});
