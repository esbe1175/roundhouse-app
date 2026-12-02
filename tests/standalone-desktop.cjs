// Isolated UI/main-process integration. Every platform request is a fixture;
// this test never sends real chat or opens a real authorization/media page.
// Embedded MPV uses synthetic lavfi; the separate fMP4 check decodes generated
// fixture media through Roundhouse's actual relay with the pinned MPV binary.
const { _electron: electron, expect } = require("@playwright/test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");

(async () => {
  await require("./twitch-fmp4-mpv.cjs")();
  await require("./twitch-playback-desktop.cjs")();
  if (process.env.ROUNDHOUSE_TEST_INTERACTION_ONLY === "1") {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const storedGroups = require("node:child_process").spawnSync(
      require("electron"),
      ["tests/multiview-groups-storage.cjs"],
      { env, stdio: "inherit", timeout: 15000 },
    );
    assert.equal(storedGroups.status, 0, "Isolated multiview group storage check passed");
    await require("./overlay-pointer-interaction.cjs")();
    await require("./ui-refinements.cjs")();
    await require("./miniplayer-interaction.cjs")();
    await require("./linked-channel-search.cjs")();
    await require("./overview-cards-ui.cjs")();
    await require("./chat-destination-priority.cjs")();
    await require("./chat-replies-attention.cjs")();
    await require("./multiview-groups-ui.cjs")();
    await require("./auto-playback-ui.cjs")();
    await require("./multiview-offline-ui.cjs")();
    await require("./large-multiview-layout.cjs")();
    await require("./standalone-background-desktop.cjs")();
    await require("./standalone-live-notifications-desktop.cjs")();
    return;
  }
  const env = {
    ...process.env,
    ROUNDHOUSE_TWITCH_CLIENT_ID: "standalone-fixture-client",
    ROUNDHOUSE_YOUTUBE_CLIENT_ID: "",
    ROUNDHOUSE_YOUTUBE_CLIENT_SECRET: "",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const realOcclusion = process.env.ROUNDHOUSE_TEST_REAL_OCCLUSION !== "0";
  env.ROUNDHOUSE_TEST_REAL_OCCLUSION = realOcclusion ? "1" : "0";
  const profile = path.resolve(".cache", `standalone-desktop-${Date.now()}`);
  fs.mkdirSync(path.resolve("artifacts"), { recursive: true });
  const packaged = process.env.ROUNDHOUSE_TEST_EXE;
  const application = await electron.launch({
    executablePath: packaged,
    args: [
      ...(packaged
        ? []
        : [...(realOcclusion ? ["-r", path.resolve("tests/desktop-occlusion-bootstrap.cjs")] : []), "."]),
      `--user-data-dir=${profile}`,
    ],
    env,
  });
  const diagnostics = { errors: [], console: [], socketWrites: [], sockets: [] };
  const joinedChats = new Map();
  let failKickPreview = false;
  let kickPreviewAttempts = 0;
  let overlayPage = null;
  try {
    assert.equal(await application.evaluate(({ app }) => app.getPath("userData")), profile);
    const page = await application.firstWindow();
    const expectIcon = async (control, name, source = "iconoir") => {
      const svg = control.locator("svg").first();
      await expect(svg).toHaveAttribute("data-icon", name);
      await expect(svg).toHaveAttribute("data-icon-source", source);
      await expect(svg).toHaveAttribute("aria-hidden", "true");
    };
    const errors = diagnostics.errors;
    const socketWrites = diagnostics.socketWrites;
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") diagnostics.console.push(message.text());
    });
    await page.context().route("https://**/*", (route) => {
      if (new URL(route.request().url()).pathname === "/kick-retry.svg") {
        kickPreviewAttempts++;
        if (failKickPreview) return route.fulfill({ status: 403, body: "Unavailable preview" });
      }
      if (route.request().resourceType() === "image")
        return route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#6755c6"/></svg>',
        });
      const url = route.request().url();
      if (url === "https://7tv.io/v3/emote-sets/global")
        return route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            emotes: [
              {
                id: "fixtureoverlay",
                name: "Overlay",
                data: {
                  flags: 256,
                  host: {
                    url: "//cdn.7tv.app/emote/fixtureoverlay",
                    files: [{ name: "2x.webp", width: 56, height: 56 }],
                  },
                },
              },
              {
                id: "fixture-wide-dance",
                name: "WideDance",
                data: {
                  animated: true,
                  host: {
                    url: "//cdn.7tv.app/emote/fixture-wide-dance",
                    files: [{ name: "2x.webp", width: 224, height: 56 }],
                  },
                },
              },
            ],
          }),
        });
      if (url === "https://7tv.io/v3/users/twitch/201")
        return route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            emote_set: {
              emotes: [
                {
                  id: "fixture-channel-wave",
                  name: "ChannelWave",
                  data: {
                    host: {
                      url: "//cdn.7tv.app/emote/fixture-channel-wave",
                      files: [{ name: "2x.webp", width: 56, height: 56 }],
                    },
                  },
                },
              ],
            },
          }),
        });
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ emotes: [], emote_set: { emotes: [] } }),
      });
    });
    await page.routeWebSocket(/wss:.*/, (socket) => {
      diagnostics.sockets.push(socket.url());
      socket.onMessage((raw) => {
        socketWrites.push(String(raw));
        if (socket.url().includes("twitch.tv")) {
          if (String(raw).startsWith("NICK ")) socket.send(":tmi.twitch.tv 001 fixture :Welcome\r\n");
          if (String(raw).startsWith("JOIN ")) {
            const channel = String(raw).slice(6);
            joinedChats.set(channel, socket);
            socket.send(`@room-id=201 :tmi.twitch.tv ROOMSTATE #${channel}\r\n`);
            socket.send(
              `@id=standalone-twitch-1;user-id=777;display-name=TwitchReader;room-id=201;emotes=;color=#a970ff :reader!reader@reader.tmi.twitch.tv PRIVMSG #${channel} :Twitch fixture says hello\r\n`,
            );
            socket.send(
              `@id=standalone-twitch-staff;user-id=778;display-name=TwitchStaff;room-id=201;badges=staff/1;emotes=25:0-4;color=#a970ff :staff!staff@staff.tmi.twitch.tv PRIVMSG #${channel} :Kappa Overlay ${"A long fixture message stays on one line. ".repeat(12)}\r\n`,
            );
            socket.send(
              `@id=standalone-twitch-host;user-id=201;display-name=TwitchHost;room-id=201;badges=broadcaster/1;emotes=;color=#a970ff :host!host@host.tmi.twitch.tv PRIVMSG #${channel} :Host fixture message ChannelWave\r\n`,
            );
            socket.send(
              `@id=fixture-twitch-pin;msg-id=announcement;user-id=201;display-name=TwitchHost;emotes=25:0-4 :host!host@host USERNOTICE #${channel} :Kappa https://example.com/twitch-pin\r\n`,
            );
            socket.send(
              `@id=standalone-twitch-longname;user-id=779;display-name=TwitchUsernameThatMustRemainCompletelyVisible;room-id=201;badges=;emotes=;color=#a970ff :longname!longname@host PRIVMSG #${channel} :Long-name fixture message\r\n`,
            );
          }
        }
      });
    });
    await application.evaluate(({ app, session, shell, screen, BrowserWindow, ipcMain, Notification }) => {
      global.standaloneFixtureRequests = [];
      global.standaloneFixtureOpened = [];
      global.standaloneFixtureKickSockets = [];
      global.standaloneFixtureKickWrites = [];
      global.standaloneFixturePlaybacks = [];
      global.standaloneFixtureBlocked = [];
      global.standaloneFixtureLiveSockets = [];
      global.standaloneFixtureLiveSubscriptions = [];
      global.standaloneFixtureNotifications = [];
      Notification.isSupported = () => true;
      Notification.prototype.show = function () {
        global.standaloneFixtureNotifications.push({ title: this.title, body: this.body });
        this.emit("show");
      };
      Notification.prototype.close = function () { this.emit("close"); };
      global.standaloneFixtureLoads = [];
      global.standaloneFixtureChildren = [];
      global.standaloneFixtureChildDetails = [];
      global.standaloneFixtureCommands = [];
      global.standaloneFixtureOperations = [];
      global.standaloneFixtureBounds = {};
      global.standaloneFixtureOverlayRegions = [];
      global.standaloneFixtureNativeSockets = [];
      global.standaloneFixtureNativeBounds = [];
      global.standaloneFixtureNativeHosts = 0;
      global.standaloneFixtureHostHandles = [];
      global.standaloneFixtureNativeSignatures = new Map();
      global.standaloneFixtureHoldClose = false;
      global.standaloneFixtureHoldGlow = false;
      global.standaloneFixtureReleaseGlow = [];
      global.standaloneFixtureClient = "standalone-fixture-client";
      const requireMain = process.getBuiltinModule("module").createRequire(app.getAppPath() + "/package.json");
      const addonPath = app.isPackaged
        ? process.resourcesPath + "/native/roundhouse_host.node"
        : app.getAppPath() + "/native/build/Release/roundhouse_host.node";
      const addon = requireMain(addonPath);
      const wrapHost = (native, id) => {
        global.standaloneFixtureHostHandles.push({ id, native });
        return Object.fromEntries(
          Object.getOwnPropertyNames(native).map((name) => [
            name,
            name === "createInstance"
              ? () => wrapHost(native.createInstance(), ++global.standaloneFixtureNativeHosts)
              : (...args) => {
                  if (name === "bounds") {
                    const before = native.geometry(),
                      result = native[name](...args),
                      after = native.geometry();
                    const signature = JSON.stringify(args);
                    const duplicate = global.standaloneFixtureNativeSignatures.get(id) === signature;
                    global.standaloneFixtureNativeSignatures.set(id, signature);
                    global.standaloneFixtureNativeBounds.push({
                      host: id,
                      at: performance.now(),
                      args,
                      duplicate,
                      updates: Object.fromEntries(
                        ["positionUpdates", "regionUpdates", "visibilityUpdates"].map((key) => [
                          key,
                          Number.isFinite(after[key]) && Number.isFinite(before[key]) ? after[key] - before[key] : null,
                        ]),
                      ),
                    });
                    if (global.standaloneFixtureNativeBounds.length > 6000)
                      global.standaloneFixtureNativeBounds.shift();
                    return result;
                  }
                  if (["create", "destroy"].includes(name)) global.standaloneFixtureNativeSignatures.delete(id);
                  return native[name](...args);
                },
          ]),
        );
      };
      requireMain.cache[requireMain.resolve(addonPath)].exports = wrapHost(addon, 0);
      const net = requireMain("node:net"),
        connect = net.createConnection;
      net.createConnection = (...args) => {
        const socket = connect(...args),
          write = socket.write.bind(socket);
        socket.standaloneFixturePipe = args[0];
        global.standaloneFixtureNativeSockets.push(socket);
        socket.write = (chunk, ...rest) => {
          if (typeof chunk === "string") {
            const message = JSON.parse(chunk);
            global.standaloneFixtureCommands.push({ pipe: args[0], command: message.command, time: Date.now() });
            if (
              message.command?.[0] === "loadfile" &&
              (/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/live\.ts$/.test(message.command[1]) ||
                message.command[1].startsWith("https://usher.ttvnw.net/"))
            ) {
              global.standaloneFixtureLoads.push(message.command[1]);
              const colors = global.standaloneFixtureStressColors || {};
              const stream = Object.keys(colors).find((name) => String(args[0]).includes(`-${name}-`));
              message.command[1] = stream
                ? `av://lavfi:color=c=${colors[stream]}:size=640x360:rate=30`
                : "av://lavfi:testsrc=size=640x360:rate=30";
              chunk = JSON.stringify(message) + "\n";
            }
          }
          return write(chunk, ...rest);
        };
        return socket;
      };
      const processes = requireMain("node:child_process"),
        spawn = processes.spawn;
      processes.spawn = (...args) => {
        const child = spawn(...args);
        if (String(args[0]).endsWith("mpv.exe")) {
          global.standaloneFixtureChildren.push(child);
          const detail = { pid: child.pid, args: args[1], startedAt: Date.now() };
          global.standaloneFixtureChildDetails.push(detail);
          child.on("exit", (exitCode, signalCode) =>
            Object.assign(detail, { exitCode, signalCode, exitedAt: Date.now() }),
          );
        }
        return child;
      };
      const operation = ipcMain._invokeHandlers.get("roundhouse:operation");
      ipcMain._invokeHandlers.set("roundhouse:operation", async (event, method, args) => {
        const detail = { method, args, startedAt: Date.now() };
        if (
          [
            "sessionClose",
            "sessionListen",
            "sessionOpen",
            "sessionStopAll",
            "openPlatform",
            "control",
            "sessionControl",
          ].includes(method)
        )
          global.standaloneFixtureOperations.push(detail);
        if (global.standaloneFixtureHoldGlow && method === "control" && args[0] === "ambientIntensity")
          await new Promise((resolve) => global.standaloneFixtureReleaseGlow.push(resolve));
        const response = await operation(event, method, args);
        // Exercise a newer audio choice while an earlier native-close result is
        // pending, without making MPV hang or touching another app instance.
        if (method === "sessionClose" && global.standaloneFixtureHoldClose) {
          global.standaloneFixtureWaitingClose = true;
          await new Promise((resolve) => {
            global.standaloneFixtureReleaseClose = resolve;
          });
          global.standaloneFixtureWaitingClose = false;
        }
        if (response.ok && ["bounds", "sessionBounds"].includes(method))
          global.standaloneFixtureBounds[method === "bounds" ? "primary" : args[0]] =
            method === "bounds" ? args[0] : args[1];
        if (response.ok && method === "videoOverlayRegions") global.standaloneFixtureOverlayRegions = args[0];
        Object.assign(detail, { completedAt: Date.now(), ok: response.ok, error: response.error?.message });
        return response;
      });
      // Keep native hover bars reachable while selectors exercise the player UI.
      global.standaloneFixtureCursor = { x: -10000, y: -10000 };
      screen.getCursorScreenPoint = () => global.standaloneFixtureCursor;
      const window = BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().startsWith("file:"));
      global.standaloneFixtureMainId = window.id;
      const sendRenderer = window.webContents.send.bind(window.webContents);
      window.webContents.send = (channel, ...payload) => {
        if (global.standaloneFixtureHoldPointerRelay && ["roundhouse:player", "roundhouse:session"].includes(channel))
          return;
        return sendRenderer(channel, ...payload);
      };
      // Only this isolated application's real OS input is ignored. CDP and
      // sendInputEvent still exercise the renderer's normal handlers, while a
      // user moving another desktop window cannot dismiss fixture modals.
      for (const item of BrowserWindow.getAllWindows())
        if (item === window || item.getParentWindow() === window) item.setIgnoreMouseEvents(true);
      app.on("browser-window-created", (_, item) => {
        if (item.getParentWindow() === window) item.setIgnoreMouseEvents(true);
      });
      window.isFocused = () => true;
      const fixtureScopes = [
        "user:read:follows",
        "user:read:chat",
        "user:write:chat",
        "user:read:emotes",
        "chat:read",
        "chat:edit",
      ];
      const json = (data) =>
        new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
      // The actual main broker chooses and authenticates the Centrifugo
      // transport. Its guest credential never enters the renderer fixture.
      const kickGuestToken = "private-fixture-kick-guest-token";
      class FixtureLiveSocket extends EventTarget {
        static OPEN = 1;
        readyState = 0;
        constructor(url) {
          super();
          this.url = url;
          this.sessionId = `fixture-live-${global.standaloneFixtureLiveSockets.length + 1}`;
          global.standaloneFixtureLiveSockets.push(this);
          setTimeout(() => {
            if (this.readyState === 3) return;
            this.readyState = 1;
            this.dispatchEvent(new Event("open"));
            this.packet({ metadata: { message_type: "session_welcome" }, payload: { session: { id: this.sessionId, keepalive_timeout_seconds: 10 } } });
            this.ping = setInterval(() => this.packet({ metadata: { message_type: "session_keepalive" }, payload: {} }), 5000);
          }, 0);
        }
        packet(data) {
          if (this.readyState === 1) this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }));
        }
        send() { throw new Error("EventSub does not write messages over its socket."); }
        close() {
          if (this.readyState === 3) return;
          this.readyState = 3;
          clearInterval(this.ping);
          this.dispatchEvent(new Event("close"));
        }
      }
      global.WebSocket = class FixtureKickSocket extends EventTarget {
        static OPEN = 1;
        readyState = 0;
        constructor(url) {
          super();
          if (url === "wss://eventsub.wss.twitch.tv/ws") return new FixtureLiveSocket(url);
          if (url !== "wss://realtime.us-east-1.platform.kick.com/connection/websocket") {
            global.standaloneFixtureBlocked.push(`WEBSOCKET ${url}`);
            throw new Error("Unexpected main-process fixture socket.");
          }
          this.url = url;
          global.standaloneFixtureKickSockets.push(this);
          setTimeout(() => {
            if (this.readyState === 3) return;
            this.readyState = 1;
            this.dispatchEvent(new Event("open"));
            this.ping = setInterval(() => this.packet({}), 10000);
          }, 0);
        }
        packet(data) {
          if (this.readyState !== 1) return;
          this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }));
        }
        publish(id, content) {
          this.packet({
            push: {
              channel: this.channel,
              pub: {
                data: {
                  event: "App\\Events\\ChatMessageEvent",
                  data: {
                    id,
                    chatroom_id: 301,
                    content,
                    created_at: new Date().toISOString(),
                    sender: { id: 702, username: "KickLiveViewer", access_token: kickGuestToken },
                    transport_token: kickGuestToken,
                  },
                },
              },
            },
          });
        }
        send(raw) {
          const command = JSON.parse(raw);
          const operation = command.connect
            ? "connect"
            : command.subscribe
              ? "subscribe"
              : command.refresh
                ? "refresh"
                : "pong";
          global.standaloneFixtureKickWrites.push({ operation, channel: command.subscribe?.channel });
          if (command.connect || command.refresh) {
            if ((command.connect || command.refresh).token !== kickGuestToken)
              throw new Error("Kick chat did not use its main-process fixture credential.");
            this.packet({
              id: command.id,
              [operation]: { expires: true, ttl: 2700, ...(command.connect ? { ping: 25, pong: true } : {}) },
            });
          } else if (command.subscribe) {
            if (command.subscribe.channel !== "chatrooms.301.v2")
              throw new Error("Kick chat subscribed to an unexpected fixture room.");
            this.channel = command.subscribe.channel;
            this.packet({ id: command.id, subscribe: {} });
            setTimeout(() => this.publish("standalone-kick-live-1", "Kick live human message one"), 0);
          } else if (Object.keys(command).length) throw new Error("Unexpected Kick fixture protocol write.");
        }
        close() {
          if (this.readyState === 3) return;
          this.readyState = 3;
          clearInterval(this.ping);
          this.dispatchEvent(new Event("close"));
        }
      };
      // Website playback credentials are separate from public OAuth and exist
      // only inside this fixture's isolated Electron session.
      const websiteToken = "fixturewebsiteplaybacktoken101";
      session.fromPartition("persist:roundhouse-standalone-twitch-playback").cookies.get = async () => [
        { name: "auth-token", domain: ".twitch.tv", value: websiteToken },
      ];
      const twitchUser = (id, login, name) => ({
        id,
        login,
        display_name: name,
        profile_image_url: `https://images.fixture/${login}.svg`,
        offline_image_url: "",
      });
      shell.openExternal = async (url) => {
        global.standaloneFixtureOpened.push(url);
      };
      global.fetch = async (input, options = {}) => {
        const url = new URL(input);
        const method = options.method || "GET";
        global.standaloneFixtureRequests.push({ origin: url.origin, path: url.pathname, method });
        if (
          url.origin === "https://web.kick.com" &&
          url.pathname === "/api/v1/channels/301/chat/active-chatters" &&
          method === "GET"
        ) {
          if (new Headers(options.headers).has("authorization")) throw new Error("Kick chat roster must be public.");
          return json({ data: { chatters: [{ slug: "fixturequiet", username: "Fixture Quiet" }] } });
        }
        if (url.origin === "https://web.kick.com" && method === "POST") {
          if (url.pathname === "/api/v1/realtime/channels/301/chat/connection")
            return json({
              data: {
                mode: "websocket",
                connections: [
                  {
                    provider: "centrifugo",
                    credentials: { url: "wss://realtime.us-east-1.platform.kick.com/connection/websocket" },
                  },
                ],
              },
            });
          if (url.pathname === "/api/v1/realtime/auth/connection") return json({ data: { token: kickGuestToken } });
        }
        if (url.href === "https://id.twitch.tv/oauth2/device") {
          global.standaloneFixtureClient = new URLSearchParams(options.body).get("client_id");
          return json({
            device_code: "fixture-device",
            user_code: "FIXTURE",
            verification_uri: "https://www.twitch.tv/activate?public=true&device-code=FIXTURE",
            expires_in: 120,
            interval: 5,
          });
        }
        if (url.href === "https://id.twitch.tv/oauth2/token")
          return json({
            access_token: "private-fixture-access-token",
            refresh_token: "private-fixture-refresh-token",
            expires_in: 3600,
            scope: fixtureScopes,
            token_type: "bearer",
          });
        if (url.href === "https://id.twitch.tv/oauth2/validate")
          return json({
            client_id:
              new Headers(options.headers).get("authorization") === `OAuth ${websiteToken}`
                ? "kimne78kx3ncx6brgo4mv6wki5h1ko"
                : global.standaloneFixtureClient,
            user_id: "101",
            login: "fixture_viewer",
            scopes: fixtureScopes,
            expires_in: 3600,
          });
        if (url.href === "https://id.twitch.tv/oauth2/revoke") return json({});
        if (url.origin === "https://api.twitch.tv" && url.pathname === "/helix/eventsub/subscriptions" && method === "POST") {
          const body = JSON.parse(options.body);
          const headers = new Headers(options.headers);
          const valid = headers.get("authorization") === "Bearer private-fixture-access-token" &&
            headers.get("client-id") === global.standaloneFixtureClient && body.version === "1" &&
            ["stream.online", "stream.offline"].includes(body.type) &&
            Object.keys(body.condition || {}).join(",") === "broadcaster_user_id" &&
            ["201", "202", "203", "204"].includes(body.condition.broadcaster_user_id) &&
            body.transport?.method === "websocket" &&
            global.standaloneFixtureLiveSockets.some((socket) => socket.readyState === 1 && socket.sessionId === body.transport.session_id);
          if (!valid) {
            global.standaloneFixtureBlocked.push("Invalid EventSub fixture subscription");
            throw new Error("Invalid EventSub fixture subscription.");
          }
          global.standaloneFixtureLiveSubscriptions.push(body);
          return json({ data: [{ id: `fixture-subscription-${global.standaloneFixtureLiveSubscriptions.length}`, status: "enabled", ...body }] });
        }
        if (url.origin === "https://api.twitch.tv" && method === "GET") {
          if (url.pathname === "/helix/channels/followed")
            return json({
              data: [{ broadcaster_id: "202", broadcaster_login: "twitch_only", broadcaster_name: "Twitch Only" }],
              pagination: {},
            });
          if (url.pathname === "/helix/search/channels") {
            const query = url.searchParams.get("query");
            const extra = { twitch_third: ["203", "Twitch Third"], twitch_fourth: ["204", "Twitch Fourth"] };
            const [id, name] = extra[query] || ["201", "Dual Twitch"];
            return json({
              data: [
                {
                  id,
                  broadcaster_login: extra[query] ? query : "dual_twitch",
                  display_name: name,
                  is_live: true,
                  title: "Twitch fixture broadcast",
                },
              ],
            });
          }
          if (url.pathname === "/helix/users") {
            const login = url.searchParams.get("login");
            const ids = url.searchParams.getAll("id");
            const users = [
              twitchUser("201", "dual_twitch", "Dual Twitch"),
              twitchUser("202", "twitch_only", "Twitch Only"),
              twitchUser("203", "twitch_third", "Twitch Third"),
              twitchUser("204", "twitch_fourth", "Twitch Fourth"),
              twitchUser("101", "fixture_viewer", "Fixture Viewer"),
            ];
            return json({
              data: login
                ? users.filter((user) => user.login === login)
                : ids.length
                  ? users.filter((user) => ids.includes(user.id))
                  : [users.at(-1)],
            });
          }
          if (url.pathname === "/helix/streams") {
            const ids = url.searchParams.getAll("user_id");
            return json({
              data: ids.map((id) => ({
                user_id: id,
                type: "live",
                title: "Twitch fixture broadcast",
                game_name: "Games",
                viewer_count: 300,
                thumbnail_url: `https://images.fixture/twitch-${id}-{width}x{height}.svg`,
                started_at: "2026-10-07T10:00:00Z",
              })),
            });
          }
          if (url.pathname === "/helix/channels")
            return json({
              data: url.searchParams
                .getAll("broadcaster_id")
                .map((id) => ({ broadcaster_id: id, title: "Twitch fixture broadcast", game_name: "Games" })),
            });
          if (url.pathname === "/helix/chat/emotes/global" || url.pathname === "/helix/chat/emotes/user")
            return json({
              data: [
                { id: "25", name: "FixtureSmile" },
                { id: "wide-fixture", name: "FixtureSmileWide", format: ["static", "animated"] },
              ],
              pagination: {},
            });
        }
        if (url.origin === "https://gql.twitch.tv") {
          if (new Headers(options.headers).get("authorization") !== `OAuth ${websiteToken}`)
            throw new Error("Twitch playback did not use the isolated website authorization.");
          global.standaloneFixturePlaybacks.push(JSON.parse(options.body).variables.login);
          return json({
            data: {
              streamPlaybackAccessToken: {
                value: JSON.stringify({ authorization: { forbidden: false }, user_id: "101" }),
                signature: "fixture-signature",
              },
            },
          });
        }
        if (url.origin === "https://usher.ttvnw.net" && url.pathname.endsWith("/360.m3u8"))
          return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:10\n#EXTINF:2,\nfixture.ts\n", {
            status: 200,
          });
        if (url.origin === "https://usher.ttvnw.net")
          return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100,RESOLUTION=640x360\n360.m3u8", { status: 200 });
        if (method === "POST" && url.origin === "https://api.7tv.app" && url.pathname === "/v4/gql") {
          const { query } = JSON.parse(options.body);
          if (query.includes('platformId: "202"')) return new Response(null, { status: 503 });
          const aliases = [...query.matchAll(/(r\d+):\s*userByConnection\(/g)];
          if (aliases.length)
            return json({ data: { users: Object.fromEntries(aliases.map(([, alias]) => [alias, null])) } });
        }
        global.standaloneFixtureBlocked.push(`${method} ${url.origin}${url.pathname}`);
        throw new Error("Unexpected fixture request.");
      };
      const kick = session.fromPartition("persist:roundhouse-standalone-kick");
      kick.cookies.get = async () => [];
      kick.fetch = async (input, options = {}) => {
        const url = new URL(input);
        const method = options.method || "GET";
        global.standaloneFixtureRequests.push({ origin: url.origin, path: url.pathname, method });
        if (method !== "GET") {
          global.standaloneFixtureBlocked.push(`${method} ${url.origin}${url.pathname}`);
          throw new Error("Writes are forbidden in this fixture.");
        }
        if (url.pathname.endsWith("/me"))
          return json({ is_following: false, subscription: null, roles: [], banned: null });
        if (url.pathname.endsWith("/messages"))
          return json({
            data: {
              messages: [
                {
                  id: "standalone-kick-1",
                  chatroom_id: 301,
                  type: "message",
                  content: "Kick fixture says hello",
                  created_at: new Date().toISOString(),
                  metadata: "null",
                  sender: { id: 700, username: "KickReader", identity: { color: "#53fc18", badges: [] } },
                },
                {
                  id: "standalone-kick-mod",
                  chatroom_id: 301,
                  type: "message",
                  content: "[emote:123:KickSmile] Kick moderator fixture",
                  created_at: new Date().toISOString(),
                  sender: {
                    id: 701,
                    username: "KickModerator",
                    identity: { color: "#53fc18", badges: [{ type: "moderator" }] },
                  },
                },
              ],
              pinned_message: {
                id: "fixture-kick-pin",
                content: "[emote:123:KickSmile] https://example.com/kick-pin",
                sender: { id: 701, username: "KickModerator" },
              },
            },
          });
        if (url.pathname.endsWith("/polls")) return json({ status: { code: 404 } });
        if (url.pathname.startsWith("/emotes"))
          return json([{ name: "Emojis", emotes: [{ id: 123, name: "KickSmile", subscribers_only: false }] }]);
        if (url.pathname.includes("/silenced-users")) return json([]);
        if (url.pathname === "/api/v2/channels/dual_kick/info")
          return json({
            id: 301,
            slug: "dual_kick",
            user: { username: "Dual Streamer", profile_pic: "https://images.fixture/kick-avatar.svg" },
            banner_picture: "https://images.fixture/kick-poster.svg",
            chatroom: { id: 301 },
            livestream: {
              id: 501,
              is_live: true,
              session_title: "Kick fixture broadcast",
              thumbnail: { url: global.standaloneFixtureKickThumbnail || "https://images.fixture/kick-preferred.svg" },
              viewer_count: 100,
              categories: [{ name: "Just Chatting" }],
            },
          });
        if (url.pathname === "/api/v2/channels/dual_kick")
          return json({
            id: 301,
            user_id: 401,
            slug: "dual_kick",
            user: { id: 401, username: "Dual Streamer", profile_pic: "https://images.fixture/kick-avatar.svg" },
            chatroom: { id: 301 },
            subscriber_badges: [],
            livestream: {
              id: 501,
              is_live: true,
              session_title: "Kick fixture broadcast",
              thumbnail: null,
              viewer_count: 100,
              categories: [{ name: "Just Chatting" }],
            },
          });
        global.standaloneFixtureBlocked.push(`${method} ${url.origin}${url.pathname}`);
        throw new Error("Unexpected Kick fixture request.");
      };
    });

    // Playwright installs its WebSocket interception at document creation.
    // Reload before opening any stream so public Twitch IRC uses its fixture.
    // Kick's authenticated transport is intercepted entirely inside main.
    await page.reload();
    await page.evaluate(() => {
      window.standaloneFixtureStates = {};
      window.standaloneFixtureKickEvents = [];
      window.roundhouse.onKickChat((event) => {
        window.standaloneFixtureKickEvents.push(event);
        if (window.standaloneFixtureKickEvents.length > 50) window.standaloneFixtureKickEvents.shift();
      });
      window.standaloneFixtureEditorKeys = [];
      document.addEventListener(
        "keydown",
        (event) => {
          const editor = event.target.closest('[role="textbox"]');
          if (!editor) return;
          const selection = window.getSelection();
          window.standaloneFixtureEditorKeys.push({
            key: event.key,
            draft: editor.dataset.draft,
            anchor: selection.anchorNode?.textContent,
            anchorOffset: selection.anchorOffset,
            focusOffset: selection.focusOffset,
            focused: document.activeElement === editor,
            documentFocus: document.hasFocus(),
          });
          if (window.standaloneFixtureEditorKeys.length > 12) window.standaloneFixtureEditorKeys.shift();
        },
        true,
      );
      window.standaloneFixtureRAF = 0;
      const heartbeat = () => {
        window.standaloneFixtureRAF++;
        requestAnimationFrame(heartbeat);
      };
      requestAnimationFrame(heartbeat);
      window.roundhouse.onPlayer((state) => {
        window.standaloneFixtureStates.primary = state;
      });
      window.roundhouse.onSession((state) => {
        window.standaloneFixtureStates[state.id] = state;
      });
    });

    await expect(page.locator(".rh-overview")).toBeVisible();
    await expectIcon(page.getByRole("button", { name: "Settings", exact: true }), "settings");
    await expectIcon(page.getByRole("button", { name: "Linked accounts", exact: true }), "group");
    await expectIcon(page.getByRole("button", { name: "Following library", exact: true }), "community");
    // These three native window symbols and the authored mark were explicitly
    // kept. Check their actual geometry rather than just the new provenance tag.
    const windowIcons = await page
      .locator(".rh-window-controls svg")
      .evaluateAll((icons) =>
        icons.map((svg) =>
          [...svg.children].map((node) => [node.tagName, [...node.attributes].map((attr) => [attr.name, attr.value])]),
        ),
      );
    assert.deepEqual(windowIcons, [
      [["path", [["d", "M5 12h14"]]]],
      [
        [
          "rect",
          [
            ["x", "4"],
            ["y", "4"],
            ["width", "16"],
            ["height", "16"],
            ["rx", "1"],
          ],
        ],
      ],
      [["path", [["d", "m6 6 12 12M6 18 18 6"]]]],
    ]);
    const brandMark = page.locator(".rh-brand-mark");
    const brandTextColor = await page.locator(".rh-brand").evaluate((brand) => getComputedStyle(brand).color);
    await expect(brandMark).toHaveCSS("mask-image", /roundhouse-mark.*\.svg|data:image\/svg\+xml/);
    await expect(brandMark).toHaveCSS("background-color", brandTextColor);
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute(
      "href",
      /roundhouse-icon-dark.*\.svg|data:image\/svg\+xml/,
    );
    if (realOcclusion)
      assert.deepEqual(
        await application.evaluate(({ app }) =>
          [
            "disable-background-timer-throttling",
            "disable-backgrounding-occluded-windows",
            "disable-renderer-backgrounding",
          ].map((name) => app.commandLine.hasSwitch(name)),
        ),
        [false, false, false],
        "Fixture preserves production occlusion policy",
      );
    await expect(page.getByRole("button", { name: "Add streamer", exact: true })).toBeEnabled();
    await expect
      .poll(
        async () => {
          for (const candidate of application.windows()) {
            if ((await candidate.title()) === "Roundhouse video controls") {
              overlayPage = candidate;
              return true;
            }
          }
          return false;
        },
        { timeout: 20000 },
      )
      .toBe(true);
    overlayPage.on("pageerror", (error) => errors.push(error.message));
    await overlayPage.evaluate(() => {
      window.standaloneFixtureDialogEvents = [];
      for (const type of ["pointerdown", "pointerup", "click", "cancel", "close"]) {
        document.addEventListener(
          type,
          (event) => {
            const dialog = event.target.closest?.("dialog");
            window.standaloneFixtureDialogEvents.push({
              type,
              target: event.target.getAttribute?.("aria-label") || event.target.tagName,
              dialog: dialog?.getAttribute("aria-labelledby"),
              open: dialog?.open,
              x: event.clientX,
              y: event.clientY,
            });
            if (window.standaloneFixtureDialogEvents.length > 30) window.standaloneFixtureDialogEvents.shift();
          },
          true,
        );
      }
    });
    const throttlingPolicy = () =>
      application.evaluate(({ BrowserWindow }) => {
        const main = BrowserWindow.fromId(global.standaloneFixtureMainId);
        return [main, ...BrowserWindow.getAllWindows().filter((item) => item.getParentWindow() === main)].map((item) =>
          item.webContents.getBackgroundThrottling(),
        );
      });
    await expect.poll(throttlingPolicy).toEqual([false, false]);
    for (const operation of ["hide", "minimize"]) {
      await application.evaluate(
        ({ BrowserWindow }, name) => BrowserWindow.fromId(global.standaloneFixtureMainId)[name](),
        operation,
      );
      await expect.poll(throttlingPolicy).toEqual([true, true]);
      await application.evaluate(({ BrowserWindow }, name) => {
        const main = BrowserWindow.fromId(global.standaloneFixtureMainId);
        main[name === "hide" ? "show" : "restore"]();
      }, operation);
      await expect.poll(throttlingPolicy).toEqual([false, false]);
    }
    assert.equal(await page.evaluate(() => typeof window.app), "undefined");
    assert.equal(
      (await page.evaluate(() => window.roundhouse.accounts())).find((entry) => entry.platform === "kick").connected,
      false,
    );
    await page.getByRole("button", { name: "Linked accounts", exact: true }).click();
    const accountDialog = overlayPage.getByRole("dialog", { name: "Linked accounts", exact: true });
    await expect(accountDialog).toBeVisible();
    if (realOcclusion) {
      const before = await page.evaluate(() => ({
        hidden: document.hidden,
        visibility: document.visibilityState,
        frames: window.standaloneFixtureRAF,
        editorKeys: window.standaloneFixtureEditorKeys,
        separatorTrace: window.standaloneFixtureSeparatorTrace,
        players: Object.entries(window.standaloneFixtureStates || {}).map(([id, state]) => ({
          id,
          status: state.status,
          pointerX: state.pointerX,
          pointerY: state.pointerY,
          pointerActivity: state.pointerActivity,
          hoverInside: state.hoverInside,
        })),
      }));
      await page.waitForTimeout(1000);
      const after = await page.evaluate(() => ({
        hidden: document.hidden,
        visibility: document.visibilityState,
        frames: window.standaloneFixtureRAF,
      }));
      fs.writeFileSync(path.resolve(".cache", "desktop-occlusion-evidence.json"), JSON.stringify({ before, after }));
      assert.equal(after.hidden, false, "Owned modal must keep its visible parent renderer active");
      assert.ok(after.frames > before.frames + 5, "Visible parent RAF continues beneath its modal");
    }
    await expect(accountDialog.getByRole("button", { name: "Connect Kick", exact: true })).toBeEnabled();
    await expect(accountDialog.getByRole("button", { name: "Connect Twitch", exact: true })).toBeEnabled();
    await expect(accountDialog.getByRole("button", { name: "Connect YouTube", exact: true })).toBeDisabled();
    await expect(accountDialog.locator(".mv-platform-logo.youtube svg")).toHaveAttribute("data-icon", "youtube-solid");
    await expect(accountDialog.locator(".mv-platform-logo.youtube svg")).toHaveAttribute("data-icon-source", "iconoir");
    await expect(accountDialog.getByText("Application setup needed", { exact: true })).toBeVisible();
    await accountDialog.getByRole("button", { name: "Connect Twitch", exact: true }).click();
    await expect(accountDialog.getByText("@fixture_viewer", { exact: true })).toBeVisible({ timeout: 20000 });
    assert.deepEqual(
      await application.evaluate(() => global.standaloneFixtureOpened.map((url) => new URL(url).hostname)),
      ["www.twitch.tv"],
    );
    await overlayPage.screenshot({ path: path.resolve("artifacts", "standalone-accounts.png") });
    await expect(accountDialog).toBeVisible();
    await accountDialog.getByRole("button", { name: "Close linked accounts" }).click();
    await expect(page.getByRole("button", { name: "Watch Twitch Only", exact: true })).toBeVisible();
    const following = page.locator(".rh-overview");
    const linkMessage = "7TV links are temporarily unavailable. Retrying in the background.";
    const linkStatus = page.getByText(linkMessage, { exact: true });
    await expect(following.getByRole("status").filter({ hasText: linkMessage })).toBeVisible();
    await expect(linkStatus).toHaveCount(1);
    await expect(following.getByRole("alert")).toHaveCount(0);
    await expect(following.getByRole("button", { name: "Accounts", exact: true })).toHaveCount(0);

    const addStreamer = async (platform, query) => {
      await page.getByRole("button", { name: "Add streamer", exact: true }).click();
      const dialog = overlayPage.getByRole("dialog", { name: "Add streamer", exact: true });
      await dialog.getByLabel("Streamer platform").selectOption(platform);
      await dialog.getByLabel("Find streamer").fill(query);
      await dialog.getByRole("button", { name: "Find", exact: true }).click();
      await dialog.getByRole("button", { name: "Add to library", exact: true }).click();
      await expect(dialog).not.toBeVisible();
    };
    await addStreamer("twitch", "dual_twitch");
    await expect(page.getByRole("button", { name: "Watch Dual Twitch", exact: true })).toBeVisible();
    await addStreamer("kick", "dual_kick");
    await expect(page.getByRole("button", { name: "Watch Dual Streamer", exact: true })).toBeVisible();
    await expect(page.locator(".rh-streamer-card")).toHaveCount(3);
    await expect(page.getByRole("button", { name: "Manage", exact: true })).toHaveCount(0);
    const kickCard = page
      .locator(".rh-streamer-card")
      .filter({ has: page.getByRole("button", { name: "Watch Dual Streamer", exact: true }) });
    await expect(kickCard.locator(".rh-platform-pill")).toHaveCount(3);
    const missingTwitch = kickCard.getByRole("button", { name: "Channels for Dual Streamer on Twitch", exact: true });
    await expect(missingTwitch).toHaveAttribute("data-inactive", "true");
    await missingTwitch.click();
    const channelsDialog = overlayPage.getByRole("dialog", { name: "Channels for Dual Streamer", exact: true });
    await expect(channelsDialog).toBeVisible();
    await expect(
      channelsDialog
        .getByRole("group", { name: "Add channel platform" })
        .getByRole("button", { name: "Twitch", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await channelsDialog.getByRole("button", { name: "Link Dual Twitch", exact: true }).click();
    await expect(channelsDialog.locator(".rh-linked-channels > article")).toHaveCount(2);
    await channelsDialog.getByRole("button", { name: "Close streamer dialog", exact: true }).click();
    await expect(page.locator(".rh-streamer-card")).toHaveCount(2);
    const grouped = page
      .locator(".rh-streamer-card")
      .filter({ has: page.getByRole("button", { name: "Watch Dual Streamer", exact: true }) });
    await expect(grouped.locator(".rh-thumbnail img")).toHaveAttribute(
      "src",
      /^https:\/\/images\.fixture\/kick-preferred\.svg\?_roundhouse=\d+$/,
    );
    await expect(
      grouped.getByRole("button", { name: "Channels for Dual Streamer on Twitch", exact: true }),
    ).toBeVisible();
    assert.ok(
      await application.evaluate(() =>
        global.standaloneFixtureRequests.some((request) => request.path === "/api/v2/channels/dual_kick/info"),
      ),
    );
    // A failed Kick snapshot falls back to the linked live Twitch preview.
    // Refresh retries that same Kick URL, rather than permanently hiding it.
    failKickPreview = true;
    await application.evaluate(() => {
      global.standaloneFixtureKickThumbnail = "https://images.fixture/kick-retry.svg";
    });
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(grouped.locator(".rh-thumbnail img")).toHaveAttribute(
      "src",
      /^https:\/\/images\.fixture\/twitch-201-640x360\.svg\?_roundhouse=\d+$/,
    );
    assert.equal(kickPreviewAttempts, 1);
    failKickPreview = false;
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(grouped.locator(".rh-thumbnail img")).toHaveAttribute(
      "src",
      /^https:\/\/images\.fixture\/kick-retry\.svg\?_roundhouse=\d+$/,
    );
    await expect
      .poll(() => grouped.locator(".rh-thumbnail img").evaluate((image) => image.complete && image.naturalWidth > 0))
      .toBe(true);
    assert.equal(kickPreviewAttempts, 2);
    await application.evaluate(() => {
      delete global.standaloneFixtureKickThumbnail;
    });
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(grouped.locator(".rh-thumbnail img")).toHaveAttribute(
      "src",
      /^https:\/\/images\.fixture\/kick-preferred\.svg\?_roundhouse=\d+$/,
    );
    await page.screenshot({ path: path.resolve("artifacts", "standalone-library.png") });
    await page.getByRole("button", { name: "Categories", exact: true }).click();
    const categories = overlayPage.getByRole("dialog", { name: "Categories", exact: true });
    await categories.getByRole("textbox", { name: "Category name" }).fill("games");
    await categories.getByRole("button", { name: "Hide category", exact: true }).click();
    await expect(categories.getByRole("button", { name: "Remove rule for games", exact: true })).toBeVisible();
    const savedLibrary = () =>
      JSON.parse(fs.readFileSync(path.join(profile, "roundhouse-standalone-library.json"), "utf8"));
    assert.deepEqual(savedLibrary().visibility.categoryRules, [{ name: "games", mode: "hide" }]);
    await categories.getByRole("button", { name: "Close categories", exact: true }).click();
    await expect(grouped.getByRole("button", { name: "Watch Dual Streamer", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Watch Twitch Only", exact: true })).not.toBeVisible();
    const hiddenStreams = page.locator(".rh-hidden-section");
    await hiddenStreams.locator("summary").click();
    await expect(hiddenStreams.getByRole("button", { name: "Watch Twitch Only", exact: true })).toBeVisible();
    await grouped.getByRole("button", { name: "Options for Dual Streamer", exact: true }).click();
    await page.getByRole("menuitem", { name: "Hide streamer", exact: true }).click();
    await expect(hiddenStreams.getByRole("button", { name: "Watch Dual Streamer", exact: true })).toBeVisible();
    assert.deepEqual(savedLibrary().visibility.hiddenStreamers[0].channels, ["kick:dual_kick", "twitch:201"]);
    await hiddenStreams.getByRole("button", { name: "Options for Dual Streamer", exact: true }).click();
    await page.getByRole("menuitem", { name: "Unhide streamer", exact: true }).click();
    await expect(hiddenStreams.getByRole("button", { name: "Watch Dual Streamer", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Categories", exact: true }).click();
    await categories.getByRole("button", { name: "Remove rule for games", exact: true }).click();
    await categories.getByRole("button", { name: "Close categories", exact: true }).click();
    await expect(hiddenStreams).toHaveCount(0);
    assert.deepEqual(savedLibrary().visibility, { categoryRules: [], hiddenStreamers: [] });
    await page.getByRole("group", { name: "Filter platforms" }).getByText("Kick", { exact: true }).click();
    await expect(page.locator(".rh-streamer-card")).toHaveCount(1);
    await page.getByRole("group", { name: "Filter platforms" }).getByText("Twitch", { exact: true }).click();
    await expect(page.locator(".rh-streamer-card")).toHaveCount(2);

    const openGroupedTwitch = async () => {
      await grouped.getByRole("button", { name: "Channels for Dual Streamer on Twitch", exact: true }).click();
      await expect(channelsDialog).toBeVisible();
      await channelsDialog.getByRole("button", { name: "Watch Dual Twitch on Twitch", exact: true }).click();
      await expect(channelsDialog).not.toBeVisible();
    };
    const choosePlatform = async (label, platform) => {
      const targetPage = label === "Watch platform" ? overlayPage : page;
      const selector = targetPage.getByRole("combobox", { name: label, exact: true });
      await selector.click();
      await targetPage
        .getByRole("listbox", { name: label, exact: true })
        .getByRole("option", { name: { kick: "Kick", twitch: "Twitch" }[platform], exact: true })
        .click();
      await expect(selector).toHaveAttribute("data-value", platform);
    };
    let wakeSequence = 0;
    const wakeViewer = async () => {
      const stage = page.locator(".rh-stage");
      const mainTile = page.locator(".rh-main-tile");
      const rect = await mainTile.locator(".rh-video").boundingBox();
      const point = { x: rect.x + rect.width / 2 + (++wakeSequence % 2 ? 4 : -4), y: rect.y + rect.height / 2 };
      // Native hover confirmation reads a screen-space cursor separately from
      // Playwright's DOM pointer. Alternate interior points and confirm both
      // sources agree, even when an intentional playback error hides MPV.
      await application.evaluate(({ BrowserWindow }, point) => {
        const main = BrowserWindow.fromId(global.standaloneFixtureMainId);
        const origin = main.getContentBounds(),
          zoom = main.webContents.getZoomFactor();
        global.standaloneFixtureCursor = { x: origin.x + point.x * zoom, y: origin.y + point.y * zoom };
      }, point);
      await page.mouse.move(point.x, point.y);
      await expect
        .poll(() =>
          page.evaluate(async (point) => {
            const native = await window.roundhouse.videoPointer();
            return !!native && Math.abs(native.clientX - point.x) < 0.1 && Math.abs(native.clientY - point.y) < 0.1;
          }, point),
        )
        .toBe(true);
      await expect(stage).toHaveAttribute("data-controls-visible", "true");
    };
    const blurViewer = async () => {
      await page.evaluate(() => document.activeElement.blur());
      await overlayPage?.evaluate(() => document.activeElement.blur());
    };
    // The default order prefers Kick, but this fixture has only Twitch signed
    // in. Chat therefore defaults to the authorized source independently of
    // the video platform chosen in the streamer's channel panel.
    assert.deepEqual(await page.evaluate(async () => (await window.roundhouse.settings()).chatPlatformPriority), [
      "kick",
      "twitch",
      "youtube",
    ]);
    await openGroupedTwitch();
    await expect(page.locator(".rh-watch")).toBeVisible();
    await expect(linkStatus).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => window.standaloneFixtureStates.primary?.status), { timeout: 20000 })
      .toBe("playing");
    await wakeViewer();
    await expect(overlayPage.getByRole("button", { name: "Pause", exact: true })).toBeVisible({ timeout: 20000 });
    await expect
      .poll(() => application.evaluate(() => global.standaloneFixtureBounds.primary?.overlayComposited))
      .toBe(true);
    await expect.poll(() => application.evaluate(() => global.standaloneFixtureOverlayRegions.length)).toBe(2);
    const overlayMetadata = await application.evaluate(({ BrowserWindow, app }) => {
      const main = BrowserWindow.fromId(global.standaloneFixtureMainId);
      const child = BrowserWindow.getAllWindows().find((item) => item.getParentWindow() === main);
      const requireMain = process.getBuiltinModule("module").createRequire(app.getAppPath() + "/package.json");
      const host = requireMain(
        app.isPackaged
          ? process.resourcesPath + "/native/roundhouse_host.node"
          : app.getAppPath() + "/native/build/Release/roundhouse_host.node",
      );
      const rect = global.standaloneFixtureBounds.primary;
      return {
        parented: !!child,
        resizable: child.isResizable(),
        childBounds: child.getBounds(),
        mainBounds: main.getContentBounds(),
        centerPassesThrough: !host.geometry(
          rect.x + rect.width / 2,
          rect.y + rect.height / 2,
          child.getNativeWindowHandle(),
        ).contains,
      };
    });
    assert.equal(overlayMetadata.parented, true);
    assert.equal(overlayMetadata.resizable, false);
    assert.deepEqual(overlayMetadata.childBounds, overlayMetadata.mainBounds);
    assert.equal(overlayMetadata.centerPassesThrough, true, "overlay does not intercept video-center clicks");
    const childBridgeAttempt = await application.evaluate(async ({ BrowserWindow, ipcMain }) => {
      const main = BrowserWindow.fromId(global.standaloneFixtureMainId);
      const child = BrowserWindow.getAllWindows().find((item) => item.getParentWindow() === main);
      return ipcMain._invokeHandlers.get("roundhouse:operation")(
        {
          sender: child.webContents,
          senderFrame: child.webContents.mainFrame,
        },
        "accounts",
        [],
      );
    });
    assert.equal(childBridgeAttempt.ok, false);
    assert.equal(childBridgeAttempt.error.message, "Untrusted application request.");
    assert.equal(await overlayPage.evaluate(() => window.open("about:blank", "UntrustedOverlayPopup") === null), true);
    await expect(page.locator(".rh-ambient canvas")).toBeVisible({ timeout: 15000 });
    await expect
      .poll(() =>
        page.locator(".rh-ambient canvas").evaluate((canvas) => {
          const gl = canvas.getContext("webgl2");
          return !!gl?.getParameter(gl.CURRENT_PROGRAM);
        }),
      )
      .toBe(true);
    await require("./glow-webgl.cjs")({ page });
    // Replace the probe palette with real native captures before screenshots.
    await page.evaluate(() => window.roundhouse.control("ambientDetail", 1));
    await expect.poll(() => page.evaluate(() => window.standaloneFixtureStates.primary?.ambientColumns)).toBe(8);
    await page.evaluate(() => window.roundhouse.control("resetGlow"));
    await expect.poll(() => page.evaluate(() => window.standaloneFixtureStates.primary?.ambientColumns)).toBe(6);
    const sendDestination = page.getByRole("combobox", { name: "Send chat to", exact: true });
    await expect(sendDestination).toHaveAttribute("data-value", "twitch");
    // Make subsequent editor interactions an explicit destination choice;
    // selecting a video source never selects the platform that receives chat.
    await choosePlatform("Send chat to", "twitch");
    await wakeViewer();
    await expect(overlayPage.getByRole("combobox", { name: "Watch platform", exact: true })).toHaveAttribute(
      "data-value",
      "twitch",
    );
    const watchSelector = overlayPage.getByRole("combobox", { name: "Watch platform", exact: true });
    await wakeViewer();
    await watchSelector.click();
    const watchOptions = overlayPage.getByRole("listbox", { name: "Watch platform", exact: true });
    await expect(watchOptions).toBeVisible();
    await expect(watchOptions.getByRole("option", { name: "Kick", exact: true })).toHaveCount(1);
    await expect(watchOptions.getByRole("option", { name: "Twitch", exact: true })).toHaveCount(1);
    await expect(watchOptions.getByRole("option", { name: "YouTube", exact: true })).toHaveCount(1);
    await expect.poll(() => application.evaluate(() => global.standaloneFixtureOverlayRegions.length)).toBe(3);
    // MPV/owned-window activation can blur a trigger without an outside click.
    // Streaming state, incoming chat and the rail idle clock must not dismiss it.
    const selectedOption = await watchSelector.getAttribute("aria-activedescendant");
    await watchSelector.evaluate((node) => node.blur());
    await page.getByLabel("Twitch chat message").evaluate((node) => node.focus());
    for (let index = 0; index < 4; index++) {
      joinedChats
        .get("dual_twitch")
        .send(
          `@id=watch-menu-retained-${index};user-id=777;display-name=TwitchReader;room-id=201;emotes=;color=#a970ff :reader!reader@reader.tmi.twitch.tv PRIVMSG #dual_twitch :Watch selector fixture ${index}\r\n`,
        );
      await page.evaluate(() => window.roundhouse.control("volume", window.standaloneFixtureStates.primary.volume));
    }
    await overlayPage.waitForTimeout(2300);
    await expect(watchOptions).toBeVisible();
    await expect(watchSelector).toHaveAttribute("aria-activedescendant", selectedOption);
    await expect(watchSelector).toHaveAttribute("data-value", "twitch");
    await expect(page.locator(".rh-stage")).toHaveAttribute("data-controls-visible", "true");
    const nativeClickState = await page.evaluate(() => ({
      ...window.standaloneFixtureStates.primary,
      videoClick: (window.standaloneFixtureStates.primary.videoClick || 0) + 1,
    }));
    await application.evaluate(({ BrowserWindow }, state) => {
      BrowserWindow.fromId(global.standaloneFixtureMainId).webContents.send("roundhouse:player", state);
    }, nativeClickState);
    await expect(watchOptions).not.toBeVisible();
    await expect.poll(() => application.evaluate(() => global.standaloneFixtureOverlayRegions.length)).toBe(2);
    await watchSelector.click();
    await expect(watchOptions).toBeVisible();
    await watchSelector.press("Escape");
    await expect(watchOptions).not.toBeVisible();
    await expect(page.getByRole("combobox", { name: "Send chat to", exact: true })).toHaveAttribute(
      "data-value",
      "twitch",
    );
    await expect(page.getByLabel("Twitch chat message")).toBeEnabled();
    await expect(page.getByText("Twitch fixture says hello", { exact: true })).toBeVisible();
    const channelEmote = page.locator('[data-message-id="standalone-twitch-host"] img[alt="ChannelWave"]');
    await expect(channelEmote).toHaveAttribute("src", "https://cdn.7tv.app/emote/fixture-channel-wave/2x.webp");
    await expect(channelEmote).toBeVisible();
    await expect(page.getByText("Kick fixture says hello", { exact: true })).toBeVisible();
    await expect(page.getByText("Kick live human message one", { exact: true })).toBeVisible();
    await application.evaluate(() => {
      const socket = global.standaloneFixtureKickSockets.findLast((item) => item.readyState === 1);
      if (!socket) throw new Error("Main-process Kick fixture socket is unavailable.");
      socket.publish("standalone-kick-live-2", "Kick live human message two");
    });
    await expect(page.getByText("Kick live human message two", { exact: true })).toBeVisible();
    await page
      .getByRole("group", { name: "Chat view", exact: true })
      .getByRole("button", { name: "Twitch", exact: true })
      .click();
    await expect(page.getByText("Kick fixture says hello", { exact: true })).not.toBeVisible();
    await page
      .getByRole("group", { name: "Chat view", exact: true })
      .getByRole("button", { name: "All", exact: true })
      .click();
    await expect(page.getByText("Kick fixture says hello", { exact: true })).toBeVisible();
    await choosePlatform("Send chat to", "kick");
    await expect(page.getByRole("button", { name: /Link Kick/ })).toBeVisible();
    await wakeViewer();
    await choosePlatform("Watch platform", "kick");
    await expect(sendDestination).toHaveAttribute("data-value", "kick");
    await wakeViewer();
    await choosePlatform("Watch platform", "twitch");
    await expect(sendDestination).toHaveAttribute("data-value", "kick");
    await choosePlatform("Send chat to", "twitch");
    const emoteButton = page.getByRole("button", { name: "Choose Twitch emote", exact: true });
    await expectIcon(emoteButton, "emoji");
    await emoteButton.hover();
    const hoveredFace = await emoteButton.locator("svg").getAttribute("data-icon");
    const { EMOTE_BUTTON_ICONS } = await import("../standalone/renderer/src/chat/chat-icons.mjs");
    assert.ok(EMOTE_BUTTON_ICONS.includes(hoveredFace), `Allowed emote button face: ${hoveredFace}`);
    assert.notEqual(hoveredFace, "emoji", "Entering the emote button changes its initial face");
    const faceBox = await emoteButton.boundingBox();
    await page.mouse.move(faceBox.x + faceBox.width / 2 + 2, faceBox.y + faceBox.height / 2);
    await expectIcon(emoteButton, hoveredFace);
    await page.getByLabel("Twitch chat message").fill("Icon hover fixture");
    await expectIcon(emoteButton, hoveredFace);
    await page.getByLabel("Twitch chat message").fill("");
    await emoteButton.click();
    await page.getByRole("button", { name: "Insert FixtureSmile", exact: true }).click();
    await expect(page.getByLabel("Twitch chat message")).toHaveAttribute("data-draft", "FixtureSmile ");
    await page.getByLabel("Twitch chat message").fill("");
    await require("./platform-chat.cjs")({ app: application, page, overlayPage, errors });

    // Use a known-color synthetic video to validate the production compositor,
    // including the actual Rails/Settings child, rather than a handcrafted window.
    const loadSynthetic = async (source) =>
      application.evaluate((_, value) => {
        const socket = global.standaloneFixtureNativeSockets.find((item) => !item.destroyed);
        if (!socket) throw new Error("Synthetic primary MPV socket is unavailable.");
        socket.write(JSON.stringify({ command: ["loadfile", value, "replace"] }) + "\n");
        socket.write(JSON.stringify({ command: ["set_property", "pause", false] }) + "\n");
      }, source);
    const videoRect = await page.locator(".rh-video").first().boundingBox();
    const syntheticWidth = Math.round(videoRect.width / 2) * 2;
    const syntheticHeight = Math.round(videoRect.height / 2) * 2;
    await loadSynthetic(`av://lavfi:color=c=blue:size=${syntheticWidth}x${syntheticHeight}:rate=30`);
    await page.waitForTimeout(600);
    await wakeViewer();
    const railRect = await overlayPage.getByRole("toolbar", { name: "Playback controls", exact: true }).boundingBox();
    const capture = require("./composited-desktop.cjs");
    const videoPoint = { x: videoRect.x + videoRect.width * 0.75, y: videoRect.y + videoRect.height * 0.5 };
    const railPoint = { x: railRect.x + railRect.width * 0.55, y: railRect.y + railRect.height * 0.5 };
    const railsCapture = await capture({
      app: application,
      page,
      output: path.resolve("artifacts", "standalone-composited-video-rails.png"),
      points: { video: videoPoint, rail: railPoint },
    });
    capture.assertBlue(railsCapture.pixels.video, "Unobscured production video", 100);
    capture.assertBlue(railsCapture.pixels.rail, "Production playback rail");
    const brightness = (pixel) => pixel.reduce((sum, value) => sum + value, 0);
    assert.ok(
      brightness(railsCapture.pixels.rail) < brightness(railsCapture.pixels.video) * 0.9,
      "Production rail alpha dims its video instead of cutting it out",
    );

    // Settings update the active custom chat and persist through the main bridge.
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const settingsDialog = overlayPage.getByRole("dialog", { name: "Settings", exact: true });
    await expect(settingsDialog).toBeVisible();
    await expect
      .poll(() =>
        application.evaluate(({ BrowserWindow }) => {
          const main = BrowserWindow.fromId(global.standaloneFixtureMainId);
          return BrowserWindow.getAllWindows()
            .filter((item) => item.getParentWindow() === main)
            .every((item) => item.isVisible());
        }),
      )
      .toBe(true);
    await expect.poll(() => application.evaluate(() => global.standaloneFixtureBounds.primary?.visible)).toBe(true);
    const settingsBox = await settingsDialog.boundingBox();
    const backdropPoint = {
      x: Math.min(settingsBox.x - 25, videoRect.x + videoRect.width * 0.2),
      y: videoRect.y + videoRect.height * 0.5,
    };
    const settingsCapture = await capture({
      app: application,
      page,
      output: path.resolve("artifacts", "standalone-composited-settings.png"),
      points: { backdrop: backdropPoint },
    });
    capture.assertBlue(settingsCapture.pixels.backdrop, "Settings backdrop");
    assert.ok(
      brightness(settingsCapture.pixels.backdrop) < brightness(railsCapture.pixels.video) * 0.85,
      "Settings backdrop dims the retained video",
    );
    await loadSynthetic("av://lavfi:testsrc=size=640x360:rate=30");
    await settingsDialog.getByRole("tab", { name: "Appearance", exact: true }).click();
    // Accent changes reach shared surfaces immediately and survive main-process persistence.
    const appearance = settingsDialog.getByRole("region", { name: "Appearance", exact: true });
    const presets = appearance.getByRole("group", { name: "Accent presets", exact: true });
    const customAccent = appearance.getByLabel("Custom accent color", { exact: true });
    const readAccent = () =>
      overlayPage.evaluate(() => {
        const app = getComputedStyle(document.querySelector(".rh-app"));
        const primary = getComputedStyle(document.querySelector(".rh-app .rhui-btn-primary"));
        return {
          accent: app.getPropertyValue("--text-accent").trim(),
          content: app.getPropertyValue("--color-primary-content").trim(),
          background: primary.backgroundColor,
          foreground: primary.color,
        };
      });
    const persistedAccent = () =>
      JSON.parse(fs.readFileSync(path.join(profile, "roundhouse-preferences.json"), "utf8")).accentColor;
    const primaryContrast = ({ background, foreground }) => {
      const luminance = (color) => {
        const linear = color
          .match(/[\d.]+/g)
          .slice(0, 3)
          .map(Number)
          .map((component) => {
            const srgb = component / 255;
            return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
          });
        return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
      };
      const values = [luminance(background), luminance(foreground)].sort((a, b) => a - b);
      return (values[1] + 0.05) / (values[0] + 0.05);
    };
    await expect(presets.getByRole("button", { name: "Green accent", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(appearance.getByRole("button", { name: "Reset accent", exact: true })).toBeDisabled();
    await presets.getByRole("button", { name: "Blue accent", exact: true }).click();
    await expect(presets.getByRole("button", { name: "Blue accent", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(presets.getByRole("button", { name: "Green accent", exact: true })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect.poll(readAccent).toEqual({
      accent: "#7caff0",
      content: "#000",
      background: "rgb(124, 175, 240)",
      foreground: "rgb(0, 0, 0)",
    });
    await expect
      .poll(() => overlayPage.evaluate(() => getComputedStyle(document.body).getPropertyValue("--text-accent").trim()))
      .toBe("#7caff0");
    await expect
      .poll(() => page.evaluate(async () => (await window.roundhouse.settings()).accentColor))
      .toBe("#7caff0");
    await expect.poll(persistedAccent).toBe("#7caff0");
    for (const [color, foreground] of [
      ["#112233", "rgb(255, 255, 255)"],
      ["#f8f5df", "rgb(0, 0, 0)"],
    ]) {
      // Use DOM events instead of opening an OS color picker in the isolated fixture.
      await customAccent.evaluate((input, value) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }, color);
      await expect(customAccent).toHaveValue(color);
      await expect.poll(async () => (await readAccent()).accent).toBe(color);
      await expect
        .poll(() =>
          overlayPage.evaluate(() => getComputedStyle(document.body).getPropertyValue("--text-accent").trim()),
        )
        .toBe(color);
      await expect.poll(async () => (await readAccent()).foreground).toBe(foreground);
      await expect.poll(async () => primaryContrast(await readAccent())).toBeGreaterThanOrEqual(7);
      await expect(presets.locator('button[aria-pressed="true"]')).toHaveCount(0);
      await expect.poll(() => page.evaluate(async () => (await window.roundhouse.settings()).accentColor)).toBe(color);
      await expect.poll(persistedAccent).toBe(color);
    }
    await settingsDialog.getByRole("button", { name: "Close settings", exact: true }).click();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(customAccent).toHaveValue("#f8f5df");
    await appearance.getByRole("button", { name: "Reset accent", exact: true }).click();
    await expect.poll(async () => (await readAccent()).accent).toBe("#b1e377");
    await expect(presets.getByRole("button", { name: "Green accent", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(appearance.getByRole("button", { name: "Reset accent", exact: true })).toBeDisabled();
    await expect.poll(persistedAccent).toBe("#b1e377");
    await settingsDialog.getByRole("tab", { name: "Notifications", exact: true }).click();
    const goLiveNotifications = settingsDialog.getByRole("checkbox", { name: /^Go-live notifications/ });
    await expect(goLiveNotifications).toBeChecked();
    await expect(settingsDialog.getByRole("checkbox", { name: /^Keep running in the tray when closed/ })).toBeChecked();
    await expect(settingsDialog.getByRole("checkbox", { name: "Start with Windows", exact: true })).not.toBeChecked();
    await goLiveNotifications.click();
    await expect(goLiveNotifications).not.toBeChecked();
    await expect.poll(() => page.evaluate(async () => (await window.roundhouse.settings()).goLiveNotifications)).toBe(false);
    await goLiveNotifications.click();
    await expect(goLiveNotifications).toBeChecked();
    await expect.poll(() => page.evaluate(async () => (await window.roundhouse.settings()).goLiveNotifications)).toBe(true);
    await settingsDialog.getByRole("tab", { name: "Chat", exact: true }).click();
    await settingsDialog.getByRole("checkbox", { name: /Message times/ }).click();
    await expect(settingsDialog.getByRole("checkbox", { name: /Message times/ })).toBeChecked();
    await expect.poll(() => page.evaluate(async () => (await window.roundhouse.settings()).timestamps)).toBe(true);
    await expect(settingsDialog.getByRole("checkbox", { name: /Low latency/ })).toHaveCount(0);
    await settingsDialog.getByRole("tab", { name: "Playback", exact: true }).click();
    const glowSettings = settingsDialog.getByRole("region", { name: "Ambient glow", exact: true });
    await expect(glowSettings).toBeVisible();
    const glowToggle = glowSettings.getByRole("checkbox", { name: "Ambient glow", exact: true });
    // This controlled checkbox follows the asynchronous native player echo.
    // click + retried assertions verifies the acknowledged transition rather
    // than requiring the browser's temporary checked property to persist.
    await glowToggle.click();
    await expect(glowToggle).not.toBeChecked();
    await expect.poll(() => page.evaluate(() => window.standaloneFixtureStates.primary?.ambientGlow)).toBe(false);
    await expect.poll(() => page.evaluate(async () => (await window.roundhouse.settings()).ambientGlow)).toBe(false);
    await expect(glowSettings.getByRole("slider", { name: "Glow intensity", exact: true })).toBeDisabled();
    await glowToggle.click();
    await expect(glowToggle).toBeChecked();
    await expect.poll(() => page.evaluate(() => window.standaloneFixtureStates.primary?.ambientGlow)).toBe(true);
    await expect.poll(() => page.evaluate(async () => (await window.roundhouse.settings()).ambientGlow)).toBe(true);
    const intensity = glowSettings.getByRole("slider", { name: "Glow intensity", exact: true });
    await expect(intensity).toBeEnabled();
    // Returning to the starting value must remain pending until its own
    // command completes, even though it already matches the old server value.
    const initialIntensity = Number(await intensity.inputValue());
    await application.evaluate(() => {
      global.standaloneFixtureHoldGlow = true;
    });
    await intensity.press("ArrowRight");
    await expect(intensity).toHaveValue(String(initialIntensity + 1));
    await intensity.press("ArrowLeft");
    await expect(intensity).toHaveValue(String(initialIntensity));
    await expect.poll(() => application.evaluate(() => global.standaloneFixtureReleaseGlow.length)).toBe(2);
    await application.evaluate(() => global.standaloneFixtureReleaseGlow.shift()());
    await expect
      .poll(() => page.evaluate(async () => (await window.roundhouse.settings()).ambientIntensity))
      .toBe(initialIntensity + 1);
    await expect
      .poll(() => page.evaluate(() => window.standaloneFixtureStates.primary?.ambientIntensity))
      .toBe(initialIntensity + 1);
    await expect(intensity).toHaveValue(String(initialIntensity));
    await expect(intensity.locator("..").locator("output")).toHaveText(`${initialIntensity}%`);
    await application.evaluate(() => {
      global.standaloneFixtureHoldGlow = false;
      global.standaloneFixtureReleaseGlow.shift()();
    });
    await expect
      .poll(() => page.evaluate(async () => (await window.roundhouse.settings()).ambientIntensity))
      .toBe(initialIntensity);
    // Hold main-process execution so rapid input cannot rely on a lucky IPC
    // echo between keyboard steps. Both the thumb and its output stay local.
    await application.evaluate(() => {
      global.standaloneFixtureHoldGlow = true;
    });
    await intensity.press("Home");
    await expect(intensity).toHaveValue("0");
    await intensity.press("ArrowRight");
    await expect(intensity).toHaveValue("1");
    await expect(intensity.locator("..").locator("output")).toHaveText("1%");
    await expect.poll(() => application.evaluate(() => global.standaloneFixtureReleaseGlow.length)).toBe(2);
    await application.evaluate(() => {
      global.standaloneFixtureHoldGlow = false;
      global.standaloneFixtureReleaseGlow.splice(0).forEach((release) => release());
    });
    await expect.poll(() => page.evaluate(async () => (await window.roundhouse.settings()).ambientIntensity)).toBe(1);
    await glowSettings.getByRole("combobox", { name: "Glow detail", exact: true }).selectOption("2");
    await glowSettings.getByRole("combobox", { name: "Glow response", exact: true }).selectOption("2");
    await expect.poll(() => page.evaluate(async () => (await window.roundhouse.settings()).ambientDetail)).toBe(2);
    await glowSettings.getByRole("button", { name: "Reset glow", exact: true }).click();
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const settings = await window.roundhouse.settings();
          return [
            settings.ambientGlow,
            settings.ambientIntensity,
            settings.ambientFalloff,
            settings.ambientDetail,
            settings.ambientResponse,
          ];
        }),
      )
      .toEqual([true, 30, 45, 0, 0]);
    await require("./player-default-video-ui.cjs")({ application, page, overlayPage, settingsDialog });
    await overlayPage.screenshot({ path: path.resolve("artifacts", "standalone-settings.png") });
    await settingsDialog.getByRole("button", { name: "Close settings", exact: true }).click();
    await expect(page.locator(".stream-chat-message time").first()).toBeVisible();

    // Native playback controls and shortcuts stay responsive while chat is active.
    const primaryControls = overlayPage.getByRole("toolbar", { name: "Playback controls", includeHidden: true });
    await wakeViewer();
    const lowLatency = primaryControls.getByRole("button", { name: "Low latency", exact: true });
    await expect(lowLatency).toHaveAttribute("aria-pressed", "true");
    await expectIcon(lowLatency, "flash");
    await expect(lowLatency).toHaveAttribute("title", "Low latency: on");
    await expect(lowLatency).toHaveText("");
    const initialVolume = await page.evaluate(() => window.standaloneFixtureStates.primary.volume);
    const volumeSlider = primaryControls.getByRole("slider", { name: "Volume", exact: true });
    await volumeSlider.press("Home");
    await expect(volumeSlider).toHaveValue("0");
    await expect
      .poll(() =>
        page.evaluate(() => [
          window.standaloneFixtureStates.primary.volume,
          window.standaloneFixtureStates.primary.mute,
        ]),
      )
      .toEqual([0, true]);
    await expectIcon(primaryControls.getByRole("button", { name: "Unmute", exact: true }), "sound-off");
    await volumeSlider.press("ArrowRight");
    await expect(volumeSlider).toHaveValue("1");
    await expect
      .poll(() =>
        page.evaluate(() => [
          window.standaloneFixtureStates.primary.volume,
          window.standaloneFixtureStates.primary.mute,
        ]),
      )
      .toEqual([1, false]);
    await expectIcon(primaryControls.getByRole("button", { name: "Mute", exact: true }), "sound-min");
    for (const [volume, name] of [
      [10, "sound-min"],
      [50, "sound-low"],
      [90, "sound-high"],
    ]) {
      await page.evaluate((value) => window.roundhouse.control("volume", value), volume);
      await expect.poll(() => page.evaluate(() => window.standaloneFixtureStates.primary.volume)).toBe(volume);
      await expectIcon(primaryControls.getByRole("button", { name: "Mute", exact: true }), name);
    }
    await primaryControls.getByRole("button", { name: "Mute", exact: true }).click();
    await expect(volumeSlider).toHaveValue("0");
    await expect
      .poll(() =>
        page.evaluate(() => [
          window.standaloneFixtureStates.primary.volume,
          window.standaloneFixtureStates.primary.mute,
        ]),
      )
      .toEqual([0, true]);
    await expectIcon(primaryControls.getByRole("button", { name: "Unmute", exact: true }), "sound-off");
    await primaryControls.getByRole("button", { name: "Unmute", exact: true }).click();
    await expect(volumeSlider).toHaveValue("90");
    await expect
      .poll(() =>
        page.evaluate(() => [
          window.standaloneFixtureStates.primary.volume,
          window.standaloneFixtureStates.primary.mute,
        ]),
      )
      .toEqual([90, false]);
    await page.evaluate((value) => window.roundhouse.control("volume", value), initialVolume);
    await expect.poll(() => page.evaluate(() => window.standaloneFixtureStates.primary.volume)).toBe(initialVolume);
    for (const enabled of [false, true]) {
      const lookups = await application.evaluate(() => global.standaloneFixturePlaybacks.length);
      await lowLatency.focus();
      await lowLatency.click();
      await expect(lowLatency).toHaveAttribute("aria-pressed", String(enabled));
      await expectIcon(lowLatency, enabled ? "flash" : "flash-off");
      await expect(lowLatency).toHaveAttribute("title", `Low latency: ${enabled ? "on" : "off"}`);
      await expect(lowLatency).toHaveText("");
      await expect.poll(() => page.evaluate(async () => (await window.roundhouse.settings()).lowLatency)).toBe(enabled);
      await expect.poll(() => application.evaluate(() => global.standaloneFixturePlaybacks.length)).toBe(lookups + 1);
      await expect(
        primaryControls.getByRole("button", { name: "Pause", exact: true, includeHidden: true }),
      ).toBeEnabled({ timeout: 20000 });
    }
    await wakeViewer();
    await primaryControls.getByRole("button", { name: "Pause", exact: true }).focus();
    await primaryControls.getByRole("button", { name: "Pause", exact: true }).press("ArrowRight");
    await overlayPage.waitForTimeout(2300);
    await expect(page.locator(".rh-stage")).toHaveAttribute("data-controls-visible", "true");
    await expect(primaryControls).toBeVisible();
    const lookupsBeforePause = await application.evaluate(() => global.standaloneFixturePlaybacks.length);
    await primaryControls.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(primaryControls.getByRole("button", { name: "Play", exact: true })).toBeVisible();
    assert.equal(await application.evaluate(() => global.standaloneFixturePlaybacks.length), lookupsBeforePause);
    await primaryControls.getByRole("button", { name: "Play", exact: true }).click();
    await expect
      .poll(() => application.evaluate(() => global.standaloneFixturePlaybacks.length))
      .toBe(lookupsBeforePause + 1);
    await expect(primaryControls.getByRole("button", { name: "Pause", exact: true })).toBeEnabled({ timeout: 20000 });
    await primaryControls.getByRole("button", { name: "Pause", exact: true }).press("Space");
    await expect.poll(() => page.evaluate(() => window.standaloneFixtureStates.primary?.pause)).toBe(false);
    await page.getByLabel("Twitch chat message").fill("draft");
    await page.getByLabel("Twitch chat message").press("Space");
    await expect(page.getByLabel("Twitch chat message")).toHaveAttribute("data-draft", "draft ");
    await expect.poll(() => page.evaluate(() => window.standaloneFixtureStates.primary?.pause)).toBe(false);
    await page.getByLabel("Twitch chat message").fill("");
    await blurViewer();
    const commandsBeforeSpace = await application.evaluate(() => global.standaloneFixtureCommands.length);
    await page.keyboard.press("Space");
    await expect.poll(() => page.evaluate(() => window.standaloneFixtureStates.primary?.pause)).toBe(false);
    await page.keyboard.press("Space");
    await expect.poll(() => page.evaluate(() => window.standaloneFixtureStates.primary?.pause)).toBe(false);
    assert.equal(
      await application.evaluate(
        (_electron, start) =>
          global.standaloneFixtureCommands.slice(start).filter((entry) => entry.command?.includes("pause")).length,
        commandsBeforeSpace,
      ),
      0,
    );
    const persistentChat = await page.locator(".stream-chat").elementHandle();
    await page.getByLabel("Twitch chat message").fill("Keep this draft");
    await blurViewer();
    await page.keyboard.press("f");
    await expect
      .poll(() =>
        application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.fromId(global.standaloneFixtureMainId).isFullScreen(),
        ),
      )
      .toBe(true);
    await expect(page.locator(".rh-titlebar")).not.toBeVisible();
    await wakeViewer();
    await expect
      .poll(() =>
        application.evaluate(({ BrowserWindow, app }) => {
          const main = BrowserWindow.fromId(global.standaloneFixtureMainId);
          const child = BrowserWindow.getAllWindows().find((item) => item.getParentWindow() === main);
          const requireMain = process.getBuiltinModule("module").createRequire(app.getAppPath() + "/package.json");
          const host = requireMain(
            app.isPackaged
              ? process.resourcesPath + "/native/roundhouse_host.node"
              : app.getAppPath() + "/native/build/Release/roundhouse_host.node",
          );
          const rect = global.standaloneFixtureBounds.primary;
          return (
            rect.overlayComposited &&
            rect.overlayBottom > 0 &&
            host.geometry(rect.width / 2, rect.height - rect.overlayBottom / 2).contains &&
            JSON.stringify(child.getBounds()) === JSON.stringify(main.getContentBounds())
          );
        }),
      )
      .toBe(true);
    assert.equal(
      await page.evaluate(
        (node) => node.isConnected && node === document.querySelector(".stream-chat"),
        persistentChat,
      ),
      true,
    );
    joinedChats
      .get("dual_twitch")
      .send(
        "@id=fullscreen-retained;user-id=777;display-name=TwitchReader;room-id=201;emotes=;color=#a970ff :reader!reader@reader.tmi.twitch.tv PRIVMSG #dual_twitch :Message received while fullscreen\r\n",
      );
    await page.keyboard.press("Escape");
    await expect
      .poll(() =>
        application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.fromId(global.standaloneFixtureMainId).isFullScreen(),
        ),
      )
      .toBe(false);
    await expect(page.locator(".rh-titlebar")).toBeVisible();
    await expect(page.getByText("Message received while fullscreen", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Twitch chat message")).toHaveAttribute("data-draft", "Keep this draft");
    assert.equal(await page.evaluate((node) => node === document.querySelector(".stream-chat"), persistentChat), true);

    // Cinema keeps chat, hides app chrome, and uses two-second overlay rails.
    await wakeViewer();
    await primaryControls.getByRole("button", { name: "Cinema", exact: true }).focus();
    await primaryControls.getByRole("button", { name: "Cinema", exact: true }).click();
    await expect
      .poll(() =>
        application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.fromId(global.standaloneFixtureMainId).isFullScreen(),
        ),
      )
      .toBe(true);
    await expect(page.locator(".rh-titlebar")).not.toBeVisible();
    await expect(page.getByRole("navigation", { name: "Roundhouse", exact: true })).not.toBeVisible();
    await expect(page.locator(".rh-chat-pane")).toBeVisible();
    await expect(page.getByText("Message received while fullscreen", { exact: true })).toBeVisible();
    const stage = page.locator(".rh-stage");
    await blurViewer();
    // Cinema's heading occupies (0,0), which is a protected hover target.
    // Park both pointer sources in chat to actually leave the video and rails.
    const chatPark = await page.locator(".rh-chat-pane").boundingBox();
    const parkedPointer = { x: chatPark.x + chatPark.width / 2, y: chatPark.y + chatPark.height / 2 };
    await application.evaluate(({ BrowserWindow }, point) => {
      const main = BrowserWindow.fromId(global.standaloneFixtureMainId);
      const origin = main.getContentBounds(),
        zoom = main.webContents.getZoomFactor();
      global.standaloneFixtureCursor = { x: origin.x + point.x * zoom, y: origin.y + point.y * zoom };
    }, parkedPointer);
    await page.mouse.move(parkedPointer.x, parkedPointer.y);
    await expect(stage).toHaveAttribute("data-controls-visible", "false", { timeout: 6000 });
    await expect(overlayPage.locator(".rh-watch-heading")).not.toHaveClass(/is-visible/);
    await expect(primaryControls).not.toHaveClass(/is-visible/);
    const previousActivity = await page.evaluate(() => window.standaloneFixtureStates.primary?.pointerActivity || 0);
    await application.evaluate(({ BrowserWindow }) => {
      const origin = BrowserWindow.fromId(global.standaloneFixtureMainId).getContentBounds();
      const rect = global.standaloneFixtureBounds.primary;
      global.standaloneFixtureCursor = {
        x: origin.x + rect.x + rect.width / 2,
        y: origin.y + rect.y + rect.height / 2,
      };
    });
    await expect
      .poll(() => page.evaluate(() => window.standaloneFixtureStates.primary?.pointerActivity || 0))
      .toBeGreaterThan(previousActivity);
    await expect(stage).toHaveAttribute("data-controls-visible", "true");
    await expect(overlayPage.locator(".rh-watch-heading")).toHaveClass(/is-visible/);
    await expect(primaryControls).toHaveClass(/is-visible/);
    await page.screenshot({ path: path.resolve("artifacts", "standalone-cinema.png") });
    await application.evaluate(() => {
      global.standaloneFixtureCursor = { x: -10000, y: -10000 };
    });
    await expect(stage).toHaveAttribute("data-controls-visible", "false", { timeout: 6000 });
    await page.keyboard.press("Escape");
    await expect
      .poll(() =>
        application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.fromId(global.standaloneFixtureMainId).isFullScreen(),
        ),
      )
      .toBe(false);
    await expect(page.getByLabel("Twitch chat message")).toHaveAttribute("data-draft", "Keep this draft");
    assert.equal(await page.evaluate((node) => node === document.querySelector(".stream-chat"), persistentChat), true);
    await page.getByLabel("Twitch chat message").fill("");

    // Multiview setup stays in one modal; native playback keeps its own sessions.
    const multiview = overlayPage.getByRole("dialog", { name: "Multiview", exact: true });
    const openMultiview = async () => {
      await wakeViewer();
      await overlayPage.getByRole("button", { name: "Open multiview", exact: true }).click();
      await expect(multiview).toBeVisible();
    };
    const activePids = () =>
      application.evaluate(() =>
        global.standaloneFixtureChildren
          .filter((child) => child.exitCode === null && child.signalCode === null)
          .map((child) => child.pid)
          .sort(),
      );
    const playbackCount = () => application.evaluate(() => global.standaloneFixturePlaybacks.length);
    const addTwitchOnly = async () => {
      await multiview.getByRole("button", { name: "Add Twitch Only on Twitch", exact: true }).click();
      await expect.poll(activePids, { timeout: 20000 }).toHaveLength(2);
      const id = await application.evaluate(
        () =>
          global.standaloneFixtureOperations.filter((operation) => operation.method === "sessionOpen").at(-1).args[0],
      );
      await expect
        .poll(() => page.evaluate((key) => window.standaloneFixtureStates[key]?.status, id), { timeout: 20000 })
        .toBe("playing");
      await expect(multiview.getByRole("button", { name: "Unmute Twitch Only", exact: true })).toBeEnabled();
      return id;
    };
    await openMultiview();
    await expectIcon(
      overlayPage.getByRole("button", { name: "Open multiview", exact: true, includeHidden: true }),
      "plus",
    );
    const modalBounds = await multiview.boundingBox();
    for (const position of [
      { x: modalBounds.width / 2, y: 8 },
      { x: 8, y: modalBounds.height / 2 },
      { x: modalBounds.width - 8, y: modalBounds.height / 2 },
      { x: modalBounds.width / 2, y: modalBounds.height - 8 },
    ]) {
      await multiview.click({ position });
      await expect(multiview).toBeVisible();
    }
    await overlayPage.mouse.click(1, 1);
    await expect(multiview).not.toBeVisible();
    await openMultiview();
    const firstTwitchOnlySession = await addTwitchOnly();
    await expect
      .poll(() =>
        page.evaluate(
          (id) => [window.standaloneFixtureStates[id].volume, window.standaloneFixtureStates[id].mute],
          firstTwitchOnlySession,
        ),
      )
      .toEqual([0, true]);
    await expectIcon(multiview.getByRole("button", { name: "Unmute Twitch Only", exact: true }), "sound-off");
    await expectIcon(multiview.getByRole("button", { name: "Make Twitch Only main", exact: true }), "crown");
    // Grouped Kick/Twitch identities cannot be added twice as the same person.
    await expect(multiview.getByRole("button", { name: /Add Dual Streamer on/ })).toHaveCount(0);
    await expect(multiview.getByRole("separator")).toHaveCount(0);
    await expect(multiview.getByRole("slider")).toHaveCount(0);
    await expect(overlayPage.locator(".rh-multiview-options")).toHaveCount(0);
    await expect
      .poll(() =>
        application.evaluate(
          () => Object.values(global.standaloneFixtureBounds).filter((rect) => rect.visible === true).length,
        ),
      )
      .toBe(2);
    for (const alignment of ["right", "top", "bottom", "left"]) {
      const option = multiview.getByRole("button", { name: `Main on ${alignment}`, exact: true });
      await option.click();
      await expect(option).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator(".rh-watch-layout")).toHaveAttribute("data-alignment", alignment);
      const geometry = await page.locator(".rh-watch-layout").evaluate((layout) => {
        const main = layout.querySelector(".rh-main-tile").getBoundingClientRect();
        const others = layout.querySelector(".rh-other-streams").getBoundingClientRect();
        const computed = getComputedStyle(layout);
        return {
          main: { x: main.x, y: main.y, width: main.width, height: main.height },
          others: { x: others.x, y: others.y, width: others.width, height: others.height },
          rows: computed.gridTemplateRows.split(/\s+/).length,
          columns: computed.gridTemplateColumns.split(/\s+/).length,
        };
      });
      if (["left", "right"].includes(alignment)) {
        assert.ok(Math.abs(geometry.main.y - geometry.others.y) < 1, `${alignment}: stream groups share the top edge`);
        assert.ok(
          Math.abs(geometry.main.height - geometry.others.height) < 1,
          `${alignment}: stream groups fill the same height`,
        );
        assert.equal(geometry.rows, 1, `${alignment}: no implicit extra rows`);
        assert.ok(
          alignment === "left"
            ? geometry.main.x + geometry.main.width <= geometry.others.x + 1
            : geometry.others.x + geometry.others.width <= geometry.main.x + 1,
          `${alignment}: correct horizontal ordering`,
        );
      } else {
        assert.ok(Math.abs(geometry.main.x - geometry.others.x) < 1, `${alignment}: stream groups share the left edge`);
        assert.ok(
          Math.abs(geometry.main.width - geometry.others.width) < 1,
          `${alignment}: stream groups fill the same width`,
        );
        assert.equal(geometry.columns, 1, `${alignment}: no implicit extra columns`);
        assert.ok(
          alignment === "top"
            ? geometry.main.y + geometry.main.height <= geometry.others.y + 1
            : geometry.others.y + geometry.others.height <= geometry.main.y + 1,
          `${alignment}: correct vertical ordering`,
        );
      }
      await multiview.getByRole("button", { name: "Done", exact: true }).click();
      await wakeViewer();
      const mainBox = await page.locator(".rh-main-tile").boundingBox();
      const reachable = await overlayPage.evaluate((main) => {
        const heading = document.querySelector(".rh-watch-heading").getBoundingClientRect();
        const actions = [...document.querySelectorAll(".rh-other-heading button")];
        return {
          inside:
            heading.left >= main.x - 1 &&
            heading.right <= main.x + main.width + 1 &&
            heading.top >= main.y - 1 &&
            heading.bottom <= main.y + main.height + 1,
          reachable: actions.every((button) => {
            const rect = button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
          }),
        };
      }, mainBox);
      assert.equal(reachable.inside, true, `${alignment}: main title stays in its tile`);
      assert.equal(reachable.reachable, true, `${alignment}: companion audio/promotion controls are reachable`);
      await openMultiview();
    }
    await overlayPage.screenshot({ path: path.resolve("artifacts", "standalone-multiview-modal.png") });
    await multiview.getByRole("button", { name: "Done", exact: true }).click();
    await expect(multiview).not.toBeVisible();
    await wakeViewer();
    await expect(
      overlayPage.locator(".rh-other-heading").getByRole("button", { name: "Make Twitch Only main", exact: true }),
    ).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Remove Twitch Only", exact: true })).toHaveCount(0);
    await expect
      .poll(() =>
        application.evaluate(
          () => Object.values(global.standaloneFixtureBounds).filter((rect) => rect.visible === true).length,
        ),
      )
      .toBe(2);

    const directPromotion = {
      pids: await activePids(),
      playbacks: await playbackCount(),
      loads: await application.evaluate(() => global.standaloneFixtureLoads.length),
    };
    await wakeViewer();
    await overlayPage
      .locator(".rh-other-heading")
      .getByRole("button", { name: "Unmute Twitch Only", exact: true })
      .click();
    await expect(
      overlayPage.locator(".rh-other-heading").getByRole("button", { name: "Mute Twitch Only", exact: true }),
    ).toBeEnabled();
    await expectIcon(
      overlayPage.locator(".rh-other-heading").getByRole("button", { name: "Mute Twitch Only", exact: true }),
      "sound-high",
    );
    await expect
      .poll(() =>
        page.evaluate(
          (id) => [window.standaloneFixtureStates[id].volume, window.standaloneFixtureStates[id].mute],
          firstTwitchOnlySession,
        ),
      )
      .toEqual([80, false]);
    await overlayPage
      .locator(".rh-other-heading")
      .getByRole("button", { name: "Mute Twitch Only", exact: true })
      .click();
    await expectIcon(
      overlayPage.locator(".rh-other-heading").getByRole("button", { name: "Unmute Twitch Only", exact: true }),
      "sound-off",
    );
    await expect
      .poll(() =>
        page.evaluate(
          (id) => [window.standaloneFixtureStates[id].volume, window.standaloneFixtureStates[id].mute],
          firstTwitchOnlySession,
        ),
      )
      .toEqual([0, true]);
    await overlayPage
      .locator(".rh-other-heading")
      .getByRole("button", { name: "Make Twitch Only main", exact: true })
      .click();
    await expect(overlayPage.locator(".rh-stream-heading > strong")).toHaveText("Twitch Only");
    await overlayPage
      .locator(".rh-other-heading")
      .getByRole("button", { name: "Make Dual Streamer main", exact: true })
      .click();
    await expect(overlayPage.locator(".rh-stream-heading > strong")).toHaveText("Dual Streamer");
    assert.deepEqual(await activePids(), directPromotion.pids);
    assert.equal(await playbackCount(), directPromotion.playbacks);
    assert.equal(await application.evaluate(() => global.standaloneFixtureLoads.length), directPromotion.loads);

    // Resizing belongs to the actual watch view, with keyboard and pointer access.
    const mainDivider = page.getByRole("separator", { name: "Main stream size", exact: true });
    await expect(mainDivider).toBeVisible();
    await expect(mainDivider).toHaveAttribute("aria-orientation", "vertical");
    const beforeKeyboard = await mainDivider.getAttribute("aria-valuenow");
    await mainDivider.press("ArrowRight");
    await expect.poll(() => mainDivider.getAttribute("aria-valuenow")).not.toBe(beforeKeyboard);
    const beforePointer = await mainDivider.getAttribute("aria-valuenow");
    const dividerBox = await mainDivider.boundingBox();
    await page.mouse.move(dividerBox.x + dividerBox.width / 2, dividerBox.y + dividerBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(dividerBox.x + dividerBox.width / 2 + 45, dividerBox.y + dividerBox.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => mainDivider.getAttribute("aria-valuenow")).not.toBe(beforePointer);
    await page.screenshot({ path: path.resolve("artifacts", "standalone-multiview.png") });

    // Muting and promoting change audio/metadata without spawning or reloading MPV.
    await openMultiview();
    await multiview.getByRole("button", { name: "Unmute Twitch Only", exact: true }).click();
    await expectIcon(multiview.getByRole("button", { name: "Mute Twitch Only", exact: true }), "sound-high");
    await expect
      .poll(() =>
        page.evaluate(
          (id) => [window.standaloneFixtureStates[id].volume, window.standaloneFixtureStates[id].mute],
          firstTwitchOnlySession,
        ),
      )
      .toEqual([80, false]);
    await expect(multiview.getByRole("button", { name: "Unmute Dual Streamer", exact: true })).toBeEnabled();
    const beforePromotion = {
      pids: await activePids(),
      playbacks: await playbackCount(),
      loads: await application.evaluate(() => global.standaloneFixtureLoads.length),
    };
    await multiview.getByRole("button", { name: "Make Twitch Only main", exact: true }).click();
    await expect(overlayPage.locator(".rh-stream-heading > strong")).toHaveText("Twitch Only");
    await expect.poll(() => page.title()).toBe("Multiview: 2/2, Twitch Only, Dual Streamer — Roundhouse");
    await expect(multiview.getByRole("button", { name: "Make Dual Streamer main", exact: true })).toBeEnabled();
    await expect(multiview.getByRole("button", { name: "Make Twitch Only main", exact: true })).toHaveCount(0);
    assert.deepEqual(await activePids(), beforePromotion.pids);
    assert.equal(await playbackCount(), beforePromotion.playbacks);
    assert.equal(await application.evaluate(() => global.standaloneFixtureLoads.length), beforePromotion.loads);
    await multiview.getByRole("button", { name: "Done", exact: true }).click();
    await expect(overlayPage.getByRole("combobox", { name: "Watch platform", exact: true })).toHaveAttribute(
      "data-value",
      "twitch",
    );
    await expect(page.getByText("Twitch fixture says hello", { exact: true })).toBeVisible();
    await expect(page.getByText("Kick fixture says hello", { exact: true })).not.toBeVisible();

    // Absent sources remain visible and open the same linked-channel panel as Following.
    await page.getByLabel("Twitch chat message").fill("Keep while linking");
    const beforeLinkPanel = { pids: await activePids(), playbacks: await playbackCount() };
    await page
      .getByRole("group", { name: "Chat view", exact: true })
      .getByRole("button", { name: "Kick", exact: true })
      .click();
    const channelPanel = overlayPage.getByRole("dialog", { name: "Channels for Twitch Only", exact: true });
    await expect(channelPanel).toBeVisible();
    await expect(
      channelPanel
        .getByRole("group", { name: "Add channel platform" })
        .getByRole("button", { name: "Kick", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(channelPanel.getByLabel("Find streamer")).toBeVisible();
    await channelPanel.getByRole("button", { name: "Close streamer dialog", exact: true }).click();
    await page.getByRole("combobox", { name: "Send chat to", exact: true }).click();
    const chatPlatforms = page.getByRole("listbox", { name: "Send chat to", exact: true });
    await expect(chatPlatforms.getByRole("option", { name: "YouTube", exact: true })).toBeEnabled();
    await expect(chatPlatforms.getByRole("option", { name: "YouTube", exact: true })).toHaveAttribute(
      "data-inactive",
      "true",
    );
    await chatPlatforms.getByRole("option", { name: "YouTube", exact: true }).click();
    await expect(channelPanel).toBeVisible();
    await expect(
      channelPanel
        .getByRole("group", { name: "Add channel platform" })
        .getByRole("button", { name: "YouTube", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(channelPanel.getByText("YouTube channels are not available yet.", { exact: true })).toBeVisible();
    await channelPanel.getByRole("button", { name: "Close streamer dialog", exact: true }).click();
    await expect(page.getByLabel("Twitch chat message")).toHaveAttribute("data-draft", "Keep while linking");
    assert.deepEqual(await activePids(), beforeLinkPanel.pids);
    assert.equal(await playbackCount(), beforeLinkPanel.playbacks);
    await page.getByLabel("Twitch chat message").fill("");

    // Removing a promoted UUID main promotes an existing stream, retaining playback.
    await openMultiview();
    await multiview.getByRole("button", { name: "Remove Twitch Only", exact: true }).click();
    await expect(overlayPage.locator(".rh-stream-heading > strong")).toHaveText("Dual Streamer");
    await expect.poll(activePids, { timeout: 10000 }).toHaveLength(1);
    await expect(multiview.getByRole("button", { name: "Mute Dual Streamer", exact: true })).toBeEnabled();
    assert.equal(await playbackCount(), beforePromotion.playbacks);

    // Browsing keeps the complete multiview at its current quality and audio roles.
    await addTwitchOnly();
    await expect(multiview.getByRole("button", { name: "Mute Dual Streamer", exact: true })).toBeEnabled();
    await multiview.getByRole("button", { name: "Make Twitch Only main", exact: true }).click();
    await multiview.getByRole("button", { name: "Unmute Dual Streamer", exact: true }).click();
    await expect(multiview.getByRole("button", { name: "Unmute Twitch Only", exact: true })).toBeEnabled();
    await multiview.getByRole("button", { name: "Done", exact: true }).click();
    await wakeViewer();
    const qualityLookups = await playbackCount();
    const qualityStreamId = await page.locator(".rh-main-tile").getAttribute("data-stream-id");
    const qualityLabel = await page.evaluate(
      (id) => window.standaloneFixtureStates[id].qualities.find((quality) => String(quality.id) === "0").label,
      qualityStreamId,
    );
    const qualitySelector = primaryControls.getByRole("combobox", { name: "Video quality", exact: true });
    await qualitySelector.click();
    await overlayPage
      .getByRole("listbox", { name: "Video quality", exact: true })
      .getByRole("option", { name: qualityLabel, exact: true })
      .click();
    await expect(qualitySelector).toHaveAttribute("data-value", "0");
    await expect.poll(playbackCount).toBe(qualityLookups + 1);
    await expect(primaryControls.getByRole("button", { name: "Pause", exact: true, includeHidden: true })).toBeEnabled({
      timeout: 20000,
    });
    const retainedMain = await page.locator(".rh-main-tile").getAttribute("data-stream-id");
    await expect.poll(() => page.evaluate((id) => window.standaloneFixtureStates[id]?.quality, retainedMain)).toBe("0");
    const retained = {
      pids: await activePids(),
      playbacks: await playbackCount(),
      loads: await application.evaluate(() => global.standaloneFixtureLoads.length),
      states: await page.evaluate(
        (id) =>
          Object.fromEntries(
            ["primary", id].map((key) => {
              const state = window.standaloneFixtureStates[key];
              return [
                key,
                {
                  quality: state.quality,
                  resolvedQuality: state.resolvedQuality,
                  pause: state.pause,
                  mute: state.mute,
                },
              ];
            }),
          ),
        retainedMain,
      ),
    };
    const multiviewChat = await page.locator(".stream-chat").elementHandle();
    await page.getByLabel("Twitch chat message").fill("Multiview draft");
    await page.getByRole("button", { name: "Following library", exact: true }).click();
    await expect(page.locator(".rh-mini-player")).toBeVisible();
    await expect(page.locator(".rh-overview")).toBeVisible();
    assert.deepEqual(await activePids(), retained.pids);
    await expect
      .poll(() =>
        application.evaluate((_, id) => {
          return (
            global.standaloneFixtureBounds.primary?.visible === false &&
            global.standaloneFixtureBounds[id]?.miniPlayer === true &&
            global.standaloneFixtureBounds[id]?.visible === true
          );
        }, retainedMain),
      )
      .toBe(true);
    assert.equal(
      await page.evaluate((node) => node.isConnected && node === document.querySelector(".stream-chat"), multiviewChat),
      true,
    );
    // Wait beyond auto-quality adaptation's delay; mini must keep its full-view media.
    await page.waitForTimeout(1700);
    assert.equal(await playbackCount(), retained.playbacks);
    assert.equal(await application.evaluate(() => global.standaloneFixtureLoads.length), retained.loads);
    assert.deepEqual(
      await page.evaluate(
        (id) =>
          Object.fromEntries(
            ["primary", id].map((key) => {
              const state = window.standaloneFixtureStates[key];
              return [
                key,
                {
                  quality: state.quality,
                  resolvedQuality: state.resolvedQuality,
                  pause: state.pause,
                  mute: state.mute,
                },
              ];
            }),
          ),
        retainedMain,
      ),
      retained.states,
    );
    await page.locator(".rh-mini-label").click();
    await expect(page.locator(".rh-watch")).toBeVisible();
    await expect(overlayPage.locator(".rh-stream-heading > strong")).toHaveText("Twitch Only");
    await expect(page.locator(".rh-other-tile")).toHaveCount(1);
    await expect(page.locator(".rh-main-tile")).toHaveAttribute("data-stream-id", retainedMain);
    await wakeViewer();
    await expect(primaryControls.getByRole("button", { name: "Pause", exact: true })).toBeEnabled();
    await expect(primaryControls.getByRole("combobox", { name: "Video quality", exact: true })).toHaveAttribute(
      "data-value",
      "0",
    );
    await expect(page.getByLabel("Twitch chat message")).toHaveAttribute("data-draft", "Multiview draft");
    assert.equal(await page.evaluate((node) => node === document.querySelector(".stream-chat"), multiviewChat), true);
    assert.deepEqual(await activePids(), retained.pids);
    assert.equal(await playbackCount(), retained.playbacks);
    assert.equal(await application.evaluate(() => global.standaloneFixtureLoads.length), retained.loads);
    await page.getByLabel("Twitch chat message").fill("");
    // Explicit deletion, rather than browsing, closes a companion and restores Main audio.
    await openMultiview();
    await multiview.getByRole("button", { name: "Remove Dual Streamer", exact: true }).click();
    await expect.poll(activePids, { timeout: 10000 }).toHaveLength(1);
    await expect(multiview.getByRole("button", { name: "Mute Twitch Only", exact: true })).toBeEnabled();
    await multiview.getByRole("button", { name: "Done", exact: true }).click();

    // Return to the grouped stream and exercise audible companion removal.
    await page.getByRole("button", { name: "Following library", exact: true }).click();
    await openGroupedTwitch();
    await expect(overlayPage.locator(".rh-stream-heading > strong")).toHaveText("Dual Streamer");
    await wakeViewer();
    await expect(primaryControls.getByRole("button", { name: "Pause", exact: true, includeHidden: true })).toBeEnabled({
      timeout: 20000,
    });
    await openMultiview();
    await addTwitchOnly();
    await multiview.getByRole("button", { name: "Unmute Twitch Only", exact: true }).click();
    await expect(multiview.getByRole("button", { name: "Unmute Dual Streamer", exact: true })).toBeEnabled();
    await application.evaluate(() => {
      global.standaloneFixtureHoldClose = true;
    });
    await multiview.getByRole("button", { name: "Remove Twitch Only", exact: true }).click();
    await expect.poll(activePids, { timeout: 10000 }).toHaveLength(1);
    await expect.poll(() => application.evaluate(() => global.standaloneFixtureWaitingClose)).toBe(true);
    // A later deliberate mute must survive the earlier removal's completion.
    await multiview.getByRole("button", { name: "Unmute Dual Streamer", exact: true }).click();
    await expect(multiview.getByRole("button", { name: "Mute Dual Streamer", exact: true })).toBeEnabled();
    await multiview.getByRole("button", { name: "Mute Dual Streamer", exact: true }).click();
    await expect(multiview.getByRole("button", { name: "Unmute Dual Streamer", exact: true })).toBeEnabled();
    const listenCount = await application.evaluate(
      () => global.standaloneFixtureOperations.filter((item) => item.method === "sessionListen").length,
    );
    await application.evaluate(() => {
      global.standaloneFixtureHoldClose = false;
      global.standaloneFixtureReleaseClose();
      global.standaloneFixtureReleaseClose = null;
    });
    await expect
      .poll(() =>
        application.evaluate(
          () => global.standaloneFixtureOperations.filter((item) => item.method === "sessionClose").at(-1).completedAt,
        ),
      )
      .toBeTruthy();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(
      await application.evaluate(
        () => global.standaloneFixtureOperations.filter((item) => item.method === "sessionListen").length,
      ),
      listenCount,
    );
    await expect(multiview.getByRole("button", { name: "Unmute Dual Streamer", exact: true })).toBeEnabled();
    await multiview.getByRole("button", { name: "Unmute Dual Streamer", exact: true }).click();
    await expect(multiview.getByRole("button", { name: "Mute Dual Streamer", exact: true })).toBeEnabled();

    // The old physical player is ownership-muted when an audible UUID Main is
    // retained. A later fresh main stream must start with audio enabled.
    await addTwitchOnly();
    await multiview.getByRole("button", { name: "Make Twitch Only main", exact: true }).click();
    await expect(multiview.getByRole("button", { name: "Unmute Dual Streamer", exact: true })).toBeEnabled();
    await multiview.getByRole("button", { name: "Remove Dual Streamer", exact: true }).click();
    await expect.poll(activePids, { timeout: 10000 }).toHaveLength(1);
    await multiview.getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("button", { name: "Following library", exact: true }).click();
    await expect.poll(activePids, { timeout: 10000 }).toHaveLength(1);
    await openGroupedTwitch();
    await wakeViewer();
    await expect(primaryControls.getByRole("button", { name: "Pause", exact: true, includeHidden: true })).toBeEnabled({
      timeout: 20000,
    });
    await primaryControls.getByRole("button", { name: "Mute", exact: true }).focus();
    await expect(primaryControls.getByRole("button", { name: "Mute", exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.standaloneFixtureStates.primary?.mute)).toBe(false);
    await expect(page.getByText("Twitch fixture says hello", { exact: true })).toBeVisible();
    await expect(page.getByText("Kick fixture says hello", { exact: true })).toBeVisible();

    // The production regression happened after entering video-only fullscreen
    // with one stream: its native HWND completely occluded the renderer while
    // Multiview needed parent RAF to commit all four new player rectangles.
    await wakeViewer();
    await overlayPage.getByRole("button", { name: "Following", exact: true }).click();
    await expect(page.locator(".rh-overview")).toBeVisible();
    await addStreamer("twitch", "twitch_third");
    await addStreamer("twitch", "twitch_fourth");
    await page.locator(".rh-mini-label").click();
    await expect(page.locator(".rh-watch")).toBeVisible();
    const originalWindow = await application.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.fromId(global.standaloneFixtureMainId);
      return { bounds: main.getBounds(), zoom: main.webContents.getZoomFactor() };
    });
    await application.evaluate(({ BrowserWindow, screen }) => {
      const main = BrowserWindow.fromId(global.standaloneFixtureMainId);
      const display = screen.getDisplayMatching(main.getBounds());
      main.setBounds({
        x: display.workArea.x + 10,
        y: display.workArea.y + 10,
        width: Math.min(2240, display.workArea.width - 20),
        height: Math.min(1260, display.workArea.height - 20),
      });
      main.webContents.setZoomFactor(1.5);
    });
    await wakeViewer();
    await primaryControls.getByRole("button", { name: "Fullscreen", exact: true }).click();
    await expect
      .poll(() =>
        application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.fromId(global.standaloneFixtureMainId).isFullScreen(),
        ),
      )
      .toBe(true);
    await expect(page.locator(".rh-chat-pane")).not.toBeVisible();
    await page.waitForTimeout(900);
    const fullscreenActivity = await page.evaluate(() => ({
      hidden: document.hidden,
      frames: window.standaloneFixtureRAF,
    }));
    await openMultiview();
    await multiview.getByRole("button", { name: "Main on right", exact: true }).click();
    for (const [name, expected] of [
      ["Twitch Only", 2],
      ["Twitch Third", 3],
      ["Twitch Fourth", 4],
    ]) {
      await multiview.getByRole("button", { name: `Add ${name} on Twitch`, exact: true }).click();
      await expect.poll(activePids, { timeout: 20000 }).toHaveLength(expected);
    }
    await expect(multiview.getByText("4/7", { exact: true })).toBeVisible();
    await multiview.getByRole("button", { name: "Done", exact: true }).click();
    await expect(multiview).not.toBeVisible();
    await expect(page.locator(".rh-other-tile")).toHaveCount(3);
    await expect
      .poll(() => page.evaluate(() => window.standaloneFixtureRAF))
      .toBeGreaterThan(fullscreenActivity.frames + 5);
    await expect.poll(() => page.evaluate(() => document.hidden)).toBe(false);
    const assertFourBounds = async () => {
      const expected = await page.locator(".rh-watch-layout").evaluate((layout) =>
        [...layout.querySelectorAll(".rh-video")].map((node) => {
          const box = node.getBoundingClientRect();
          return {
            id: node.closest("[data-stream-id]").dataset.streamId,
            x: box.x,
            y: box.y,
            width: box.width,
            height: box.height,
          };
        }),
      );
      const actual = await application.evaluate(() => global.standaloneFixtureBounds);
      const states = await page.evaluate(() => window.standaloneFixtureStates);
      return (
        expected.length === 4 &&
        expected.every((rect) => {
          const native = actual[rect.id];
          return (
            states[rect.id]?.status === "playing" &&
            native?.visible &&
            native.overlayComposited &&
            ["x", "y", "width", "height"].every((key) => Math.abs(native[key] - rect[key]) < 1)
          );
        })
      );
    };
    await expect.poll(assertFourBounds, { timeout: 10000 }).toBe(true);
    const activeFour = await page.locator(".rh-watch-layout").evaluate((layout) =>
      [...layout.querySelectorAll(".rh-video")].map((node) => {
        const box = node.getBoundingClientRect();
        return {
          id: node.closest("[data-stream-id]").dataset.streamId,
          x: box.x + box.width / 2,
          y: box.y + box.height / 2,
        };
      }),
    );
    await application.evaluate((_, active) => {
      const colors = ["red", "lime", "blue", "yellow"];
      global.standaloneFixtureStressColors = {};
      active.forEach((stream, index) => {
        const name = stream.id === "primary" ? "main" : stream.id;
        global.standaloneFixtureStressColors[name] = colors[index];
        const socket = global.standaloneFixtureNativeSockets.find(
          (item) => !item.destroyed && item.standaloneFixturePipe.includes(`-${name}-`),
        );
        if (!socket) throw new Error("Four-stream synthetic socket is unavailable.");
        socket.write(
          JSON.stringify({
            command: ["loadfile", `av://lavfi:color=c=${colors[index]}:size=640x360:rate=30`, "replace"],
          }) + "\n",
        );
      });
    }, activeFour);
    await page.waitForTimeout(500);
    const fourCapture = await capture({
      app: application,
      page,
      output: path.resolve("artifacts", "standalone-composited-four-streams.png"),
      points: Object.fromEntries(activeFour.map((stream, index) => [index, { x: stream.x, y: stream.y }])),
    });
    const fourPixels = Object.values(fourCapture.pixels);
    assert.ok(
      fourPixels[0][2] > 100 && fourPixels[0][2] > fourPixels[0][1] * 1.5,
      "Main native video stays in its red tile",
    );
    assert.ok(
      fourPixels[1][1] > 100 && fourPixels[1][1] > fourPixels[1][2] * 1.5,
      "First companion shows its green native video",
    );
    capture.assertBlue(fourPixels[2], "Second companion native video", 100);
    assert.ok(
      fourPixels[3][1] > 100 &&
        fourPixels[3][2] > 100 &&
        fourPixels[3][0] < Math.min(fourPixels[3][1], fourPixels[3][2]),
      "Third companion shows its yellow native video",
    );
    await expect.poll(() => application.evaluate(() => global.standaloneFixtureOverlayRegions.length)).toBeLessThan(10);
    await wakeViewer();
    await primaryControls.getByRole("button", { name: "Cinema", exact: true }).click();
    await expect(page.locator(".rh-chat-pane")).toBeVisible();
    await expect.poll(assertFourBounds).toBe(true);
    if (process.env.ROUNDHOUSE_TEST_FRAME_AUDIT !== "1")
      await require("./separator-hover.cjs")({ app: application, page });
    await require("./player-frame-continuity.cjs")({
      app: application,
      page,
      overlayPage,
      capture,
      wakeViewer,
      points: Object.fromEntries(
        await page.locator(".rh-watch-layout").evaluate((layout) =>
          [...layout.querySelectorAll(".rh-video")].map((node, index) => {
            const box = node.getBoundingClientRect();
            return [index, { x: box.x + box.width / 2, y: box.y + box.height / 2 }];
          }),
        ),
      ),
      incoming: (index, phase) =>
        joinedChats
          .get("dual_twitch")
          .send(
            `@id=frame-continuity-${phase}-${index};user-id=777;display-name=TwitchReader;room-id=201;emotes=;color=#a970ff :reader!reader@reader.tmi.twitch.tv PRIVMSG #dual_twitch :Steady ${phase} fixture ${index}\r\n`,
          ),
    });
    await openMultiview();
    await multiview.getByRole("button", { name: "Main on left", exact: true }).click();
    await multiview.getByRole("button", { name: "Done", exact: true }).click();
    await expect.poll(assertFourBounds).toBe(true);
    await wakeViewer();
    await overlayPage.getByRole("button", { name: "Following", exact: true }).click();
    await expect(page.locator(".rh-overview")).toBeVisible();
    await expect(page.getByRole("button", { name: "Add streamer", exact: true })).toBeEnabled();
    await page.locator(".rh-mini-label").click();
    await expect(page.locator(".rh-other-tile")).toHaveCount(3);
    await expect.poll(assertFourBounds).toBe(true);
    await openMultiview();
    for (const name of ["Twitch Only", "Twitch Third", "Twitch Fourth"])
      await multiview.getByRole("button", { name: `Remove ${name}`, exact: true }).click();
    await multiview.getByRole("button", { name: "Done", exact: true }).click();
    await page.keyboard.press("Escape");
    await application.evaluate(({ BrowserWindow }, previous) => {
      const main = BrowserWindow.fromId(global.standaloneFixtureMainId);
      main.setFullScreen(false);
      main.webContents.setZoomFactor(previous.zoom);
      main.setBounds(previous.bounds);
    }, originalWindow);
    await expect.poll(activePids).toHaveLength(1);
    console.log(
      "PASS: production occlusion policy, live parent RAF in video-only fullscreen, 4-stream native layout at 150% UI scale, modal dismissal, Cinema and actionable Following/restore.",
    );

    const bridge = await page.evaluate(async () => ({
      accounts: await window.roundhouse.accounts(),
      library: await window.roundhouse.library(),
      preferences: await window.roundhouse.settings(),
      storage: { ...localStorage },
      bridgeKeys: Object.keys(window.roundhouse),
      kickChatEvents: window.standaloneFixtureKickEvents,
    }));
    const serialized = JSON.stringify(bridge);
    assert.equal(serialized.includes("private-fixture-access-token"), false);
    assert.equal(serialized.includes("private-fixture-refresh-token"), false);
    assert.equal(serialized.includes("fixturewebsiteplaybacktoken101"), false);
    assert.equal(serialized.includes("private-fixture-kick-guest-token"), false);
    assert.equal(serialized.includes("transport_token"), false);
    assert.equal(serialized.includes("access_token"), false);
    const pointerArgumentRejection = await application.evaluate(async ({ BrowserWindow, ipcMain }) => {
      const main = BrowserWindow.fromId(global.standaloneFixtureMainId);
      return ipcMain._invokeHandlers.get("roundhouse:operation")(
        {
          sender: main.webContents,
          senderFrame: main.webContents.mainFrame,
        },
        "videoPointer",
        [{ clientX: 1, clientY: 1 }],
      );
    });
    assert.equal(pointerArgumentRejection.ok, false);
    assert.equal(pointerArgumentRejection.error.message, "Video pointer does not accept arguments.");
    assert.equal(bridge.accounts.find((entry) => entry.platform === "kick").status, "disconnected");
    assert.equal(bridge.accounts.find((entry) => entry.platform === "twitch").status, "connected");
    assert.deepEqual(bridge.accounts.find((entry) => entry.platform === "twitch").playback, {
      connected: true,
      status: "connected",
      error: null,
    });
    assert.equal(bridge.accounts.find((entry) => entry.platform === "youtube").status, "unconfigured");
    assert.match(
      bridge.library.streamers.find((streamer) => streamer.channels.length === 2).thumbnail,
      /^https:\/\/images\.fixture\/kick-preferred\.svg\?_roundhouse=\d+$/,
    );
    const groupSources = await page.evaluate(async () => {
      const { streamers } = await window.roundhouse.library();
      const linked = streamers.find(
        (streamer) =>
          streamer.channels.some((channel) => channel.platform === "kick") &&
          streamer.channels.some((channel) => channel.platform === "twitch"),
      );
      const other = streamers.find(
        (streamer) => streamer.id !== linked.id && streamer.channels.some((channel) => channel.platform === "twitch"),
      );
      const rows = [
        linked.channels.find((channel) => channel.platform === "twitch"),
        other.channels.find((channel) => channel.platform === "twitch"),
      ];
      const channels = rows.map((channel, index) => ({
        platform: channel.platform,
        login: channel.login,
        channelId: String(channel.id),
        name: channel.name,
        ...(index ? {} : { selection: "auto" }),
      }));
      const saved = await window.roundhouse.saveMultiviewGroup({
        name: "IPC Auto fixture",
        channels,
        main: `twitch:${channels[0].login}`,
        alignment: "left",
        ratio: 0.65,
      });
      const group = saved.find((entry) => entry.name === "IPC Auto fixture");
      const result = await window.roundhouse.multiviewGroupSources(group.id);
      await window.roundhouse.removeMultiviewGroup(group.id);
      return {
        selections: result.entries.map((entry) => entry.playbackSelection),
        main: result.entries.map((entry) => entry.isMain),
        serialized: JSON.stringify(result),
      };
    });
    assert.deepEqual(groupSources.selections, ["auto", "twitch"]);
    assert.deepEqual(groupSources.main, [true, false]);
    assert.equal(groupSources.serialized.includes("private-fixture-access-token"), false);
    const validation = await page.evaluate(async () => {
      const failures = [];
      for (const request of [
        () => window.roundhouse.accountLogin("__proto__"),
        () => window.roundhouse.followChannel("twitch", "../../escape"),
        () => window.roundhouse.linkStreamers(["twitch:201", "twitch:201"]),
        () => window.roundhouse.videoOverlayRegions([{ x: 0, y: -1, width: 30, height: 30 }]),
        () =>
          window.roundhouse.videoOverlayRegions(
            Array.from({ length: 17 }, () => ({ x: 0, y: 0, width: 30, height: 30 })),
          ),
        () => window.roundhouse.bounds({ x: 0, y: 0, width: 30, height: 30, overlayComposited: "yes" }),
        () =>
          window.roundhouse.sessionSource("primary", { platform: "kick", login: "valid", token: "forbidden" }, true),
        () => window.roundhouse.sessionSource("primary", { platform: "kick", login: "valid" }, "yes"),
        () => window.roundhouse.sessionSource("../../escape", { platform: "kick", login: "valid" }, false),
        () => window.roundhouse.sessionSource("primary", { platform: "youtube", login: "valid" }, false),
        () => window.roundhouse.multiviewGroupSources("missing-group"),
        () => window.roundhouse.kickChatSubscribe("../../escape"),
        () => window.roundhouse.kickChatUnsubscribe({ login: "dual_kick", token: "forbidden" }),
      ]) {
        try {
          await request();
          failures.push(false);
        } catch {
          failures.push(true);
        }
      }
      return failures;
    });
    assert.equal(validation.length, 13);
    assert.ok(validation.every(Boolean));
    const main = await application.evaluate(({ app }) => {
      const fs = process.getBuiltinModule("fs"),
        path = process.getBuiltinModule("path");
      const vault = fs.readFileSync(path.join(app.getPath("userData"), "accounts", "oauth.enc"));
      return {
        blocked: global.standaloneFixtureBlocked,
        playbacks: global.standaloneFixturePlaybacks,
        loads: global.standaloneFixtureLoads,
        playing: global.standaloneFixtureChildren.filter(
          (child) => child.exitCode === null && child.signalCode === null,
        ).length,
        requests: global.standaloneFixtureRequests,
        encrypted: !vault.includes(Buffer.from("private-fixture-access-token")),
        kickChatWrites: global.standaloneFixtureKickWrites,
        liveSubscriptions: global.standaloneFixtureLiveSubscriptions.length,
        liveSocketUrls: global.standaloneFixtureLiveSockets.map(({ url }) => url),
      };
    });
    assert.deepEqual(main.blocked, []);
    assert.ok(main.liveSubscriptions >= 2, "Actual main EventSub subscriptions use the validated fixture endpoint");
    assert.ok(main.liveSocketUrls.every((url) => url === "wss://eventsub.wss.twitch.tv/ws"));
    assert.ok(main.kickChatWrites.some((write) => write.operation === "connect"));
    assert.ok(
      main.kickChatWrites.some((write) => write.operation === "subscribe" && write.channel === "chatrooms.301.v2"),
    );
    assert.ok(
      diagnostics.sockets.every((url) => url.includes("twitch.tv")),
      "Kick credentials and sockets stay in main",
    );
    // Watch, source return, both latency changes and live resume each resolve
    // the main stream before the first companion is opened.
    assert.deepEqual(main.playbacks.slice(0, 12), [
      "dual_twitch",
      "dual_twitch",
      "dual_twitch",
      "dual_twitch",
      "dual_twitch",
      "twitch_only",
      "twitch_only",
      "twitch_only",
      "dual_twitch",
      "twitch_only",
      "twitch_only",
      "dual_twitch",
    ]);
    assert.ok(main.playbacks.slice(12).includes("twitch_third"));
    assert.ok(main.playbacks.slice(12).includes("twitch_fourth"));
    assert.ok(
      main.playbacks.every((login) => ["dual_twitch", "twitch_only", "twitch_third", "twitch_fourth"].includes(login)),
    );
    assert.ok(main.loads.length >= 10);
    assert.equal(main.playing, 1);
    assert.equal(main.encrypted, true);
    assert.equal(
      main.requests.some((request) => request.path.includes("messages") && request.method === "POST"),
      false,
    );
    assert.equal(
      socketWrites.some((value) => value.startsWith("PRIVMSG ")),
      false,
    );
    assert.deepEqual(errors, []);
    await page.screenshot({ path: path.resolve("artifacts", "standalone-chat.png") });
    // Removing the final stream closes setup and returns to a usable library.
    await openMultiview();
    await multiview.getByRole("button", { name: "Remove Dual Streamer", exact: true }).click();
    await expect(multiview).not.toBeVisible();
    await expect(page.locator(".rh-overview")).toBeVisible();
    await expect(page.locator(".rh-mini-player")).toHaveCount(0);
    await expect.poll(activePids, { timeout: 10000 }).toHaveLength(0);
    await expect(page.getByRole("button", { name: "Add streamer", exact: true })).toBeEnabled();
    await expect(overlayPage.getByRole("toolbar", { name: "Playback controls", includeHidden: true })).toHaveCount(0);
    await expect(overlayPage.locator(".rh-watch-heading, .rh-other-heading, dialog[open]")).toHaveCount(0);
    // The compositor window stays shown to avoid native reveal animations.
    // Its actual HWND region must be empty, with no paint or input surface.
    await expect
      .poll(() =>
        application.evaluate(({ BrowserWindow, app }) => {
          const main = BrowserWindow.fromId(global.standaloneFixtureMainId);
          const requireMain = process.getBuiltinModule("module").createRequire(app.getAppPath() + "/package.json");
          const host = requireMain(
            app.isPackaged
              ? process.resourcesPath + "/native/roundhouse_host.node"
              : app.getAppPath() + "/native/build/Release/roundhouse_host.node",
          );
          return {
            requestedRegions: global.standaloneFixtureOverlayRegions.length,
            nativeRegions: BrowserWindow.getAllWindows()
              .filter((item) => item.getParentWindow() === main)
              .map((child) => {
                const handle = child.getNativeWindowHandle();
                const bounds = child.getBounds();
                const region = host.geometry(0, 0, handle);
                return [
                  region.left,
                  region.top,
                  region.right,
                  region.bottom,
                  region.contains,
                  host.geometry(bounds.width / 2, 16, handle).contains,
                  host.geometry(bounds.width / 2, bounds.height - 16, handle).contains,
                  host.geometry(bounds.width / 2, bounds.height / 2, handle).contains,
                ];
              }),
          };
        }),
      )
      .toEqual({ requestedRegions: 0, nativeRegions: [[0, 0, 0, 0, false, false, false, false]] });
    console.log(
      "PASS: independent library/account OAuth fixture, streamer grouping and Kick thumbnails, native synthetic Twitch playback, composited transparent controls with click-through/focus/dropdown/security checks, modal multiview placement/actions, main-view keyboard/pointer resizing, no-restart promotion and UUID main removal/Back audio restoration, settings, chat-safe shortcuts/fullscreen/mini player, chat/emotes and fixture-only sends, validated main bridge and encrypted renderer-private tokens.",
    );
  } catch (error) {
    diagnostics.dialogEvents = await overlayPage
      ?.evaluate(() => ({
        events: window.standaloneFixtureDialogEvents,
        dialogs: Array.from(document.querySelectorAll("dialog")).map((item) => ({
          label: item.getAttribute("aria-labelledby"),
          open: item.open,
        })),
      }))
      .catch(() => null);
    diagnostics.rendererActivity = await (
      await application.firstWindow()
    )
      .evaluate(() => ({
        hidden: document.hidden,
        visibility: document.visibilityState,
        frames: window.standaloneFixtureRAF,
        editorKeys: window.standaloneFixtureEditorKeys,
        separatorTrace: window.standaloneFixtureSeparatorTrace,
        players: Object.entries(window.standaloneFixtureStates || {}).map(([id, state]) => ({
          id,
          status: state.status,
          pointerX: state.pointerX,
          pointerY: state.pointerY,
          pointerActivity: state.pointerActivity,
          hoverInside: state.hoverInside,
        })),
      }))
      .catch(() => null);
    diagnostics.windows = await application
      .evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((item) => ({
          id: item.id,
          parent: item.getParentWindow()?.id,
          title: item.getTitle(),
          url: item.webContents.getURL(),
          visible: item.isVisible(),
        })),
      )
      .catch(() => null);
    diagnostics.readerStatus = await (
      await application.firstWindow()
    )
      .locator(".stream-chat-status")
      .textContent()
      .catch(() => null);
    diagnostics.main = await application
      .evaluate(() => ({
        children: global.standaloneFixtureChildDetails,
        operations: global.standaloneFixtureOperations,
        commands: global.standaloneFixtureCommands,
        bounds: global.standaloneFixtureBounds,
        separatorRequested: global.standaloneFixtureSeparatorRequested,
        cursor: global.standaloneFixtureCursor,
      }))
      .catch(() => null);
    console.error("Fixture diagnostics:", JSON.stringify(diagnostics));
    fs.writeFileSync(path.resolve(".cache", "desktop-last-error.json"), JSON.stringify(diagnostics, null, 2));
    await overlayPage
      ?.screenshot({ path: path.resolve("artifacts", "standalone-overlay-failure.png") })
      .catch(() => {});
    await (
      await application.firstWindow()
    )
      .screenshot({ path: path.resolve("artifacts", "standalone-failure.png") })
      .catch(() => {});
    throw error;
  } finally {
    await application.close();
  }
  await require("./auto-playback-ui.cjs")();
  await require("./multiview-offline-ui.cjs")();
  await require("./overview-cards-ui.cjs")();
  await require("./standalone-background-desktop.cjs")();
  await require("./standalone-live-notifications-desktop.cjs")();
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
