import { test, after } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Exercise main-process adapters in Node without opening a real browser or account.
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "electron") return { url: "roundhouse-test:electron", shortCircuit: true };
    if (specifier === "electron-store") return { url: "roundhouse-test:store", shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === "roundhouse-test:store")
      return {
        format: "module",
        source:
          "export default class Store { constructor({defaults}) { this.store = structuredClone(defaults); } get(key) { return this.store[key]; } set(key,value) { this.store[key] = value; } }",
        shortCircuit: true,
      };
    if (url === "roundhouse-test:electron")
      return {
        format: "module",
        source:
          "export const shell = { openExternal: (...args) => globalThis.roundhouseTestBrowser(...args) }; export const app = { getPath: () => globalThis.roundhouseTestUserData }; export const BrowserWindow = class {}; export const session = {fromPartition: () => globalThis.roundhouseTestSession}; export const safeStorage = { isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'test', encryptString: (value) => Buffer.from(Buffer.from(value).toString('base64')), decryptString: (value) => { const text = Buffer.from(value.toString(), 'base64').toString(); return text; } };",
        shortCircuit: true,
      };
    return next(url, context);
  },
});
const { TwitchAccount, TWITCH_SCOPES } = await import("../standalone/main/services/twitch-account.mjs");
const { YouTubeAccount, validOAuthState } = await import("../standalone/main/services/youtube-account.mjs");
const { TokenVault } = await import("../standalone/main/services/token-vault.mjs");
const { KickAccount } = await import("../standalone/main/services/kick-account.mjs");
const { PlatformAccounts } = await import("../standalone/main/services/platform-accounts.mjs");
const { kickChannel } = await import("../standalone/main/services/kick-model.mjs");
const { normalizePlatformChannel } = await import("../standalone/shared/platforms.mjs");
const { SevenTvIdentities } = await import("../standalone/main/services/seventv-identities.mjs");
const { normalizeCreatorProfile } = await import("../standalone/main/services/creator-profile.mjs");
const { ProfileConnections } = await import("../standalone/main/services/profile-connections.mjs");
const actualFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = actualFetch;
  delete globalThis.roundhouseTestBrowser;
  delete globalThis.roundhouseTestUserData;
  delete globalThis.roundhouseTestSession;
  hook.deregister();
});

const reply = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const vault = (saved = null) => ({
  saved,
  writes: [],
  available: () => true,
  async get() {
    return this.saved;
  },
  async set(platform, value) {
    this.saved = value;
    this.writes.push({ platform, value });
  },
});
const credentials = (extra = {}) => ({
  clientId: "roundhouse-client",
  access_token: "saved-token",
  refresh_token: "old-refresh",
  scope: TWITCH_SCOPES,
  expiresAt: Date.now() + 3600000,
  ...extra,
});
const twitchUser = {
  id: "1",
  login: "owner",
  display_name: "Owner",
  profile_image_url: "https://images.example/avatar",
};
const validation = { client_id: "roundhouse-client", user_id: "1", scopes: TWITCH_SCOPES };
const twitch = (store, extra = {}) =>
  new TwitchAccount({ vault: store, notify: () => {}, clientId: "roundhouse-client", wait: async () => {}, ...extra });

test("Twitch enrich uses resized current stream previews and retains offline artwork separately", async () => {
  const account = twitch(vault());
  account.request = async (path, params, options) => {
    assert.deepEqual(path === "channels" ? params.broadcaster_id : path === "streams" ? params.user_id : params.id, [
      "10",
      "20",
    ]);
    if (path === "users")
      return {
        data: ["10", "20"].map((id) => ({
          id,
          login: `creator${id}`,
          display_name: `Creator ${id}`,
          profile_image_url: `https://images.example/avatar-${id}.jpg`,
          offline_image_url: `https://images.example/offline-${id}.jpg`,
        })),
      };
    if (path === "channels")
      return { data: ["10", "20"].map((id) => ({ broadcaster_id: id, title: "Channel title" })) };
    assert.equal(path, "streams");
    assert.equal(options.cache, "no-store");
    return {
      data: [
        {
          user_id: "10",
          title: "Live title",
          thumbnail_url: "https://static-cdn.jtvnw.net/previews-ttv/live_user_creator10-{width}x{height}.jpg",
        },
      ],
    };
  };
  const [live, offline] = await account.enrich([{ id: "10" }, { id: "20" }]);
  assert.equal(live.isLive, true);
  assert.equal(live.title, "Live title");
  assert.equal(new URL(live.liveThumbnail).pathname, "/previews-ttv/live_user_creator10-640x360.jpg");
  assert.match(new URL(live.thumbnail).searchParams.get("_roundhouse"), /^\d+$/);
  assert.equal(live.offlineThumbnail, "https://images.example/offline-10.jpg");
  assert.equal(live.avatar, "https://images.example/avatar-10.jpg");
  assert.equal(offline.isLive, false);
  assert.equal(offline.liveThumbnail, null);
  assert.equal(offline.thumbnail, "https://images.example/offline-20.jpg");
});

test("Twitch search profile images are never presented as live stream previews", async () => {
  const account = twitch(vault());
  account.request = async () => ({
    data: [
      {
        id: "10",
        broadcaster_login: "creator",
        display_name: "Creator",
        is_live: true,
        thumbnail_url: "https://images.example/avatar.jpg",
      },
    ],
  });
  const [channel] = await account.search("creator");
  assert.equal(channel.avatar, "https://images.example/avatar.jpg");
  assert.equal(channel.thumbnail, null);
  assert.equal(channel.liveThumbnail, null);
});

test("restored Twitch sessions refresh once and persist rotated refresh tokens before use", async () => {
  const store = vault(credentials({ expiresAt: 0 }));
  const account = twitch(store);
  let refreshes = 0;
  globalThis.fetch = async (input, options) => {
    const url = new URL(input);
    if (url.pathname === "/oauth2/token") {
      refreshes++;
      assert.equal(options.body.get("refresh_token"), "old-refresh");
      assert.equal(options.body.has("client_secret"), false);
      return reply({
        access_token: "new-token",
        refresh_token: "rotated-refresh",
        expires_in: 14400,
        scope: TWITCH_SCOPES,
      });
    }
    if (url.pathname === "/oauth2/validate") return reply(validation);
    if (url.pathname === "/helix/users") {
      assert.equal(store.saved.refresh_token, "rotated-refresh");
      assert.equal(options.headers.Authorization, "Bearer new-token");
      return reply({ data: [twitchUser] });
    }
    throw new Error(`Unexpected request ${url}`);
  };
  await account.initialize();
  assert.equal(refreshes, 1);
  assert.equal(account.user.id, "1");
  assert.equal(account.snapshot().connected, true);
  assert.equal(JSON.stringify(account.snapshot()).includes("new-token"), false);
  account.credentials.expiresAt = 0;
  store.saved.refresh_token = "old-refresh";
  await Promise.all([account.token(), account.token(), account.token()]);
  assert.equal(refreshes, 2);
});

test("Helix chat paths retain their prefix and failed writes are never retried", async () => {
  const account = twitch(vault());
  account.credentials = credentials();
  account.user = { id: "1" };
  let requests = 0,
    refreshes = 0;
  globalThis.fetch = async (input, options) => {
    if (new URL(input).pathname === "/oauth2/token") {
      refreshes++;
      return reply({ access_token: "renewed-token", refresh_token: "renewed-refresh", expires_in: 14400 });
    }
    requests++;
    assert.equal(new URL(input).pathname, "/helix/chat/messages");
    assert.equal(options.method, "POST");
    assert.equal(JSON.parse(options.body).message, "hello");
    return reply({ error: "Unauthorized" }, 401);
  };
  await assert.rejects(
    account.request("/chat/messages", {}, { method: "POST", body: { message: "hello" } }),
    /session was renewed/,
  );
  assert.equal(requests, 1);
  assert.equal(refreshes, 1);
  assert.equal(account.credentials.access_token, "renewed-token");
  assert.equal(account.snapshot().connected, true);
});

test("Twitch restores expired authorization after a temporary startup refresh failure", async () => {
  const store = vault(credentials({ expiresAt: 0 }));
  const timers = [];
  const account = twitch(store, {
    schedule: (callback, milliseconds) => {
      const timer = { callback, milliseconds, unref: () => {} };
      timers.push(timer);
      return timer;
    },
    unschedule: (timer) => {
      timer.cancelled = true;
    },
  });
  let refreshes = 0;
  globalThis.fetch = async (input) => {
    const path = new URL(input).pathname;
    if (path === "/oauth2/token") {
      if (++refreshes === 1) return reply({ message: "Temporary outage" }, 503);
      return reply({ access_token: "recovered-token", refresh_token: "recovered-refresh", expires_in: 14400 });
    }
    if (path === "/oauth2/validate") return reply(validation);
    return reply({ data: [twitchUser] });
  };
  await account.initialize();
  assert.equal(account.snapshot().connected, false);
  assert.equal(account.credentials.refresh_token, "old-refresh");
  assert.equal(store.writes.length, 0);
  assert.equal(timers[0].milliseconds, 300000);
  timers[0].callback();
  await new Promise(setImmediate);
  assert.equal(account.snapshot().connected, true);
  assert.equal(refreshes, 2);
  assert.equal(store.saved.refresh_token, "recovered-refresh");
  assert.equal(timers.at(-1).milliseconds, 3600000);
  account.stopValidation();
});

test("a denied Helix identity request retains the valid Twitch grant and retries validation", async () => {
  const store = vault(credentials());
  const timers = [];
  const account = twitch(store, {
    schedule: (callback, milliseconds) => {
      const timer = { callback, milliseconds, unref: () => {} };
      timers.push(timer);
      return timer;
    },
    unschedule: () => {},
  });
  account.credentials = store.saved;
  account.user = { id: "1" };
  globalThis.fetch = async (input) =>
    new URL(input).pathname === "/oauth2/validate" ? reply(validation) : reply({ message: "Forbidden" }, 403);
  await assert.rejects(account.validate(), { status: 403 });
  assert.equal(account.snapshot().connected, true);
  assert.equal(account.credentials.refresh_token, "old-refresh");
  assert.equal(timers.at(-1).milliseconds, 300000);
  account.stopValidation();
});

