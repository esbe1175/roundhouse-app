import test, { after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";

const hook = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "electron"
      ? { url: "roundhouse-playback-test:electron", shortCircuit: true }
      : next(specifier, context);
  },
  load(url, context, next) {
    return url === "roundhouse-playback-test:electron"
      ? {
          format: "module",
          source: "export const BrowserWindow=class {}; export const session={};",
          shortCircuit: true,
        }
      : next(url, context);
  },
});
const { TwitchPlaybackAuth, TWITCH_WEBSITE_CLIENT_ID, TWITCH_PLAYBACK_PARTITION } =
  await import("../standalone/main/services/twitch-playback-auth.mjs");
after(() => hook.deregister());
const settle = () => new Promise(setImmediate);
const info = (extras = {}) => ({ user_id: "42", client_id: TWITCH_WEBSITE_CLIENT_ID, expires_in: 7200, ...extras });
const SESSION_AGENT = "Mozilla/5.0 FixtureBrowser/1.0";
const CAPTURED_AGENT = "Mozilla/5.0 FixtureDesktop/1.0";

function fixture(context, options = {}) {
  const state = {
    now: 100000,
    cookies: [{ name: "auth-token", domain: ".twitch.tv", value: "website-token" }],
    requests: [],
    windows: [],
    notifications: [],
    timers: [],
    clears: [],
    flushes: [],
    ...options.state,
  };
  const account = { user: { id: "42" }, generation: 0, credentials: { access_token: "roundhouse-helix-token" } };
  const cookies = Object.assign(new EventEmitter(), {
    get: async (filter) => {
      assert.deepEqual(filter, { url: "https://www.twitch.tv/", name: "auth-token" });
      return state.cookies;
    },
    flushStore: async () => {
      state.flushes.push("cookies");
      if (options.flush) await options.flush(state);
    },
  });
  const browserSession = {
    cookies,
    getUserAgent: () => state.userAgent ?? SESSION_AGENT,
    flushStorageData: () => state.flushes.push("storage"),
    clearStorageData: async () => {
      state.clears.push("storage");
      state.cookies = [];
    },
    clearCache: async () => state.clears.push("cache"),
    setPermissionRequestHandler: (callback) => (state.permission = callback),
    webRequest: {
      onBeforeSendHeaders: (filter, listener) => {
        assert.deepEqual(filter, { urls: ["https://gql.twitch.tv/*"] });
        state.headerListener = listener;
      },
    },
  };
  const createWindow = (settings) => {
    const window = new EventEmitter();
    const webContents = Object.assign(new EventEmitter(), {
      id: state.windows.length + 1,
      getURL: () => window.url,
      setWindowOpenHandler: (callback) => (window.openHandler = callback),
      setAudioMuted: (muted) => (window.muted = muted),
    });
    Object.assign(window, {
      settings,
      webContents,
      destroyed: false,
      focusCount: 0,
      showCount: 0,
      isDestroyed: () => window.destroyed,
      focus: () => window.focusCount++,
      show: () => window.showCount++,
      close: () => {
        if (!window.destroyed) {
          window.emit("close", { preventDefault() {} });
          window.destroyed = true;
          window.emit("closed");
        }
      },
      loadURL: async (url) => {
        window.url = url;
        if (options.load) await options.load(window, state);
      },
    });
    state.windows.push(window);
    return window;
  };
  const auth = new TwitchPlaybackAuth({
    account,
    createWindow,
    getSession: () => browserSession,
    notify: (snapshot) => state.notifications.push(snapshot),
    now: () => state.now,
    schedule: (callback, ms) => {
      const timer = { callback, ms, cancelled: false };
      state.timers.push(timer);
      return timer;
    },
    unschedule: (timer) => (timer.cancelled = true),
    validateToken:
      options.validateToken ||
      (async (token, signal) => {
        state.requests.push({ token, signal });
        return info();
      }),
  });
  context.after(() => auth.dispose());
  return { auth, account, state, browserSession };
}

test("website token validates independently of Helix OAuth, persists only in isolated cookies and exposes a safe snapshot", async (context) => {
  const { auth, state } = fixture(context);
  assert.equal(TWITCH_PLAYBACK_PARTITION, "persist:roundhouse-standalone-twitch-playback");
  assert.equal((await auth.initialize()).connected, true);
  assert.equal(await auth.token(), "website-token");
  assert.deepEqual(
    state.requests.map((row) => row.token),
    ["website-token"],
  );
  assert.deepEqual(auth.snapshot(), { connected: true, status: "connected", error: null });
  assert.equal(JSON.stringify([auth.snapshot(), state.notifications]).includes("website-token"), false);
  assert.equal(JSON.stringify([auth.snapshot(), state.notifications]).includes("roundhouse-helix-token"), false);
  assert.equal(state.timers.at(-1).ms, 3600000);
});

