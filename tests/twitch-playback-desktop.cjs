// Isolated Electron/main/native regression. OAuth, website cookies, network and
// media are fixtures; MPV receives lavfi while the actual Twitch relay is read
// by a controlled loopback consumer. No real accounts or chat writes are used.
const { _electron: electron, expect } = require("@playwright/test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");
const { promisify } = require("node:util");
const runFile = promisify(execFile);

const cleanupScript = `
$fixtureProfile = $env:ROUNDHOUSE_DESKTOP_FIXTURE_PROFILE
$fixtureExecutable = $env:ROUNDHOUSE_DESKTOP_FIXTURE_EXECUTABLE
$argument = '(?i)(?:^|\\s)"?--user-data-dir="?' + [regex]::Escape($fixtureProfile) + '"?(?:\\s|$)'
$processes = @(Get-CimInstance Win32_Process)
$owned = [System.Collections.Generic.HashSet[int]]::new()
foreach ($item in $processes) {
  if ($item.ExecutablePath -ieq $fixtureExecutable -and $item.CommandLine -match $argument) {
    [void]$owned.Add([int]$item.ProcessId)
  }
}
do {
  $added = $false
  foreach ($item in $processes) {
    if ($owned.Contains([int]$item.ParentProcessId) -and $owned.Add([int]$item.ProcessId)) { $added = $true }
  }
} while ($added)
foreach ($id in $owned) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
ConvertTo-Json -InputObject @($owned)
`;

async function cleanupFixtureProcesses(profile, executable) {
  const workspace = path.resolve(".").toLowerCase();
  const absoluteProfile = path.resolve(profile),
    absoluteExecutable = path.resolve(executable);
  assert.equal(path.dirname(absoluteProfile).toLowerCase(), path.resolve(".cache").toLowerCase());
  assert.match(path.basename(absoluteProfile), /^twitch-playback-desktop-\d+$/);
  assert.ok(
    absoluteExecutable.toLowerCase().startsWith(workspace + path.sep),
    "Cleanup requires the exact workspace executable",
  );
  const { stdout } = await runFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", cleanupScript], {
    windowsHide: true,
    timeout: 15000,
    env: {
      ...process.env,
      ROUNDHOUSE_DESKTOP_FIXTURE_PROFILE: absoluteProfile,
      ROUNDHOUSE_DESKTOP_FIXTURE_EXECUTABLE: absoluteExecutable,
    },
  });
  return JSON.parse(stdout.trim() || "[]");
}

async function launchFixture(options, profile, executable, launch = electron.launch.bind(electron)) {
  try {
    return await launch({ ...options, timeout: 30000 });
  } catch (error) {
    await cleanupFixtureProcesses(profile, executable);
    throw error;
  }
}

async function closeFixture(application, profile, executable, fixtureProcess) {
  let timeout;
  try {
    if (fixtureProcess.exitCode === null)
      await Promise.race([
        application.close(),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error("Fixture close timed out.")), 10000);
        }),
      ]);
  } finally {
    clearTimeout(timeout);
    await cleanupFixtureProcesses(profile, executable);
  }
}