test("late parallel 401 responses reuse the already persisted Twitch token rotation", async () => {
  const store = vault(credentials());
  const account = twitch(store);
  account.credentials = store.saved;
  const releases = [];
  let refreshes = 0;
  globalThis.fetch = async (input, options) => {
    if (new URL(input).pathname === "/oauth2/token") {
      refreshes++;
      return reply({ access_token: "replacement-token", refresh_token: "replacement-refresh", expires_in: 14400 });
    }
    if (options.headers.Authorization === "Bearer saved-token")
      return new Promise((resolve) => releases.push(() => resolve(reply({ message: "Unauthorized" }, 401))));
    assert.equal(options.headers.Authorization, "Bearer replacement-token");
    assert.equal(store.saved.refresh_token, "replacement-refresh");
    return reply({ data: [] });
  };
  const first = account.request("streams"),
    second = account.request("streams");
  await new Promise(setImmediate);
  assert.equal(releases.length, 2);
  releases[0]();
  await first;
  releases[1]();
  await second;
  assert.equal(refreshes, 1);
});

test("Twitch public device sign-in opens the provided activation URL and safely exposes account status", async () => {
  const store = vault(),
    account = twitch(store);
  let polls = 0,
    opened;
  globalThis.roundhouseTestBrowser = async (url) => {
    opened = url;
  };
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === "/oauth2/device")
      return reply({
        verification_uri: "https://www.twitch.tv/activate?public=true&device-code=CODE",
        device_code: "device-secret",
        user_code: "CODE",
        expires_in: 1800,
        interval: 5,
      });
    if (url.pathname === "/oauth2/token")
      return ++polls === 1
        ? reply({ message: "authorization_pending" }, 400)
        : reply({
            access_token: "browser-token",
            refresh_token: "browser-refresh",
            expires_in: 14400,
            scope: TWITCH_SCOPES,
          });
    if (url.pathname === "/oauth2/validate") return reply(validation);
    if (url.pathname === "/helix/users") return reply({ data: [twitchUser] });
    throw new Error(`Unexpected request ${url}`);
  };
  await account.login();
  assert.equal(opened, "https://www.twitch.tv/activate?public=true&device-code=CODE");
  assert.equal(polls, 2);
  assert.equal(store.saved.refresh_token, "browser-refresh");
  assert.equal(account.snapshot().verificationCode, null);
  assert.equal(account.snapshot().user.displayName, "Owner");
  assert.equal(JSON.stringify(account.snapshot()).includes("browser-token"), false);
});

test("Twitch rejects activation links outside its own domain", async () => {
  let opened = false;
  globalThis.roundhouseTestBrowser = async () => {
    opened = true;
  };
  globalThis.fetch = async () => reply({ verification_uri: "https://evil.example/activate", device_code: "bad" });
  await assert.rejects(twitch(vault()).login(), /unfamiliar sign-in address/);
  assert.equal(opened, false);
});

test("Twitch consent requests only follows, chat sending and available emotes", () => {
  assert.deepEqual(TWITCH_SCOPES, ["user:read:follows", "user:write:chat", "user:read:emotes"]);
  const account = twitch(vault(), { clientId: "" });
  assert.equal(account.snapshot().status, "unconfigured");
  assert.throws(() => account.login(), /registered Roundhouse Twitch app/);
});

test("Twitch validates hourly during idle viewing and coalesces simultaneous validation", async () => {
  const timers = [];
  const account = twitch(vault(), {
    schedule: (callback, milliseconds) => {
      const timer = { callback, milliseconds, unref: () => {} };
      timers.push(timer);
      return timer;
    },
    unschedule: (timer) => {
      timer.cancelled = true;
    },
  });
  account.credentials = credentials();
  let validations = 0;
  globalThis.fetch = async (input) => {
    if (new URL(input).pathname === "/oauth2/validate") {
      validations++;
      return reply(validation);
    }
    return reply({ data: [twitchUser] });
  };
  await Promise.all([account.validate(), account.validate(), account.validate()]);
  assert.equal(validations, 1);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].milliseconds, 3600000);
  timers[0].callback();
  await new Promise(setImmediate);
  assert.equal(validations, 2);
  assert.equal(timers.length, 2);
  assert.equal(account.snapshot().connected, true);
  account.stopValidation();
});

test("Twitch signs out when its consent is revoked rather than remaining falsely connected", async () => {
  const account = twitch(vault());
  account.credentials = credentials();
  account.user = { id: "1" };
  let validations = 0,
    refreshes = 0;
  globalThis.fetch = async (input) => {
    if (new URL(input).pathname === "/oauth2/validate") {
      validations++;
      return reply({ message: "invalid access token" }, 401);
    }
    refreshes++;
    return reply({ message: "Invalid refresh token" }, 400);
  };
  await assert.rejects(account.validate(), /Twitch request failed/);
  assert.equal(validations, 1);
  assert.equal(refreshes, 1);
  assert.equal(account.snapshot().connected, false);
  assert.equal(account.snapshot().status, "error");
  assert.equal(account.validationTimer, null);
  assert.equal(account.credentials, null);
});

test("Twitch validation recovers an expired access token once and requires authoritative grants", async () => {
  const account = twitch(vault());
  account.credentials = credentials();
  let validations = 0;
  globalThis.fetch = async (input, options) => {
    const path = new URL(input).pathname;
    if (path === "/oauth2/token")
      return reply({
        access_token: "fresh-token",
        refresh_token: "next-refresh",
        expires_in: 14400,
        scope: TWITCH_SCOPES,
      });
    if (path === "/oauth2/validate") {
      if (++validations === 1) return reply({ message: "invalid access token" }, 401);
      assert.equal(options.headers.Authorization, "OAuth fresh-token");
      return reply(validation);
    }
    return reply({ data: [twitchUser] });
  };
  await account.validate();
  assert.equal(validations, 2);
  assert.equal(account.snapshot().connected, true);
  account.stopValidation();
  globalThis.fetch = async () => reply({ ...validation, scopes: ["user:read:follows"] });
  await assert.rejects(account.validate(), /Reconnect Twitch/);
  assert.equal(account.snapshot().connected, false);
});

test("disconnect cannot resurrect Twitch when an in-flight validation finishes", async () => {
  const store = vault(credentials()),
    account = twitch(store);
  account.credentials = credentials();
  account.user = { id: "1" };
  let release;
  globalThis.fetch = async (input) => {
    const path = new URL(input).pathname;
    if (path === "/oauth2/validate") return reply(validation);
    if (path === "/helix/users")
      return new Promise((resolve) => {
        release = () => resolve(reply({ data: [twitchUser] }));
      });
    return reply({});
  };
  const validating = account.validate();
  await new Promise(setImmediate);
  const disconnected = account.disconnect();
  release();
  await assert.rejects(validating, /account changed/);
  await disconnected;
  assert.equal(account.user, null);
  assert.equal(account.credentials, null);
  assert.equal(store.saved, null);
  assert.equal(account.validationTimer, null);
});

test("disconnect discards a rotated Twitch token arriving from an older session", async () => {
  const store = vault(credentials()),
    account = twitch(store);
  account.credentials = credentials();
  account.user = { id: "1" };
  let release;
  globalThis.fetch = async (input) => {
    if (new URL(input).pathname === "/oauth2/token")
      return new Promise((resolve) => {
        release = () =>
          resolve(
            reply({
              access_token: "late-token",
              refresh_token: "late-refresh",
              expires_in: 14400,
              scope: TWITCH_SCOPES,
            }),
          );
      });
    return reply({});
  };
  const refreshing = account.token(true);
  await new Promise(setImmediate);
  const disconnected = account.disconnect();
  release();
  await assert.rejects(refreshing, /account changed/);
  await disconnected;
  assert.equal(store.saved, null);
  assert.equal(
    store.writes.some((row) => row.value?.access_token === "late-token"),
    false,
  );
});

test("Twitch device consent obeys polling backoff and grants access without a secret", async () => {
  const waits = [],
    store = vault(),
    account = twitch(store, {
      wait: async (milliseconds) => {
        waits.push(milliseconds);
      },
    });
  let polls = 0;
  globalThis.roundhouseTestBrowser = async () => {};
  globalThis.fetch = async (input, options) => {
    const path = new URL(input).pathname;
    if (path === "/oauth2/device") {
      assert.equal(options.body.get("scopes"), TWITCH_SCOPES.join(" "));
      assert.equal(options.body.has("client_secret"), false);
      return reply({
        verification_uri: "https://www.twitch.tv/activate?public=true&device-code=CODE",
        device_code: "device-code",
        user_code: "CODE",
        expires_in: 1800,
        interval: 45,
      });
    }
    if (path === "/oauth2/token") {
      assert.equal(options.body.has("client_secret"), false);
      if (++polls === 1) return reply({ message: "slow_down" }, 400);
      if (polls === 2) return reply({ message: "authorization_pending" }, 400);
      return reply({
        access_token: "consented-token",
        refresh_token: "consented-refresh",
        expires_in: 14400,
        scope: TWITCH_SCOPES,
      });
    }
    if (path === "/oauth2/validate") return reply(validation);
    return reply({ data: [twitchUser] });
  };
  await account.login();
  assert.deepEqual(waits, [45000, 50000, 50000]);
  assert.equal(account.snapshot().connected, true);
  account.stopValidation();
});

test("cancelling Twitch device login aborts a pending authorization request", async () => {
  const account = twitch(vault());
  let opened = false;
  globalThis.roundhouseTestBrowser = async () => {
    opened = true;
  };
  globalThis.fetch = async (_input, options) =>
    new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  const signingIn = account.login();
  await new Promise(setImmediate);
  account.closeLogin();
  await assert.rejects(signingIn, /cancelled/);
  assert.equal(opened, false);
  assert.equal(account.credentials, null);
  assert.equal(account.verificationCode, null);
});

test("Twitch playback uses the validated website credential while scoped OAuth remains separate", async () => {
  const account = twitch(vault());
  account.credentials = credentials();
  account.user = { id: "1" };
  account.lookup = async () => ({ name: "Creator", isLive: true, startedAt: "2026-10-07T12:00:00Z" });
  let requests = 0;
  globalThis.fetch = async (input, options) => {
    requests++;
    assert.equal(new URL(input).href, "https://gql.twitch.tv/gql");
    assert.equal(options.headers["Client-ID"], "kimne78kx3ncx6brgo4mv6wki5h1ko");
    assert.equal(options.headers.Authorization, "OAuth playbackWebsiteCredential123456");
    assert.equal(JSON.stringify(options).includes("saved-token"), false);
    assert.equal(JSON.parse(options.body).variables.login, "creator");
    return reply({
      data: { streamPlaybackAccessToken: { value: '{"channel":"creator"}', signature: "fixture-signature" } },
    });
  };
  await assert.rejects(account.resolveStream("Creator"), /Sign in for Twitch playback/);
  const stream = await account.resolveStream("Creator", { playbackToken: "playbackWebsiteCredential123456" });
  const playlist = new URL(stream.playback_url);
  assert.equal(playlist.origin, "https://usher.ttvnw.net");
  assert.equal(playlist.pathname, "/api/v2/channel/hls/creator.m3u8");
  assert.equal(playlist.searchParams.get("allow_source"), "true");
  assert.equal(playlist.searchParams.get("fast_bread"), "true");
  assert.equal(stream.playback_url.includes("playbackWebsiteCredential123456"), false);
  assert.equal(stream.playback_url.includes("saved-token"), false);
  assert.equal(stream.livestream.is_live, true);
  assert.equal(JSON.stringify(account.snapshot()).includes("saved-token"), false);
  account.lookup = async () => ({ name: "Creator", isLive: false });
  assert.equal(
    (await account.resolveStream("creator", { playbackToken: "playbackWebsiteCredential123456" })).livestream,
    null,
  );
  assert.equal(requests, 1);
});