test("default verification uses main fetch with OAuth authorization and cannot forward website cookies", async (context) => {
  const previousFetch = globalThis.fetch;
  const { auth, state } = fixture(context);
  delete auth.validateToken;
  // Instantiate the real default request path while retaining the fixture session.
  const defaultAuth = new TwitchPlaybackAuth({
    account: auth.account,
    getSession: () => auth.websiteSession,
    now: () => state.now,
    schedule: () => ({ unref() {} }),
    unschedule: () => {},
  });
  context.after(() => {
    globalThis.fetch = previousFetch;
    defaultAuth.dispose();
  });
  globalThis.fetch = async (url, settings) => {
    assert.equal(url, "https://id.twitch.tv/oauth2/validate");
    assert.equal(settings.headers.Authorization, "OAuth website-token");
    assert.equal(settings.credentials, "omit");
    assert.equal(settings.redirect, "error");
    assert.equal(settings.cache, "no-store");
    return new Response(JSON.stringify(info()), { status: 200 });
  };
  assert.equal(await defaultAuth.token(), "website-token");
});

test("foreign identity, Roundhouse app token, invalid expiry and malformed/foreign cookies never authorize playback", async (context) => {
  for (const result of [
    info({ user_id: "43" }),
    info({ client_id: "roundhouse-client" }),
    info({ user_id: "43", expires_in: 0 }),
    info({ client_id: "roundhouse-client", expires_in: 0 }),
    info({ expires_in: -1 }),
    info({ expires_in: null }),
    info({ expires_in: "0" }),
    info({ expires_in: 0.5 }),
    info({ expires_in: Infinity }),
    info({ expires_in: 1e20 }),
  ]) {
    const { auth } = fixture(context, { validateToken: async () => result });
    assert.equal(await auth.token(), null);
    assert.equal(auth.snapshot().connected, false);
    assert.equal(auth.snapshot().status, "error");
  }
  for (const cookie of [
    { name: "auth-token", value: "website-token", domain: "twitch.tv.evil.example" },
    { name: "auth-token", value: "website-token\r\nX-Cookie:bad", domain: ".twitch.tv" },
    { name: "auth-token", value: "website-token", domain: ".twitch.tv", expirationDate: 1 },
    { name: "auth-token", value: "", domain: ".twitch.tv" },
  ]) {
    const { auth, state } = fixture(context, { state: { cookies: [cookie] } });
    assert.equal(await auth.token(), null);
    assert.equal(state.requests.length, 0);
  }
});

test("valid website tokens with no advertised expiry complete login and stay bounded by cookie expiry and hourly validation", async (context) => {
  const { auth, state, browserSession } = fixture(context, {
    state: { cookies: [] },
    validateToken: async (token) => {
      state.requests.push({ token });
      return info({ expires_in: 0 });
    },
  });
  const pending = auth.login();
  await settle();
  const window = state.windows[0];
  assert.equal(window.destroyed, false);
  window.url = "https://www.twitch.tv/";
  state.cookies = [{ name: "auth-token", domain: ".twitch.tv", value: "website-token", expirationDate: 8000 }];
  browserSession.cookies.emit("changed", {}, state.cookies[0], "explicit", false);
  await settle();
  await state.timers
    .filter((timer) => !timer.cancelled && timer.ms === 1500)
    .at(-1)
    .callback();
  assert.deepEqual(await pending, { connected: true, status: "connected", error: null });
  assert.equal(window.destroyed, true, "Successful website login never leaves the homepage open indefinitely");
  assert.equal(await auth.token(), "website-token");
  assert.equal(state.timers.at(-1).ms, 3600000);
  const requests = state.requests.length;
  state.now += 3600000;
  assert.equal(await auth.token(), "website-token");
  assert.equal(state.requests.length, requests + 1, "Zero does not skip hourly validation");
  auth.validateToken = async () => {
    throw Object.assign(new Error("private website-token"), { status: 401 });
  };
  await state.timers.at(-1).callback();
  await settle();
  assert.equal(auth.snapshot().connected, false);
  assert.equal(await auth.token(), null);

  const shorter = fixture(context, {
    state: { cookies: [{ name: "auth-token", domain: ".twitch.tv", value: "website-token", expirationDate: 110 }] },
    validateToken: async () => info({ expires_in: 0 }),
  });
  assert.equal(await shorter.auth.token(), "website-token");
  assert.equal(shorter.state.timers.at(-1).ms, 10000);
  shorter.state.now = 110001;
  assert.equal(await shorter.auth.token(), null, "Cookie expiry still ends a token with no advertised expiry");

  const sessionCookie = fixture(context, { validateToken: async () => info({ expires_in: 0 }) });
  assert.equal(await sessionCookie.auth.token(), "website-token");
  sessionCookie.state.now += 3600000;
  sessionCookie.auth.validateToken = async () => {
    throw new Error("offline");
  };
  await assert.rejects(sessionCookie.auth.token(), { code: "NETWORK" });
  assert.equal(
    sessionCookie.auth.snapshot().connected,
    true,
    "A temporary failed freshness check does not invent provider token expiry",
  );
  assert.equal(sessionCookie.state.timers.at(-1).ms, 300000);
  sessionCookie.auth.validateToken = async () => info({ expires_in: 0 });
  assert.equal(await sessionCookie.auth.token(), "website-token", "Retry validates the existing cookie without login");
});

