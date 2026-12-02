import { shell } from "electron";
import { jsonRequest, postForm, delay } from "./platform-http.mjs";
import { normalizePlatformChannel, refreshLiveThumbnail, validateChannelLogin } from "../../shared/platforms.mjs";
import { twitchCreatorProfile } from "./creator-profile.mjs";
import { TWITCH_WEBSITE_CLIENT_ID } from "./twitch-playback-auth.mjs";

export const TWITCH_SCOPES = ["user:read:follows", "user:write:chat", "user:read:emotes"];
const VALIDATION_MS = 60 * 60 * 1000;
const tokenURL = "https://id.twitch.tv/oauth2/token";
const chunks = (values) =>
  Array.from({ length: Math.ceil(values.length / 100) }, (_, index) => values.slice(index * 100, index * 100 + 100));
const thumbnail = (url) =>
  typeof url === "string" ? url.replaceAll("{width}", "640").replaceAll("{height}", "360") : null;

export class TwitchAccount {
  user = null;
  credentials = null;
  error = null;
  lookupCache = new Map();
  creatorProfiles = new Map();
  requiresAccountForMetadata = true;
  generation = 0;
  constructor({
    vault,
    notify,
    clientId = process.env.ROUNDHOUSE_TWITCH_CLIENT_ID || "",
    wait = delay,
    schedule = setTimeout,
    unschedule = clearTimeout,
  }) {
    Object.assign(this, { vault, notify, clientId, wait, schedule, unschedule });
  }
  get configured() {
    return !!this.clientId && !this.clientId.includes("your-");
  }
  snapshot() {
    return {
      platform: "twitch",
      label: "Twitch",
      configured: this.configured,
      connected: !!this.user,
      status: this.loginPromise
        ? "connecting"
        : !this.configured
          ? "unconfigured"
          : this.user
            ? "connected"
            : this.error
              ? "error"
              : "disconnected",
      user: this.user,
      scopes: this.credentials?.scope || [],
      error: this.error,
      verificationCode: this.verificationCode || null,
      setup: this.configured
        ? null
        : "This build needs a registered Roundhouse Twitch app before browser sign-in is available.",
    };
  }
  async initialize() {
    if (!this.configured) return this.snapshot();
    try {
      const saved = await this.vault.get("twitch");
      if (saved?.clientId === this.clientId) this.credentials = saved;
      // Validation owns refresh and retry scheduling. A temporary failure while
      // restoring an expired token must not leave the account disconnected forever.
      if (this.credentials) await this.validate();
    } catch (error) {
      this.error = error.message;
      this.user = null;
    }
    return this.snapshot();
  }
  current(generation) {
    if (generation !== this.generation)
      throw Object.assign(new Error("Your Twitch account changed. Try again."), { code: "SESSION_CHANGED" });
  }
  stopValidation() {
    if (this.validationTimer) this.unschedule(this.validationTimer);
    this.validationTimer = null;
  }
  scheduleValidation(delay = VALIDATION_MS) {
    this.stopValidation();
    if (!this.credentials || !this.configured) return;
    const generation = this.generation;
    this.validationTimer = this.schedule(() => {
      this.validationTimer = null;
      if (generation === this.generation && this.credentials) void this.validate().catch(() => {});
    }, delay);
    this.validationTimer?.unref?.();
  }
  invalidate(message, generation = this.generation) {
    if (generation !== this.generation) return;
    this.credentials = null;
    this.user = null;
    this.validatedAt = null;
    this.error = message;
    this.lookupCache.clear();
    this.creatorProfiles.clear();
    this.stopValidation();
    this.notify();
  }
  async validate() {
    const generation = this.generation;
    if (this.validating?.generation === generation) return this.validating.promise;
    const validation = { generation };
    validation.promise = (async () => {
      let retry = false;
      try {
        let rejectedToken;
        const readValidation = async () => {
          rejectedToken = await this.token();
          return jsonRequest(
            "https://id.twitch.tv/oauth2/validate",
            {
              cache: "no-store",
              headers: { Authorization: `OAuth ${rejectedToken}` },
            },
            "Twitch",
          );
        };
        let info;
        try {
          info = await readValidation();
        } catch (error) {
          if (error.status !== 401) throw error;
          await this.token(true, rejectedToken);
          this.current(generation);
          info = await readValidation();
        }
        this.current(generation);
        if (
          info.client_id !== this.clientId ||
          !info.user_id ||
          !Array.isArray(info.scopes) ||
          !TWITCH_SCOPES.every((scope) => info.scopes?.includes(scope))
        )
          throw Object.assign(new Error("Reconnect Twitch to grant Roundhouse access to follows, chat and emotes."), {
            code: "INVALID_AUTH",
          });
        const { data } = await this.request("users", {}, {}, true);
        this.current(generation);
        const user = data?.[0];
        if (!user || user.id !== info.user_id)
          throw Object.assign(new Error("Twitch did not return your account identity. Reconnect Twitch."), {
            code: "INVALID_AUTH",
          });
        if (JSON.stringify(this.credentials.scope) !== JSON.stringify(info.scopes)) {
          await this.save(
            {
              ...this.credentials,
              scope: info.scopes,
              expires_in: Math.max(1, (this.credentials.expiresAt - Date.now()) / 1000),
            },
            generation,
          );
          this.current(generation);
        }
        this.user = {
          id: user.id,
          username: user.login,
          displayName: user.display_name,
          avatar: user.profile_image_url,
        };
        this.validatedAt = Date.now();
        this.error = null;
        this.notify();
        return this.snapshot();
      } catch (error) {
        if (generation === this.generation) {
          // A forbidden/failed Helix identity request is not proof that the
          // saved grant was revoked. Only failed token validation or an explicit
          // identity/scope mismatch ends the session.
          if (error.status === 401 || error.code === "INVALID_AUTH") this.invalidate(error.message, generation);
          else if (error.code !== "SESSION_CHANGED") {
            this.error = error.message;
            retry = true;
            this.notify();
          }
        }
        throw error;
      } finally {
        if (generation === this.generation) this.scheduleValidation(retry ? 5 * 60 * 1000 : VALIDATION_MS);
      }
    })();
    this.validating = validation;
    try {
      return await validation.promise;
    } finally {
      if (this.validating === validation) this.validating = null;
    }
  }
  async save(body, generation = this.generation) {
    this.current(generation);
    if (
      typeof body.access_token !== "string" ||
      !body.access_token ||
      typeof body.refresh_token !== "string" ||
      !body.refresh_token ||
      !Number.isFinite(body.expires_in) ||
      body.expires_in <= 0
    )
      throw new Error("Twitch returned an invalid sign-in response.");
    const credentials = {
      ...this.credentials,
      ...body,
      clientId: this.clientId,
      expiresAt: Date.now() + body.expires_in * 1000,
    };
    await this.vault.set("twitch", credentials);
    this.current(generation);
    this.credentials = credentials;
  }
  async token(force = false, rejectedToken = null) {
    if (!this.credentials) throw new Error("Connect your Twitch account first.");
    if (!force && this.credentials.expiresAt > Date.now() + 60000) return this.credentials.access_token;
    const generation = this.generation;
    if (this.refreshPromise && this.refreshGeneration === generation) return this.refreshPromise;
    // A slower request can return 401 after another request has already rotated
    // the token. Reuse that replacement instead of consuming another one-use
    // public-client refresh token because of an obsolete response.
    if (force && rejectedToken && rejectedToken !== this.credentials.access_token) return this.credentials.access_token;
    this.refreshGeneration = generation;
    const refresh = (this.refreshPromise = (async () => {
      try {
        const body = await postForm(
          tokenURL,
          { grant_type: "refresh_token", refresh_token: this.credentials.refresh_token, client_id: this.clientId },
          "Twitch",
        );
        await this.save(body, generation);
        return this.credentials.access_token;
      } catch (error) {
        if (error.status === 400 || error.status === 401) {
          this.invalidate("Your Twitch sign-in expired. Connect again.", generation);
        }
        throw error;
      }
    })());
    try {
      return await refresh;
    } finally {
      if (this.refreshPromise === refresh) this.refreshPromise = null;
    }
  }
  async request(path, params = {}, options = {}, validating = false) {
    const generation = this.generation;
    if (typeof path !== "string" || !/^[a-zA-Z0-9/_]+$/.test(path)) throw new Error("Invalid Twitch API operation.");
    if (!validating && this.validatedAt && Date.now() - this.validatedAt >= 3600000) await this.validate();
    const url = new URL(path.replace(/^\/+/, ""), "https://api.twitch.tv/helix/");
    for (const [key, values] of Object.entries(params))
      for (const value of Array.isArray(values) ? values : [values])
        if (value !== undefined && value !== null) url.searchParams.append(key, String(value));
    const token = await this.token();
    this.current(generation);
    const request = { ...options, headers: { "Client-ID": this.clientId, Authorization: `Bearer ${token}` } };
    if (options.body) {
      request.headers["Content-Type"] = "application/json";
      request.body = JSON.stringify(options.body);
    }
    try {
      const result = await jsonRequest(url, request, "Twitch");
      this.current(generation);
      return result;
    } catch (error) {
      // Writes must never be repeated automatically: the original may have succeeded.
      if (error.status === 401 && (!options.method || options.method === "GET")) {
        request.headers.Authorization = `Bearer ${await this.token(true, token)}`;
        this.current(generation);
        try {
          const result = await jsonRequest(url, request, "Twitch");
          this.current(generation);
          return result;
        } catch (failure) {
          if (failure.status === 401) this.invalidate("Your Twitch sign-in expired. Connect again.", generation);
          throw failure;
        }
      }
      if (error.status === 401) {
        // Refresh authorization for future requests, but never repeat a write.
        // The original request may already have been processed by Twitch.
        await this.token(true, token);
        this.current(generation);
        throw Object.assign(new Error("Your Twitch session was renewed. Try sending again."), {
          code: "TWITCH_SEND_RETRY",
        });
      }
      throw error;
    }
  }
  login(parent) {
    if (this.loginPromise) return this.loginPromise;
    if (!this.configured)
      throw new Error("This build needs a registered Roundhouse Twitch app before sign-in is available.");
    if (!this.vault.available()) throw new Error("Secure account storage is unavailable on this computer.");
    const generation = ++this.generation;
    this.stopValidation();
    const controller = (this.loginController = new AbortController());
    this.error = null;
    this.loginPromise = (async () => {
      try {
        const device = await postForm(
          "https://id.twitch.tv/oauth2/device",
          { client_id: this.clientId, scopes: TWITCH_SCOPES.join(" ") },
          "Twitch",
          { signal: controller.signal },
        );
        this.current(generation);
        if (controller.signal.aborted) throw new Error("Sign-in cancelled.");
        const verification = new URL(device.verification_uri);
        if (
          verification.protocol !== "https:" ||
          verification.hostname !== "www.twitch.tv" ||
          verification.username ||
          verification.password ||
          verification.port ||
          verification.pathname !== "/activate" ||
          typeof device.device_code !== "string" ||
          !device.device_code ||
          !Number.isFinite(device.expires_in) ||
          device.expires_in <= 0
        )
          throw new Error("Twitch returned an unfamiliar sign-in address.");
        this.verificationCode = typeof device.user_code === "string" ? device.user_code : null;
        this.notify();
        await shell.openExternal(verification.href);
        const expires = Date.now() + Math.min(Number(device.expires_in) || 1800, 1800) * 1000;
        let interval = Math.max(5, Number.isFinite(device.interval) ? device.interval : 5) * 1000;
        while (Date.now() < expires) {
          await this.wait(interval, controller.signal);
          if (Date.now() >= expires) throw new Error("Twitch sign-in timed out. Try connecting again.");
          let body;
          try {
            body = await postForm(
              tokenURL,
              {
                client_id: this.clientId,
                device_code: device.device_code,
                grant_type: "urn:ietf:params:oauth:grant-type:device_code",
                scopes: TWITCH_SCOPES.join(" "),
              },
              "Twitch",
              { signal: controller.signal },
            );
          } catch (error) {
            if (error.oauthError === "authorization_pending") continue;
            if (error.oauthError === "slow_down") {
              interval += 5000;
              continue;
            }
            if (error.oauthError === "access_denied") throw new Error("Twitch sign-in was declined.");
            if (["expired_token", "invalid device code"].includes(error.oauthError))
              throw new Error("Twitch sign-in timed out. Try connecting again.");
            throw error;
          }
          if (controller.signal.aborted) throw new Error("Sign-in cancelled.");
          await this.save(body, generation);
          if (controller.signal.aborted) throw new Error("Sign-in cancelled.");
          await this.validate();
        if (parent && !parent.isDestroyed?.()) parent.focus();
          return this.snapshot();
        }
        throw new Error("Twitch sign-in timed out. Try connecting again.");
      } catch (error) {
        if (generation === this.generation)
          this.error = controller.signal.aborted ? "Sign-in cancelled." : error.message;
        throw error;
      } finally {
        this.loginPromise = null;
        this.loginController = null;
        this.verificationCode = null;
        this.notify();
      }
    })();
    this.notify();
    return this.loginPromise;
  }
  closeLogin() {
    this.loginController?.abort();
  }
  async disconnect() {
    const token = this.credentials?.access_token;
    this.generation++;
    this.closeLogin();
    this.stopValidation();
    if (this.loginPromise) await this.loginPromise.catch(() => {});
    if (this.refreshPromise) await this.refreshPromise.catch(() => {});
    if (this.validating) await this.validating.promise.catch(() => {});
    this.credentials = null;
    this.user = null;
    this.error = null;
    this.validatedAt = null;
    this.lookupCache.clear();
    this.creatorProfiles.clear();
    await this.vault.set("twitch", null);
    this.notify();
    if (token)
      void postForm("https://id.twitch.tv/oauth2/revoke", { client_id: this.clientId, token }, "Twitch").catch(
        () => {},
      );
    return this.snapshot();
  }
  async enrich(rows) {
    const results = [];
    for (const batch of chunks(rows)) {
      const liveCheckedAt = Date.now();
      const ids = batch.map((row) => row.broadcaster_id || row.id);
      const [users, streams, metadata] = await Promise.all([
        this.request("users", { id: ids }),
        this.request("streams", { user_id: ids, first: 100 }, { cache: "no-store" }),
        this.request("channels", { broadcaster_id: ids }),
      ]);
      if (![users.data, streams.data, metadata.data].every(Array.isArray))
        throw new Error("Twitch returned unfamiliar channel metadata.");
      const userMap = new Map(users.data.map((user) => [user.id, user]));
      const streamMap = new Map(streams.data.map((stream) => [stream.user_id, stream]));
      const infoMap = new Map(metadata.data.map((channel) => [channel.broadcaster_id, channel]));
      for (const row of batch) {
        const id = row.broadcaster_id || row.id,
          user = userMap.get(id),
          stream = streamMap.get(id),
          info = infoMap.get(id);
        if (!user) continue; // Deleted accounts no longer resolve to channels.
        this.creatorProfiles.set(user.login, { profile: twitchCreatorProfile(user), time: Date.now() });
        if (this.creatorProfiles.size > 3000) this.creatorProfiles.delete(this.creatorProfiles.keys().next().value);
        const preview = stream ? refreshLiveThumbnail(thumbnail(stream.thumbnail_url)) : null;
        results.push({
          ...normalizePlatformChannel("twitch", {
            ...info,
            ...user,
            ...stream,
            id,
            login: user.login,
            name: user.display_name,
            avatar: user.profile_image_url,
            isLive: !!stream,
            thumbnail: preview || user.offline_image_url,
            liveThumbnail: preview,
            offlineThumbnail: user.offline_image_url,
            title: stream?.title || info?.title || "",
            category: stream?.game_name || info?.game_name || "",
            viewers: stream?.viewer_count ?? null,
            startedAt: stream?.started_at,
          }),
          liveCheckedAt,
        });
      }
    }
    return results;
  }
  async liveStatuses(channels, { signal } = {}) {
    if (!this.user) throw new Error("Connect your Twitch account first.");
    const results = [];
    for (const batch of chunks(channels)) {
      const liveCheckedAt = Date.now();
      const response = await this.request(
        "streams",
        { user_id: batch.map((channel) => channel.id), first: 100 },
        {
          cache: "no-store",
          ...(signal ? { signal } : {}),
        },
      );
      if (!Array.isArray(response.data)) throw new Error("Twitch returned unfamiliar stream metadata.");
      const live = new Map(response.data.map((stream) => [stream.user_id, stream]));
      for (const prior of batch) {
        const stream = live.get(prior.id);
        if (stream && (stream.type !== "live" || stream.user_login?.toLowerCase() !== prior.login))
          throw new Error("Twitch returned an unfamiliar stream identity.");
        const preview = stream ? refreshLiveThumbnail(thumbnail(stream.thumbnail_url)) : null;
        const channel = {
          ...prior,
          isLive: !!stream,
          live: !!stream,
          title: stream?.title || prior.title,
          category: stream ? stream.game_name || "" : prior.category,
          viewers: stream?.viewer_count ?? null,
          startedAt: stream?.started_at || null,
          liveThumbnail: preview,
          thumbnail: preview || prior.offlineThumbnail || null,
          liveCheckedAt,
          metadataStale: false,
        };
        results.push(channel);
        this.lookupCache.set(channel.login, { channel, time: Date.now() });
        while (this.lookupCache.size > 200) this.lookupCache.delete(this.lookupCache.keys().next().value);
      }
    }
    if (signal?.aborted) throw signal.reason;
    return results;
  }
  async follows() {
    if (!this.user) throw new Error("Connect your Twitch account first.");
    const rows = [],
      seen = new Set();
    let cursor;
    do {
      const page = await this.request(
        "channels/followed",
        { user_id: this.user.id, first: 100, after: cursor },
        { cache: "no-store" },
      );
      if (!Array.isArray(page.data)) throw new Error("Twitch returned unfamiliar follows.");
      rows.push(...page.data);
      cursor = page.pagination?.cursor;
      if (cursor && (seen.has(cursor) || seen.size >= 100)) throw new Error("Twitch returned inconsistent pagination.");
      if (cursor) seen.add(cursor);
    } while (cursor);
    return this.enrich(rows);
  }
  async lookup(login) {
    login = validateChannelLogin("twitch", login);
    const cached = this.lookupCache.get(login);
    if (cached && Date.now() - cached.time < 30000) return cached.channel;
    const { data } = await this.request("users", { login });
    if (!data?.length) throw new Error("Twitch channel not found.");
    if (typeof data[0].id !== "string" || data[0].login?.toLowerCase() !== login)
      throw new Error("Twitch returned an unfamiliar channel identity.");
    const channel = (await this.enrich(data))[0];
    if (!channel) throw new Error("Twitch channel not found.");
    this.lookupCache.set(login, { channel, time: Date.now() });
    if (this.lookupCache.size > 200) this.lookupCache.delete(this.lookupCache.keys().next().value);
    return channel;
  }
  async creatorProfile(login) {
    login = validateChannelLogin("twitch", login);
    const cached = this.creatorProfiles.get(login);
    if (cached && Date.now() - cached.time < 300000) return cached.profile;
    await this.lookup(login);
    const profile = this.creatorProfiles.get(login)?.profile;
    if (!profile) throw new Error("Twitch did not provide this creator's public profile.");
    return profile;
  }
  async search(query) {
    const { data } = await this.request("search/channels", { query, first: 20 });
    return data.map((row) =>
      normalizePlatformChannel("twitch", {
        ...row,
        login: row.broadcaster_login,
        avatar: row.thumbnail_url,
        thumbnail: null,
        thumbnail_url: null,
        liveThumbnail: null,
        offlineThumbnail: null,
        name: row.display_name,
      }),
    );
  }
  async resolveStream(login, { playbackToken, playbackHeaders = {} } = {}) {
    login = validateChannelLogin("twitch", login);
    if (!this.configured) throw new Error("Twitch playback needs the Roundhouse Twitch app registration.");
    if (!this.user || typeof playbackToken !== "string" || !/^[a-zA-Z0-9]{20,200}$/.test(playbackToken))
      throw Object.assign(new Error("Sign in for Twitch playback in Accounts, then retry the stream."), {
        code: "TWITCH_PLAYBACK_LOGIN",
      });
    const generation = this.generation;
    let channel;
    if (this.user) {
      // Resolve current state rather than replaying a cached live card after a stream ends.
      this.lookupCache.delete(login);
      channel = await this.lookup(login);
      if (!channel.isLive) return { slug: login, livestream: null, user: { username: channel.name } };
    }
    const body = await jsonRequest(
      "https://gql.twitch.tv/gql",
      {
        method: "POST",
        headers: {
          "Client-ID": TWITCH_WEBSITE_CLIENT_ID,
          "Content-Type": "application/json",
          Authorization: `OAuth ${playbackToken}`,
          ...(typeof playbackHeaders["User-Agent"] === "string" &&
          playbackHeaders["User-Agent"].length > 0 &&
          playbackHeaders["User-Agent"].length <= 1024 &&
          !Array.from(playbackHeaders["User-Agent"]).some(
            (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
          )
            ? { "User-Agent": playbackHeaders["User-Agent"] }
            : {}),
          ...Object.fromEntries(
            Object.entries(playbackHeaders).filter(
              ([key, value]) =>
                ["Client-Integrity", "Device-ID"].includes(key) &&
                typeof value === "string" &&
                /^[a-zA-Z0-9._=-]{1,16384}$/.test(value),
            ),
          ),
        },
        body: JSON.stringify({
          operationName: "PlaybackAccessToken",
          variables: { login, playerType: "embed" },
          query:
            'query PlaybackAccessToken($login: String!, $playerType: String!) { streamPlaybackAccessToken(channelName: $login, params: {platform: "site", playerBackend: "mediaplayer", playerType: $playerType}) { value signature } }',
        }),
      },
      "Twitch playback",
    );
    this.current(generation);
    const token = body.data?.streamPlaybackAccessToken;
    if (
      typeof token?.value !== "string" ||
      !token.value ||
      token.value.length > 65536 ||
      typeof token?.signature !== "string" ||
      !/^[a-zA-Z0-9_-]{1,512}$/.test(token.signature)
    )
      throw Object.assign(
        new Error("Twitch did not grant playback access. Reopen Twitch playback sign-in in Accounts, then retry."),
        { code: "TWITCH_PLAYBACK_LOGIN" },
      );
    // A signed token is for the actual account. Never manufacture entitlement
    // flags or fall back to anonymous access when Twitch denies this request.
    let access;
    try {
      access = JSON.parse(token.value);
    } catch {
      /* Report a bounded adapter error below. */
    }
    if (!access || typeof access !== "object" || Array.isArray(access))
      throw new Error("Twitch returned an unfamiliar playback response. Retry the stream.");
    if (access.authorization?.forbidden || access.geoblock_reason)
      throw Object.assign(new Error("Twitch does not allow this account to watch this stream."), {
        code: "TWITCH_PLAYBACK_DENIED",
      });
    const url = new URL(`https://usher.ttvnw.net/api/v2/channel/hls/${login}.m3u8`);
    for (const [key, value] of Object.entries({
      sig: token.signature,
      token: token.value,
      allow_source: "true",
      allow_audio_only: "true",
      fast_bread: "true",
      player_backend: "mediaplayer",
      platform: "web",
      supported_codecs: "h264",
      playlist_include_framerate: "true",
      p: String(Math.floor(Math.random() * 1000000)),
    }))
      url.searchParams.set(key, value);
    return {
      slug: login,
      playback_url: url.href,
      livestream: { is_live: true, started_at: channel?.startedAt },
      user: { username: channel?.name || login },
    };
  }
}