async function testCleanup() {
  const executable = require("electron");
  const profile = path.resolve(".cache", `twitch-playback-desktop-${Date.now()}`);
  const otherProfile = path.resolve(".cache", `twitch-playback-desktop-${Date.now() + 1}`);
  for (const folder of [profile, otherProfile]) fs.mkdirSync(folder, { recursive: true });
  const entry = path.join(profile, "cleanup-app.cjs");
  fs.writeFileSync(
    entry,
    'const {app,BrowserWindow}=require("electron");app.whenReady().then(()=>new BrowserWindow({show:false}).loadURL("about:blank"));',
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const children = [];
  try {
    const unrelated = spawn(executable, [entry, `--user-data-dir=${otherProfile}`], {
      env,
      windowsHide: true,
      stdio: "ignore",
    });
    children.push(unrelated);
    const failure = new Error("Simulated Playwright launch failure");
    let fixtureChild;
    await assert.rejects(
      launchFixture({}, profile, executable, async () => {
        fixtureChild = spawn(executable, [entry, `--user-data-dir=${profile}`], {
          env,
          windowsHide: true,
          stdio: "ignore",
        });
        children.push(fixtureChild);
        await new Promise((resolve) => setTimeout(resolve, 1000));
        throw failure;
      }),
      (error) => error === failure,
    );
    await expect.poll(() => fixtureChild.exitCode !== null || fixtureChild.signalCode !== null).toBe(true);
    assert.equal(unrelated.exitCode, null, "Cleanup leaves another isolated profile untouched");
    assert.equal(unrelated.signalCode, null);
    await assert.rejects(cleanupFixtureProcesses(path.resolve(".cache", "unrelated-profile"), executable));
    await assert.rejects(cleanupFixtureProcesses(profile, path.resolve("../outside/electron.exe")));
    assert.deepEqual(await cleanupFixtureProcesses(profile, executable), []);
    console.log(
      "Twitch fixture cleanup: launch-failure process tree removed, other profile preserved, unsafe targets rejected",
    );
  } finally {
    await cleanupFixtureProcesses(profile, executable);
    await cleanupFixtureProcesses(otherProfile, executable);
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}

module.exports = async () => {
  const profile = path.resolve(".cache", `twitch-playback-desktop-${Date.now()}`);
  fs.mkdirSync(profile, { recursive: true });
  // Saved creator metadata survives an account unlink or token expiry. Opening
  // its Twitch card must be an ordinary auth gate, never a website popup/crash.
  fs.writeFileSync(
    path.join(profile, "roundhouse-standalone-library.json"),
    JSON.stringify({
      follows: [{ platform: "twitch", id: "202", login: "fixture_main", name: "Fixture Main", isLive: true }],
    }),
  );
  const fragmentMedia = await require("./twitch-fmp4-mpv.cjs").generateFixture(path.join(profile, "fmp4-media"));
  const bootstrap = path.join(profile, "fixture-bootstrap.cjs");
  fs.writeFileSync(
    bootstrap,
    'const {app,dialog}=require("electron");dialog.showErrorBox=(title,message)=>{console.error(title,message);app.exit(1);};',
  );
  fs.mkdirSync(path.resolve("artifacts"), { recursive: true });
  const env = { ...process.env, ROUNDHOUSE_TWITCH_CLIENT_ID: "playback-fixture-client" };
  delete env.ELECTRON_RUN_AS_NODE;
  const packaged = process.env.ROUNDHOUSE_TEST_EXE;
  const executable = packaged || require("electron");
  const application = await launchFixture(
    {
      executablePath: packaged,
      args: [...(packaged ? [] : ["-r", bootstrap, "."]), `--user-data-dir=${profile}`],
      env,
    },
    profile,
    executable,
  );
  // Playwright disposes its ElectronApplication handle as the browser exits.
  // Retain Node's child process object to observe that normal exit reliably.
  const fixtureProcess = application.process();
  const errors = [],
    socketWrites = [];
  let page, overlay, fixtureFailure;
  try {
    assert.equal(await application.evaluate(({ app }) => app.getPath("userData")), profile);
    page = await application.firstWindow();
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route(/^https?:/, async (route) => {
      if (route.request().resourceType() === "image")
        return route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#272727"/></svg>',
        });
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ emotes: [], emote_set: { emotes: [] } }),
      });
    });
    await page.routeWebSocket(/wss:.*/, (socket) => {
      socket.onMessage((raw) => {
        const text = String(raw);
        socketWrites.push(text);
        if (text.startsWith("NICK ")) socket.send(":tmi.twitch.tv 001 fixture :Welcome\r\n");
        if (text.startsWith("JOIN #"))
          socket.send(`@room-id=202 :tmi.twitch.tv ROOMSTATE #${text.slice(6).trim()}\r\n`);
      });
    });
    await application.evaluate(
      ({ app, session, shell, BrowserWindow, screen, dialog, Notification }, fragmentMedia) => {
        const requireMain = process.getBuiltinModule("module").createRequire(app.getAppPath() + "/package.json");
        const realFetch = global.fetch.bind(global);
        const websiteToken = "fixturewebsiteplaybacktoken101";
        global.twitchPlaybackFixture = {
          requests: [],
          blocked: [],
          opened: [],
          authWindows: [],
          children: [],
          childArguments: [],
          loads: [],
          commands: [],
          native: {},
          sequence: {},
          ad: {},
          consumers: [],
          consumerErrors: [],
          mediaTypes: [],
          cookie: null,
          cookieUser: "101",
          cookieExpiresIn: 0,
          holdWebsiteValidation: false,
          deferAbortedValidation: false,
          pendingValidations: [],
          validationResponses: [],
          homepages: 0,
          fatalDialogs: [],
          uncaughtErrors: [],
          cursor: { x: -10000, y: -10000 },
          gqlAuthorized: [],
          failWebsiteLoad: false,
          closeWebsiteDuringLoad: false,
          liveSockets: [],
          liveSubscriptions: [],
          notifications: [],
        };
        const fixture = global.twitchPlaybackFixture;
        Notification.isSupported = () => true;
        Notification.prototype.show = function () {
          fixture.notifications.push({ title: this.title, body: this.body });
          this.emit("show");
        };
        Notification.prototype.close = function () {
          this.emit("close");
        };
        // All main-process EventSub traffic stays inside this fixture. Public
        // renderer IRC has its separate Playwright socket route above.
        global.WebSocket = class FixtureLiveSocket extends EventTarget {
          static OPEN = 1;
          readyState = 0;
          constructor(url) {
            super();
            if (url !== "wss://eventsub.wss.twitch.tv/ws") {
              fixture.blocked.push({ url: String(url), method: "WEBSOCKET" });
              throw new Error("Unexpected main-process fixture socket.");
            }
            this.url = url;
            this.sessionId = `fixture-live-${fixture.liveSockets.length + 1}`;
            fixture.liveSockets.push(this);
            setTimeout(() => {
              if (this.readyState === 3) return;
              this.readyState = 1;
              this.dispatchEvent(new Event("open"));
              this.packet({
                metadata: { message_type: "session_welcome" },
                payload: { session: { id: this.sessionId, keepalive_timeout_seconds: 10 } },
              });
              this.ping = setInterval(
                () => this.packet({ metadata: { message_type: "session_keepalive" }, payload: {} }),
                5000,
              );
            }, 0);
          }
          packet(data) {
            if (this.readyState === 1) this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }));
          }
          send() {
            throw new Error("EventSub does not write messages over its socket.");
          }
          close() {
            if (this.readyState === 3) return;
            this.readyState = 3;
            clearInterval(this.ping);
            this.dispatchEvent(new Event("close"));
          }
        };
        // Observe main failures without adding a rejection/exception handler that
        // would turn a real crash into a successful cancellation test.
        process.on("uncaughtExceptionMonitor", (error) => {
          fixture.uncaughtErrors.push({ name: error.name, code: error.code || null });
        });
        dialog.showErrorBox = (title) => fixture.fatalDialogs.push(String(title));
        const playbackSession = session.fromPartition("persist:roundhouse-standalone-twitch-playback");
        playbackSession.cookies.get = async () => (fixture.cookie ? [{ ...fixture.cookie }] : []);
        fixture.completeLogin = async (user = "101") => {
          const record = fixture.authWindows.at(-1);
          await record.ready;
          const browser = BrowserWindow.fromId(record.id);
          await browser.loadURL("https://www.twitch.tv/");
          fixture.cookieUser = user;
          fixture.cookie = {
            name: "auth-token",
            domain: ".twitch.tv",
            path: "/",
            value: websiteToken,
            secure: true,
            httpOnly: false,
            hostOnly: false,
            session: false,
            expirationDate: Date.now() / 1000 + 31536000,
            sameSite: "no_restriction",
          };
          playbackSession.cookies.emit("changed", {}, fixture.cookie, "explicit", false);
        };
        fixture.clearCookie = () => {
          const cookie = fixture.cookie;
          fixture.cookie = null;
          if (cookie) playbackSession.cookies.emit("changed", {}, cookie, "explicit", true);
        };
        fixture.releaseValidations = () => {
          fixture.holdWebsiteValidation = false;
          for (const pending of fixture.pendingValidations) pending.release();
        };
        const loadURL = BrowserWindow.prototype.loadURL;
        BrowserWindow.prototype.loadURL = function (url, ...options) {
          if (url === "https://www.twitch.tv/login" || url === "https://www.twitch.tv/") {
            // The page body is synthetic, but readiness/navigation guards must
            // observe the Twitch address that the service actually requested.
            this.webContents.getURL = () => url;
            let record;
            if (url.endsWith("/login")) {
              record = {
                id: this.id,
                url,
                partition: this.webContents.session.getStoragePath(),
                preferences: this.webContents.getLastWebPreferences(),
                initiallyVisible: this.isVisible(),
                backgroundColor: this.getBackgroundColor(),
                loaded: false,
                loadError: null,
                rendererExit: null,
              };
              fixture.authWindows.push(record);
              this.webContents.on("render-process-gone", (_event, details) => {
                record.rendererExit = { reason: details.reason, exitCode: details.exitCode };
              });
            } else fixture.homepages++;
            this.setIgnoreMouseEvents(true);
            if (record && fixture.closeWebsiteDuringLoad) {
              fixture.closeWebsiteDuringLoad = false;
              queueMicrotask(() => this.close());
              record.ready = new Promise((_resolve, reject) => {
                this.once("closed", () => {
                  const error = Object.assign(new Error("Fixture initial navigation cancelled"), {
                    code: "ERR_ABORTED",
                    errno: -3,
                  });
                  record.loadError = { name: error.name, code: error.code };
                  reject(error);
                });
              });
              return record.ready;
            }
            if (record && fixture.failWebsiteLoad) {
              fixture.failWebsiteLoad = false;
              const error = Object.assign(new Error("Fixture website navigation failed"), {
                code: "ERR_CONNECTION_RESET",
              });
              record.loadError = { name: error.name, code: error.code };
              record.ready = Promise.reject(error);
              return record.ready;
            }
            const ready = loadURL.call(
              this,
              `data:text/html,<h1>Twitch ${url.endsWith("/login") ? "login" : "homepage"} fixture</h1>`,
              ...options,
            );
            if (!record) return ready;
            record.ready = ready.then(
              (result) => {
                record.loaded = true;
                return result;
              },
              (error) => {
                record.loadError = { name: error.name, code: error.code || null };
                throw error;
              },
            );
            return record.ready;
          }
          return loadURL.call(this, url, ...options);
        };
        const main = BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().startsWith("file:"));
        fixture.mainId = main.id;
        main.setIgnoreMouseEvents(true);
        main.isFocused = () => true;
        app.on("browser-window-created", (_event, window) => {
          if (window.getParentWindow() === main) window.setIgnoreMouseEvents(true);
        });
        screen.getCursorScreenPoint = () => fixture.cursor;
        shell.openExternal = async (url) => fixture.opened.push(new URL(url).origin);
        const scopes = [
          "user:read:follows",
          "user:read:chat",
          "user:write:chat",
          "user:read:emotes",
          "chat:read",
          "chat:edit",
        ];
        const json = (value, status = 200) =>
          new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
        const users = [
          { id: "101", login: "fixture_viewer", display_name: "Fixture Viewer" },
          { id: "202", login: "fixture_main", display_name: "Fixture Main" },
          { id: "203", login: "fixture_other", display_name: "Fixture Other" },
          { id: "204", login: "fixture_third", display_name: "Fixture Third" },
        ].map((user) => ({
          ...user,
          profile_image_url: `https://images.fixture/${user.login}.svg`,
          offline_image_url: "",
          description: "",
        }));
        global.fetch = async (input, options = {}) => {
          const url = new URL(input),
            headers = new Headers(options.headers);
          const method = options.method || "GET";
          fixture.requests.push({ origin: url.origin, path: url.pathname, method });
          if (url.href === "https://id.twitch.tv/oauth2/device") {
            fixture.oauthClient = new URLSearchParams(options.body).get("client_id");
            return json({
              device_code: "fixture-device",
              user_code: "FIXTURE",
              verification_uri: "https://www.twitch.tv/activate",
              expires_in: 120,
              interval: 1,
            });
          }
          if (url.href === "https://id.twitch.tv/oauth2/token")
            return json({
              access_token: "private-fixture-access-token",
              refresh_token: "private-fixture-refresh-token",
              expires_in: 3600,
              scope: scopes,
              token_type: "bearer",
            });
          if (url.href === "https://id.twitch.tv/oauth2/validate") {
            const website = headers.get("authorization") === `OAuth ${websiteToken}`;
            const validation = {
              client_id: website ? "kimne78kx3ncx6brgo4mv6wki5h1ko" : fixture.oauthClient,
              user_id: website ? fixture.cookieUser : "101",
              login: "fixture_viewer",
              scopes,
              expires_in: website ? fixture.cookieExpiresIn : 3600,
            };
            if (website)
              fixture.validationResponses.push({ user: validation.user_id, expiresIn: validation.expires_in });
            if (website && fixture.holdWebsiteValidation)
              return new Promise((resolve, reject) => {
                const pending = {
                  settled: false,
                  aborted: false,
                  release: () => {
                    if (pending.settled) return;
                    pending.settled = true;
                    if (pending.aborted) reject(new DOMException("Fixture validation cancelled", "AbortError"));
                    else resolve(json(validation));
                  },
                };
                const abort = () => {
                  if (pending.settled) return;
                  pending.aborted = true;
                  if (fixture.deferAbortedValidation) return;
                  pending.settled = true;
                  reject(new DOMException("Fixture validation cancelled", "AbortError"));
                };
                fixture.pendingValidations.push(pending);
                if (options.signal?.aborted) abort();
                else options.signal?.addEventListener("abort", abort, { once: true });
              });
            return json(validation);
          }
          if (url.href === "https://id.twitch.tv/oauth2/revoke") return json({});
          if (
            url.origin === "https://api.twitch.tv" &&
            url.pathname === "/helix/eventsub/subscriptions" &&
            method === "POST"
          ) {
            const body = JSON.parse(options.body);
            const valid =
              headers.get("authorization") === "Bearer private-fixture-access-token" &&
              headers.get("client-id") === fixture.oauthClient &&
              body.version === "1" &&
              ["stream.online", "stream.offline"].includes(body.type) &&
              Object.keys(body.condition || {}).join(",") === "broadcaster_user_id" &&
              users.slice(1).some(({ id }) => id === body.condition.broadcaster_user_id) &&
              body.transport?.method === "websocket" &&
              fixture.liveSockets.some(
                (socket) => socket.readyState === 1 && socket.sessionId === body.transport.session_id,
              );
            if (!valid) {
              fixture.blocked.push({
                origin: url.origin,
                path: url.pathname,
                method,
                reason: "Invalid EventSub fixture subscription",
              });
              throw new Error("Invalid EventSub fixture subscription.");
            }
            fixture.liveSubscriptions.push(body);
            return json(
              {
                data: [{ id: `fixture-subscription-${fixture.liveSubscriptions.length}`, status: "enabled", ...body }],
              },
              202,
            );
          }
          if (url.origin === "https://api.twitch.tv" && method === "GET") {
            if (url.pathname === "/helix/channels/followed")
              return json({
                data: users.slice(1).map((user) => ({
                  broadcaster_id: user.id,
                  broadcaster_login: user.login,
                  broadcaster_name: user.display_name,
                })),
                pagination: {},
              });
            if (url.pathname === "/helix/users") {
              const selected = url.searchParams.has("id")
                ? users.filter((user) => url.searchParams.getAll("id").includes(user.id))
                : url.searchParams.has("login")
                  ? users.filter((user) => url.searchParams.getAll("login").includes(user.login))
                  : [users[0]];
              return json({ data: selected });
            }
            if (url.pathname === "/helix/streams")
              return json({
                data: users
                  .slice(1)
                  .filter((user) => url.searchParams.getAll("user_id").includes(user.id))
                  .map((user) => ({
                    id: `live${user.id}`,
                    user_id: user.id,
                    type: "live",
                    title: "Fixture stream",
                    game_name: "Games",
                    viewer_count: 100,
                    thumbnail_url: `https://images.fixture/${user.login}-{width}x{height}.svg`,
                  })),
                pagination: {},
              });
            if (url.pathname === "/helix/channels")
              return json({
                data: users
                  .slice(1)
                  .filter((user) => url.searchParams.getAll("broadcaster_id").includes(user.id))
                  .map((user) => ({ broadcaster_id: user.id, title: "Fixture stream", game_name: "Games" })),
              });
            if (url.pathname.includes("/emotes")) return json({ data: [], pagination: {} });
          }
          if (url.origin === "https://gql.twitch.tv" && method === "POST") {
            const valid =
              headers.get("authorization") === `OAuth ${websiteToken}` &&
              headers.get("client-id") === "kimne78kx3ncx6brgo4mv6wki5h1ko";
            fixture.gqlAuthorized.push(valid);
            if (!valid) throw new Error("Wrong fixture playback authorization.");
            return json({
              data: {
                streamPlaybackAccessToken: {
                  value: JSON.stringify({ authorization: { forbidden: false }, user_id: "101" }),
                  signature: "private-fixture-playback-signature",
                },
              },
            });
          }
          if (url.origin === "https://usher.ttvnw.net") {
            const login = /\/([^/]+)\.m3u8$/.exec(url.pathname)?.[1];
            return new Response(
              `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100,RESOLUTION=640x360\nhttps://video.twitchcdn.net/${login}/live.m3u8\n`,
              { status: 200 },
            );
          }
          if (url.origin === "https://video.twitchcdn.net" && url.pathname.endsWith("/live.m3u8")) {
            const login = url.pathname.split("/")[1];
            const sequence = fixture.sequence[login] ?? 10;
            const fragmented = login === "fixture_main";
            const kind = fixture.ad[login] ? "advertisement" : "content";
            return new Response(
              `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${sequence}\n${fragmented ? `#EXT-X-MAP:URI="${kind}-init.mp4"\n` : ""}#EXTINF:2,${fixture.ad[login] ? "Amazon" : ""}\n${kind}-${sequence}.${fragmented ? "mp4" : "ts"}\n`,
              { status: 200 },
            );
          }
          if (url.origin === "https://video.twitchcdn.net" && /\/content-init\.mp4$/.test(url.pathname))
            return new Response(new Uint8Array(fragmentMedia.init));
          if (url.origin === "https://video.twitchcdn.net" && /\/content-\d+\.mp4$/.test(url.pathname)) {
            const sequence = Number(/content-(\d+)\.mp4$/.exec(url.pathname)[1]);
            return new Response(
              new Uint8Array(fragmentMedia.fragments[(sequence - 10) % fragmentMedia.fragments.length]),
            );
          }
          if (url.origin === "https://video.twitchcdn.net" && /\/content-\d+\.(?:ts|mp4)$/.test(url.pathname))
            return new Response(new Uint8Array([0x47, 0x11, 0x22, 0x33]), { status: 200 });
          if (method === "POST" && url.origin === "https://api.7tv.app" && url.pathname === "/v4/gql") {
            const { query } = JSON.parse(options.body);
            const aliases = [...query.matchAll(/(r\d+):\s*userByConnection\(/g)];
            if (aliases.length)
              return json({ data: { users: Object.fromEntries(aliases.map(([, alias]) => [alias, null])) } });
          }
          fixture.blocked.push({ origin: url.origin, path: url.pathname, method });
          throw new Error("Unexpected fixture request.");
        };
        const kick = session.fromPartition("persist:roundhouse-standalone-kick");
        kick.cookies.get = async () => [];
        kick.fetch = async () => {
          throw new Error("Kick requests are not part of this fixture.");
        };
        const addonPath = app.isPackaged
          ? process.resourcesPath + "/native/roundhouse_host.node"
          : app.getAppPath() + "/native/build/Release/roundhouse_host.node";
        const addon = requireMain(addonPath);
        let nextHost = 0;
        const wrap = (native, id) =>
          Object.fromEntries(
            Object.getOwnPropertyNames(native).map((name) => [
              name,
              name === "createInstance"
                ? () => wrap(native.createInstance(), `companion-${++nextHost}`)
                : (...args) => {
                    if (name === "bounds")
                      fixture.native[id] = {
                        visible: args[4],
                        x: args[0],
                        y: args[1],
                        width: args[2],
                        height: args[3],
                      };
                    return native[name](...args);
                  },
            ]),
          );
        requireMain.cache[requireMain.resolve(addonPath)].exports = wrap(addon, "primary");
        const childProcess = requireMain("node:child_process"),
          spawn = childProcess.spawn;
        childProcess.spawn = (...args) => {
          const child = spawn(...args);
          if (String(args[0]).endsWith("mpv.exe")) {
            fixture.children.push(child);
            fixture.childArguments.push(args[1]);
          }
          return child;
        };
        const net = requireMain("node:net"),
          connect = net.createConnection;
        net.createConnection = (...args) => {
          const socket = connect(...args),
            write = socket.write.bind(socket);
          socket.write = (chunk, ...rest) => {
            if (typeof chunk === "string") {
              try {
                const packet = JSON.parse(chunk);
                fixture.commands.push(packet.command);
                const url = packet.command?.[1];
                if (
                  packet.command?.[0] === "loadfile" &&
                  /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/live\.(?:ts|mp4)$/.test(url)
                ) {
                  fixture.loads.push(url);
                  fixture.consumers.push(
                    (async () => {
                      const response = await realFetch(url);
                      fixture.mediaTypes.push(response.headers.get("content-type"));
                      const reader = response.body.getReader();
                      for (;;) {
                        const item = await reader.read();
                        if (item.done) break;
                      }
                    })().catch((error) => fixture.consumerErrors.push(error.name)),
                  );
                  packet.command[1] = "av://lavfi:testsrc=size=640x360:rate=30";
                  chunk = JSON.stringify(packet) + "\n";
                }
              } catch {
                /* MPV socket payloads other than JSON are unchanged. */
              }
            }
            return write(chunk, ...rest);
          };
          return socket;
        };
      },
      {
        init: Array.from(fragmentMedia.init),
        fragments: fragmentMedia.fragments.map((fragment) => Array.from(fragment)),
      },
    );
    await page.reload();
    await page.evaluate(() => {
      window.playbackFixtureStates = {};
      window.roundhouse.onPlayer((state) => {
        window.playbackFixtureStates.primary = state;
      });
      window.roundhouse.onSession((state) => {
        window.playbackFixtureStates[state.id] = state;
      });
    });
    await expect(page.locator(".rh-overview")).toBeVisible();
    await expect
      .poll(async () => {
        overlay = (
          await Promise.all(
            (await application.windows()).map(async (window) => ({ window, title: await window.title() })),
          )
        ).find((entry) => entry.title === "Roundhouse video controls")?.window;
        return !!overlay;
      })
      .toBe(true);
    overlay.on("pageerror", (error) => errors.push(error.message));
    const accounts = overlay.getByRole("dialog", { name: "Linked accounts", exact: true });
    const state = () =>
      page.evaluate(
        async () => (await window.roundhouse.accounts()).find((entry) => entry.platform === "twitch").playback,
      );
    const player = (id = "primary") => page.evaluate((key) => window.playbackFixtureStates[key], id);
    const pids = () =>
      application.evaluate(() =>
        global.twitchPlaybackFixture.children
          .filter((child) => child.exitCode === null && child.signalCode === null)
          .map((child) => child.pid)
          .sort(),
      );
    let wakeSequence = 0;
    const wake = async () => {
      const box = await page.locator(".rh-stage").boundingBox();
      const point = { x: box.x + box.width / 2 + (++wakeSequence % 2 ? 4 : -4), y: box.y + box.height / 2 };
      await application.evaluate(({ BrowserWindow }, point) => {
        const main = BrowserWindow.fromId(global.twitchPlaybackFixture.mainId);
        const origin = main.getContentBounds(),
          zoom = main.webContents.getZoomFactor();
        global.twitchPlaybackFixture.cursor = { x: origin.x + point.x * zoom, y: origin.y + point.y * zoom };
      }, point);
      await page.mouse.move(point.x, point.y);
      await expect(page.locator(".rh-stage")).toHaveAttribute("data-controls-visible", "true");
    };
    const assertMainSurvives = async () => {
      assert.equal(fixtureProcess.exitCode, null, "Closing sign-in never exits the main process");
      assert.deepEqual(
        await application.evaluate(({ BrowserWindow }) => ({
          alive: !!BrowserWindow.fromId(global.twitchPlaybackFixture.mainId),
          fatalDialogs: global.twitchPlaybackFixture.fatalDialogs,
          uncaughtErrors: global.twitchPlaybackFixture.uncaughtErrors,
        })),
        { alive: true, fatalDialogs: [], uncaughtErrors: [] },
      );
      assert.equal(await page.evaluate(async () => (await window.roundhouse.accounts()).length), 3);
      assert.deepEqual(errors, []);
    };

    assert.equal(
      await page.evaluate(
        async () => (await window.roundhouse.accounts()).find((entry) => entry.platform === "twitch").connected,
      ),
      false,
    );
    await page.locator(".rh-offline-section > summary").click();
    await page.getByRole("button", { name: "Open Fixture Main", exact: true }).click();
    await expect(page.getByText("Connect Twitch in Accounts before opening a stream.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect
      .poll(() => player())
      .toMatchObject({
        status: "error",
        error: "Connect Twitch in Accounts before opening a stream.",
      });
    assert.deepEqual(
      await application.evaluate(() => ({
        windows: global.twitchPlaybackFixture.authWindows.length,
        requests: global.twitchPlaybackFixture.gqlAuthorized,
        children: global.twitchPlaybackFixture.children.length,
      })),
      { windows: 0, requests: [], children: 0 },
      "Missing linked Twitch account never opens a website or starts MPV",
    );
    await assertMainSurvives();
    await wake();
    await overlay.getByRole("button", { name: "Following", exact: true }).click();
    await page.getByRole("button", { name: "Close mini player", exact: true }).click();
    await expect(page.locator(".rh-overview")).toBeVisible();
    await page.getByRole("button", { name: "Linked accounts", exact: true }).click();
    await expect(accounts.getByRole("button", { name: "Sign in for playback", exact: true })).toHaveCount(0);
    await accounts.getByRole("button", { name: "Connect Twitch", exact: true }).click();
    await expect(accounts.getByText("@fixture_viewer", { exact: true })).toBeVisible({ timeout: 20000 });
    await expect(accounts.getByText("Playback sign-in needed", { exact: true })).toBeVisible();
    assert.deepEqual(await state(), { connected: false, status: "disconnected", error: null });
    await accounts.getByRole("button", { name: "Close linked accounts", exact: true }).click();

    // An interactive open prompts once, then reports an honest auth gate if
    // cancelled. No signed playback request or MPV process exists before auth.
    await page.getByRole("button", { name: "Watch Fixture Main", exact: true }).click();
    await expect.poll(() => application.evaluate(() => global.twitchPlaybackFixture.authWindows.length)).toBe(1);
    await expect.poll(() => application.evaluate(() => global.twitchPlaybackFixture.authWindows[0].loaded)).toBe(true);
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.fromId(global.twitchPlaybackFixture.authWindows[0].id).close(),
    );
    await expect(
      page.getByText("Twitch playback sign-in was closed. Try again to finish signing in.", { exact: true }),
    ).toBeVisible();
    assert.deepEqual(
      await application.evaluate(() => ({
        requests: global.twitchPlaybackFixture.gqlAuthorized,
        children: global.twitchPlaybackFixture.children.length,
      })),
      { requests: [], children: 0 },
    );
    await assertMainSurvives();

    // Cancel while the website has set a real persistent cookie but its token
    // validation is pending. Retry must start independently of that old task.
    await application.evaluate(() => {
      global.twitchPlaybackFixture.holdWebsiteValidation = true;
      global.twitchPlaybackFixture.deferAbortedValidation = true;
    });
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect.poll(() => application.evaluate(() => global.twitchPlaybackFixture.authWindows.length)).toBe(2);
    await application.evaluate(() => global.twitchPlaybackFixture.completeLogin("101"));
    await expect
      .poll(() =>
        application.evaluate(() => global.twitchPlaybackFixture.pendingValidations.some((item) => !item.settled)),
      )
      .toBe(true);
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.fromId(global.twitchPlaybackFixture.authWindows.at(-1).id).close(),
    );
    await expect(page.getByRole("button", { name: "Try again", exact: true })).toBeEnabled();
    await expect
      .poll(() => player())
      .toMatchObject({
        status: "error",
        error: "Twitch playback sign-in was closed. Try again to finish signing in.",
      });
    await assertMainSurvives();
    assert.deepEqual(await pids(), [], "Cancelled authorization never starts MPV");
    await application.evaluate(() => {
      global.twitchPlaybackFixture.holdWebsiteValidation = false;
    });
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect.poll(() => player(), { timeout: 20000 }).toMatchObject({ status: "playing", transport: "twitch" });
    await expect.poll(state).toEqual({ connected: true, status: "connected", error: null });
    await application.evaluate(() => global.twitchPlaybackFixture.releaseValidations());
    await expect
      .poll(() =>
        application.evaluate(() => global.twitchPlaybackFixture.pendingValidations.every((item) => item.settled)),
      )
      .toBe(true);
    await assertMainSurvives();
    assert.equal(
      await application.evaluate(() => global.twitchPlaybackFixture.authWindows.length),
      2,
      "Late cancelled validation never reopens a popup after successful Retry",
    );
    await wake();
    await overlay.getByRole("button", { name: "Following", exact: true }).click();
    await page.getByRole("button", { name: "Close mini player", exact: true }).click();
    await expect.poll(pids, { timeout: 10000 }).toHaveLength(0);
    await expect(page.locator(".rh-overview")).toBeVisible();
    await application.evaluate(() => global.twitchPlaybackFixture.clearCookie());

    // Cancelling Accounts sign-in must also clear its busy state, independently
    // of the stream opener, and leave the ordinary Twitch account connected.
    await page.getByRole("button", { name: "Linked accounts", exact: true }).click();
    await application.evaluate(() => {
      global.twitchPlaybackFixture.holdWebsiteValidation = true;
    });
    await accounts.getByRole("button", { name: "Sign in for playback", exact: true }).click();
    await application.evaluate(() => global.twitchPlaybackFixture.completeLogin("101"));
    await expect
      .poll(() =>
        application.evaluate(() => global.twitchPlaybackFixture.pendingValidations.some((item) => !item.settled)),
      )
      .toBe(true);
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.fromId(global.twitchPlaybackFixture.authWindows.at(-1).id).close(),
    );
    await expect(accounts.getByRole("button", { name: "Sign in for playback", exact: true })).toBeEnabled();
    await expect.poll(state).toEqual({ connected: false, status: "disconnected", error: null });
    await expect(accounts.getByText("@fixture_viewer", { exact: true })).toBeVisible();
    await assertMainSurvives();
    await application.evaluate(() => {
      global.twitchPlaybackFixture.clearCookie();
      global.twitchPlaybackFixture.releaseValidations();
    });
    await accounts.getByRole("button", { name: "Sign in for playback", exact: true }).click();
    await expect(accounts.getByRole("button", { name: "Signing in for playback…", exact: true })).toBeDisabled();
    await expect.poll(state).toMatchObject({ status: "connecting", connected: false });
    await application.evaluate(() => global.twitchPlaybackFixture.completeLogin("999"));
    await expect(
      accounts.getByText("Sign in to Twitch with the same account linked to Roundhouse.", { exact: true }),
    ).toBeVisible();
    await application.evaluate(() => global.twitchPlaybackFixture.completeLogin("101"));
    await expect(accounts.getByText("Playback signed in", { exact: true })).toBeVisible({ timeout: 10000 });
    await expect.poll(state).toEqual({ connected: true, status: "connected", error: null });
    await expect
      .poll(() =>
        application.evaluate(({ BrowserWindow }) =>
          global.twitchPlaybackFixture.authWindows.every((window) => !BrowserWindow.fromId(window.id)),
        ),
      )
      .toBe(true);
    await assertMainSurvives();
    await overlay.screenshot({ path: path.resolve("artifacts", "standalone-twitch-playback-accounts.png") });
    const browserSecurity = await application.evaluate(() =>
      global.twitchPlaybackFixture.authWindows.map((window) => ({
        storage: window.partition,
        sandbox: window.preferences.sandbox,
        contextIsolation: window.preferences.contextIsolation,
        nodeIntegration: window.preferences.nodeIntegration,
        preload: window.preferences.preload,
      })),
    );
    for (const security of browserSecurity) {
      assert.ok(
        security.storage.startsWith(profile),
        "Playback website storage stays inside the isolated test profile",
      );
      assert.equal(security.sandbox, true);
      assert.equal(security.contextIsolation, true);
      assert.equal(security.nodeIntegration, false);
      assert.equal(!!security.preload, false);
    }
    await accounts.getByRole("button", { name: "Close linked accounts", exact: true }).click();
    await page.getByRole("button", { name: "Watch Fixture Main", exact: true }).click();
    await expect
      .poll(() => player(), { timeout: 20000 })
      .toMatchObject({ status: "playing", transport: "twitch", adBreak: false });
    const baseline = await pids();
    assert.equal(baseline.length, 1);
    const primaryControls = overlay.locator('.rh-video-overlay-anchor[data-stream-id="primary"] .rh-video-controls');
    const setAd = async (login, active, id = "primary") => {
      await application.evaluate(
        (_, { login, active }) => {
          const fixture = global.twitchPlaybackFixture;
          fixture.ad[login] = active;
          fixture.sequence[login] = (fixture.sequence[login] ?? 10) + 1;
        },
        { login, active },
      );
      await expect.poll(() => player(id), { timeout: 10000 }).toMatchObject({ status: "playing", adBreak: active });
    };
    await setAd("fixture_main", true);
    await expect(page.getByRole("heading", { name: "Ad break", exact: true })).toBeVisible();
    await page.screenshot({ path: path.resolve("artifacts", "standalone-twitch-ad-waiting.png") });
    await expect(page.getByText("Waiting for the stream to resume.", { exact: true })).toBeVisible();
    assert.equal(
      await page.locator(".rh-player-state.is-ad-break").evaluate((element) => {
        const color = getComputedStyle(element).backgroundColor;
        return color.startsWith("rgb(") || color.endsWith(", 1)");
      }),
      true,
      "Ad waiting state is opaque",
    );
    await expect
      .poll(() => application.evaluate(() => global.twitchPlaybackFixture.native.primary?.visible))
      .toBe(false);
    await wake();
    await primaryControls.getByRole("button", { name: "Mute", exact: true }).click();
    await expect.poll(() => player()).toMatchObject({ mute: true, adBreak: true });
    await primaryControls.getByRole("button", { name: "Unmute", exact: true }).click();
    await primaryControls.getByRole("button", { name: "Cinema", exact: true }).click();
    await expect(page.locator(".rh-app")).toHaveClass(/is-fullscreen/);
    await expect(page.locator(".rh-chat-pane")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Ad break", exact: true })).toBeVisible();
    await wake();
    await primaryControls.getByRole("button", { name: "Mute", exact: true }).click();
    await expect.poll(() => player()).toMatchObject({ mute: true, adBreak: true });
    await primaryControls.getByRole("button", { name: "Unmute", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(page.locator(".rh-app")).not.toHaveClass(/is-fullscreen/);
    await setAd("fixture_main", false);
    await expect(page.getByRole("heading", { name: "Ad break", exact: true })).toHaveCount(0);
    await expect
      .poll(() => application.evaluate(() => global.twitchPlaybackFixture.native.primary?.visible))
      .toBe(true);
    assert.deepEqual(await pids(), baseline, "A complete ad break does not restart MPV");

    await wake();
    await overlay.getByRole("button", { name: "Open multiview", exact: true }).click();
    const multiview = overlay.getByRole("dialog", { name: "Multiview", exact: true });
    await multiview.getByRole("button", { name: "Add Fixture Other on Twitch", exact: true }).click();
    await expect.poll(pids, { timeout: 20000 }).toHaveLength(2);
    const companionId = await page.evaluate(() =>
      Object.keys(window.playbackFixtureStates).find((id) => id !== "primary"),
    );
    await expect
      .poll(() => player(companionId), { timeout: 20000 })
      .toMatchObject({ status: "playing", transport: "twitch" });
    await multiview.getByRole("button", { name: "Done", exact: true }).click();
    const multiviewPids = await pids();
    await setAd("fixture_other", true, companionId);
    await expect(page.locator(".rh-other-tile .rh-player-state.is-ad-break")).toBeVisible();
    await expect
      .poll(() => application.evaluate(() => global.twitchPlaybackFixture.native["companion-1"]?.visible))
      .toBe(false);
    await wake();
    await overlay
      .locator(".rh-other-heading")
      .getByRole("button", { name: "Make Fixture Other main", exact: true })
      .click();
    await expect(overlay.locator(".rh-stream-heading > strong")).toHaveText("Fixture Other");
    await expect(page.locator(".rh-main-tile .rh-player-state.is-ad-break")).toBeVisible();
    await wake();
    await overlay.getByRole("button", { name: "Following", exact: true }).click();
    await expect(page.locator(".rh-mini-player .rh-player-state.is-ad-break")).toBeVisible();
    await expect(page.locator(".rh-mini-player .rh-ambient")).toHaveCount(0);
    await page.getByRole("button", { name: "Return to stream", exact: true }).click();
    await expect(page.locator(".rh-main-tile .rh-player-state.is-ad-break")).toBeVisible();
    await setAd("fixture_other", false, companionId);
    assert.deepEqual(await pids(), multiviewPids, "Ad/promotion/browse/restore retains the same two MPV processes");
    const mainControls = overlay.locator(
      `.rh-video-overlay-anchor[data-stream-id="${companionId}"] .rh-video-controls`,
    );
    await wake();
    await mainControls.getByRole("button", { name: "Cinema", exact: true }).click();
    await expect(page.locator(".rh-app")).toHaveClass(/is-fullscreen/);

    // The official account is still connected while playback's persistent
    // website cookie has gone. Exercise failed/aborted initial navigation with
    // two native streams already running, rather than only on an empty stage.
    await application.evaluate(() => {
      global.twitchPlaybackFixture.clearCookie();
      global.twitchPlaybackFixture.failWebsiteLoad = true;
    });
    const windowsBeforeFailure = await application.evaluate(() => global.twitchPlaybackFixture.authWindows.length);
    await wake();
    await overlay.getByRole("button", { name: "Open multiview", exact: true }).click();
    await multiview.getByRole("button", { name: "Add Fixture Third on Twitch", exact: true }).click();
    await expect
      .poll(() => application.evaluate(() => global.twitchPlaybackFixture.authWindows.length))
      .toBe(windowsBeforeFailure + 1);
    await multiview.getByRole("button", { name: "Done", exact: true }).click();
    await expect(
      page.getByText("Twitch website sign-in could not load. Check your connection and retry.", { exact: true }),
    ).toBeVisible();
    // Locate by state, because promotion retains native session IDs.
    const authFailureId = await page.evaluate(
      () =>
        Object.entries(window.playbackFixtureStates).find(([, state]) =>
          state.error?.startsWith("Twitch website sign-in could not load."),
        )?.[0],
    );
    assert.ok(authFailureId && authFailureId !== "primary" && authFailureId !== companionId);
    assert.deepEqual(await pids(), multiviewPids, "Failed website navigation leaves existing native streams running");
    await assertMainSurvives();
    await application.evaluate(() => {
      global.twitchPlaybackFixture.closeWebsiteDuringLoad = true;
    });
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect
      .poll(() => player(authFailureId))
      .toMatchObject({
        status: "error",
        error: "Twitch playback sign-in was closed. Try again to finish signing in.",
      });
    assert.deepEqual(await pids(), multiviewPids, "Closing initial navigation leaves existing native streams running");
    await assertMainSurvives();
    await expect.poll(state).toEqual({ connected: false, status: "disconnected", error: null });
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect
      .poll(() => application.evaluate(() => global.twitchPlaybackFixture.authWindows.at(-1)?.loaded))
      .toBe(true);
    assert.equal(
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.fromId(global.twitchPlaybackFixture.authWindows.at(-1).id)?.isVisible(),
      ),
      true,
      "Playback sign-in becomes visible once its page can paint",
    );
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.fromId(global.twitchPlaybackFixture.authWindows.at(-1).id).webContents.forcefullyCrashRenderer(),
    );
    await expect
      .poll(() => application.evaluate(() => global.twitchPlaybackFixture.authWindows.at(-1)?.rendererExit?.reason))
      .toBe("crashed");
    await expect
      .poll(() =>
        application.evaluate(
          ({ BrowserWindow }) => !BrowserWindow.fromId(global.twitchPlaybackFixture.authWindows.at(-1).id),
        ),
      )
      .toBe(true);
    await expect(page.getByRole("button", { name: "Try again", exact: true })).toBeEnabled();
    await expect
      .poll(() => player(authFailureId))
      .toMatchObject({
        status: "error",
        error: "Twitch sign-in page stopped unexpectedly. Please retry.",
      });
    await assertMainSurvives();
    assert.deepEqual(await pids(), multiviewPids, "Crashing the website renderer leaves existing MPV streams running");
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect
      .poll(() => application.evaluate(() => global.twitchPlaybackFixture.authWindows.at(-1)?.loaded))
      .toBe(true);
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.fromId(global.twitchPlaybackFixture.authWindows.at(-1).id).close(),
    );
    await expect(page.getByRole("button", { name: "Try again", exact: true })).toBeEnabled();
    await assertMainSurvives();
    assert.deepEqual(await pids(), multiviewPids);
    const failureWindows = await application.evaluate(
      (_, start) =>
        global.twitchPlaybackFixture.authWindows.slice(start).map((record) => ({
          initiallyVisible: record.initiallyVisible,
          backgroundColor: record.backgroundColor,
          loaded: record.loaded,
          loadError: record.loadError,
          rendererExit: record.rendererExit,
        })),
      windowsBeforeFailure,
    );
    assert.equal(failureWindows.length, 4);
    assert.ok(failureWindows.every((record) => record.initiallyVisible === false));
    assert.ok(failureWindows.every((record) => record.backgroundColor.toLowerCase() === "#202020"));
    assert.equal(failureWindows[0].loadError.code, "ERR_CONNECTION_RESET");
    assert.equal(failureWindows[1].loadError.code, "ERR_ABORTED");
    assert.equal(failureWindows[2].loaded, true);
    assert.equal(failureWindows[2].rendererExit.reason, "crashed");
    assert.equal(failureWindows[3].loaded, true);
    assert.equal(
      await page.evaluate(
        async () => (await window.roundhouse.accounts()).find((entry) => entry.platform === "twitch").connected,
      ),
      true,
      "Playback cancellation leaves the official Twitch account connected",
    );
    await page.evaluate(async (id) => window.roundhouse.sessionClose(id), authFailureId);
    await wake();
    await mainControls.getByRole("button", { name: "Mute", exact: true }).click();
    await expect.poll(() => player(companionId)).toMatchObject({ mute: true, status: "playing" });
    await mainControls.getByRole("button", { name: "Unmute", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(page.locator(".rh-app")).not.toHaveClass(/is-fullscreen/);
    assert.equal(
      await application.evaluate(() => global.twitchPlaybackFixture.loads.length),
      3,
      "Ad transitions never issue a replacement loadfile",
    );
    await page.screenshot({ path: path.resolve("artifacts", "standalone-twitch-playback.png") });
    const publicState = JSON.stringify(
      await page.evaluate(async () => ({
        accounts: await window.roundhouse.accounts(),
        settings: await window.roundhouse.settings(),
        players: window.playbackFixtureStates,
        storage: { ...localStorage },
      })),
    );
    for (const secret of [
      "private-fixture-access-token",
      "private-fixture-refresh-token",
      "fixturewebsiteplaybacktoken101",
      "private-fixture-playback-signature",
    ])
      assert.equal(
        publicState.includes(secret),
        false,
        "Credentials and signed media secrets never reach renderer state",
      );
    const privateEvidence = await application.evaluate(() => ({
      blocked: global.twitchPlaybackFixture.blocked,
      authorized: global.twitchPlaybackFixture.gqlAuthorized,
      arguments: global.twitchPlaybackFixture.childArguments,
      requests: global.twitchPlaybackFixture.requests,
      validations: global.twitchPlaybackFixture.validationResponses,
      homepages: global.twitchPlaybackFixture.homepages,
      mediaTypes: global.twitchPlaybackFixture.mediaTypes,
      formats: global.twitchPlaybackFixture.loads.map((url) => (url.endsWith(".mp4") ? "mp4" : "ts")),
      liveSubscriptions: global.twitchPlaybackFixture.liveSubscriptions.length,
      liveSocketUrls: global.twitchPlaybackFixture.liveSockets.map(({ url }) => url),
    }));
    assert.deepEqual(privateEvidence.blocked, []);
    assert.ok(
      privateEvidence.liveSubscriptions >= 2,
      "Actual main EventSub subscriptions use the validated fixture endpoint",
    );
    assert.ok(privateEvidence.liveSocketUrls.every((url) => url === "wss://eventsub.wss.twitch.tv/ws"));
    assert.deepEqual(privateEvidence.authorized, [true, true, true]);
    assert.deepEqual(privateEvidence.formats, ["mp4", "mp4", "ts"]);
    assert.deepEqual(privateEvidence.mediaTypes, ["video/mp4", "video/mp4", "video/mp2t"]);
    assert.ok(privateEvidence.requests.some((request) => request.path.endsWith("/content-init.mp4")));
    assert.ok(privateEvidence.validations.some((response) => response.user === "101" && response.expiresIn === 0));
    assert.ok(privateEvidence.homepages >= 4, "Website completion and cancellation use homepage navigation");
    assert.equal(JSON.stringify(privateEvidence.arguments).includes("private-fixture"), false);
    assert.equal(JSON.stringify(privateEvidence.arguments).includes("fixturewebsite"), false);
    assert.equal(
      privateEvidence.requests.some((request) => request.path.includes("advertisement-")),
      false,
      "The relay never requests marked advertisements",
    );
    assert.equal(
      socketWrites.some((line) => line.startsWith("PRIVMSG ")),
      false,
    );
    assert.deepEqual(errors, []);
    await assertMainSurvives();
    console.log(
      "Twitch playback: missing-account gate, persistent website cookies with zero advertised expiry, homepage completion, close/cancel and immediate Retry surviving late validation, hidden dark login, failed navigation and crashed website renderer with active cinema MPVs, isolated identity gate/browser sandbox/signed GQL, actual MPV/relay ad waiting and usable normal/cinema/multiview/mini controls, no restart or credential leakage passed",
    );

    // Fast application exits must wait for the browser's cookie/storage flush.
    // Hold that real main-process boundary, then release it and inspect the
    // fixture's durable acknowledgement after Electron has exited normally.
    const shutdownEvidence = path.join(profile, "shutdown-persistence-fixture.json");
    await application.evaluate(({ app, BrowserWindow, session }, evidenceFile) => {
      const requireMain = process.getBuiltinModule("module").createRequire(app.getAppPath() + "/package.json");
      const fixture = global.twitchPlaybackFixture;
      const browser = session.fromPartition("persist:roundhouse-standalone-twitch-playback");
      const shutdown = (fixture.shutdown = { started: 0, storage: 0, released: false, pending: [] });
      const save = () =>
        requireMain("node:fs").writeFileSync(
          evidenceFile,
          JSON.stringify({ started: shutdown.started, storage: shutdown.storage, released: shutdown.released }),
        );
      browser.cookies.flushStore = async () => {
        shutdown.started++;
        save();
        if (!shutdown.released) await new Promise((resolve) => shutdown.pending.push(resolve));
        save();
      };
      browser.flushStorageData = () => {
        shutdown.storage++;
        save();
      };
      fixture.releaseShutdown = () => {
        shutdown.released = true;
        for (const release of shutdown.pending.splice(0)) release();
        save();
      };
      setImmediate(() => app.quit());
    }, shutdownEvidence);
    await expect
      .poll(async () => {
        if (fixtureProcess.exitCode !== null) return false;
        return application.evaluate(() => global.twitchPlaybackFixture.shutdown.pending.length > 0);
      })
      .toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(fixtureProcess.exitCode, null, "Roundhouse waits for the held cookie flush before exiting");
    await application.evaluate(() => {
      setImmediate(() => global.twitchPlaybackFixture.releaseShutdown());
    });
    await expect.poll(() => fixtureProcess.exitCode, { timeout: 10000 }).toBe(0);
    const persisted = JSON.parse(fs.readFileSync(shutdownEvidence, "utf8"));
    assert.equal(persisted.released, true);
    assert.ok(persisted.started >= 1 && persisted.storage >= 1);
    console.log(
      "Twitch playback shutdown: application waits for pending cookie/storage persistence before normal exit",
    );
  } catch (error) {
    fixtureFailure = error;
    const diagnostics = await application
      .evaluate(({ BrowserWindow }) => ({
        windows: BrowserWindow.getAllWindows().map((window) => ({
          id: window.id,
          title: window.getTitle(),
          url: window.webContents.getURL(),
        })),
        requests: global.twitchPlaybackFixture?.requests,
        blocked: global.twitchPlaybackFixture?.blocked,
        loads: global.twitchPlaybackFixture?.loads.length,
        native: global.twitchPlaybackFixture?.native,
        consumerErrors: global.twitchPlaybackFixture?.consumerErrors,
        authLoads: global.twitchPlaybackFixture?.authWindows.map(({ loaded, loadError }) => ({ loaded, loadError })),
      }))
      .catch(() => null);
    console.error("Twitch playback fixture diagnostics:", JSON.stringify(diagnostics));
    await page
      ?.screenshot({ path: path.resolve("artifacts", "standalone-twitch-playback-failure.png") })
      .catch(() => {});
    throw error;
  } finally {
    const cleanup = closeFixture(application, profile, executable, fixtureProcess);
    if (fixtureFailure)
      await cleanup.catch((error) => console.error("Twitch playback fixture cleanup also failed:", error.name));
    else await cleanup;
  }
};

if (require.main === module)
  (process.env.ROUNDHOUSE_TEST_PLAYBACK_CLEANUP_ONLY === "1" ? testCleanup() : module.exports()).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