test("hourly and cookie-expiry validation coalesce, and revoked tokens stop authorizing", async (context) => {
  const { auth, state } = fixture(context);
  await auth.initialize();
  state.now += 3600000;
  await Promise.all([auth.token(), auth.token(), auth.validate()]);
  assert.equal(state.requests.length, 2);
  auth.validateToken = async () => {
    throw Object.assign(new Error("secret website-token"), { status: 401 });
  };
  await state.timers.at(-1).callback();
  await settle();
  assert.equal(auth.snapshot().connected, false);
  assert.equal(auth.snapshot().error.includes("website-token"), false);
  assert.equal(await auth.token(), null);
  const shorter = fixture(context, {
    state: { cookies: [{ name: "auth-token", domain: ".twitch.tv", value: "website-token", expirationDate: 110 }] },
  });
  await shorter.auth.initialize();
  assert.equal(shorter.state.timers.at(-1).ms, 10000);
  shorter.state.now = 110001;
  assert.equal(await shorter.auth.token(), null);
});

test("network failures surface sanitized errors without copying token-bearing upstream details", async (context) => {
  const { auth } = fixture(context, {
    validateToken: async () => {
      throw new Error("network request OAuth website-token and private detail");
    },
  });
  await assert.rejects(
    auth.token(),
    (error) =>
      error.code === "NETWORK" && !error.message.includes("website-token") && !error.message.includes("private"),
  );
  assert.equal(auth.snapshot().error.includes("website-token"), false);
  const limited = fixture(context, {
    validateToken: async () => {
      throw Object.assign(new Error("website-token"), { status: 429 });
    },
  });
  await assert.rejects(limited.auth.token(), (error) => error.code === "RATE_LIMIT" && error.status === 429);
  const expired = fixture(context, { validateToken: async () => info({ expires_in: 1 }) });
  await expired.auth.initialize();
  expired.state.now += 1001;
  expired.auth.validateToken = async () => {
    throw new Error("Temporary network failure");
  };
  await assert.rejects(expired.auth.token(), { code: "NETWORK" });
  assert.equal(
    expired.state.timers.at(-1).ms,
    300000,
    "An expired cookie validation failure never spins a one-millisecond retry loop",
  );
});

test("temporary validation failures do not claim cookie revocation, and remain blocked until a successful retry", async (context) => {
  for (const status of [400, 403, 429, 500, 503]) {
    const { auth, state } = fixture(context, { validateToken: async () => info({ expires_in: 0 }) });
    await auth.initialize();
    state.now += 86400000;
    auth.validateToken = async () => {
      throw Object.assign(new Error("private website-token upstream body"), { status });
    };
    await assert.rejects(auth.token(), { code: status === 429 ? "RATE_LIMIT" : "NETWORK", status });
    assert.equal(auth.snapshot().connected, true);
    assert.equal(auth.snapshot().error.includes("expired"), false);
    assert.equal(auth.snapshot().error.includes("website-token"), false);
    assert.equal(state.timers.at(-1).ms, 300000);
    assert.equal(state.windows.length, 0);
    auth.validateToken = async () => info({ expires_in: 0 });
    assert.equal(await auth.token(), "website-token");
    assert.equal(auth.snapshot().error, null);
    auth.validateToken = async () => {
      throw Object.assign(new Error("private website-token"), { status: 401 });
    };
    assert.equal((await auth.validate()).connected, false);
    assert.match(auth.snapshot().error, /expired/);
  }
  const malformed = fixture(context, { validateToken: async () => info({ expires_in: "invalid" }) });
  assert.equal(await malformed.auth.token(), null);
  assert.match(malformed.auth.snapshot().error, /invalid sign-in check/);
  assert.equal(malformed.auth.snapshot().error.includes("expired"), false);
});

