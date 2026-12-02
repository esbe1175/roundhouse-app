import test from "node:test";
import assert from "node:assert/strict";
import { syncOverlayFullscreen, syncVideoOverlay } from "../standalone/main/video-overlay.mjs";

function fixture() {
  const events = [];
  let focus = "owner",
    wasModal = false;
  const state = {
    owner: {
      visible: true,
      minimized: false,
      fullscreen: false,
      destroyed: false,
      zoom: 1.5,
      bounds: { x: 30, y: 40, width: 1200, height: 800 },
    },
    overlay: { visible: false, destroyed: false, zoom: 1, bounds: { x: 0, y: 0, width: 10, height: 10 } },
  };
  const window = (name) => ({
    isDestroyed: () => state[name].destroyed,
    isVisible: () => state[name].visible,
    isMinimized: () => state[name].minimized,
    isFullScreen: () => Boolean(state[name].fullscreen),
    isFocused: () => focus === name,
    getContentBounds: () => ({ ...state[name].bounds }),
    getBounds: () => ({ ...state[name].bounds }),
    getNativeWindowHandle: () => name,
    setBounds: (bounds) => {
      events.push({ name, action: "bounds" });
      state[name].bounds = { ...bounds };
    },
    showInactive: () => {
      events.push({ name, action: "showInactive" });
      state[name].visible = true;
    },
    hide: () => {
      events.push({ name, action: "hide" });
      state[name].visible = false;
    },
    focus: () => {
      events.push({ name, action: "focus" });
      focus = name;
    },
    webContents: {
      getZoomFactor: () => state[name].zoom,
      setZoomFactor: (zoom) => {
        events.push({ name, action: "zoom" });
        state[name].zoom = zoom;
      },
    },
  });
  const owner = window("owner"),
    overlay = window("overlay");
  const host = {
    overlayRegions: (handle, rects) => events.push({ action: "regions", handle, rects }),
    overlayFullscreen: (handle, fullscreen, force) => events.push({ action: "fullscreen", handle, fullscreen, force }),
  };
  return {
    events,
    state,
    owner,
    overlay,
    host,
    sync: (rects = [], modal = false) => {
      syncVideoOverlay({ owner, overlay, rects, modal, wasModal, host });
      wasModal = modal;
    },
    syncFullscreen: (force = false) => syncOverlayFullscreen({ owner, overlay, host, force }),
    count: (action) => events.filter((event) => event.action === action).length,
    lastRegion: () => events.filter((event) => event.action === "regions").at(-1).rects,
    lastFullscreen: () => events.filter((event) => event.action === "fullscreen").at(-1),
    setFocus: (name) => {
      focus = name;
    },
  };
}

const rail = [{ x: 10, y: 20, width: 600, height: 48 }];

test("an older loaded native component cannot spam fullscreen errors on hover", () => {
  const f = fixture();
  delete f.host.overlayFullscreen;
  f.state.owner.fullscreen = true;
  for (let hover = 0; hover < 20; hover++) {
    assert.doesNotThrow(() => f.sync(rail));
    assert.doesNotThrow(() => f.syncFullscreen(true));
    assert.doesNotThrow(() => f.sync([]));
  }
  assert.equal(f.count("regions"), 40);
  assert.equal(f.count("showInactive"), 1);
  assert.equal(f.count("hide"), 0);
});

test("hover shows controls by changing regions while the native overlay stays shown", () => {
  const f = fixture();
  f.sync();
  assert.deepEqual(f.lastRegion(), []);
  assert.equal(f.overlay.isVisible(), true, "The initial empty window is shown without activating it");
  assert.equal(f.owner.isFocused(), true);
  assert.equal(f.count("showInactive"), 1);
  assert.deepEqual(
    f.events.slice(-2).map((event) => event.action),
    ["regions", "showInactive"],
  );
  for (let hover = 0; hover < 30; hover++) {
    f.sync(rail);
    assert.deepEqual(f.lastRegion(), [15, 30, 900, 72]);
    f.sync([]);
    assert.deepEqual(f.lastRegion(), [], "Idle has no native paint or hit-test target");
  }
  assert.equal(f.count("showInactive"), 1, "Repeated hover never reopens the native window");
  assert.equal(f.count("hide"), 0, "Idle does not hide the native window");
  assert.equal(f.count("focus"), 0);
  assert.equal(f.count("bounds"), 1);
  assert.equal(f.count("zoom"), 1);
});