test("Twitch playback denies forbidden access and bounds/sanitizes GQL errors without anonymous fallback", async () => {
  const account = twitch(vault());
  account.user = { id: "1" };
  account.lookup = async () => ({ name: "Creator", isLive: true });
  const options = { playbackToken: "playbackWebsiteCredential123456" };
  for (const body of [
    { errors: [{ message: "Sensitive server debug response playbackWebsiteCredential123456" }] },
    { data: { streamPlaybackAccessToken: { value: "x".repeat(65537), signature: "ok" } } },
  ]) {
    globalThis.fetch = async () => reply(body);
    await assert.rejects(account.resolveStream("creator", options), (error) => {
      assert.equal(error.code, "TWITCH_PLAYBACK_LOGIN");
      assert.doesNotMatch(error.message, /Sensitive|playbackWebsiteCredential123456/);
      return true;
    });
  }
  globalThis.fetch = async () =>
    reply({
      data: {
        streamPlaybackAccessToken: {
          value: JSON.stringify({ authorization: { forbidden: true } }),
          signature: "signature",
        },
      },
    });
  await assert.rejects(account.resolveStream("creator", options), { code: "TWITCH_PLAYBACK_DENIED" });
});

test("background Twitch resolution never prompts and cancelled resolution cannot open an integrity browser", async () => {
  const accounts = Object.create(PlatformAccounts.prototype);
  accounts.twitch = { user: { id: "1" } };
  let signIns = 0;
  const headers = { Authorization: "OAuth playbackWebsiteCredential123456" };
  accounts.twitchPlayback = { getPlaybackHeaders: async () => null, login: async () => signIns++ };
  await assert.rejects(accounts.resolveStream("twitch", "creator", { interactive: false }), {
    code: "TWITCH_PLAYBACK_LOGIN",
  });
  assert.equal(signIns, 0);
  accounts.twitchPlayback.getPlaybackHeaders = async () => headers;
  let release,
    active = true;
  accounts.twitch.resolveStream = async () =>
    new Promise((_resolve, reject) => {
      release = () => reject(Object.assign(new Error("Browser check needed."), { code: "TWITCH_PLAYBACK_LOGIN" }));
    });
  const pending = accounts.resolveStream("twitch", "creator", { isCurrent: () => active });
  await new Promise(setImmediate);
  active = false;
  release();
  await assert.rejects(pending, { code: "CANCELLED" });
  assert.equal(signIns, 0);
  accounts.twitchPlayback.getPlaybackHeaders = async () => {
    active = false;
    return null;
  };
  active = true;
  await assert.rejects(accounts.resolveStream("twitch", "creator", { isCurrent: () => active }), { code: "CANCELLED" });
  assert.equal(signIns, 0);
});

test("Google state comparison rejects missing and incorrect callback state", () => {
  assert.equal(validOAuthState("expected", "expected"), true);
  assert.equal(validOAuthState("wrong", "expected"), false);
  assert.equal(validOAuthState(null, "expected"), false);
});

test("Google Desktop sign-in uses PKCE and ignores an invalid-state callback", async () => {
  const store = vault();
  const account = new YouTubeAccount({ vault: store, notify: () => {}, clientId: "roundhouse-google" });
  let authorization;
  globalThis.roundhouseTestBrowser = async (url) => {
    authorization = new URL(url);
    const redirect = authorization.searchParams.get("redirect_uri");
    assert.equal(new URL(redirect).hostname, "127.0.0.1");
    const invalid = await actualFetch(`${redirect}?state=wrong&code=bad`);
    assert.equal(invalid.status, 400);
    await invalid.text();
    const valid = await actualFetch(`${redirect}?state=${authorization.searchParams.get("state")}&code=valid-code`);
    assert.equal(valid.status, 200);
    await valid.text();
  };
  globalThis.fetch = async (input, options) => {
    const url = new URL(input);
    if (url.pathname === "/token") {
      assert.equal(options.body.get("code"), "valid-code");
      assert.ok(options.body.get("code_verifier").length >= 43);
      return reply({
        access_token: "google-token",
        refresh_token: "google-refresh",
        expires_in: 3600,
        scope: "openid profile",
      });
    }
    if (url.pathname === "/v1/userinfo")
      return reply({ sub: "google-owner", name: "Owner", picture: "https://images.example/owner" });
    throw new Error(`Unexpected request ${url}`);
  };
  await account.login();
  assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
  assert.equal(account.user.id, "google-owner");
  assert.equal(store.saved.refresh_token, "google-refresh");
  assert.equal(JSON.stringify(account.snapshot()).includes("google-token"), false);
});

for (const platform of ["twitch", "youtube"])
  test(`${platform} browser consent succeeds after its parent closes to the tray and still focuses a healthy parent`, async (context) => {
    for (const closeParent of [false, true])
      await context.test(closeParent ? "parent destroyed during consent" : "parent remains open", async (scenario) => {
        const store = vault();
        const account =
          platform === "twitch"
            ? twitch(store)
            : new YouTubeAccount({ vault: store, notify: () => {}, clientId: "roundhouse-google" });
        if (platform === "twitch") scenario.after(() => account.stopValidation());
        let destroyed = false,
          focused = 0;
        const parent = {
          isDestroyed: () => destroyed,
          focus: () => {
            assert.equal(destroyed, false, "Consent must never focus a destroyed BrowserWindow");
            focused++;
          },
        };
        globalThis.roundhouseTestBrowser = async (address) => {
          destroyed = closeParent;
          if (platform === "youtube") {
            const authorization = new URL(address);
            const response = await actualFetch(
              `${authorization.searchParams.get("redirect_uri")}?state=${authorization.searchParams.get("state")}&code=consented-code`,
            );
            assert.equal(response.status, 200);
            await response.text();
          }
        };
        globalThis.fetch = async (input) => {
          const path = new URL(input).pathname;
          if (path === "/oauth2/device")
            return reply({
              verification_uri: "https://www.twitch.tv/activate?device-code=CODE",
              device_code: "fixture-device",
              user_code: "CODE",
              expires_in: 1800,
              interval: 5,
            });
          if (["/oauth2/token", "/token"].includes(path))
            return reply({
              access_token: `${platform}-consent-token`,
              refresh_token: `${platform}-consent-refresh`,
              expires_in: 3600,
              scope: platform === "twitch" ? TWITCH_SCOPES : "openid profile",
            });
          if (path === "/oauth2/validate") return reply(validation);
          if (path === "/helix/users") return reply({ data: [twitchUser] });
          if (path === "/v1/userinfo") return reply({ sub: "google-owner", name: "Owner" });
          throw new Error(`Unexpected consent request ${path}`);
        };
        const result = await account.login(parent);
        assert.equal(result.connected, true);
        assert.equal(account.snapshot().error, null);
        assert.equal(store.saved.refresh_token, `${platform}-consent-refresh`);
        assert.equal(focused, closeParent ? 0 : 1);
      });
  });

test("disconnect during a Google token exchange cannot restore or persist that sign-in", async () => {
  const store = vault();
  const account = new YouTubeAccount({ vault: store, notify: () => {}, clientId: "roundhouse-google" });
  let exchangeResolve, enteredResolve;
  const entered = new Promise((resolve) => {
    enteredResolve = resolve;
  });
  globalThis.roundhouseTestBrowser = async (url) => {
    const auth = new URL(url);
    const response = await actualFetch(
      `${auth.searchParams.get("redirect_uri")}?state=${auth.searchParams.get("state")}&code=code`,
    );
    await response.text();
  };
  globalThis.fetch = async () => {
    enteredResolve();
    return new Promise((resolve) => {
      exchangeResolve = resolve;
    });
  };
  const login = account.login();
  const rejected = assert.rejects(login, /cancelled/);
  await entered;
  const disconnected = account.disconnect();
  exchangeResolve(reply({ access_token: "cancelled-token", refresh_token: "cancelled-refresh", expires_in: 3600 }));
  await rejected;
  await disconnected;
  assert.equal(account.user, null);
  assert.equal(store.saved, null);
  assert.equal(
    store.writes.some((write) => write.value?.access_token === "cancelled-token"),
    false,
  );
});

test("a corrupt vault preserves its encrypted backup and resets only on explicit disconnect", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "roundhouse-vault-test-"));
  globalThis.roundhouseTestUserData = directory;
  context.after(async () => {
    const target = resolve(directory),
      allowed = resolve(tmpdir());
    assert.ok(target.startsWith(`${allowed}\\`) || target.startsWith(`${allowed}/`));
    assert.ok(target.includes("roundhouse-vault-test-"));
    await rm(target, { recursive: true });
  });
  const storage = new TokenVault();
  await storage.set("twitch", { access_token: "original-token" });
  const location = join(directory, "accounts", "oauth.enc");
  await writeFile(location, "unreadable-encrypted-original");
  await assert.rejects(storage.get("twitch"), { code: "VAULT_LOCKED" });
  await assert.rejects(storage.set("twitch", { access_token: "replacement" }), { code: "VAULT_LOCKED" });
  assert.equal(await readFile(location, "utf8"), "unreadable-encrypted-original");
  await storage.set("twitch", null);
  const backup = (await readdir(join(directory, "accounts"))).find((file) => file.startsWith("oauth.invalid-"));
  assert.ok(backup);
  assert.equal(await readFile(join(directory, "accounts", backup), "utf8"), "unreadable-encrypted-original");
  await storage.set("twitch", { access_token: "replacement" });
  await storage.set("youtube", { access_token: "other-account" });
  await storage.set("twitch", null);
  assert.equal((await storage.get("youtube")).access_token, "other-account");
  assert.equal(await storage.get("twitch"), null);
  await writeFile(location, Buffer.from("null").toString("base64"));
  await assert.rejects(storage.get("youtube"), { code: "VAULT_LOCKED" });
});