test("login flushes website cookies before closing and preserves explicit sign-out durably", async (context) => {
  let releaseFlush;
  const { auth, state } = fixture(context, {
    flush: () => new Promise((resolve) => (releaseFlush = resolve)),
  });
  const pending = auth.login();
  await settle();
  const window = state.windows[0];
  assert.equal(window.destroyed, false, "A validated login waits for the disk commit before closing");
  assert.deepEqual(state.flushes, ["cookies"]);
  releaseFlush();
  assert.equal((await pending).connected, true);
  assert.equal(window.destroyed, true);
  assert.deepEqual(state.flushes, ["cookies", "storage"]);
  const signOut = auth.disconnect();
  await settle();
  releaseFlush();
  await signOut;
  assert.deepEqual(state.clears, ["storage", "cache"]);
  assert.deepEqual(state.flushes, ["cookies", "storage", "cookies", "storage"]);
  assert.equal(await auth.token(), null);
});

test("a failed disk commit keeps sign-in usable and reports a sanitized retry error", async (context) => {
  const { auth, state } = fixture(context, {
    flush: async () => {
      throw new Error("private website-token disk path");
    },
  });
  const pending = auth.login();
  await settle();
  assert.equal(state.windows[0].destroyed, false);
  assert.match(auth.snapshot().error, /could not be saved/);
  assert.equal(auth.snapshot().error.includes("website-token"), false);
  auth.closeLogin();
  await pending;
});

test("cookie rotation during an in-flight commit is flushed again before successful login closes", async (context) => {
  const releases = [];
  const { auth, state, browserSession } = fixture(context, {
    flush: () => new Promise((resolve) => releases.push(resolve)),
  });
  const pending = auth.login();
  await settle();
  assert.equal(releases.length, 1);
  state.cookies[0] = { ...state.cookies[0], value: "rotated-token" };
  browserSession.cookies.emit("changed", {}, state.cookies[0], "inserted", false);
  await settle();
  releases[0]();
  await settle();
  assert.equal(releases.length, 2, "A mutation that joins an earlier flush still receives its own disk commit");
  assert.equal(state.windows[0].destroyed, false);
  releases[1]();
  assert.equal((await pending).connected, true);
  assert.equal(await auth.token(), "rotated-token");
  assert.deepEqual(state.flushes, ["cookies", "storage", "cookies", "storage"]);
});

test("coalesced failed disk commits all receive sanitized errors", async (context) => {
  let fail;
  const { auth } = fixture(context, {
    flush: () => new Promise((_resolve, reject) => (fail = reject)),
  });
  void auth.websiteSession;
  const commits = [auth.persistSession(), auth.persistSession()];
  fail(new Error("private website-token disk path"));
  for (const commit of commits) {
    await assert.rejects(commit, (error) => /could not be saved/.test(error.message) && !/private/.test(error.message));
  }
});

test("an unlinked account never allocates a browser or website session", async (context) => {
  const { auth, account, state } = fixture(context);
  account.user = null;
  await assert.rejects(auth.login(), /Connect your Twitch account/);
  assert.equal(state.windows.length, 0);
  assert.equal(auth.browserSession, undefined);
  assert.equal(await auth.token(), null);
});

test("a late readiness or load event cannot show a cancelled or destroyed website window", async (context) => {
  const { auth, state } = fixture(context, { state: { cookies: [] } });
  const pending = auth.login();
  const window = state.windows[0];
  window.emit("ready-to-show");
  assert.equal(window.showCount, 1);
  window.close();
  await pending;
  window.webContents.emit("did-finish-load");
  assert.equal(window.showCount, 1);
  const second = auth.login();
  const nextWindow = state.windows[1];
  nextWindow.url = "about:blank";
  nextWindow.emit("ready-to-show");
  nextWindow.webContents.emit("did-finish-load");
  assert.equal(nextWindow.showCount, 0, "Blank or unfamiliar pages never flash onto the screen");
  nextWindow.close();
  await second;
});