test("actual owner hide/minimize hides once and restore shows once without stealing focus", () => {
  const f = fixture();
  f.sync(rail);
  for (const reason of ["visible", "minimized"]) {
    f.state.owner[reason] = reason === "minimized";
    f.sync([]);
    assert.equal(f.overlay.isVisible(), false);
    assert.deepEqual(
      f.events.slice(-2).map((event) => event.action),
      ["regions", "hide"],
    );
    const hides = f.count("hide");
    f.sync([]);
    assert.equal(f.count("hide"), hides);
    f.state.owner[reason] = reason === "visible";
    f.sync(rail);
    assert.equal(f.overlay.isVisible(), true);
    assert.equal(f.owner.isFocused(), true);
  }
  assert.equal(f.count("hide"), 2);
  assert.equal(f.count("showInactive"), 3);
  assert.equal(f.count("focus"), 0);
});

test("modal activation and closure change focus without showing or hiding a visible overlay", () => {
  const f = fixture();
  f.sync();
  const modal = [{ x: 0, y: 0, width: 800, height: 500 }];
  f.sync(modal, true);
  assert.equal(f.overlay.isFocused(), true);
  assert.deepEqual(f.lastRegion(), [0, 0, 1200, 750]);
  f.sync(modal, true);
  assert.equal(f.count("focus"), 1, "Modal updates do not repeatedly activate the window");
  f.sync(rail);
  assert.equal(f.owner.isFocused(), true);
  assert.equal(f.count("focus"), 2);
  f.setFocus("overlay");
  f.sync([]);
  assert.equal(f.owner.isFocused(), true, "An empty overlay releases keyboard focus to its owner");
  assert.equal(f.count("focus"), 3);
  assert.equal(f.count("showInactive"), 1);
  assert.equal(f.count("hide"), 0);
});

test("owner geometry and zoom propagate once, and destroyed windows are ignored", () => {
  const f = fixture();
  f.sync(rail);
  f.state.owner.bounds = { x: 100, y: 150, width: 1600, height: 900 };
  f.state.owner.zoom = 2;
  f.sync(rail);
  assert.deepEqual(f.state.overlay.bounds, f.state.owner.bounds);
  assert.equal(f.state.overlay.zoom, 2);
  assert.deepEqual(f.lastRegion(), [20, 40, 1200, 96]);
  f.sync(rail);
  assert.equal(f.count("bounds"), 2);
  assert.equal(f.count("zoom"), 2);
  const calls = f.events.length;
  f.state.owner.destroyed = true;
  f.sync();
  assert.equal(f.events.length, calls);
  f.state.owner.destroyed = false;
  f.state.overlay.destroyed = true;
  f.sync();
  assert.equal(f.events.length, calls);
});

test("fullscreen shell policy is configured before revealing or activating native controls", () => {
  const f = fixture();
  f.state.owner.fullscreen = true;
  f.sync(rail);
  assert.deepEqual(f.events[0], { action: "fullscreen", handle: "overlay", fullscreen: true, force: false });
  assert.ok(
    f.events.findIndex((event) => event.action === "fullscreen") <
      f.events.findIndex((event) => event.action === "showInactive"),
  );
  assert.equal(f.owner.isFocused(), true);
  for (let hover = 0; hover < 20; hover++) {
    f.setFocus("overlay");
    f.sync(rail);
    assert.equal(f.overlay.isFocused(), true, "Interacting with a rail retains its active window");
    assert.equal(f.lastFullscreen().fullscreen, true, "A clicked overlay retains the owner's fullscreen shell policy");
    f.sync([]);
    assert.equal(f.owner.isFocused(), true, "An empty overlay returns focus to the fullscreen owner");
  }
  const beforeModal = f.events.length;
  f.sync([{ x: 0, y: 0, width: 1200, height: 800 }], true);
  assert.equal(f.overlay.isFocused(), true, "A newly opened modal can acquire focus within the active app");
  assert.deepEqual(
    f.events.slice(beforeModal).map((event) => event.action),
    ["fullscreen", "regions", "focus"],
    "Shell policy is applied before a modal's activation",
  );
  f.sync(rail);
  assert.equal(f.owner.isFocused(), true);
  assert.equal(f.lastFullscreen().fullscreen, true);
  assert.equal(f.count("showInactive"), 1, "Hover and modal interactions never re-show the overlay");
  assert.equal(f.count("hide"), 0);
});