function libraryFixture() {
  const old = kickChannel({ slug: "old", livestream: null });
  const fresh = kickChannel({ id: 42, slug: "fresh", livestream: { is_live: true }, chatroom: { id: 43 } });
  const kick = {
    user: { id: "owner" },
    listeners: new Set(),
    snapshot: () => ({ platform: "kick" }),
    validate: async () => {},
    lookup: async (login) => (login === "fresh" ? fresh : old),
    follows: async () => [old],
  };
  const accounts = new PlatformAccounts(kick, { identities: { lookup: async () => null } });
  accounts.twitch.initialize = async () => {};
  accounts.youtube.initialize = async () => {};
  return { accounts, kick, old, fresh };
}

function creatorIdentityQueries(url, options) {
  assert.equal(url, "https://api.7tv.app/v4/gql");
  assert.equal(options.method, "POST");
  const { query } = JSON.parse(options.body);
  const lookups = [
    ...query.matchAll(/(\w+):\s*userByConnection\(\s*platform:\s*(\w+),\s*platformId:\s*"([^"]+)"\s*\)/g),
  ];
  assert.ok(lookups.length);
  return lookups.map(([, alias, platform, id]) => ({ alias, platform, id }));
}

const creatorIdentityResponse = (users) => ({ data: { users } });

function creatorLibraryFixture({ missingKickUserId = false } = {}) {
  const profile = {
    id: "01FE9DRF000009TR6M9N941CYW",
    connections: [
      { id: "71092938", platform: "TWITCH", username: "xqc", display_name: "xQc" },
      { id: "676", platform: "KICK", username: "xqc", display_name: "xQc" },
    ],
  };
  const calls = [];
  const service = new SevenTvIdentities({
    request: async (url, options) =>
      creatorIdentityResponse(
        Object.fromEntries(
          creatorIdentityQueries(url, options).map(({ alias, platform, id }) => {
            calls.push(`${platform}:${id}`);
            const linked = profile.connections.some((row) => row.platform === platform && row.id === id);
            return [alias, linked ? profile : null];
          }),
        ),
      ),
  });
  const kickRow = kickChannel({
    id: 668,
    slug: "xqc",
    user: { id: missingKickUserId ? undefined : 676, username: "xQc" },
  });
  const kick = {
    user: { id: "owner" },
    listeners: new Set(),
    snapshot: () => ({ platform: "kick" }),
    validate: async () => {},
    follows: async () => [kickRow],
    lookup: async () => kickRow,
    detail: async () => ({ id: 668, slug: "xqc", user: { id: 676 } }),
  };
  const accounts = new PlatformAccounts(kick, { identities: service });
  accounts.twitch.initialize = async () => {};
  accounts.youtube.initialize = async () => {};
  accounts.twitch.lookup = async () => {
    throw new Error("Not signed in");
  };
  return { accounts, kick, service, profile, calls };
}

test("7TV enriches Following using Kick broadcaster identity, including an unavailable Twitch adapter", async () => {
  const { accounts, calls } = creatorLibraryFixture({ missingKickUserId: true });
  await accounts.library();
  await accounts.creatorHydration;
  const library = await accounts.library();
  await accounts.creatorHydration;
  assert.deepEqual(calls, ["KICK:676"], "Kick channel ID 668 is never sent to 7TV");
  assert.equal(library.streamers.length, 1);
  assert.deepEqual(
    library.streamers[0].channels.map((row) => [row.platform, row.id, row.identityPlatformId]),
    [
      ["kick", "xqc", "676"],
      ["twitch", "71092938", "71092938"],
    ],
  );
  assert.equal(library.streamers[0].channels[1].metadataStale, true);
  assert.equal(library.streamers[0].channels[1].isLive, false);
});

test("main rejects separation/removal of real 7TV links, but manual additions remain removable", async () => {
  const { accounts } = creatorLibraryFixture();
  await accounts.library();
  await accounts.creatorHydration;
  const library = await accounts.library();
  await accounts.creatorHydration;
  await assert.rejects(accounts.unlink(library.streamers[0].id), /7TV links cannot/);
  await assert.rejects(accounts.unfollow("twitch", "71092938"), /7TV links cannot/);
  const extra = normalizePlatformChannel("twitch", { id: "99", login: "manual_alt" });
  accounts.libraryStore.set("follows", [extra]);
  const linked = await accounts.link(["kick:xqc", "twitch:71092938", "twitch:99"]);
  assert.equal(linked.streamers[0].channels.length, 3);
  await accounts.unlink(linked.streamers[0].id);
  const split = await accounts.library();
  assert.equal(split.streamers.length, 2);
  assert.equal(
    split.streamers.find((row) => row.channels.length === 2).channels.every((row) => row.identitySource === "7tv"),
    true,
  );
});

test("removing a creator from Following persists by 7TV identity even when another connected account appears", async () => {
  const { accounts, profile, service } = creatorLibraryFixture();
  await accounts.library();
  await accounts.creatorHydration;
  const library = await accounts.library();
  await accounts.creatorHydration;
  assert.equal((await accounts.removeStreamer(library.streamers[0].id)).streamers.length, 0);
  profile.connections.push({ id: "99", platform: "TWITCH", username: "new_alt", display_name: "New alt" });
  await service.lookup("twitch", "99");
  accounts.twitch.user = { id: "viewer" };
  const alt = normalizePlatformChannel("twitch", { id: "99", login: "new_alt" });
  accounts.twitch.follows = async () => [alt];
  assert.equal((await accounts.library()).streamers.length, 0);
  await accounts.creatorHydration;
  accounts.twitch.lookup = async () => alt;
  assert.equal(
    (await accounts.follow("twitch", "new_alt")).streamers[0].channels.length,
    3,
    "Explicit follow restores the creator and its real links",
  );
});

test("a large Following list returns immediately while 7TV requests are pending", async () => {
  const { accounts } = libraryFixture();
  const pending = [];
  accounts.identities = { lookup: () => new Promise((resolve) => pending.push(resolve)), cached: () => null };
  accounts.twitch.user = { id: "viewer" };
  accounts.twitch.follows = async () =>
    Array.from({ length: 1000 }, (_, index) =>
      normalizePlatformChannel("twitch", { id: String(index + 1), login: `channel_${index}` }),
    );
  const library = await accounts.library();
  assert.equal(library.streamers.length, 1001);
  assert.equal(pending.length, 4, "Only four identity requests begin before pending requests complete");
  // Outstanding fixture promises do not hold a timer/socket or user profile.
  accounts.libraryVersion++;
  pending.splice(0).forEach((resolve) => resolve(null));
  accounts.libraryChannels = [];
  await accounts.creatorHydration;
});

test("explicit Kick follow restores a hidden creator after the in-memory broadcaster cache is cleared", async () => {
  const { accounts } = creatorLibraryFixture({ missingKickUserId: true });
  await accounts.library();
  await accounts.creatorHydration;
  const library = await accounts.library();
  await accounts.creatorHydration;
  await accounts.removeStreamer(library.streamers[0].id);
  accounts.kickIdentityCache.clear();
  assert.equal((await accounts.follow("kick", "xqc")).streamers[0].channels.length, 2);
});

test("an old identity task never publishes or reschedules disconnected base channels into a newer library generation", async () => {
  const { accounts, kick, service, profile } = creatorLibraryFixture();
  let finishIdentity, finishFollows, startIdentity;
  const identityStarted = new Promise((resolve) => (startIdentity = resolve));
  const requests = [],
    publications = [];
  service.request = async (url, options) =>
    creatorIdentityResponse(
      Object.fromEntries(
        await Promise.all(
          creatorIdentityQueries(url, options).map(async ({ alias, platform, id }) => {
            requests.push(`${platform}:${id}`);
            if (id !== "676") return [alias, null];
            const result = await new Promise((resolve) => {
              finishIdentity = resolve;
              startIdentity();
            });
            return [alias, result];
          }),
        ),
      ),
    );
  accounts.libraryListeners.add((value) => publications.push(value));
  await accounts.library();
  const oldTask = accounts.creatorHydration;
  await identityStarted;
  accounts.libraryVersion++;
  kick.follows = () =>
    new Promise((resolve) => {
      finishFollows = resolve;
    });
  const loadingNew = accounts.library();
  await new Promise(setImmediate);
  finishIdentity(profile);
  await oldTask;
  assert.equal(accounts.creatorHydration, null, "Old channels cannot start work labeled as the newer generation");
  assert.deepEqual(publications, []);
  finishFollows([kickChannel({ id: 779, slug: "other", user: { id: 888, username: "Other" } })]);
  const next = await loadingNew;
  await accounts.creatorHydration;
  assert.deepEqual(
    next.streamers.map((row) => row.slug),
    ["other"],
  );
  assert.deepEqual(requests, ["KICK:676", "KICK:888"]);
  assert.equal(
    publications.some((value) => value.streamers.some((row) => row.slug === "xqc")),
    false,
  );
});

function profileLibraryFixture({
  originDescription = "Business: theburntpeanut@studio.example",
  targetDescription = originDescription,
  verified = true,
  targetLogin = "theburntpeanut",
  direction = "twitch",
} = {}) {
  const source = normalizePlatformChannel("twitch", {
    id: "472066926",
    login: "theburntpeanut",
    name: "TheBurntPeanut",
    isLive: true,
    title: "Twitch stream",
  });
  const state = { live: true, title: "Kick stream", preview: "https://images.example/peanut-live.jpg" };
  const target = () =>
    kickChannel({
      id: 15462911,
      slug: targetLogin,
      user: { id: 16236772, username: "TheBurntPeanut" },
      livestream: state.live ? { is_live: true, session_title: state.title, thumbnail: state.preview } : null,
    });
  const kick = {
    user: direction === "kick" ? { id: "viewer" } : null,
    listeners: new Set(),
    snapshot: () => ({ platform: "kick" }),
    validate: async () => {},
    follows: async () => (direction === "kick" ? [target()] : []),
    lookup: async (login) => {
      if (login !== targetLogin) throw Object.assign(new Error("No channel"), { status: 404 });
      return target();
    },
    detail: async () => ({ id: 15462911, slug: targetLogin, user: { id: 16236772 } }),
    creatorProfile: async () =>
      normalizeCreatorProfile({
        platform: "kick",
        id: "16236772",
        login: targetLogin,
        name: "TheBurntPeanut",
        verified,
        description: targetDescription,
      }),
  };
  const profile = {
    id: "01JC34NPJPTXZX13KCMHEMQSFD",
    connections: [{ platform: "TWITCH", id: "472066926", username: "theburntpeanut" }],
  };
  const identities = new SevenTvIdentities({
    request: async (url, options) =>
      creatorIdentityResponse(
        Object.fromEntries(
          creatorIdentityQueries(url, options).map(({ alias, platform, id }) => [
            alias,
            platform === "TWITCH" && id === "472066926" ? profile : null,
          ]),
        ),
      ),
  });
  const accounts = new PlatformAccounts(kick, { identities });
  accounts.twitch.initialize = async () => {};
  accounts.youtube.initialize = async () => {};
  accounts.twitch.user = { id: "viewer" };
  accounts.twitch.follows = async () => (direction === "twitch" ? [source] : []);
  accounts.twitch.lookup = async (login) => {
    if (login !== source.login) throw Object.assign(new Error("No channel"), { status: 404 });
    return source;
  };
  accounts.twitch.creatorProfile = async () =>
    normalizeCreatorProfile({
      platform: "twitch",
      id: source.id,
      login: source.login,
      name: source.name,
      verified,
      description: originDescription,
    });
  return { accounts, source, kick, state };
}