test("a stalled first navigation times out without showing a blank popup or corrupting the next login", async (context) => {
  let rejectLoad;
  const { auth, state } = fixture(context, {
    state: { cookies: [] },
    load: async () => new Promise((_resolve, reject) => (rejectLoad = reject)),
  });
  const pending = auth.login();
  await settle();
  assert.equal(state.windows[0].showCount, 0);
  await state.timers.find((timer) => timer.ms === 30000).callback();
  const failed = await pending;
  assert.equal(failed.connected, false);
  assert.match(failed.error, /website sign-in could not load/);
  assert.equal(state.windows[0].destroyed, true);
  const rejectOldLoad = rejectLoad;
  const next = auth.login();
  state.windows[1].close();
  await next;
  rejectOldLoad(Object.assign(new Error("private website-token"), { code: "ERR_ABORTED" }));
  rejectLoad(Object.assign(new Error("private website-token"), { code: "ERR_ABORTED" }));
  await settle();
  assert.equal(auth.snapshot().error, null);
});

test("a failed website renderer closes only the popup, settles safely and allows a fresh retry", async (context) => {
  const { auth, state } = fixture(context, { state: { cookies: [] } });
  const pending = auth.login();
  const window = state.windows[0];
  window.webContents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 1 });
  const failed = await pending;
  assert.deepEqual(failed, {
    connected: false,
    status: "error",
    error: "Twitch sign-in page stopped unexpectedly. Please retry.",
  });
  assert.equal(window.destroyed, true);
  assert.equal(auth.loginPromise, null);
  assert.equal(
    state.timers.some((timer) => !timer.cancelled),
    false,
  );
  const retry = auth.login();
  const retryWindow = state.windows[1];
  retryWindow.close();
  retryWindow.webContents.emit("render-process-gone", {}, { reason: "killed", exitCode: 1 });
  assert.equal((await retry).error, null, "A close-induced renderer shutdown is ordinary cancellation");
});

test("account changes and disconnect cannot restore a pending old website validation", async (context) => {
  let finish;
  const { auth, account, state } = fixture(context, {
    validateToken: (_token, signal) => {
      state.requests.push({ signal });
      return new Promise((resolve) => (finish = resolve));
    },
  });
  const pending = auth.token();
  await settle();
  account.generation++;
  account.user = { id: "43" };
  assert.equal(auth.syncAccount(), true);
  assert.equal(auth.syncAccount(), false);
  assert.equal(state.requests[0].signal.aborted, true);
  finish(info());
  await assert.rejects(pending, { code: "SESSION_CHANGED" });
  assert.equal(auth.snapshot().connected, false);
  const second = auth.token();
  await settle();
  await auth.disconnect();
  finish(info({ user_id: "43" }));
  await assert.rejects(second, { code: "SESSION_CHANGED" });
  assert.deepEqual(state.clears, ["storage", "cache"]);
  assert.equal(auth.snapshot().connected, false);
});

test("browser login coalesces, limits navigation and popups, and closes only after matching account validation", async (context) => {
  let finish;
  const { auth, state } = fixture(context, { validateToken: () => new Promise((resolve) => (finish = resolve)) });
  const parent = { fixture: true };
  const pending = auth.login(parent);
  assert.equal(auth.login(parent), pending);
  assert.equal(state.windows.length, 1);
  const window = state.windows[0];
  assert.equal(window.settings.parent, parent);
  assert.equal(window.settings.show, false);
  assert.equal(window.settings.backgroundColor, "#202020");
  assert.equal(window.settings.webPreferences.sandbox, true);
  assert.equal(window.settings.webPreferences.contextIsolation, true);
  assert.equal(window.settings.webPreferences.nodeIntegration, false);
  assert.equal(window.settings.webPreferences.preload, undefined);
  assert.deepEqual(window.openHandler(), { action: "deny" });
  assert.equal(window.muted, true);
  assert.equal(window.focusCount, 1);
  assert.equal(window.url, "https://www.twitch.tv/login");
  assert.equal(window.showCount, 0);
  window.emit("ready-to-show");
  assert.equal(window.showCount, 1, "The browser appears only after Twitch content is ready");
  for (const [url, blocked] of [
    ["https://passport.twitch.tv/login", false],
    ["https://www.twitch.tv/", false],
    ["https://twitch.tv.evil.example/", true],
    ["http://www.twitch.tv/", true],
    ["https://www.twitch.tv:8443/", true],
    ["https://secret@www.twitch.tv/", true],
  ]) {
    let prevented = false;
    window.webContents.emit("will-navigate", { preventDefault: () => (prevented = true) }, url);
    assert.equal(prevented, blocked);
  }
  let permitted;
  state.permission(null, "camera", (value) => (permitted = value));
  assert.equal(permitted, false);
  await settle();
  finish(info());
  assert.equal((await pending).connected, true);
  assert.equal(window.destroyed, true);
  assert.equal(auth.loginWindow, null);
});

