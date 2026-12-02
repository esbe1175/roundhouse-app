import { BrowserWindow, session } from "electron";
import { validateChannelLogin } from "../../shared/platforms.mjs";
import {
  kickChannel,
  kickFollowPage,
  kickMessage,
  kickEmotes,
  kickParticipants,
  mergeKickMetadata,
} from "./kick-model.mjs";
import { revealKickLogin } from "./kick-login.mjs";
import { validateKickChat, kickChatBody } from "./kick-chat.mjs";
import { kickCreatorProfile } from "./creator-profile.mjs";
import { jsonRequest, withRequestSignal } from "./platform-http.mjs";

const decodeCookie = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const channelIdentity = (body, login) => {
  const channel = body?.data || body;
  const id = channel?.id;
  const validId =
    (typeof id === "number" && Number.isSafeInteger(id) && id > 0) ||
    (typeof id === "string" && /^[1-9][0-9]{0,19}$/.test(id));
  if (typeof channel?.slug !== "string" || channel.slug.toLowerCase() !== login || !validId)
    throw new Error("Kick returned an unfamiliar channel identity.");
  return channel;
};

export class KickAccount {
  followLiveNeedsConfirmation = true;
  user = null;
  listeners = new Set();
  channels = new Map();
  metadataRequests = new Map();
  emoteCache = new Map();
  chatParticipantCache = new Map();
  sending = new Set();
  error = null;
  get session() {
    return session.fromPartition("persist:roundhouse-standalone-kick");
  }
  snapshot() {
    return {
      platform: "kick",
      label: "Kick",
      configured: true,
      connected: !!this.user,
      status: this.loginPromise ? "connecting" : this.user ? "connected" : this.error ? "error" : "disconnected",
      user: this.user,
      scopes: [],
      error: this.error,
    };
  }
  notify() {
    for (const listener of this.listeners) listener(this.snapshot());
  }
  async request(address, options = {}) {
    const url = new URL(address, "https://kick.com");
    if (url.origin !== "https://kick.com" || url.username || url.password) throw new Error("Invalid Kick operation.");
    const cookies = await this.session.cookies.get({ url: "https://kick.com" });
    const headers = { Accept: "application/json" };
    const bearer = cookies.find((cookie) => cookie.name === "session_token");
    const csrf = cookies.find((cookie) => cookie.name === "XSRF-TOKEN");
    if (bearer) headers.Authorization = `Bearer ${decodeCookie(bearer.value)}`;
    if (csrf) headers["X-XSRF-TOKEN"] = decodeCookie(csrf.value);
    if (options.body) headers["Content-Type"] = "application/json";
    let response;
    try {
      response = await this.session.fetch(url.href, {
        ...options,
        headers,
        credentials: "include",
        redirect: "error",
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: options.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(20000)])
          : AbortSignal.timeout(20000),
      });
    } catch {
      throw Object.assign(new Error("Cannot reach Kick. Check your connection and retry."), { code: "NETWORK" });
    }
    let data;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (!response.ok || data === null) {
      const message =
        response.status === 401
          ? "Reconnect your Kick account."
          : response.status === 429
            ? "Kick is limiting requests. Please wait before retrying."
            : response.status === 403 || data === null
              ? "Kick needs a browser check. Open Kick sign-in to continue."
              : `Kick request failed (${response.status}).`;
      if (response.status === 401) {
        this.user = null;
        this.error = message;
        this.notify();
      }
      throw Object.assign(new Error(message), {
        status: response.status,
        code: response.status === 401 ? "SESSION_EXPIRED" : response.status === 429 ? "RATE_LIMIT" : "KICK_ERROR",
      });
    }
    return { data, status: response.status };
  }
  async validate() {
    if (this.validating) return this.validating;
    this.validating = (async () => {
      const cookies = await this.session.cookies.get({ url: "https://kick.com" });
      if (!cookies.some((cookie) => cookie.name === "session_token")) {
        this.user = null;
        return this.snapshot();
      }
      try {
        const response = await this.request("/api/v1/user");
        const data = response.data.data || response.data;
        if (!data.id || !data.username) throw new Error("Kick did not return your account identity.");
        this.user = {
          id: String(data.id),
          username: data.username,
          displayName: data.username,
          avatar: data.profile_pic || null,
        };
        this.error = null;
      } catch (error) {
        this.error = error.message;
      }
      this.notify();
      return this.snapshot();
    })();
    try {
      return await this.validating;
    } finally {
      this.validating = null;
    }
  }
  login(parent) {
    if (this.loginPromise) {
      this.loginWindow?.focus();
      return this.loginPromise;
    }
    this.error = null;
    const window = (this.loginWindow = new BrowserWindow({
      parent,
      title: "Connect Kick · Roundhouse",
      width: 1080,
      height: 800,
      autoHideMenuBar: true,
      webPreferences: { session: this.session, sandbox: true, contextIsolation: true, nodeIntegration: false },
    }));
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.setAudioMuted(true);
    window.webContents.on("will-navigate", (event, address) => {
      try {
        if (new URL(address).origin !== "https://kick.com") event.preventDefault();
      } catch {
        event.preventDefault();
      }
    });
    // This isolated website window has no Roundhouse preload or app IPC access.
    window.webContents.on("did-finish-load", () => {
      if (!window.webContents.getURL().startsWith("https://kick.com/")) return;
      void window.webContents.executeJavaScript(`(${revealKickLogin.toString()})()`, true).catch(() => {});
    });
    let polling = false;
    this.loginPromise = new Promise((resolve) => {
      const timer = setInterval(async () => {
        if (polling || window.isDestroyed()) return;
        polling = true;
        try {
          await this.validate();
          if (this.user && !this.error && !window.isDestroyed()) window.close();
        } finally {
          polling = false;
        }
      }, 2000);
      window.on("closed", () => {
        clearInterval(timer);
        this.loginWindow = null;
        this.loginPromise = null;
        this.notify();
        resolve(this.snapshot());
      });
    });
    this.notify();
    void window.loadURL("https://kick.com/").catch((error) => {
      if (error.code === "ERR_ABORTED" || window.isDestroyed()) return;
      this.error = "Kick sign-in could not load. Check your connection and retry.";
      window.close();
    });
    return this.loginPromise;
  }
  closeLogin() {
    this.loginWindow?.close();
  }
  async logout() {
    this.closeLogin();
    if (this.validating) await this.validating.catch(() => {});
    this.user = null;
    this.error = null;
    this.channels.clear();
    this.emoteCache.clear();
    await this.session.clearStorageData();
    await this.session.clearCache();
    this.notify();
    return this.snapshot();
  }
  async detail(login, fresh = false) {
    login = validateChannelLogin("kick", login);
    const cached = this.channels.get(login);
    if (!fresh && cached && Date.now() - cached.time < 30000) return cached.data;
    const { data } = await this.request(`/api/v2/channels/${login}`, { cache: "no-store" });
    const channel = channelIdentity(data, login);
    this.channels.set(login, { data: channel, time: Date.now() });
    if (this.channels.size > 250) this.channels.delete(this.channels.keys().next().value);
    return channel;
  }
  async lookup(login) {
    login = validateChannelLogin("kick", login);
    // The current website metadata endpoint exposes live snapshot previews.
    // Keep the fuller raw detail cache separate: playback and chat still need
    // the broadcaster IDs that this response does not include.
    if (this.metadataRequests.has(login)) return this.metadataRequests.get(login);
    const pending = (async () => {
      const liveCheckedAt = Date.now();
      const { data } = await this.request(`/api/v2/channels/${login}/info`, { cache: "no-store" });
      return { ...kickChannel(channelIdentity(data, login)), liveCheckedAt };
    })();
    this.metadataRequests.set(login, pending);
    try {
      return await pending;
    } finally {
      if (this.metadataRequests.get(login) === pending) this.metadataRequests.delete(login);
    }
  }
  async creatorProfile(login) {
    return kickCreatorProfile(await this.detail(login));
  }
  async checkedMetadata(prior, signal) {
    let detail = await withRequestSignal(this.lookup(prior.login), signal);
    if (prior.userId && !detail.userId && String(prior.channelId) !== String(detail.channelId)) {
      const identity = await withRequestSignal(this.detail(prior.login, true), signal);
      if (String(identity.id) !== String(detail.channelId))
        throw new Error("Kick returned an unfamiliar channel identity.");
      detail = { ...detail, userId: identity.user?.id };
    }
    if (prior.userId && String(prior.channelId) !== String(detail.channelId) && !detail.userId)
      throw new Error("Kick did not return this broadcaster's identity.");
    if (prior.userId && detail.userId && String(prior.userId) !== String(detail.userId))
      throw new Error("Kick returned an unfamiliar broadcaster identity.");
    return detail;
  }
  async playbackMetadata(prior, { signal } = {}) {
    return mergeKickMetadata(prior, await this.checkedMetadata(prior, signal), { preserveLive: false });
  }
  async follows({ enrich = true, signal } = {}) {
    if (!this.user) throw new Error("Connect your Kick account first.");
    const channels = new Map(),
      visited = new Set();
    let next = "https://kick.com/api/v2/channels/followed-page";
    while (next) {
      if (visited.has(next) || visited.size >= 100) throw new Error("Kick returned inconsistent follow pages.");
      visited.add(next);
      const response = await this.request(next, { cache: "no-store", ...(signal ? { signal } : {}) });
      const page = kickFollowPage(response.data, next);
      for (const channel of page.channels) channels.set(channel.login, channel);
      next = page.next;
    }
    const rows = [...channels.values()];
    return enrich ? this.refreshMetadata(rows) : rows;
  }
  async liveStatuses(channels, { signal } = {}) {
    if (!channels.length) return [];
    const checkedAt = Date.now();
    const follows = this.user ? await this.follows({ enrich: false, signal }) : [];
    const followed = new Map(follows.map((channel) => [channel.login, channel]));
    const results = [],
      queue = [];
    for (const prior of channels) {
      const row = followed.get(prior.login);
      if (row && !row.isLive && !prior.isLive)
        results.push({ ...prior, ...mergeKickMetadata(prior, row), liveCheckedAt: checkedAt });
      else queue.push(prior);
    }
    let index = 0,
      failure = null;
    await Promise.all(
      Array.from({ length: Math.min(4, queue.length) }, async () => {
        while (index < queue.length && !signal?.aborted && !failure) {
          const prior = queue[index++];
          try {
            // A followed-page live flag alone is insufficient evidence for a
            // toast or a new tile. Check the current broadcast before publishing.
            const detail = await this.checkedMetadata(prior, signal);
            results.push(mergeKickMetadata(prior, detail));
          } catch (error) {
            if (error.status === 401 || error.status === 429) failure = error;
            // A failed check is unknown, never an offline transition.
          }
        }
      }),
    );
    if (signal?.aborted) throw signal.reason;
    if (failure) throw failure;
    return results;
  }
  async refreshMetadata(channels, { priority = [], onUpdate = () => {}, isCurrent = () => true } = {}) {
    const rows = [...channels];
    const preferred = new Set(priority);
    const queue = rows
      .map((channel, index) => ({ channel, index }))
      .filter(({ channel }) => channel.isLive || preferred.has(channel.login))
      .sort(
        (a, b) =>
          Number(preferred.has(b.channel.login)) - Number(preferred.has(a.channel.login)) ||
          Number(a.channel.isLive) - Number(b.channel.isLive),
      );
    let index = 0,
      authFailure = null,
      rateLimited = false;
    await Promise.all(
      Array.from({ length: Math.min(4, queue.length) }, async () => {
        while (index < queue.length && !authFailure && !rateLimited && isCurrent()) {
          const { channel: prior, index: current } = queue[index++];
          try {
            const detail = await this.checkedMetadata(prior);
            // Metadata-only responses can omit the broadcaster user ID. A
            // previously verified channel ID can bind that response; otherwise
            // resolve it before updating an inferred cross-platform account.
            if (!isCurrent()) continue;
            rows[current] = mergeKickMetadata(prior, detail);
            await onUpdate(rows[current]);
          } catch (error) {
            if (error.code === "SESSION_EXPIRED" || error.status === 401) authFailure = error;
            if (error.code === "RATE_LIMIT" || error.status === 429) rateLimited = true;
            // A temporary metadata failure must not discard the fresh follow
            // page or prevent other channels from receiving current previews.
          }
        }
      }),
    );
    if (authFailure) throw authFailure;
    return rows;
  }
  async search(query) {
    try {
      return [await this.lookup(query.trim())];
    } catch (error) {
      if (error.status === 404) return [];
      throw error;
    }
  }
  async chatHistory(login) {
    const channel = await this.detail(login);
    if (!channel.chatroom?.id) throw new Error("Kick did not return this channel's chat room.");
    const response = await this.request(`/api/v2/channels/${channel.id}/messages`);
    const rows = response.data.data?.messages || response.data.messages || response.data.data || [];
    if (!Array.isArray(rows)) throw new Error("Kick returned unfamiliar chat history.");
    const pin = response.data.data?.pinned_message || response.data.pinned_message || channel.pinned_message;
    const announcement = pin?.message || pin;
    return {
      channelId: channel.user?.id || channel.id,
      broadcastId: channel.id,
      roomId: channel.chatroom.id,
      messages: rows.map(kickMessage).filter(Boolean).slice(-250),
      announcement: announcement ? kickMessage(announcement) : null,
    };
  }
  async chatParticipants(login) {
    login = validateChannelLogin("kick", login);
    const cached = this.chatParticipantCache.get(login);
    if (cached && Date.now() - cached.time < 60000) return cached.promise;
    const promise = (async () => {
      const channel = await this.detail(login);
      // Kick's web list is public. Do not send the signed-in session to the web API host.
      const body = await jsonRequest(
        `https://web.kick.com/api/v1/channels/${channel.id}/chat/active-chatters`,
        { headers: { Accept: "application/json" }, timeoutMs: 5000 },
        "Kick chat",
      );
      return kickParticipants(body);
    })();
    this.chatParticipantCache.set(login, { time: Date.now(), promise });
    if (this.chatParticipantCache.size > 100)
      this.chatParticipantCache.delete(this.chatParticipantCache.keys().next().value);
    return promise;
  }
  async send(input) {
    const { channel: login, content, replyTo } = validateKickChat(input);
    if (!this.user) throw new Error("Connect Kick to send a message.");
    if (this.sending.has(this.user.id)) throw new Error("Your previous message is still sending.");
    const sender = this.user.id;
    this.sending.add(sender);
    try {
      const channel = await this.detail(login);
      if (this.user?.id !== sender) throw new Error("Your Kick account changed. Send the message again when ready.");
      if (!channel.chatroom?.id || !/^[a-zA-Z0-9_-]{1,100}$/.test(String(channel.chatroom.id)))
        throw new Error("Kick did not return this channel's chat room.");
      const body = kickChatBody({ content, replyTo });
      const response = await this.request(`/api/v2/messages/send/${channel.chatroom.id}`, { method: "POST", body });
      return { sent: true, id: response.data.data?.id || response.data.id || null };
    } finally {
      this.sending.delete(sender);
    }
  }
  async emotes({ channel }) {
    channel = validateChannelLogin("kick", channel);
    const key = `${this.user?.id || "guest"}:${channel}`,
      cached = this.emoteCache.get(key);
    if (cached && Date.now() - cached.time < 300000) return cached.promise;
    const promise = (async () => {
      let subscriber = false;
      if (this.user) {
        try {
          const { data } = await this.request(`/api/v2/channels/${channel}/me`);
          const info = data.data || data;
          subscriber = !!(
            info.subscription ||
            info.is_subscribed ||
            info.is_broadcaster ||
            info.can_use_subscriber_emotes
          );
        } catch {
          /* Readable native emotes remain available when membership metadata fails. */
        }
      }
      return kickEmotes((await this.request(`/emotes/${channel}`)).data, subscriber);
    })();
    this.emoteCache.set(key, { promise, time: Date.now() });
    if (this.emoteCache.size > 100) this.emoteCache.delete(this.emoteCache.keys().next().value);
    promise.catch(() => {
      if (this.emoteCache.get(key)?.promise === promise) this.emoteCache.delete(key);
    });
    return promise;
  }
}