async function hydratedLibrary(accounts) {
  await accounts.library();
  while (accounts.creatorHydration) await accounts.creatorHydration;
  return accounts.currentLibrary;
}

test("Following discovers corroborated Kick from Twitch and Twitch from Kick when 7TV lists only Twitch", async () => {
  for (const direction of ["twitch", "kick"]) {
    const { accounts } = profileLibraryFixture({ direction });
    const library = await hydratedLibrary(accounts);
    assert.equal(library.streamers.length, 1);
    assert.equal(library.streamers[0].channels.length, 2);
    const kick = library.streamers[0].channels.find((row) => row.platform === "kick");
    const twitch = library.streamers[0].channels.find((row) => row.platform === "twitch");
    assert.equal(String(kick.userId), "16236772");
    assert.equal(kick.identitySource, "profile");
    assert.equal(kick.profileProof, "verified_contact");
    assert.equal(twitch.identitySource, "7tv", "7TV decoration remains authoritative on origins and targets");
    const publicMetadata = JSON.stringify([library, accounts.libraryStore.store]);
    assert.equal(publicMetadata.includes("theburntpeanut@studio.example"), false);
    assert.equal(publicMetadata.includes("description"), false);
  }
});

test("main profile inference rejects matching names alone, generic contacts and unverified accounts", async () => {
  for (const options of [
    { originDescription: "Same name", targetDescription: "Same name" },
    { originDescription: "business@agency.example", targetDescription: "business@agency.example" },
    { targetDescription: "theburntpeanut@different.example" },
    { verified: false },
  ]) {
    const { accounts } = profileLibraryFixture(options);
    const library = await hydratedLibrary(accounts);
    assert.equal(library.streamers.length, 1);
    assert.equal(library.streamers[0].channels.length, 1);
  }
});

test("an explicitly published profile URL adds a differently named channel without matching names or contact", async () => {
  const { accounts } = profileLibraryFixture({
    originDescription: "My Kick: https://kick.com/peanut_alt",
    targetDescription: "",
    targetLogin: "peanut_alt",
    verified: false,
  });
  const library = await hydratedLibrary(accounts);
  assert.equal(library.streamers[0].channels.find((row) => row.platform === "kick").login, "peanut_alt");
  assert.equal(library.streamers[0].channels.find((row) => row.platform === "kick").profileProof, "profile_url");
});

test("Separate preserves inferred channels as local follows and persists exact-ID suppression", async () => {
  const { accounts } = profileLibraryFixture();
  const library = await hydratedLibrary(accounts);
  await accounts.unlink(library.streamers[0].id);
  const separated = await hydratedLibrary(accounts);
  assert.equal(separated.streamers.length, 2);
  assert.deepEqual(accounts.libraryStore.get("suppressedProfileLinks"), ["kick:16236772+twitch:472066926"]);
  assert.equal(
    accounts.libraryStore.get("follows").some((row) => row.platform === "kick"),
    true,
  );
  const callbacks = {
    profile: (platform, login) => accounts[platform].creatorProfile(login),
    lookup: (platform, login) => accounts.lookup(platform, login),
    store: accounts.libraryStore,
  };
  accounts.profiles = new ProfileConnections(callbacks);
  assert.equal((await hydratedLibrary(accounts)).streamers.length, 2, "Restarted inference does not undo separation");
  await accounts.link(["kick:theburntpeanut", "twitch:472066926"]);
  assert.equal((await hydratedLibrary(accounts)).streamers.length, 1, "Explicit linking restores a suppressed match");
  await accounts.unlink(accounts.currentLibrary.streamers[0].id);
  await accounts.unfollow("kick", "theburntpeanut");
  const removed = await hydratedLibrary(accounts);
  assert.equal(removed.streamers.length, 1);
  assert.deepEqual(
    removed.streamers[0].channels.map((row) => row.platform),
    ["twitch"],
  );
});

test("cached proof retains a relationship while derived channel live metadata refreshes independently", async () => {
  const { accounts, state } = profileLibraryFixture();
  const first = await hydratedLibrary(accounts);
  assert.equal(first.streamers[0].channels.find((row) => row.platform === "kick").isLive, true);
  const proofTime = accounts.profiles.cache.get("twitch:472066926").checkedAt;
  state.live = false;
  accounts.creatorChannels.get("kick:16236772").time = Date.now() - 61000;
  const offline = await hydratedLibrary(accounts);
  assert.equal(offline.streamers[0].channels.find((row) => row.platform === "kick").isLive, false);
  state.live = true;
  state.title = "New title";
  state.preview = "https://images.example/updated-preview.jpg";
  accounts.creatorChannels.get("kick:16236772").time = Date.now() - 61000;
  const updated = await hydratedLibrary(accounts);
  const kick = updated.streamers[0].channels.find((row) => row.platform === "kick");
  assert.equal(kick.title, "New title");
  assert.equal(new URL(kick.liveThumbnail).pathname, "/updated-preview.jpg");
  assert.equal(
    accounts.profiles.cache.get("twitch:472066926").checkedAt,
    proofTime,
    "Public proof and live metadata use separate lifetimes",
  );
});

test("signed-out derived Twitch metadata is faded/stale immediately without losing the confirmed relationship", async () => {
  const { accounts } = profileLibraryFixture({ direction: "kick" });
  await hydratedLibrary(accounts);
  accounts.twitch.user = null;
  accounts.twitch.lookup = async () => {
    throw new Error("Connect Twitch");
  };
  const library = await accounts.library();
  const twitch = library.streamers[0].channels.find((row) => row.platform === "twitch");
  assert.equal(twitch.metadataStale, true);
  assert.equal(twitch.isLive, false);
  await accounts.creatorHydration;
});

test("background creator discovery prioritizes live follows without changing card order", async () => {
  const { accounts } = libraryFixture();
  const started = [],
    waiting = [];
  const live = normalizePlatformChannel("twitch", { id: "99", login: "zz_live", isLive: true });
  accounts.identities = {
    cached: () => null,
    lookup: (_, id) => {
      started.push(id);
      return new Promise((resolve) => waiting.push(resolve));
    },
  };
  accounts.twitch.user = { id: "viewer" };
  accounts.twitch.follows = async () => [normalizePlatformChannel("twitch", { id: "1", login: "aa_offline" }), live];
  const library = await accounts.library();
  assert.equal(started[0], "99");
  assert.equal(library.streamers[0].slug, "zz_live");
  accounts.libraryVersion++;
  accounts.libraryChannels = [];
  waiting.splice(0).forEach((resolve) => resolve(null));
  await accounts.creatorHydration;
});

test("switching Twitch identity cannot reuse the previous account's imported follows", async () => {
  const { accounts } = libraryFixture();
  accounts.twitch.user = { id: "first-owner" };
  await accounts.initialize();
  accounts.cache.set("twitch", [normalizePlatformChannel("twitch", { id: "20", login: "private_follow" })]);
  accounts.twitch.user = { id: "second-owner" };
  accounts.notify();
  accounts.twitch.follows = async () => {
    throw new Error("Fixture refresh unavailable");
  };
  const library = await accounts.library();
  assert.equal(
    library.streamers.some((streamer) => streamer.channels.some((channel) => channel.platform === "twitch")),
    false,
  );
  assert.equal(library.errors.twitch, "Fixture refresh unavailable");
});

test("linked library cards follow changing live preview availability across refreshes", async () => {
  const { accounts, kick } = libraryFixture();
  let kickOnline = false,
    preview = null;
  kick.follows = async () => [
    kickChannel({
      slug: "creator",
      banner_picture: "https://images.example/kick-poster.jpg",
      livestream: kickOnline ? { is_live: true, thumbnail: preview } : null,
    }),
  ];
  accounts.twitch.user = { id: "owner" };
  accounts.twitch.follows = async () => [
    normalizePlatformChannel("twitch", {
      id: "20",
      login: "creator_twitch",
      isLive: true,
      thumbnail: "https://images.example/twitch-live.jpg",
    }),
  ];
  accounts.libraryStore.set("links", [["kick:creator", "twitch:20"]]);
  assert.equal((await accounts.library()).streamers[0].thumbnail, "https://images.example/twitch-live.jpg");
  kickOnline = true;
  assert.equal((await accounts.library()).streamers[0].thumbnail, "https://images.example/twitch-live.jpg");
  preview = { url: "https://images.example/kick-live.jpg" };
  assert.equal(new URL((await accounts.library()).streamers[0].thumbnail).pathname, "/kick-live.jpg");
  preview = { url: "https://images.example/kick-next.jpg" };
  assert.equal(new URL((await accounts.library()).streamers[0].thumbnail).pathname, "/kick-next.jpg");
});

test("Kick follows refresh live detail previews instead of retaining follow-list posters", async () => {
  const account = new KickAccount();
  account.user = { id: "fixture-owner" };
  let revision = 0;
  account.request = async (address, options) => {
    assert.equal(options.cache, "no-store");
    if (new URL(address, "https://kick.com").pathname === "/api/v2/channels/followed-page")
      return {
        data: {
          channels: [{ channel_slug: "creator", is_live: true, banner_picture: "https://images.example/poster.jpg" }],
        },
      };
    assert.equal(address, "/api/v2/channels/creator/info");
    return {
      data: {
        id: 42,
        slug: "creator",
        livestream: { is_live: true, thumbnail: { url: `https://images.example/live-${++revision}.jpg` } },
      },
    };
  };
  assert.equal(new URL((await account.follows())[0].thumbnail).pathname, "/live-1.jpg");
  const [next] = await account.follows();
  assert.equal(new URL(next.thumbnail).pathname, "/live-2.jpg");
  assert.equal(next.offlineThumbnail, "https://images.example/poster.jpg");
});