test("browser cancellation, account switching and load failure clear pending work without resurrecting sign-in", async (context) => {
  let finish;
  const { auth, account, state } = fixture(context, {
    validateToken: () => new Promise((resolve) => (finish = resolve)),
  });
  const pending = auth.login();
  await settle();
  auth.closeLogin();
  finish(info());
  assert.equal((await pending).connected, false);
  await settle();
  assert.equal(auth.snapshot().connected, false);
  const switched = auth.login();
  await settle();
  account.user = null;
  account.generation++;
  auth.syncAccount();
  finish(info());
  await switched;
  assert.equal(state.windows[1].destroyed, true);
  assert.equal(await auth.token(), null);
  const failed = fixture(context, {
    load: async () => {
      throw new Error("private website-token");
    },
  });
  const result = await failed.auth.login();
  assert.equal(result.status, "error");
  assert.equal(result.error.includes("website-token"), false);
});

test("closing the website popup settles cancellation even if its notification receiver has disappeared", async (context) => {
  let finish;
  const { auth, state } = fixture(context, {
    validateToken: () => new Promise((resolve) => (finish = resolve)),
  });
  const pending = auth.login();
  await settle();
  const window = state.windows[0];
  auth.notify = () => {
    throw new Error("Object has been destroyed");
  };
  assert.doesNotThrow(() => window.close(), "Native close events cannot propagate renderer delivery failures");
  assert.deepEqual(await pending, { connected: false, status: "disconnected", error: null });
  assert.equal(auth.loginWindow, null);
  assert.equal(auth.loginPromise, null);
  assert.doesNotThrow(() => auth.closeLogin(), "Repeated cleanup never calls a destroyed window");
  finish(info({ expires_in: 0 }));
  await settle();
  assert.equal(auth.snapshot().connected, false, "A cancelled pending validation cannot resurrect website login");
  assert.equal(
    state.timers.some((timer) => !timer.cancelled),
    false,
  );
});

test("closing during page loading consumes a late load rejection and permits a new independent login", async (context) => {
  let rejectLoad;
  const { auth, state } = fixture(context, {
    state: { cookies: [] },
    load: async () => new Promise((_resolve, reject) => (rejectLoad = reject)),
  });
  const pending = auth.login();
  await settle();
  const oldWindow = state.windows[0];
  oldWindow.close();
  assert.equal((await pending).connected, false);
  rejectLoad(new Error("ERR_ABORTED private website-token"));
  await settle();
  assert.equal(auth.snapshot().error, null, "A discarded page cannot overwrite cancellation with a load error");
  assert.equal(state.requests.length, 0);
  const next = auth.login();
  assert.equal(state.windows.length, 2);
  state.windows[1].close();
  await next;
  rejectLoad(new Error("ERR_ABORTED"));
  await settle();
  assert.equal(auth.loginPromise, null);
});

test("a manual close before initial navigation aborts is cancellation even before the closed event", async (context) => {
  let rejectLoad;
  const { auth, state } = fixture(context, {
    state: { cookies: [] },
    load: async () => new Promise((_resolve, reject) => (rejectLoad = reject)),
  });
  const pending = auth.login();
  await settle();
  const window = state.windows[0];
  let closes = 0;
  window.close = () => {
    closes++;
    window.emit("close", { preventDefault() {} });
  };
  window.close();
  assert.equal(window.isDestroyed(), false, "Native close can precede destruction");
  rejectLoad(Object.assign(new Error("ERR_ABORTED"), { code: "ERR_ABORTED" }));
  await settle();
  assert.equal(auth.snapshot().error, null, "Close-induced abort is never presented as failed website loading");
  assert.equal(closes, 1, "A close-induced abort does not recursively close the same popup");
  assert.equal(state.requests.length, 0);
  assert.equal(
    state.timers.some((timer) => !timer.cancelled),
    false,
  );
  window.destroyed = true;
  window.emit("closed");
  assert.deepEqual(await pending, { connected: false, status: "disconnected", error: null });
});

