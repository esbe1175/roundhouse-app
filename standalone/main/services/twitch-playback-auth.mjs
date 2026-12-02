import { BrowserWindow, session } from "electron";
import { jsonRequest } from "./platform-http.mjs";

export const TWITCH_WEBSITE_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";
export const TWITCH_PLAYBACK_PARTITION = "persist:roundhouse-standalone-twitch-playback";
const VALIDATION_MS = 60 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;
const LOAD_TIMEOUT_MS = 30 * 1000;
const LOGIN_URL = "https://www.twitch.tv/login";
const TOKEN = /^[a-zA-Z0-9_-]{1,512}$/;
const userAgent = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 1024 &&
  Array.from(value).every((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127)
    ? value
    : null;
const COOKIE_DOMAINS = new Set(["twitch.tv", "www.twitch.tv"]);
const NAVIGATION_HOSTS = new Set(["twitch.tv", "www.twitch.tv", "passport.twitch.tv", "id.twitch.tv"]);
const cancelled = () => Object.assign(new Error("Twitch playback sign-in was cancelled."), { code: "SESSION_CHANGED" });

const websiteNavigation = (address) => {
  try {
    const url = new URL(address);
    return (
      url.protocol === "https:" && !url.username && !url.password && !url.port && NAVIGATION_HOSTS.has(url.hostname)
    );
  } catch {
    return false;
  }
};
const websiteCookie = (cookie, now) =>
  cookie?.name === "auth-token" &&
  COOKIE_DOMAINS.has(
    String(cookie.domain || "")
      .replace(/^\./, "")
      .toLowerCase(),
  ) &&
  typeof cookie.value === "string" &&
  TOKEN.test(cookie.value) &&
  (!Number.isFinite(cookie.expirationDate) || cookie.expirationDate * 1000 > now);

// Website playback authorization is separate from Roundhouse's public OAuth
// registration. Its isolated website cookies and headers stay in Electron main.
export class TwitchPlaybackAuth {
  #credential = null;
  #browserHeaders = null;
  constructor({
    account,
    notify = () => {},
    createWindow = (options) => new BrowserWindow(options),
    getSession = () => session.fromPartition(TWITCH_PLAYBACK_PARTITION),
    validateToken = (token, signal) =>
      jsonRequest(
        "https://id.twitch.tv/oauth2/validate",
        {
          cache: "no-store",
          credentials: "omit",
          signal,
          headers: { Authorization: `OAuth ${token}` },
        },
        "Twitch",
      ),
    websiteClientId = TWITCH_WEBSITE_CLIENT_ID,
    now = Date.now,
    schedule = setTimeout,
    unschedule = clearTimeout,
  }) {
    Object.assign(this, {
      account,
      notify,
      createWindow,
      getSession,
      validateToken,
      websiteClientId,
      now,
      schedule,
      unschedule,
    });
    this.generation = 0;
    this.accountState = this.accountContext();
    this.error = null;
    this.disposed = false;
  }
  accountContext() {
    const id = String(this.account?.user?.id || "");
    return { id: /^[1-9][0-9]{0,19}$/.test(id) ? id : null, generation: this.account?.generation || 0 };
  }
  context() {
    return { ...this.accountContext(), serviceGeneration: this.generation };
  }
  current(context) {
    const account = this.accountContext();
    return (
      !this.disposed &&
      context.id &&
      account.id === context.id &&
      account.generation === context.generation &&
      context.serviceGeneration === this.generation
    );
  }
  requireCurrent(context) {
    if (!this.current(context)) throw cancelled();
  }
  snapshot() {
    const connected =
      !!this.#credential && this.current(this.#credential.context) && this.#credential.expiresAt > this.now();
    return {
      connected,
      status: this.loginPromise ? "connecting" : this.error ? "error" : connected ? "connected" : "disconnected",
      error: this.error,
    };
  }
  publish() {
    if (this.disposed) return;
    try {
      this.notify(this.snapshot());
    } catch {
      // A renderer can disappear while the website window closes. Notification
      // delivery must never escape a native window event or interrupt cleanup.
    }
  }
  stopValidation() {
    if (this.validationTimer) this.unschedule(this.validationTimer);
    this.validationTimer = null;
  }
  reset(error = null) {
    this.generation++;
    this.validating?.controller.abort();
    this.#credential = null;
    this.#browserHeaders = null;
    this.error = error;
    this.stopValidation();
  }
  syncAccount() {
    const next = this.accountContext();
    if (next.id === this.accountState.id && next.generation === this.accountState.generation) return false;
    // Update first: notifications can call syncAccount again through the owner.
    this.accountState = next;
    this.reset();
    this.closeLogin();
    this.publish();
    return true;
  }
  get websiteSession() {
    if (!this.browserSession) {
      const browser = (this.browserSession = this.getSession());
      browser.setPermissionRequestHandler?.((_contents, _permission, callback) => callback(false));
      this.cookieListener = (_event, cookie, _cause, removed) => {
        if (
          cookie?.name !== "auth-token" ||
          !COOKIE_DOMAINS.has(
            String(cookie.domain || "")
              .replace(/^\./, "")
              .toLowerCase(),
          )
        )
          return;
        this.reset();
        this.publish();
        // Chromium otherwise batches cookie writes for up to 30 seconds. Save
        // rotations and removals promptly, including a quick application exit.
        void this.persistSession().catch(() => {});
        if (!removed && this.accountContext().id && !this.clearing && !this.disposed)
          void this.validate().catch(() => {});
      };
      browser.cookies.on?.("changed", this.cookieListener);
      if (browser.webRequest?.onBeforeSendHeaders) {
        this.headerListener = (details, callback) => {
          callback({ requestHeaders: details.requestHeaders });
          void this.captureHeaders(details).catch(() => {});
        };
        browser.webRequest.onBeforeSendHeaders({ urls: ["https://gql.twitch.tv/*"] }, this.headerListener);
      }
    }
    return this.browserSession;
  }
  async readCookie() {
    const cookies = await this.websiteSession.cookies.get({ url: "https://www.twitch.tv/", name: "auth-token" });
    return cookies.find((cookie) => websiteCookie(cookie, this.now())) || null;
  }
  async persistSession() {
    const browser = this.browserSession;
    if (!browser) return;
    this.persistenceRevision = (this.persistenceRevision || 0) + 1;
    if (this.persisting) return this.persisting;
    const pending = (this.persisting = (async () => {
      let revision;
      do {
        revision = this.persistenceRevision;
        await browser.cookies.flushStore?.();
        await browser.flushStorageData?.();
      } while (revision !== this.persistenceRevision);
    })().catch(() => {
      throw new Error("Twitch playback sign-in could not be saved. Please retry.");
    }));
    try {
      await pending;
    } finally {
      if (this.persisting === pending) this.persisting = null;
    }
  }
  scheduleValidation(retry = false) {
    this.stopValidation();
    if (!this.#credential || this.disposed) return;
    const context = this.#credential.context;
    const remaining = this.#credential.expiresAt - this.now();
    const delay =
      retry && remaining <= 0 ? RETRY_MS : Math.max(1, Math.min(retry ? RETRY_MS : VALIDATION_MS, remaining));
    this.validationTimer = this.schedule(() => {
      this.validationTimer = null;
      if (this.current(context)) void this.validate().catch(() => {});
    }, delay);
    this.validationTimer?.unref?.();
  }
  async initialize() {
    this.syncAccount();
    if (!this.accountContext().id || this.disposed) return this.snapshot();
    try {
      await this.validate();
    } catch {
      /* Show sanitized state; initialization never exposes request details. */
    }
    return this.snapshot();
  }
  async validate() {
    this.syncAccount();
    if (this.clearing) await this.clearing;
    const context = this.context();
    if (!context.id || this.disposed) return this.snapshot();
    if (this.validating && this.current(this.validating.context)) return this.validating.promise;
    const validation = { context, controller: new AbortController() };
    const promise = (validation.promise = (async () => {
      let retry = false;
      try {
        const cookie = await this.readCookie();
        this.requireCurrent(context);
        if (!cookie) {
          this.#credential = null;
          this.#browserHeaders = null;
          this.error = null;
          this.stopValidation();
          this.publish();
          return this.snapshot();
        }
        const info = await this.validateToken(cookie.value, validation.controller.signal);
        this.requireCurrent(context);
        if (String(info?.user_id || "") !== context.id || info?.client_id !== this.websiteClientId) {
          this.#credential = null;
          this.#browserHeaders = null;
          this.error = "Sign in to Twitch with the same account linked to Roundhouse.";
          this.publish();
          return this.snapshot();
        }
        if (!Number.isSafeInteger(info.expires_in) || info.expires_in < 0 || info.expires_in > 31536000) {
          this.#credential = null;
          this.#browserHeaders = null;
          this.error = "Twitch returned an invalid sign-in check. Please retry.";
          this.publish();
          return this.snapshot();
        }
        this.#credential = Object.freeze({
          token: cookie.value,
          context: Object.freeze(context),
          validatedAt: this.now(),
          expiresAt: Math.min(
            // A zero response does not advertise token expiry. Hourly validation
            // remains mandatory before a new request; it is a freshness check,
            // not a reason to erase a still-valid provider cookie during outages.
            info.expires_in === 0 ? Infinity : this.now() + info.expires_in * 1000,
            Number.isFinite(cookie.expirationDate) ? cookie.expirationDate * 1000 : Infinity,
          ),
        });
        if (this.#browserHeaders?.token !== cookie.value) this.#browserHeaders = null;
        this.error = null;
        this.publish();
        return this.snapshot();
      } catch (error) {
        if (!this.current(context)) throw cancelled();
        if (error.status === 401) {
          this.#credential = null;
          this.#browserHeaders = null;
          this.error = "Your Twitch playback sign-in expired. Sign in again.";
          this.publish();
          return this.snapshot();
        }
        retry = true;
        this.error =
          error.status === 429
            ? "Twitch is limiting sign-in checks. Please retry shortly."
            : "Cannot verify Twitch playback sign-in. Check your connection and retry.";
        this.publish();
        throw Object.assign(new Error(this.error), {
          code: error.status === 429 ? "RATE_LIMIT" : "NETWORK",
          ...(Number.isInteger(error.status) ? { status: error.status } : {}),
        });
      } finally {
        if (this.current(context)) this.scheduleValidation(retry);
      }
    })());
    this.validating = validation;
    try {
      return await promise;
    } finally {
      if (this.validating === validation) this.validating = null;
    }
  }
  async token() {
    this.syncAccount();
    if (this.clearing) await this.clearing;
    if (this.disposed || !this.accountContext().id) return null;
    if (
      !this.#credential ||
      !this.current(this.#credential.context) ||
      this.#credential.expiresAt <= this.now() ||
      this.now() - this.#credential.validatedAt >= VALIDATION_MS
    )
      await this.validate();
    const credential = this.#credential;
    return credential && this.current(credential.context) && credential.expiresAt > this.now()
      ? credential.token
      : null;
  }
  async captureHeaders(details) {
    if (
      !this.loginWindow ||
      this.loginWindow.isDestroyed() ||
      details.webContentsId !== this.loginWindow.webContents.id ||
      !websiteNavigation(this.loginWindow.webContents.getURL())
    )
      return;
    const url = new URL(details.url);
    if (url.origin !== "https://gql.twitch.tv" || url.username || url.password) return;
    const headers = new Map(
      Object.entries(details.requestHeaders || {}).map(([key, value]) => [key.toLowerCase(), value]),
    );
    const token = /^OAuth ([a-zA-Z0-9_-]{1,512})$/.exec(headers.get("authorization"))?.[1];
    const integrity = headers.get("client-integrity"),
      device = headers.get("device-id"),
      agent = userAgent(headers.get("user-agent"));
    if (
      !token ||
      headers.get("client-id") !== this.websiteClientId ||
      typeof integrity !== "string" ||
      !/^[a-zA-Z0-9._=-]{1,16384}$/.test(integrity) ||
      typeof device !== "string" ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(device) ||
      !agent
    )
      return;
    const window = this.loginWindow;
    const context = this.context();
    const cookie = await this.readCookie();
    this.requireCurrent(context);
    if (this.loginWindow === window && !window.isDestroyed() && cookie?.value === token)
      this.#browserHeaders = Object.freeze({ token, integrity, device, userAgent: agent, capturedAt: this.now() });
  }
  async getPlaybackHeaders() {
    this.syncAccount();
    const context = this.context();
    const token = await this.token();
    if (!token) return null;
    this.requireCurrent(context);
    if (this.#credential?.token !== token) throw cancelled();
    const browser = this.#browserHeaders;
    const integrityReady = browser?.token === token && this.now() - browser.capturedAt < VALIDATION_MS;
    const agent = integrityReady ? browser.userAgent : userAgent(this.websiteSession.getUserAgent?.());
    return Object.freeze({
      Authorization: `OAuth ${token}`,
      "Client-ID": this.websiteClientId,
      ...(agent ? { "User-Agent": agent } : {}),
      ...(integrityReady ? { "Client-Integrity": browser.integrity, "Device-ID": browser.device } : {}),
    });
  }
  login(parent, { channel } = {}) {
    this.syncAccount();
    if (this.disposed || !this.accountContext().id)
      return Promise.reject(new Error("Connect your Twitch account before signing in for playback."));
    if (channel !== undefined && (typeof channel !== "string" || !/^[a-zA-Z0-9_]{1,25}$/.test(channel)))
      return Promise.reject(new Error("Invalid Twitch playback channel."));
    if (this.clearing) return this.clearing.then(() => this.login(parent, { channel }));
    if (this.loginPromise) {
      this.loginWindow?.focus();
      return this.loginPromise;
    }
    const context = this.context();
    this.error = null;
    const requiresIntegrity = channel !== undefined;
    const channelURL = requiresIntegrity ? `https://www.twitch.tv/${channel.toLowerCase()}` : null;
    let channelLoaded = requiresIntegrity && this.snapshot().connected,
      integrityDeadline = null;
    if (requiresIntegrity) this.#browserHeaders = null;
    const window = (this.loginWindow = this.createWindow({
      parent,
      title: "Twitch playback sign-in · Roundhouse",
      show: false,
      backgroundColor: "#202020",
      width: 1080,
      height: 800,
      autoHideMenuBar: true,
      webPreferences: {
        session: this.websiteSession,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    }));
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.setAudioMuted(true);
    const navigation = (event, address) => {
      if (!websiteNavigation(address)) event.preventDefault();
    };
    window.webContents.on("will-navigate", navigation);
    window.webContents.on("will-redirect", navigation);
    let complete = false,
      closing = false,
      finished = false,
      polling = false,
      loadTimer = null;
    const stopLoadTimer = () => {
      if (loadTimer) this.unschedule(loadTimer);
      loadTimer = null;
    };
    const showReadyWindow = () => {
      if (
        closing ||
        finished ||
        window.isDestroyed() ||
        this.loginWindow !== window ||
        !websiteNavigation(window.webContents.getURL())
      )
        return;
      try {
        window.show();
      } catch {
        // The owner can disappear between a native readiness event and show.
        this.error = "Twitch website sign-in could not load. Check your connection and retry.";
        this.closeLogin();
      }
    };
    window.once("ready-to-show", showReadyWindow);
    window.webContents.on("did-finish-load", () => {
      stopLoadTimer();
      showReadyWindow();
    });
    window.webContents.on("render-process-gone", () => {
      if (closing || finished || window.isDestroyed() || this.loginWindow !== window) return;
      this.error = "Twitch sign-in page stopped unexpectedly. Please retry.";
      this.closeLogin();
    });
    window.once("close", () => {
      // Closing can abort an initial navigation before Electron emits "closed"
      // or marks the window destroyed. That abort belongs to cancellation.
      closing = true;
      stopLoadTimer();
      if (this.loginTimer) this.unschedule(this.loginTimer);
      this.loginTimer = null;
    });
    const poll = async () => {
      if (closing || finished || polling || window.isDestroyed() || this.disposed) return;
      polling = true;
      try {
        await this.validate();
        // Cookie changes advance the service generation during login. The linked
        // OAuth identity, however, must still be the one that opened this window.
        const account = this.accountContext();
        if (
          this.#credential &&
          this.snapshot().connected &&
          account.id === context.id &&
          account.generation === context.generation &&
          !closing &&
          !finished &&
          !window.isDestroyed()
        ) {
          if (requiresIntegrity) {
            if (!channelLoaded) {
              channelLoaded = true;
              await window.loadURL(channelURL);
              if (closing || window.isDestroyed()) return;
            }
            this.syncAccount();
            if (closing || window.isDestroyed() || !this.#credential || !this.current(this.#credential.context)) return;
            if (integrityDeadline === null) integrityDeadline = this.now() + 15000;
            if (this.#browserHeaders?.token !== this.#credential?.token) {
              if (this.now() >= integrityDeadline) {
                this.error = "Twitch did not provide playback authorization. Please retry website sign-in.";
                window.close();
              }
              return;
            }
          }
          try {
            await this.persistSession();
          } catch (error) {
            this.error = error.message;
            this.publish();
            return;
          }
          this.syncAccount();
          if (
            closing ||
            finished ||
            window.isDestroyed() ||
            !this.#credential ||
            !this.current(this.#credential.context)
          )
            return;
          complete = true;
          window.close();
        }
      } catch {
        /* Validation already publishes a sanitized error; leave sign-in usable. */
      } finally {
        polling = false;
        if (!closing && !finished && !window.isDestroyed() && this.loginWindow === window)
          this.loginTimer = this.schedule(() => poll().catch(() => {}), 1500);
      }
    };
    const promise = (this.loginPromise = new Promise((resolve) => {
      window.on("closed", () => {
        if (finished) return;
        finished = true;
        stopLoadTimer();
        if (this.loginTimer) this.unschedule(this.loginTimer);
        this.loginTimer = null;
        if (this.loginWindow === window) {
          this.loginWindow = null;
          this.loginPromise = null;
        }
        if (!complete) this.reset(this.error);
        resolve(this.snapshot());
        this.publish();
      });
    }));
    this.publish();
    loadTimer = this.schedule(() => {
      loadTimer = null;
      if (closing || finished || window.isDestroyed() || this.loginWindow !== window) return;
      this.error = "Twitch website sign-in could not load. Check your connection and retry.";
      this.closeLogin();
    }, LOAD_TIMEOUT_MS);
    loadTimer?.unref?.();
    void (async () => {
      if (!closing && !finished && !window.isDestroyed()) await window.loadURL(channelLoaded ? channelURL : LOGIN_URL);
    })()
      .then(() => {
        stopLoadTimer();
        return poll();
      })
      .catch(async (error) => {
        if (closing || finished || window.isDestroyed()) return;
        if (error?.code === "ERR_ABORTED" || error?.errno === -3) {
          // Twitch can replace its login navigation with the authenticated home
          // page. Check the cookie rather than failing that successful redirect.
          await poll();
          return;
        }
        this.error = "Twitch website sign-in could not load. Check your connection and retry.";
        window.close();
      })
      .catch(() => {});
    return promise;
  }
  closeLogin() {
    if (this.loginWindow && !this.loginWindow.isDestroyed()) this.loginWindow.close();
  }
  async disconnect() {
    if (this.clearing) return this.clearing;
    this.reset();
    this.closeLogin();
    this.publish();
    const clearing = (this.clearing = (async () => {
      await this.websiteSession.clearStorageData();
      await this.websiteSession.clearCache();
      await this.persistSession();
    })());
    try {
      await clearing;
    } catch {
      throw new Error("Twitch playback sign-out could not finish. Please retry.");
    } finally {
      if (this.clearing === clearing) this.clearing = null;
    }
    return this.snapshot();
  }
  dispose() {
    this.disposed = true;
    this.reset();
    this.closeLogin();
    if (this.browserSession && this.cookieListener)
      this.browserSession.cookies.removeListener?.("changed", this.cookieListener);
    if (this.browserSession && this.headerListener)
      this.browserSession.webRequest.onBeforeSendHeaders({ urls: ["https://gql.twitch.tv/*"] }, null);
    void this.persistSession().catch(() => {});
  }
}