test("Kick whole-following refresh consumes all pages without per-channel preview requests", async () => {
  const account = new KickAccount();
  account.user = { id: "fixture-owner" };
  const calls = [];
  account.request = async (address) => {
    const url = new URL(address, "https://kick.com");
    calls.push(url.href);
    assert.equal(url.pathname, "/api/v2/channels/followed-page");
    return {
      data: url.searchParams.has("cursor")
        ? { channels: [{ channel_slug: "second", is_live: true }] }
        : { channels: [{ channel_slug: "first", is_live: true }], nextCursor: "next" },
    };
  };
  assert.deepEqual(
    (await account.follows({ enrich: false })).map((row) => row.login),
    ["first", "second"],
  );
  assert.equal(calls.length, 2);
});

test("a current offline Kick response clears a stale followed-page live flag", async () => {
  const account = new KickAccount();
  account.user = { id: "fixture-owner" };
  account.request = async (address) => ({
    data:
      new URL(address, "https://kick.com").pathname === "/api/v2/channels/followed-page"
        ? { channels: [{ channel_slug: "creator", is_live: true, viewer_count: 12, session_title: "Live now" }] }
        : { id: 42, slug: "creator", livestream: null },
  });
  const [channel] = await account.follows();
  assert.equal(channel.isLive, false);
  assert.equal(channel.liveThumbnail, null);
});

test(
  "a slow Kick preview cannot delay Following or an offline linked Kick source recheck",
  { timeout: 3000 },
  async () => {
    const { accounts } = libraryFixture();
    accounts.hydrateCreators = () => {};
    const kick = new KickAccount();
    accounts.kick = kick;
    kick.user = { id: "owner" };
    kick.validate = async () => {};
    const pending = new Map(),
      calls = [],
      updates = [];
    let hold = true;
    kick.request = async (address) => {
      const url = new URL(address, "https://kick.com");
      calls.push(url.pathname);
      if (url.pathname === "/api/v2/channels/followed-page")
        return {
          data: {
            channels: [
              { channel_slug: "creator", is_live: false },
              ...Array.from({ length: 12 }, (_, index) => ({ channel_slug: `live${index}`, is_live: true })),
            ],
          },
        };
      const login = url.pathname.split("/")[4];
      const data = {
        id: login === "creator" ? 42 : 100 + Number(login.slice(4)),
        slug: login,
        livestream: { is_live: true, thumbnail: { url: `https://images.example/${login}.webp` } },
      };
      return hold ? new Promise((resolve) => pending.set(login, () => resolve({ data }))) : { data };
    };
    accounts.twitch.user = { id: "twitch-owner" };
    accounts.twitch.follows = async () => [
      normalizePlatformChannel("twitch", { id: "20", login: "creator_twitch", isLive: true }),
    ];
    accounts.libraryStore.set("links", [["kick:creator", "twitch:20"]]);
    accounts.libraryListeners.add((library) => updates.push(library));
    try {
      const library = await accounts.library();
      assert.equal(
        library.streamers.flatMap((row) => row.channels).filter((row) => row.platform === "kick" && row.isLive).length,
        0,
      );
      assert.equal(pending.size, 4, "Preview requests stay bounded while Following already displays its new snapshot");
      assert.equal(
        [...pending.keys()][0],
        "creator",
        "A linked offline source is checked ahead of unrelated preview work",
      );
      pending.get("creator")();
      await new Promise(setImmediate);
      const updated = updates.find((entry) =>
        entry.streamers.flatMap((row) => row.channels).some((row) => row.login === "creator" && row.isLive),
      );
      assert.ok(updated, "Kick becoming live is published without waiting for all previews");
      assert.ok(pending.has("live0"), "An unrelated preview is still pending when Kick live status publishes");
      assert.equal(calls.filter((path) => path === "/api/v2/channels/followed-page").length, 1);
    } finally {
      hold = false;
      for (const release of pending.values()) release();
      await accounts.metadataHydration;
      await accounts.creatorHydration;
    }
  },
);

test(
  "a superseded Kick metadata refresh cannot publish into a newer Following snapshot",
  { timeout: 3000 },
  async () => {
    const { accounts } = libraryFixture();
    accounts.hydrateCreators = () => {};
    const kick = new KickAccount();
    accounts.kick = kick;
    kick.user = { id: "owner" };
    kick.validate = async () => {};
    let online = true,
      release;
    kick.request = async (address) => {
      if (new URL(address, "https://kick.com").pathname === "/api/v2/channels/followed-page")
        return { data: { channels: [{ channel_slug: "creator", is_live: online }] } };
      return new Promise((resolve) => {
        release = () => resolve({ data: { id: 42, slug: "creator", livestream: { is_live: true } } });
      });
    };
    const updates = [];
    accounts.libraryListeners.add((library) => updates.push(library));
    await accounts.library();
    online = false;
    assert.equal((await accounts.library()).streamers[0].channels[0].isLive, false);
    release();
    await accounts.metadataHydration;
    await new Promise(setImmediate);
    assert.equal(accounts.currentLibrary.streamers[0].channels[0].isLive, false);
    assert.equal(
      updates.some((entry) => entry.streamers[0].channels[0].isLive),
      false,
    );
  },
);

test(
  "a large local Kick following list returns its stale snapshot while all saved offline channels refresh",
  { timeout: 3000 },
  async () => {
    const { accounts } = libraryFixture();
    accounts.hydrateCreators = () => {};
    const kick = new KickAccount();
    accounts.kick = kick;
    kick.validate = async () => {};
    const saved = Array.from({ length: 40 }, (_, index) =>
      kickChannel({ channel_slug: `saved${index}`, is_live: false }),
    );
    accounts.libraryStore.set("follows", saved);
    const pending = [],
      calls = [];
    let hold = true;
    kick.request = async (address) => {
      const login = new URL(address, "https://kick.com").pathname.split("/")[4];
      calls.push(login);
      const data = { id: 100 + Number(login.slice(5)), slug: login, livestream: { is_live: true } };
      return hold ? new Promise((resolve) => pending.push(() => resolve({ data }))) : { data };
    };
    try {
      const library = await accounts.library();
      assert.equal(library.streamers.length, 40);
      assert.ok(library.streamers.every((row) => row.channels[0].metadataStale));
      assert.equal(calls.length, 4);
    } finally {
      hold = false;
      for (const release of pending) release();
      await accounts.metadataHydration;
    }
    assert.equal(calls.length, 40);
    assert.ok(
      accounts.currentLibrary.streamers.every((row) => row.channels[0].isLive && !row.channels[0].metadataStale),
    );
  },
);

test("Kick preview rate limiting stops queued requests while retaining the complete following snapshot", async () => {
  const account = new KickAccount();
  const rows = Array.from({ length: 12 }, (_, index) =>
    kickChannel({ channel_slug: `creator${index}`, is_live: true }),
  );
  let calls = 0;
  account.lookup = async () => {
    calls++;
    throw Object.assign(new Error("Kick is limiting requests."), { status: 429, code: "RATE_LIMIT" });
  };
  assert.deepEqual(await account.refreshMetadata(rows), rows);
  assert.equal(calls, 4);
});

test("known Kick broadcaster identities bind linked metadata and allow confirmed offline transitions", async () => {
  const account = new KickAccount();
  const prior = kickChannel({ id: 42, slug: "creator", user: { id: 99 }, livestream: { is_live: true } });
  account.lookup = async () => kickChannel({ id: 42, slug: "creator", livestream: null });
  const [offline] = await account.refreshMetadata([prior], { confirmedLive: [] });
  assert.equal(offline.isLive, false);
  assert.equal(offline.userId, 99);
  const unknown = kickChannel({ slug: "creator", user: { id: 99 } });
  account.lookup = async () => kickChannel({ id: 42, slug: "creator", livestream: { is_live: true } });
  account.detail = async () => ({ id: 42, user: { id: 100 } });
  const updates = [];
  assert.deepEqual(
    await account.refreshMetadata([unknown], { priority: ["creator"], onUpdate: (row) => updates.push(row) }),
    [unknown],
  );
  assert.equal(updates.length, 0, "A reused channel name cannot upgrade a different creator's stream");
});

test(
  "background Kick metadata upgrades an inferred identity even before its first cached preview exists",
  { timeout: 3000 },
  async () => {
    const { accounts } = libraryFixture();
    accounts.hydrateCreators = () => {};
    const kick = new KickAccount();
    accounts.kick = kick;
    kick.validate = async () => {};
    kick.request = async (address) => ({
      data: address.endsWith("/info")
        ? { id: 42, slug: "creator", livestream: { is_live: true } }
        : { id: 42, slug: "creator", user: { id: 99 } },
    });
    const identity = {
      id: "verified-creator",
      connections: [
        { platform: "twitch", id: "20", login: "creator_twitch", name: "Creator" },
        { platform: "kick", id: "99", login: "creator", name: "Creator" },
      ],
    };
    accounts.identities = { cached: (platform, id) => (platform === "twitch" && id === "20" ? identity : null) };
    accounts.twitch.user = { id: "twitch-owner" };
    accounts.twitch.follows = async () => [
      normalizePlatformChannel("twitch", { id: "20", login: "creator_twitch", isLive: true }),
    ];
    await accounts.library();
    await accounts.metadataHydration;
    const source = accounts.currentLibrary.streamers[0].channels.find((channel) => channel.platform === "kick");
    assert.equal(source.isLive, true);
    assert.equal(source.userId, 99);
    assert.equal(source.identitySource, "7tv");
    assert.equal(source.metadataStale, false);
    assert.equal(accounts.creatorChannels.get("kick:99").channel.isLive, true);
  },
);

test("simultaneous Kick metadata consumers share one request and a failed request can be retried", async () => {
  const account = new KickAccount();
  let calls = 0,
    release;
  account.request = async () => {
    calls++;
    return new Promise((resolve) => {
      release = resolve;
    });
  };
  const first = account.lookup("creator"),
    second = account.lookup("Creator");
  assert.equal(calls, 1);
  release({ data: { id: 42, slug: "creator", livestream: { is_live: true } } });
  assert.deepEqual(await first, await second);
  assert.equal(account.metadataRequests.size, 0);
  account.request = async () => {
    throw new Error("Temporary failure");
  };
  await assert.rejects(account.lookup("creator"), /Temporary/);
  assert.equal(account.metadataRequests.size, 0);
  account.request = async () => ({ data: { id: 42, slug: "creator", livestream: null } });
  assert.equal((await account.lookup("creator")).isLive, false);
});

test("a failed Following refresh marks cached live metadata stale while retaining the channel", async () => {
  const { accounts, kick, fresh } = libraryFixture();
  kick.follows = async () => [fresh];
  assert.equal((await accounts.library()).streamers[0].channels[0].isLive, true);
  kick.follows = async () => {
    throw new Error("Temporary follow failure");
  };
  const library = await accounts.library();
  assert.equal(library.streamers[0].channels[0].isLive, true);
  assert.equal(library.streamers[0].channels[0].metadataStale, true);
  assert.equal(library.errors.kick, "Temporary follow failure");
});