test("an initial navigation replaced by the signed-in homepage continues validation while real load failures remain errors", async (context) => {
  for (const marker of [{ code: "ERR_ABORTED" }, { errno: -3 }]) {
    const { auth, state } = fixture(context, {
      validateToken: async () => info({ expires_in: 0 }),
      load: async (window) => {
        window.url = "https://www.twitch.tv/";
        throw Object.assign(new Error("Navigation replaced"), marker);
      },
    });
    assert.deepEqual(await auth.login(), { connected: true, status: "connected", error: null });
    assert.equal(state.windows[0].destroyed, true);
    assert.equal(await auth.token(), "website-token");
  }
  const failed = fixture(context, {
    load: async () => {
      throw Object.assign(new Error("private website-token"), { code: "ERR_NAME_NOT_RESOLVED", errno: -105 });
    },
  });
  const failure = await failed.auth.login();
  assert.equal(failure.connected, false);
  assert.equal(failure.status, "error");
  assert.match(failure.error, /website sign-in could not load/);
  assert.equal(failure.error.includes("website-token"), false);
});

test("cookie rotation validates only the new generation and removal immediately clears playback authorization", async (context) => {
  const { auth, state, browserSession } = fixture(context);
  await auth.initialize();
  state.cookies[0] = { ...state.cookies[0], value: "rotated-token" };
  browserSession.cookies.emit("changed", {}, state.cookies[0], "explicit", false);
  await settle();
  assert.equal(await auth.token(), "rotated-token");
  state.cookies = [];
  browserSession.cookies.emit("changed", {}, { name: "auth-token", domain: ".twitch.tv" }, "explicit", true);
  assert.equal(auth.snapshot().connected, false);
  assert.equal(await auth.token(), null);
});

test("browser GQL integrity capture is restricted to matching cookie and first-party window and never leaks through snapshots", async (context) => {
  const { auth, state } = fixture(context, { state: { cookies: [] } });
  const pending = auth.login();
  await settle();
  const window = state.windows[0];
  state.cookies = [{ name: "auth-token", domain: ".twitch.tv", value: "website-token" }];
  const requestHeaders = {
    Authorization: "OAuth website-token",
    "Client-ID": TWITCH_WEBSITE_CLIENT_ID,
    "Client-Integrity": "v4.integrity-token",
    "Device-ID": "browser-device",
    "User-Agent": CAPTURED_AGENT,
    Cookie: "secret-cookie",
    "X-Unrelated": "private",
  };
  const capture = async (extras = {}) => {
    let forwarded;
    state.headerListener(
      { url: "https://gql.twitch.tv/gql", webContentsId: window.webContents.id, requestHeaders, ...extras },
      (value) => (forwarded = value),
    );
    assert.equal(forwarded.requestHeaders, extras.requestHeaders || requestHeaders);
    await settle();
  };
  await capture({ url: "https://gql.twitch.tv.evil.example/gql" });
  await capture({ webContentsId: 999 });
  await capture({ requestHeaders: { ...requestHeaders, Authorization: "OAuth other-user-token" } });
  for (const agent of [undefined, "Bad\r\nInjected: header", "Bad\u0000Agent", "A".repeat(1025)])
    await capture({ requestHeaders: { ...requestHeaders, "User-Agent": agent } });
  await auth.validate();
  assert.deepEqual(await auth.getPlaybackHeaders(), {
    Authorization: "OAuth website-token",
    "Client-ID": TWITCH_WEBSITE_CLIENT_ID,
    "User-Agent": SESSION_AGENT,
  });
  await capture();
  assert.deepEqual(await auth.getPlaybackHeaders(), {
    Authorization: "OAuth website-token",
    "Client-ID": TWITCH_WEBSITE_CLIENT_ID,
    "Client-Integrity": "v4.integrity-token",
    "Device-ID": "browser-device",
    "User-Agent": CAPTURED_AGENT,
  });
  assert.equal(JSON.stringify(auth.snapshot()).includes("integrity-token"), false);
  assert.equal(JSON.stringify(auth.snapshot()).includes("browser-device"), false);
  assert.equal(JSON.stringify([auth.snapshot(), state.notifications]).includes(CAPTURED_AGENT), false);
  state.cookies[0] = { ...state.cookies[0], value: "rotated-website-token" };
  auth.websiteSession.cookies.emit("changed", {}, state.cookies[0], "explicit", false);
  await settle();
  const rotated = await auth.getPlaybackHeaders();
  assert.equal(rotated.Authorization, "OAuth rotated-website-token");
  assert.equal(
    rotated["User-Agent"],
    SESSION_AGENT,
    "Cookie rotation discards the previous integrity/user-agent pair atomically",
  );
  assert.equal(rotated["Client-Integrity"], undefined);
  auth.closeLogin();
  await pending;
});