test("fullscreen shell policy follows owner visibility, minimize/restore and fullscreen exit", () => {
  const f = fixture();
  f.state.owner.fullscreen = true;
  f.sync(rail);
  assert.equal(f.lastFullscreen().fullscreen, true);
  f.state.owner.minimized = true;
  const beforeMinimize = f.events.length;
  f.sync([]);
  assert.deepEqual(
    f.events.slice(beforeMinimize).map((event) => event.action),
    ["fullscreen", "regions", "hide"],
    "Minimizing clears fullscreen shell policy before hiding the overlay",
  );
  assert.equal(f.lastFullscreen().fullscreen, false);
  f.state.owner.minimized = false;
  f.sync(rail);
  assert.equal(f.lastFullscreen().fullscreen, true);
  f.state.owner.visible = false;
  f.sync([]);
  assert.equal(f.lastFullscreen().fullscreen, false);
  f.state.owner.visible = true;
  f.sync(rail);
  assert.equal(f.lastFullscreen().fullscreen, true);
  f.state.owner.fullscreen = false;
  f.sync(rail);
  assert.equal(f.lastFullscreen().fullscreen, false, "Leaving fullscreen removes the owned popup's fullscreen mark");
  assert.equal(f.count("focus"), 0, "Shell and visibility policy updates do not activate either window");
});

test("background overlay updates do not steal focus from another application", () => {
  const f = fixture();
  f.state.owner.fullscreen = true;
  f.setFocus("external");
  f.sync(rail);
  const modal = [{ x: 0, y: 0, width: 1200, height: 800 }];
  f.sync(modal, true);
  f.sync(modal, true);
  f.sync(rail);
  f.sync([]);
  assert.equal(f.count("focus"), 0, "Neither modal updates nor closure activate an app that has lost focus");
  assert.equal(f.lastFullscreen().fullscreen, true, "A shell mark does not require stealing foreground focus");
  f.setFocus("owner");
  f.sync(modal, true);
  assert.equal(f.overlay.isFocused(), true);
  f.setFocus("external");
  f.sync(modal, true);
  f.sync(modal, true);
  assert.equal(f.count("focus"), 1, "An existing modal does not repeatedly reclaim focus after an external switch");
});

test("forced shell refresh preserves visibility and focus and ignores destroyed windows", () => {
  const f = fixture();
  f.state.owner.fullscreen = true;
  f.setFocus("external");
  f.syncFullscreen(true);
  assert.deepEqual(f.events, [{ action: "fullscreen", handle: "overlay", fullscreen: true, force: true }]);
  assert.equal(f.overlay.isVisible(), false, "Explorer restart policy refresh does not reveal a hidden overlay");
  f.state.owner.minimized = true;
  f.syncFullscreen(true);
  assert.equal(f.lastFullscreen().fullscreen, false);
  assert.equal(f.count("showInactive"), 0);
  assert.equal(f.count("focus"), 0);
  assert.equal(f.count("bounds"), 0);
  assert.equal(f.count("regions"), 0);
  const calls = f.events.length;
  f.state.owner.destroyed = true;
  f.syncFullscreen(true);
  assert.equal(f.events.length, calls);
  f.state.owner.destroyed = false;
  f.state.overlay.destroyed = true;
  f.syncFullscreen(true);
  assert.equal(f.events.length, calls);
});