function autoGroupFixture() {
  const { accounts } = libraryFixture();
  const kick = new KickAccount();
  accounts.kick = kick;
  const channel = kickChannel({ id: 42, slug: "creator", user: { id: 99 }, livestream: null });
  const twitch = normalizePlatformChannel("twitch", { id: "20", login: "creator_twitch", isLive: true });
  const fixed = kickChannel({ id: 43, slug: "fixed", livestream: { is_live: true } });
  const library = {
    streamers: [
      { id: "creator-group", name: "Creator", channels: [channel, twitch] },
      { id: "fixed-group", name: "Fixed", channels: [fixed] },
    ],
    errors: {},
  };
  accounts.library = async () => library;
  const group = {
    name: "Saved",
    channels: [
      { platform: "twitch", login: "creator_twitch", channelId: "20", name: "Creator", selection: "auto" },
      { platform: "kick", login: "fixed", channelId: "fixed", name: "Fixed" },
    ],
    main: "twitch:creator_twitch",
    alignment: "left",
    ratio: 0.65,
  };
  return { accounts, kick, channel, group };
}

test("opening an Auto multiview group rechecks only its candidates and chooses newly live linked Kick", async () => {
  const { accounts, kick, channel, group } = autoGroupFixture();
  const calls = [];
  kick.lookup = async (login) => {
    calls.push(login);
    return kickChannel({ id: 42, slug: "creator", user: { id: 99 }, livestream: { is_live: true } });
  };
  const result = await accounts.multiviewSources(group, ["kick", "twitch"]);
  assert.equal(result.entries[0].platform, "kick");
  assert.equal(result.entries[0].isMain, true);
  assert.equal(result.entries[0].playbackSelection, "auto");
  assert.equal(result.entries[0].streamer.channels.find((row) => row.platform === "kick").isLive, true);
  assert.equal(result.entries[1].login, "fixed");
  assert.equal(result.entries[1].playbackSelection, "kick");
  assert.deepEqual(calls, ["creator"]);
  assert.equal(channel.isLive, false, "Group resolution does not mutate the renderer's earlier library snapshot");
});

test("fixed multiview group selections require no extra source lookups", async () => {
  const { accounts, kick, group } = autoGroupFixture();
  delete group.channels[0].selection;
  kick.lookup = async () => {
    throw new Error("Unexpected source query");
  };
  const result = await accounts.multiviewSources(group, ["kick", "twitch"]);
  assert.equal(result.entries[0].platform, "twitch");
  assert.equal(result.entries[0].playbackSelection, "twitch");
});

test("failed or mismatched Kick group candidates prefer usable fresh Twitch over cached live Kick", async () => {
  for (const mismatched of [false, true]) {
    const { accounts, kick, channel, group } = autoGroupFixture();
    channel.isLive = channel.live = true;
    kick.lookup = async () => {
      if (!mismatched) throw new Error("Kick is temporarily unavailable");
      return kickChannel({ id: 42, slug: "creator", user: { id: 100 }, livestream: { is_live: true } });
    };
    const result = await accounts.multiviewSources(group, ["kick", "twitch"]);
    assert.equal(result.entries[0].platform, "twitch");
    assert.equal(result.entries[0].streamer.channels.find((row) => row.platform === "kick").metadataStale, true);
  }
});

test(
  "group source selection has a bounded deadline independent of unrelated background metadata",
  { timeout: 1000 },
  async () => {
    const { accounts, kick, group } = autoGroupFixture();
    kick.lookup = async () => new Promise(() => {});
    accounts.metadataHydration = new Promise(() => {});
    // Hold a normal timer so Node stays alive while the unref'ed AbortSignal runs.
    const timer = setTimeout(() => {}, 100);
    try {
      const result = await accounts.multiviewSources(group, ["kick", "twitch"], { signal: AbortSignal.timeout(10) });
      assert.equal(result.entries[0].platform, "twitch");
      assert.equal(result.entries[0].playbackSelection, "auto");
    } finally {
      clearTimeout(timer);
    }
  },
);

test("Kick library lookup uses current snapshot metadata independently of obsolete raw thumbnails", async () => {
  for (const legacy of ["forbidden", "missing-preview"]) {
    const account = new KickAccount();
    const calls = [];
    account.request = async (address, options) => {
      calls.push(address);
      assert.equal(options.cache, "no-store");
      if (address === "/api/v2/channels/creator") {
        if (legacy === "forbidden") throw Object.assign(new Error("Legacy detail blocked"), { status: 403 });
        return { data: { id: 42, slug: "creator", livestream: { is_live: true, thumbnail: null } } };
      }
      assert.equal(address, "/api/v2/channels/creator/info");
      return {
        data: {
          id: 42,
          slug: "creator",
          user: { username: "Creator" },
          livestream: {
            is_live: true,
            thumbnail: {
              url: "https://images.kick.com/video_thumbnails/fixture/snapshot/720.webp?versionId=current-frame",
              responsive: "https://images.kick.com/video_thumbnails/fixture/snapshot/480.webp 640w",
            },
          },
        },
      };
    };
    const channel = await account.lookup("Creator");
    assert.equal(channel.isLive, true);
    assert.equal(new URL(channel.liveThumbnail).pathname, "/video_thumbnails/fixture/snapshot/720.webp");
    assert.equal(new URL(channel.liveThumbnail).searchParams.get("versionId"), "current-frame");
    assert.deepEqual(calls, ["/api/v2/channels/creator/info"]);
  }
});

test("Kick metadata lookup rejects mismatched channels and malformed channel IDs", async () => {
  const account = new KickAccount();
  for (const row of [
    { id: 42, slug: "someone_else" },
    { id: 0, slug: "creator" },
    { id: -1, slug: "creator" },
    { id: {}, slug: "creator" },
    { id: "../42", slug: "creator" },
    { id: Number.MAX_SAFE_INTEGER + 1, slug: "creator" },
    { id: 42, slug: {} },
  ]) {
    account.request = async () => ({ data: row });
    await assert.rejects(account.lookup("creator"), /unfamiliar channel identity/);
    assert.equal(account.channels.size, 0);
  }
  account.request = async () => ({ data: { data: { id: "42", slug: "Creator", livestream: null } } });
  assert.equal((await account.lookup("creator")).channelId, "42");
});

test("Kick preview refresh cannot overwrite the raw broadcaster and chat identities", async () => {
  const account = new KickAccount();
  const raw = { id: 42, slug: "creator", user: { id: 99, username: "Creator" }, chatroom: { id: 43 } };
  account.channels.set("creator", { data: raw, time: Date.now() });
  const calls = [];
  account.request = async (address) => {
    calls.push(address);
    if (address === "/api/v2/channels/creator/info")
      return {
        data: {
          id: 42,
          slug: "creator",
          user: { username: "Creator" },
          livestream: { is_live: true, thumbnail: { url: "https://images.example/current-frame.webp" } },
        },
      };
    assert.equal(address, "/api/v2/channels/42/messages");
    return { data: { messages: [] } };
  };
  await account.lookup("creator");
  assert.equal(account.channels.get("creator").data, raw);
  assert.equal(await account.detail("creator"), raw);
  const history = await account.chatHistory("creator");
  assert.equal(history.channelId, 99);
  assert.equal(history.broadcastId, 42);
  assert.equal(history.roomId, 43);
  assert.deepEqual(calls, ["/api/v2/channels/creator/info", "/api/v2/channels/42/messages"]);
});

test("Kick follow enrichment retains fresh rows when only one preview request fails", async () => {
  const account = new KickAccount();
  account.user = { id: "fixture-owner" };
  const calls = [];
  account.request = async (address) => {
    calls.push(address);
    if (new URL(address, "https://kick.com").pathname === "/api/v2/channels/followed-page")
      return {
        data: {
          channels: [
            { channel_slug: "working", is_live: true, viewer_count: 12 },
            {
              channel_slug: "unavailable",
              is_live: true,
              viewer_count: 8,
              session_title: "Fresh follow-page title",
              thumbnail: { src: "https://images.example/follow-page-frame.webp" },
            },
            { channel_slug: "offline", is_live: false, banner_picture: "https://images.example/offline.webp" },
          ],
        },
      };
    if (address === "/api/v2/channels/unavailable/info")
      throw Object.assign(new Error("Temporary preview failure"), { status: 503 });
    assert.equal(address, "/api/v2/channels/working/info");
    return {
      data: {
        id: 42,
        slug: "working",
        livestream: { is_live: true, viewer_count: 14, thumbnail: { url: "https://images.example/new-frame.webp" } },
      },
    };
  };
  const rows = await account.follows();
  assert.equal(rows.length, 3);
  assert.equal(new URL(rows[0].liveThumbnail).pathname, "/new-frame.webp");
  assert.equal(rows[0].viewers, 14);
  assert.equal(new URL(rows[1].liveThumbnail).pathname, "/follow-page-frame.webp");
  assert.equal(rows[1].title, "Fresh follow-page title");
  assert.equal(rows[1].viewers, 8);
  assert.equal(rows[2].isLive, false);
  assert.equal(rows[2].thumbnail, "https://images.example/offline.webp");
  assert.equal(calls.length, 3);
});

test("Kick follow enrichment propagates an expired account instead of hiding its authentication failure", async () => {
  const account = new KickAccount();
  account.user = { id: "fixture-owner" };
  const expired = Object.assign(new Error("Reconnect your Kick account."), { status: 401, code: "SESSION_EXPIRED" });
  account.request = async (address) => {
    if (new URL(address, "https://kick.com").pathname === "/api/v2/channels/followed-page")
      return { data: { channels: [{ channel_slug: "creator", is_live: true }] } };
    assert.equal(address, "/api/v2/channels/creator/info");
    throw expired;
  };
  await assert.rejects(account.follows(), (error) => error === expired);
});

test("adding a channel during a library refresh includes the new follow before its request returns", async () => {
  const { accounts, kick, old } = libraryFixture();
  await accounts.initialize();
  let release,
    reads = 0;
  kick.follows = async () =>
    ++reads === 1
      ? new Promise((resolve) => {
          release = resolve;
        })
      : [old];
  const refresh = accounts.library();
  await new Promise(setImmediate);
  const added = accounts.follow("kick", "fresh");
  await new Promise(setImmediate);
  release([old]);
  const result = await added;
  await refresh;
  assert.deepEqual(result.streamers.map((streamer) => streamer.channels[0].login).sort(), ["fresh", "old"]);
  assert.equal(reads, 2);
});