test("session User-Agent fallback remains exact, bounded and absent from renderer snapshots", async (context) => {
  const { auth, state } = fixture(context, {
    state: { userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Fixture/1.0" },
  });
  assert.equal((await auth.getPlaybackHeaders())["User-Agent"], state.userAgent);
  assert.equal(JSON.stringify([auth.snapshot(), state.notifications]).includes(state.userAgent), false);
  for (const agent of ["", "Invalid\nAgent", "Invalid\u007fAgent", "A".repeat(1025)]) {
    state.userAgent = agent;
    assert.equal((await auth.getPlaybackHeaders())["User-Agent"], undefined);
  }
});

test("integrity recovery opens the actual channel and waits for fresh matching browser headers before closing", async (context) => {
  const { auth, state } = fixture(context);
  await auth.initialize();
  const pending = auth.login(null, { channel: "CreatorOne" });
  await settle();
  const window = state.windows[0];
  assert.equal(window.url, "https://www.twitch.tv/creatorone");
  assert.equal(
    window.destroyed,
    false,
    "An already valid cookie cannot close the browser before GQL integrity capture",
  );
  const headers = {
    Authorization: "OAuth website-token",
    "Client-ID": TWITCH_WEBSITE_CLIENT_ID,
    "Client-Integrity": "v4.fresh-integrity",
    "Device-ID": "fresh-device",
    "User-Agent": CAPTURED_AGENT,
  };
  state.headerListener(
    { url: "https://gql.twitch.tv/gql", webContentsId: window.webContents.id, requestHeaders: headers },
    () => {},
  );
  await settle();
  await state.timers
    .filter((timer) => !timer.cancelled && timer.ms === 1500)
    .at(-1)
    .callback();
  assert.equal((await pending).connected, true);
  assert.equal(window.destroyed, true);
  assert.equal((await auth.getPlaybackHeaders())["Client-Integrity"], "v4.fresh-integrity");
  await assert.rejects(auth.login(null, { channel: "../../evil" }), /Invalid Twitch playback channel/);
});

test("integrity recovery navigates after a fresh sign-in and times out without silently approving missing headers", async (context) => {
  const { auth, state } = fixture(context, { state: { cookies: [] } });
  const pending = auth.login(null, { channel: "creator" });
  await settle();
  const window = state.windows[0];
  assert.equal(window.url, "https://www.twitch.tv/login");
  state.now += 60000;
  assert.equal(window.destroyed, false, "The integrity deadline does not expire while a human is still signing in");
  state.cookies = [{ name: "auth-token", domain: ".twitch.tv", value: "website-token" }];
  await state.timers
    .filter((timer) => !timer.cancelled && timer.ms === 1500)
    .at(-1)
    .callback();
  assert.equal(window.url, "https://www.twitch.tv/creator");
  assert.equal(window.destroyed, false);
  state.now += 15001;
  await state.timers
    .filter((timer) => !timer.cancelled && timer.ms === 1500)
    .at(-1)
    .callback();
  const result = await pending;
  assert.equal(result.connected, false);
  assert.equal(result.status, "error");
  assert.match(result.error, /did not provide playback authorization/);
});

test("dispose cleans timers/listeners/browser but retains the isolated persistent website login", async (context) => {
  const { auth, state, browserSession } = fixture(context);
  await auth.initialize();
  const validationTimer = state.timers.at(-1);
  assert.equal(browserSession.cookies.listenerCount("changed"), 1);
  auth.dispose();
  assert.equal(validationTimer.cancelled, true);
  assert.equal(browserSession.cookies.listenerCount("changed"), 0);
  assert.equal(state.headerListener, null);
  assert.deepEqual(state.clears, []);
  assert.equal(state.cookies[0].value, "website-token");
  assert.equal(await auth.token(), null);
});