test("canonical Kick identity keeps links and removed follows stable through offline/live transitions", async () => {
  const { accounts, kick } = libraryFixture();
  let online = false;
  kick.follows = async () => [
    kickChannel(
      online ? { id: 42, slug: "creator", livestream: { is_live: true } } : { channel_slug: "creator", is_live: false },
    ),
  ];
  accounts.twitch.user = { id: "owner" };
  accounts.twitch.follows = async () => [
    normalizePlatformChannel("twitch", { id: "20", login: "creator_twitch", isLive: true }),
  ];
  await accounts.initialize();
  const linked = await accounts.link(["kick:creator", "twitch:20"]);
  assert.equal(linked.streamers.length, 1);
  online = true;
  assert.equal((await accounts.library()).streamers.length, 1);
  online = false;
  await accounts.unfollow("kick", "creator");
  online = true;
  const result = await accounts.library();
  assert.equal(
    result.streamers.flatMap((row) => row.channels).some((channel) => channel.platform === "kick"),
    false,
  );
  assert.equal(accounts.libraryVersion, 2);
});

test("unlinking during a refresh publishes separate streamer cards without repeated invalidation", async () => {
  const { accounts, kick, old } = libraryFixture();
  const twitch = normalizePlatformChannel("twitch", { id: "20", login: "creator_twitch" });
  accounts.twitch.user = { id: "owner" };
  accounts.twitch.follows = async () => [twitch];
  await accounts.initialize();
  await accounts.link(["kick:old", "twitch:20"]);
  let release,
    reads = 0;
  kick.follows = async () =>
    ++reads === 1
      ? new Promise((resolve) => {
          release = resolve;
        })
      : [old];
  const refresh = accounts.library();
  await new Promise(setImmediate);
  const unlink = accounts.unlink("kick:old+twitch:20");
  release([old]);
  assert.equal((await unlink).streamers.length, 2);
  await refresh;
  assert.equal(reads, 2);
});

test("own Kick requests keep cookie credentials in main and bind chat writes to the resolved chat room", async () => {
  const account = new KickAccount();
  account.user = { id: "owner", username: "Owner" };
  let sends = 0;
  globalThis.roundhouseTestSession = {
    cookies: {
      get: async () => [
        { name: "session_token", value: "kick-main-token" },
        { name: "XSRF-TOKEN", value: "csrf%20value" },
      ],
    },
    fetch: async (input, options) => {
      const path = new URL(input).pathname;
      assert.equal(options.headers.Authorization, "Bearer kick-main-token");
      assert.equal(options.headers["X-XSRF-TOKEN"], "csrf value");
      if (path === "/api/v2/channels/creator") return reply({ id: 42, slug: "creator", chatroom: { id: 43 } });
      assert.equal(path, "/api/v2/messages/send/43");
      assert.equal(options.method, "POST");
      assert.deepEqual(JSON.parse(options.body), {
        content: "Reply",
        type: "reply",
        metadata: { original_message: { id: "prior", content: "Hello" } },
      });
      sends++;
      return reply({ id: "sent-message" });
    },
  };
  const result = await account.send({
    channel: "creator",
    content: "Reply",
    replyTo: { id: "prior", content: "Hello" },
  });
  assert.equal(sends, 1);
  assert.equal(result.id, "sent-message");
  assert.equal(JSON.stringify(account.snapshot()).includes("kick-main-token"), false);
  await assert.rejects(account.request("https://evil.example/cookies"), /Invalid Kick/);
});

test("own Kick history returns only normalized chat data and explicit stream subscription identities", async () => {
  const account = new KickAccount();
  globalThis.roundhouseTestSession = {
    cookies: { get: async () => [] },
    fetch: async (input) => {
      const path = new URL(input).pathname;
      if (path === "/api/v2/channels/creator")
        return reply({ id: 42, slug: "creator", chatroom: { id: 43 }, user: { id: 99 } });
      assert.equal(path, "/api/v2/channels/42/messages");
      return reply({
        data: {
          messages: [{ id: "first", content: "Hi", sender: { id: 5, username: "Viewer" } }],
          pinned_message: {
            message: { id: "pinned", content: "Pinned hello", sender: { id: 6, username: "Moderator" } },
            pinned_by: { id: 6 },
          },
        },
      });
    },
  };
  const history = await account.chatHistory("creator");
  assert.equal(history.roomId, 43);
  assert.equal(history.channelId, 99);
  assert.equal(history.broadcastId, 42);
  assert.equal(history.messages[0].name, "Viewer");
  assert.equal(history.messages[0].text, "Hi");
  assert.equal(history.announcement.text, "Pinned hello");
  assert.equal(history.announcement.name, "Moderator");
});

test("saved live follows and cached profile proofs cannot announce an unobserved broadcast", async () => {
  const { accounts } = profileLibraryFixture();
  await hydratedLibrary(accounts);
  assert.equal(
    accounts.profiles.cached(accounts.currentLibrary.streamers[0].channels.find((row) => row.platform === "twitch"))[0]
      .channel.isLive,
    true,
  );
  accounts.creatorChannels.clear();
  accounts.currentLibrary = null;
  accounts.hydrateCreators = () => {};
  const restarted = await accounts.library();
  const kick = restarted.streamers[0].channels.find((row) => row.platform === "kick");
  assert.equal(kick.isLive, false);
  assert.equal(kick.metadataStale, true);

  const account = new KickAccount();
  account.validate = async () => {};
  accounts.kick = account;
  accounts.hydrateMetadata = () => {};
  accounts.libraryStore.set("follows", [kickChannel({ slug: "saved", livestream: { is_live: true } })]);
  const saved = (await accounts.library()).streamers
    .flatMap((streamer) => streamer.channels)
    .find((row) => row.login === "saved");
  assert.equal(saved.isLive, false);
  assert.equal(saved.metadataStale, true);
});

test("stale Kick follow live reports never briefly reappear before an offline check", async () => {
  const { accounts } = libraryFixture();
  const kick = new KickAccount();
  accounts.kick = kick;
  kick.user = { id: "viewer" };
  kick.validate = async () => {};
  accounts.hydrateCreators = () => {};
  kick.request = async (address) => ({
    data: address.includes("followed-page")
      ? { channels: [{ channel_slug: "creator", is_live: true, session_title: "Old stream" }] }
      : { id: 42, slug: "creator", livestream: null },
  });
  const publications = [];
  accounts.libraryListeners.add((library) => publications.push(library));
  for (let refresh = 0; refresh < 3; refresh++) {
    assert.equal((await accounts.library()).streamers[0].isLive, false);
    await accounts.metadataHydration;
    assert.equal(accounts.currentLibrary.streamers[0].isLive, false);
  }
  assert.ok(publications.every((library) => !library.streamers[0].isLive));
});

test("Twitch live monitoring batches only stream checks and clears ended broadcasts", async () => {
  const account = twitch(vault());
  account.user = { id: "viewer" };
  const channels = Array.from({ length: 205 }, (_, index) =>
    normalizePlatformChannel("twitch", {
      id: String(index + 1),
      login: `creator${index + 1}`,
      isLive: true,
    }),
  );
  const calls = [];
  account.request = async (path, params, options) => {
    calls.push({ path, params, options });
    return {
      data: params.user_id.includes("1")
        ? [
            {
              user_id: "1",
              user_login: "creator1",
              type: "live",
              title: "Just started",
              game_name: "Games",
              viewer_count: 12,
              started_at: "2026-11-06T12:00:00Z",
              thumbnail_url: "https://images.example/{width}x{height}.jpg",
            },
          ]
        : [],
    };
  };
  const result = await account.liveStatuses(channels);
  assert.deepEqual(
    calls.map((call) => [call.path, call.params.user_id.length, call.options.cache]),
    [
      ["streams", 100, "no-store"],
      ["streams", 100, "no-store"],
      ["streams", 5, "no-store"],
    ],
  );
  assert.equal(result[0].title, "Just started");
  assert.equal(result[0].isLive, true);
  assert.ok(result[0].liveCheckedAt > 0);
  assert.ok(result.slice(1).every((channel) => !channel.isLive && !channel.live && !channel.startedAt));
  assert.equal(account.lookupCache.get("creator205").channel.isLive, false);
  assert.equal(account.lookupCache.size, 200);
});

test("Kick live monitoring uses one follow scan, confirms live reports and leaves failed checks unknown", async () => {
  const account = new KickAccount();
  account.user = { id: "viewer" };
  const calls = [];
  account.request = async (address) => {
    calls.push(address);
    if (address.includes("followed-page"))
      return {
        data: {
          channels: [
            { channel_slug: "offline", is_live: false },
            { channel_slug: "stale_live", is_live: true },
          ],
        },
      };
    if (address.includes("/unknown/")) throw new Error("Offline network");
    const slug = address.split("/")[4];
    return {
      data: { id: slug === "stale_live" ? 42 : 43, slug, livestream: slug === "manual" ? { is_live: true } : null },
    };
  };
  const result = await account.liveStatuses(
    ["offline", "stale_live", "manual", "unknown"].map((slug) => kickChannel({ slug })),
  );
  assert.equal(calls.filter((address) => address.includes("followed-page")).length, 1);
  assert.equal(
    calls.some((address) => address.includes("/offline/")),
    false,
  );
  assert.equal(result.find((channel) => channel.login === "stale_live").isLive, false);
  assert.equal(result.find((channel) => channel.login === "manual").isLive, true);
  assert.equal(
    result.some((channel) => channel.login === "unknown"),
    false,
  );
});

test("live updates preserve identity groups, skip unchanged publishes and reject older status evidence", async () => {
  const { accounts } = profileLibraryFixture();
  await hydratedLibrary(accounts);
  const kick = accounts.currentLibrary.streamers[0].channels.find((row) => row.platform === "kick");
  const publications = [];
  accounts.libraryListeners.add((library) => publications.push(library));
  await accounts.applyLiveStatuses([{ ...kick, isLive: false, live: false, liveCheckedAt: 200 }]);
  assert.equal(accounts.currentLibrary.streamers.length, 1);
  assert.equal(accounts.currentLibrary.streamers[0].channels.length, 2);
  assert.equal(accounts.creatorChannels.get("kick:16236772").channel.isLive, false);
  await accounts.applyLiveStatuses([{ ...kick, isLive: true, live: true, liveCheckedAt: 100 }]);
  assert.equal(accounts.currentLibrary.streamers[0].channels.find((row) => row.platform === "kick").isLive, false);
  await accounts.applyLiveStatuses([{ ...kick, isLive: false, live: false, liveCheckedAt: 300 }]);
  assert.equal(publications.length, 1);
});
