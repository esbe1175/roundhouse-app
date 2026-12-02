import "dotenv/config";
import Store from "electron-store";
import { TokenVault } from "./token-vault.mjs";
import { TwitchAccount } from "./twitch-account.mjs";
import { TwitchPlaybackAuth } from "./twitch-playback-auth.mjs";
import { YouTubeAccount } from "./youtube-account.mjs";
import { KickAccount } from "./kick-account.mjs";
import { createTwitchChatService } from "./twitch-chat.mjs";
import { SevenTvIdentities } from "./seventv-identities.mjs";
import { ProfileConnections, profileEdgeKey } from "./profile-connections.mjs";
import { isVerifiedChannel, platformIdentityId } from "../../shared/creator-identities.mjs";
import { resolveMultiviewGroup, validateMultiviewGroup } from "../../shared/multiview-groups.mjs";
import { withRequestSignal } from "./platform-http.mjs";
import {
  EMPTY_LIBRARY_VISIBILITY,
  updateCategoryRule,
  updateHiddenStreamer,
} from "../../shared/library-visibility.mjs";
import {
  PLATFORM_REGISTRY,
  channelKey,
  groupStreamers,
  validateChannelLogin,
  validatePlatform,
  normalizePlatformChannel,
  preferredPlaybackChannel,
} from "../../shared/platforms.mjs";

// Saved follows and profile proofs identify accounts, not current broadcasts.
// Only an already observed in-session status may survive a pending recheck.
const pendingMetadata = (channel, previous) => ({
  ...channel,
  isLive: previous?.isLive === true,
  live: previous?.isLive === true,
  category: previous?.isLive ? previous.category : channel.category,
  liveThumbnail: previous?.isLive ? previous.liveThumbnail : null,
  thumbnail: previous?.isLive ? previous.thumbnail : channel.offlineThumbnail || null,
  viewers: previous?.isLive ? previous.viewers : null,
  startedAt: previous?.isLive ? previous.startedAt : null,
  liveCheckedAt: previous?.liveCheckedAt,
  metadataStale: true,
});

export class PlatformAccounts {
  listeners = new Set();
  libraryListeners = new Set();
  initialized = false;
  cache = new Map();
  accountIdentities = new Map();
  libraryVersion = 0;
  constructor(kick = new KickAccount(), { identities, profiles } = {}) {
    this.kick = kick;
    this.vault = new TokenVault();
    const notify = () => this.notify();
    this.twitch = new TwitchAccount({ vault: this.vault, notify });
    this.twitchPlayback = new TwitchPlaybackAuth({ account: this.twitch, notify });
    this.youtube = new YouTubeAccount({ vault: this.vault, notify });
    this.twitchChat = createTwitchChatService({ twitch: this.twitch });
    this.kick.listeners.add(notify);
    // This store contains channel metadata only; tokens never enter app preferences.
    this.libraryStore = new Store({
      name: "roundhouse-standalone-library",
      defaults: {
        follows: [],
        hidden: [],
        hiddenCreators: [],
        links: [],
        creatorIdentities: [],
        profileConnections: [],
        suppressedProfileLinks: [],
        visibility: EMPTY_LIBRARY_VISIBILITY,
      },
    });
    this.identities = identities || new SevenTvIdentities({ store: this.libraryStore });
    this.profiles =
      profiles ||
      new ProfileConnections({
        store: this.libraryStore,
        lookup: (platform, login) => this.lookup(platform, login),
        profile: (platform, login) => {
          if (!this[platform]?.creatorProfile) throw new Error("Public profile matching is unavailable.");
          return this[platform].creatorProfile(login);
        },
        compatible: async (origin, target) => {
          const [first, second] = await Promise.all([
            this.identities.lookup(origin.platform, origin.id),
            this.identities.lookup(target.platform, target.id),
          ]);
          return !first || !second || first.id === second.id;
        },
      });
    this.creatorChannels = new Map();
    this.creatorChannelRevision = 0;
    this.kickIdentityCache = new Map();
  }
  notify() {
    this.twitchPlayback.syncAccount();
    for (const { id } of PLATFORM_REGISTRY) {
      const identity = this[id]?.user?.id || null;
      const previous = this.accountIdentities.get(id);
      if (previous !== undefined && previous !== identity) {
        this.cache.delete(id);
        if (this.initialized) this.libraryVersion++;
      }
      this.accountIdentities.set(id, identity);
    }
    for (const listener of this.listeners) listener(this.snapshots());
  }
  snapshots() {
    return [
      this.kick.snapshot(),
      { ...this.twitch.snapshot(), playback: this.twitchPlayback.snapshot() },
      this.youtube.snapshot(),
    ];
  }
  async initialize() {
    if (!this.initializing)
      this.initializing = Promise.allSettled([
        this.kick.validate(),
        this.twitch.initialize(),
        this.youtube.initialize(),
      ]).then(async () => {
        await this.twitchPlayback.initialize();
        this.initialized = true;
        this.notify();
        return this.snapshots();
      });
    return this.initializing;
  }
  async accounts() {
    await this.initialize();
    return this.snapshots();
  }
  async login(platform, parent) {
    validatePlatform(platform);
    await this.initialize();
    if (platform === "kick") {
      const result = this.kick.login(parent);
      this.notify();
      await result;
      this.notify();
      return this.snapshots().find((entry) => entry.platform === platform);
    }
    return this[platform].login(parent);
  }
  async disconnect(platform) {
    validatePlatform(platform);
    await this.initialize();
    if (platform === "kick") await this.kick.logout();
    else {
      if (platform === "twitch") await this.twitchPlayback.disconnect();
      await this[platform].disconnect();
    }
    this.cache.delete(platform);
    this.libraryVersion++;
    this.notify();
    return this.snapshots().find((entry) => entry.platform === platform);
  }
  closeLogin() {
    this.kick.closeLogin();
    this.twitch.closeLogin();
    this.twitchPlayback.closeLogin();
    this.twitchPlayback.dispose();
    this.youtube.closeLogin();
    // Shutdown must join the website cookie commit, including a rotation that
    // arrived during an earlier flush. Player teardown alone is not sufficient.
    return this.twitchPlayback.persistSession();
  }
  async lookup(platform, login) {
    login = validateChannelLogin(platform, login);
    if (platform === "kick") return this.kick.lookup(login);
    if (platform === "twitch") return this.twitch.lookup(login);
    throw new Error("YouTube streams will be supported by a future adapter.");
  }
  async search(platform, query) {
    validatePlatform(platform);
    if (platform === "kick") {
      return this.kick.search(query);
    }
    if (platform === "twitch") return this.twitch.search(query.trim());
    throw new Error("YouTube channel discovery is not available yet.");
  }
  async follow(platform, login) {
    const channel = await this.lookup(platform, login);
    const key = channelKey(channel);
    const descriptor = PLATFORM_REGISTRY.find((entry) => entry.id === platform)?.creatorIdentity;
    let externalId = platformIdentityId(platform, channel[descriptor?.idField]);
    if (!externalId && platform === "kick") externalId = this.kickIdentityCache.get(channel.login)?.id;
    if (!externalId && platform === "kick" && this.kick.detail && this.libraryStore.get("hiddenCreators").length) {
      try {
        externalId = platformIdentityId("kick", (await this.kick.detail(channel.login))?.user?.id);
        if (externalId) this.kickIdentityCache.set(channel.login, { id: externalId, time: Date.now() });
      } catch {
        /* Following still works when optional identity metadata fails. */
      }
    }
    const creator = externalId ? await this.identities.lookup(platform, externalId) : null;
    if (creator)
      this.libraryStore.set(
        "hiddenCreators",
        this.libraryStore.get("hiddenCreators").filter((id) => id !== creator.id),
      );
    const follows = this.libraryStore.get("follows").filter((row) => channelKey(row) !== key);
    this.libraryStore.set("follows", [...follows, channel]);
    this.libraryStore.set(
      "hidden",
      this.libraryStore.get("hidden").filter((id) => id !== key),
    );
    this.libraryVersion++;
    return this.library();
  }
  async unfollow(platform, id) {
    validateChannelLogin(platform, id);
    const key = `${platform}:${id}`;
    const library = await this.library();
    const channel = library.streamers.flatMap((streamer) => streamer.channels).find((row) => channelKey(row) === key);
    if (isVerifiedChannel(channel))
      throw new Error("7TV links cannot be removed. Remove the streamer from Following instead.");
    const related = [];
    for (const [origin, row] of this.profiles.cache || [])
      for (const connection of row.connections)
        if (origin === key || channelKey(connection.channel) === key)
          related.push(
            profileEdgeKey(
              `${origin.split(":")[0]}:${connection.originPlatformId}`,
              `${connection.channel.platform}:${connection.platformId}`,
            ),
          );
    this.libraryStore.set(
      "suppressedProfileLinks",
      [...new Set([...this.libraryStore.get("suppressedProfileLinks"), ...related])].slice(-4000),
    );
    this.libraryStore.set(
      "follows",
      this.libraryStore.get("follows").filter((row) => channelKey(row) !== key),
    );
    this.libraryStore.set("hidden", [...new Set([...this.libraryStore.get("hidden"), key])]);
    this.libraryVersion++;
    return this.library();
  }
  async library() {
    await this.initialize();
    if (this.libraryPromise) return this.libraryPromise;
    this.libraryPromise = this.loadLibrary();
    try {
      return await this.libraryPromise;
    } finally {
      this.libraryPromise = null;
    }
  }
  saveVisibility(visibility) {
    this.libraryStore.set("visibility", visibility);
    if (this.currentLibrary) {
      this.currentLibrary = { ...this.currentLibrary, visibility };
      for (const listener of this.libraryListeners) listener(this.currentLibrary);
    }
    return visibility;
  }
  setCategoryRule(name, mode) {
    return this.saveVisibility(updateCategoryRule(this.libraryStore.get("visibility"), name, mode));
  }
  setStreamerHidden(id, hidden) {
    const streamer = this.currentLibrary?.streamers.find((entry) => entry.id === id);
    if (!streamer) throw new Error("This streamer changed. Open its current card and try again.");
    return this.saveVisibility(updateHiddenStreamer(this.libraryStore.get("visibility"), streamer, hidden));
  }
  async applyLiveStatuses(updates) {
    if (!this.currentLibrary) return;
    const existing = new Map(
      this.currentLibrary.streamers
        .flatMap((streamer) => streamer.channels)
        .map((channel) => [channelKey(channel), channel]),
    );
    const changed = new Map();
    let visibleChanged = false;
    for (const update of updates) {
      const key = channelKey(update),
        prior = existing.get(key);
      if (!prior || update.metadataStale) continue;
      const liveCheckedAt = update.liveCheckedAt || Date.now();
      if (liveCheckedAt < (prior.liveCheckedAt || 0)) continue;
      const channel = { ...prior, ...update, liveCheckedAt, metadataStale: false };
      visibleChanged ||=
        JSON.stringify({ ...prior, liveCheckedAt: 0 }) !== JSON.stringify({ ...channel, liveCheckedAt: 0 });
      changed.set(key, channel);
      const index = this.libraryChannels?.findIndex((entry) => channelKey(entry) === key);
      if (index >= 0) this.libraryChannels[index] = channel;
      const cached = this.cache.get(channel.platform);
      const followed = cached?.findIndex((entry) => channelKey(entry) === key);
      if (followed >= 0) cached[followed] = channel;
      const descriptor = PLATFORM_REGISTRY.find((entry) => entry.id === channel.platform)?.creatorIdentity;
      const identity = platformIdentityId(channel.platform, channel[descriptor?.idField]);
      if (identity && this.creatorChannels.has(`${channel.platform}:${identity}`))
        this.creatorChannels.set(`${channel.platform}:${identity}`, { channel, time: Date.now() });
    }
    if (!changed.size) return;
    const channels = [...existing].map(([key, channel]) => changed.get(key) || channel);
    const links = this.currentLibrary.streamers.map((streamer) => streamer.channels.map(channelKey));
    this.currentLibrary = { ...this.currentLibrary, streamers: groupStreamers(channels, links) };
    if (visibleChanged) for (const listener of this.libraryListeners) listener(this.currentLibrary);
    return this.currentLibrary;
  }
  async multiviewSources(group, priority, { signal } = {}) {
    group = validateMultiviewGroup(group);
    const library = await this.library();
    signal ||= AbortSignal.timeout(6000);
    const streamers = library.streamers.map((streamer) => ({
      ...streamer,
      channels: streamer.channels.map((channel) => ({ ...channel })),
    }));
    const resolved = resolveMultiviewGroup(group, streamers, priority);
    const candidates = new Map();
    for (const entry of resolved.entries) {
      if (entry.playbackSelection !== "auto" || !entry.streamer) continue;
      for (const channel of entry.streamer.channels) {
        const descriptor = PLATFORM_REGISTRY.find(({ id, playback }) => id === channel.platform && playback);
        if (descriptor && (this[channel.platform]?.playbackMetadata || channel.metadataStale))
          candidates.set(channelKey(channel), { channel, descriptor });
      }
    }
    const queue = [...candidates.values()];
    let index = 0;
    await Promise.all(
      Array.from({ length: Math.min(4, queue.length) }, async () => {
        while (index < queue.length && !signal.aborted) {
          const { channel, descriptor } = queue[index++];
          try {
            const adapter = this[channel.platform];
            const detail = await withRequestSignal(
              adapter.playbackMetadata ? adapter.playbackMetadata(channel, { signal }) : adapter.lookup(channel.login),
              signal,
            );
            const expected = platformIdentityId(channel.platform, channel[descriptor.creatorIdentity?.idField]);
            const actual = platformIdentityId(channel.platform, detail[descriptor.creatorIdentity?.idField]);
            if (expected && expected !== actual) throw new Error("The platform returned a different broadcaster.");
            Object.assign(channel, detail, { metadataStale: false });
          } catch {
            channel.metadataStale = true;
          }
        }
      }),
    );
    // Resolve every Auto entry again against the refreshed linked identities.
    // Fresh live alternatives take precedence over a cached live source that
    // could not be checked; fixed entries retain their saved platform.
    const result = resolveMultiviewGroup(group, streamers, priority);
    result.entries = result.entries.map((entry) => {
      if (entry.playbackSelection !== "auto" || !entry.streamer) return entry;
      const fresh = preferredPlaybackChannel(
        entry.streamer.channels.filter((channel) => !channel.metadataStale),
        { liveOnly: true, priority },
      );
      return fresh ? { ...entry, ...fresh, slug: fresh.login || fresh.slug, name: entry.streamer.name } : entry;
    });
    result.live = result.entries.filter((entry) => entry.isLive || entry.live).length;
    return result;
  }
  async loadLibrary() {
    const version = this.libraryVersion;
    const errors = {};
    const selected = this.libraryStore.get("follows");
    const tasks = PLATFORM_REGISTRY.filter((entry) => entry.follows).map(async ({ id }) => {
      const adapter = this[id];
      let imported = [];
      if (adapter.user) {
        try {
          // Publish known channels before preview requests finish. Providers
          // whose follow status can lag must confirm a new live broadcast.
          const liveCheckedAt = Date.now();
          imported = await adapter.follows({ enrich: false });
          if (version !== this.libraryVersion || !adapter.user) imported = [];
          else {
            const previous = new Map(
              (this.currentLibrary?.streamers || [])
                .flatMap((streamer) => streamer.channels)
                .map((channel) => [channelKey(channel), channel]),
            );
            imported = imported.map((channel) =>
              adapter.followLiveNeedsConfirmation && channel.isLive
                ? pendingMetadata(channel, previous.get(channelKey(channel)))
                : { ...channel, liveCheckedAt: channel.liveCheckedAt || liveCheckedAt },
            );
            this.cache.set(id, imported);
          }
        } catch (error) {
          errors[id] = error.message;
          imported = (this.cache.get(id) || []).map((channel) => ({ ...channel, metadataStale: true }));
        }
      }
      const manual = selected.filter((channel) => channel.platform === id);
      const known = new Set(imported.map((channel) => channel.login));
      const unique = manual.filter((channel) => !known.has(channel.login));
      let next = 0;
      const previous = new Map(
        (this.currentLibrary?.streamers || [])
          .flatMap((streamer) => streamer.channels)
          .map((channel) => [channelKey(channel), channel]),
      );
      const refreshed = unique.map((channel) => pendingMetadata(channel, previous.get(channelKey(channel))));
      await Promise.all(
        Array.from({ length: adapter.refreshMetadata ? 0 : Math.min(4, unique.length) }, async () => {
          while (next < unique.length) {
            const index = next++;
            if (id === "twitch" && !adapter.user) {
              refreshed[index] = { ...unique[index], isLive: false, live: false, metadataStale: true };
              errors[id] ||= "Connect Twitch to refresh your saved channels.";
              continue;
            }
            try {
              refreshed[index] = await this.lookup(id, unique[index].login);
            } catch (error) {
              errors[id] ||= error.message;
              refreshed[index] = pendingMetadata(unique[index], previous.get(channelKey(unique[index])));
            }
          }
        }),
      );
      return [...imported, ...refreshed];
    });
    const loaded = (await Promise.all(tasks)).flat();
    const latest = new Map(
      (this.currentLibrary?.streamers || [])
        .flatMap((streamer) => streamer.channels)
        .map((channel) => [channelKey(channel), channel]),
    );
    const channels = loaded.map((channel) => {
      const prior = latest.get(channelKey(channel));
      return prior?.liveCheckedAt > (channel.liveCheckedAt || 0) ? { ...channel, ...prior } : channel;
    });
    if (version !== this.libraryVersion) return this.loadLibrary();
    const hidden = new Set(this.libraryStore.get("hidden"));
    this.libraryChannels = channels.filter((channel) => !hidden.has(channelKey(channel)));
    this.libraryChannelsVersion = version;
    const visible = await this.creatorLibrary(this.libraryChannels, true);
    if (version !== this.libraryVersion) return this.loadLibrary();
    this.currentLibrary = {
      streamers: groupStreamers(visible.channels, [...this.libraryStore.get("links"), ...visible.links]),
      errors: { ...errors, ...(this.identities.error ? { identities: this.identities.error } : {}) },
      visibility: this.libraryStore.get("visibility"),
    };
    this.hydrateMetadata(this.libraryChannels, version);
    this.hydrateCreators(this.libraryChannels, version);
    return this.currentLibrary;
  }
  hydrateMetadata(channels, version) {
    if (this.metadataHydration) return;
    const isCurrent = () => version === this.libraryVersion && channels === this.libraryChannels;
    const visible = this.currentLibrary.streamers.flatMap((streamer) => streamer.channels);
    const candidates = new Map([...channels, ...visible].map((channel) => [channelKey(channel), channel]));
    // Recheck offline linked sources alongside previews, so a stale following
    // row cannot hide Kick coming online while its other platform is live.
    const priority = new Set([
      ...channels.filter((channel) => channel.metadataStale).map(channelKey),
      ...this.currentLibrary.streamers
        .filter((streamer) => streamer.channels.some((channel) => channel.isLive && !channel.metadataStale))
        .flatMap((streamer) => streamer.channels.map(channelKey)),
    ]);
    let publishing = Promise.resolve();
    const onUpdate = (channel) => {
      publishing = publishing.then(async () => {
        if (!isCurrent()) return;
        const key = channelKey(channel);
        const prior = this.currentLibrary.streamers
          .flatMap((streamer) => streamer.channels)
          .find((entry) => channelKey(entry) === key);
        if ((prior?.liveCheckedAt || 0) > (channel.liveCheckedAt || 0)) return;
        const index = channels.findIndex((entry) => channelKey(entry) === key);
        if (index !== -1) channels[index] = channel;
        const cachedFollows = this.cache.get(channel.platform);
        const followedIndex = cachedFollows?.findIndex((entry) => channelKey(entry) === key);
        if (followedIndex >= 0) cachedFollows[followedIndex] = channel;
        const descriptor = PLATFORM_REGISTRY.find((entry) => entry.id === channel.platform)?.creatorIdentity;
        const identity = platformIdentityId(channel.platform, channel[descriptor?.idField]);
        if (identity && (index === -1 || this.creatorChannels.has(`${channel.platform}:${identity}`))) {
          this.creatorChannels.set(`${channel.platform}:${identity}`, { channel, time: Date.now() });
          this.creatorChannelRevision++;
        }
        const updated = await this.creatorLibrary(channels, true);
        if (!isCurrent()) return;
        this.currentLibrary = {
          ...this.currentLibrary,
          streamers: groupStreamers(updated.channels, [...this.libraryStore.get("links"), ...updated.links]),
        };
        for (const listener of this.libraryListeners) listener(this.currentLibrary);
      });
      return publishing;
    };
    const task = (this.metadataHydration = Promise.allSettled(
      PLATFORM_REGISTRY.filter(({ id }) => this[id]?.refreshMetadata).map(({ id }) =>
        this[id].refreshMetadata(
          [...candidates.values()].filter((channel) => channel.platform === id),
          {
            priority: [...candidates.values()]
              .filter((channel) => channel.platform === id && priority.has(channelKey(channel)))
              .map((channel) => channel.login),
            onUpdate,
            isCurrent,
          },
        ),
      ),
    ).finally(() => {
      if (this.metadataHydration === task) this.metadataHydration = null;
      if (!isCurrent() && this.currentLibrary && this.libraryChannelsVersion === this.libraryVersion)
        this.hydrateMetadata(this.libraryChannels, this.libraryVersion);
    }));
  }
  async link(ids) {
    const library = await this.library();
    const available = new Set(library.streamers.flatMap((streamer) => streamer.channels.map(channelKey)));
    if (ids.some((id) => !available.has(id))) throw new Error("One of these channels is no longer in your library.");
    const creators = new Set(
      library.streamers
        .filter((streamer) => streamer.channels.some((channel) => ids.includes(channelKey(channel))))
        .flatMap((streamer) => streamer.channels.filter(isVerifiedChannel).map((channel) => channel.identityId)),
    );
    if (creators.size > 1) throw new Error("These channels belong to different 7TV creators.");
    const links = this.libraryStore.get("links");
    const related = links.filter((link) => link.some((id) => ids.includes(id)));
    const merged = [...new Set([...ids, ...related.flat()])];
    if (merged.length > 32) throw new Error("A streamer can have up to 32 linked channels.");
    this.libraryStore.set("links", [...links.filter((link) => !related.includes(link)), merged]);
    const restored = new Set(this.profileEdgesFor(merged));
    this.libraryStore.set(
      "suppressedProfileLinks",
      this.libraryStore.get("suppressedProfileLinks").filter((edge) => !restored.has(edge)),
    );
    this.libraryVersion++;
    return this.library();
  }
  async unlink(id) {
    const ids = id.split("+");
    const library = this.currentLibrary || (await this.library());
    const verified = library.streamers
      .flatMap((streamer) => streamer.channels)
      .filter((channel) => ids.includes(channelKey(channel)) && isVerifiedChannel(channel));
    if (verified.length && verified.length === ids.length) throw new Error("7TV links cannot be separated.");
    this.libraryStore.set(
      "suppressedProfileLinks",
      [...new Set([...this.libraryStore.get("suppressedProfileLinks"), ...this.profileEdgesFor(ids)])].slice(-4000),
    );
    const followed = new Map(this.libraryStore.get("follows").map((channel) => [channelKey(channel), channel]));
    const inferredTargets = new Set(
      [...this.profiles.cache.values()].flatMap((row) =>
        row.connections.map((connection) => channelKey(connection.channel)),
      ),
    );
    for (const channel of library.streamers.flatMap((streamer) => streamer.channels))
      if (
        ids.includes(channelKey(channel)) &&
        (channel.identitySource === "profile" || inferredTargets.has(channelKey(channel)))
      )
        followed.set(channelKey(channel), {
          ...normalizePlatformChannel(channel.platform, channel),
          ...(channel.platform === "kick" ? { userId: channel.userId } : {}),
        });
    this.libraryStore.set("follows", [...followed.values()]);
    this.libraryStore.set(
      "links",
      this.libraryStore.get("links").filter((link) => !link.some((key) => ids.includes(key))),
    );
    this.libraryVersion++;
    return this.library();
  }
  async removeStreamer(id) {
    const library = await this.library();
    const streamer = library.streamers.find((row) => row.id === id);
    if (!streamer) throw new Error("This streamer is no longer in your library.");
    const ids = new Set(streamer.channels.map(channelKey));
    const creatorIds = streamer.channels.filter(isVerifiedChannel).map((channel) => channel.identityId);
    this.libraryStore.set("hiddenCreators", [...new Set([...this.libraryStore.get("hiddenCreators"), ...creatorIds])]);
    this.libraryStore.set(
      "follows",
      this.libraryStore.get("follows").filter((row) => !ids.has(channelKey(row))),
    );
    this.libraryStore.set("hidden", [...new Set([...this.libraryStore.get("hidden"), ...ids])]);
    this.libraryVersion++;
    return this.library();
  }
  profileEdgesFor(keys) {
    const selected = new Set(keys),
      result = [];
    for (const [origin, row] of this.profiles.cache || []) {
      if (!selected.has(origin)) continue;
      for (const connection of row.connections)
        if (selected.has(channelKey(connection.channel)))
          result.push(
            profileEdgeKey(
              `${origin.split(":")[0]}:${connection.originPlatformId}`,
              `${connection.channel.platform}:${connection.platformId}`,
            ),
          );
    }
    return result;
  }
  hydrateCreators(channels, version) {
    if (this.creatorHydration) return;
    const priority = [...channels].sort((a, b) => Number(b.isLive || b.live) - Number(a.isLive || a.live));
    const task = (this.creatorHydration = (async () => {
      // Work in small batches, publishing each completed batch. Refreshing the
      // library reads cached links immediately and never waits for this task.
      for (let offset = 0; offset < priority.length && version === this.libraryVersion; offset += 16) {
        const revision = this.identities.revision;
        const channelRevision = this.creatorChannelRevision;
        const profileRevision = this.profiles.revision;
        const error = this.identities.error;
        await this.creatorLibrary(priority.slice(offset, offset + 16));
        this.identities.flush?.();
        this.profiles.flush?.();
        if (version !== this.libraryVersion || !this.currentLibrary) break;
        if (
          revision !== undefined &&
          revision === this.identities.revision &&
          channelRevision === this.creatorChannelRevision &&
          profileRevision === this.profiles.revision &&
          error === this.identities.error
        )
          continue;
        const visible = await this.creatorLibrary(this.libraryChannels, true);
        if (version !== this.libraryVersion || !this.currentLibrary) break;
        const streamers = groupStreamers(visible.channels, [...this.libraryStore.get("links"), ...visible.links]);
        const errors = { ...this.currentLibrary.errors };
        if (this.identities.error) errors.identities = this.identities.error;
        else delete errors.identities;
        const signature = (rows) =>
          rows.map((streamer) =>
            streamer.channels.map((channel) => [
              channelKey(channel),
              channel.identityId || null,
              channel.identitySource || null,
              channel.profileProof || null,
              channel.isLive,
              channel.viewers,
              channel.title,
              channel.category,
              channel.thumbnail,
              channel.metadataStale,
            ]),
          );
        const current = JSON.stringify([signature(this.currentLibrary.streamers), this.currentLibrary.errors]);
        const updated = JSON.stringify([signature(streamers), errors]);
        if (current !== updated) {
          this.currentLibrary = { ...this.currentLibrary, streamers, errors };
          for (const listener of this.libraryListeners) listener(this.currentLibrary);
        }
      }
    })()
      .catch(() => {})
      .finally(() => {
        if (this.creatorHydration === task) this.creatorHydration = null;
        if (
          version !== this.libraryVersion &&
          this.libraryChannelsVersion === this.libraryVersion &&
          this.libraryChannels?.length
        )
          this.hydrateCreators(this.libraryChannels, this.libraryVersion);
      }));
  }
  async creatorLibrary(channels, cachedOnly = false) {
    const version = this.libraryVersion;
    const found = new Map(channels.map((channel) => [channelKey(channel), channel]));
    const byIdentity = new Map(
      channels.map((channel) => [
        `${channel.platform}:${channel[PLATFORM_REGISTRY.find((platform) => platform.id === channel.platform)?.creatorIdentity?.idField]}`,
        channel,
      ]),
    );
    const creators = new Map();
    const profileMatches = [],
      profileLinks = [];
    const hiddenCreators = new Set(this.libraryStore.get("hiddenCreators"));
    const hidden = new Set(this.libraryStore.get("hidden"));
    const suppressed = new Set(this.libraryStore.get("suppressedProfileLinks"));
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(4, channels.length) }, async () => {
        while (next < channels.length && (cachedOnly || version === this.libraryVersion)) {
          const channel = channels[next++];
          const descriptor = PLATFORM_REGISTRY.find((platform) => platform.id === channel.platform)?.creatorIdentity;
          let externalId = platformIdentityId(channel.platform, channel[descriptor?.idField]);
          if (!externalId && channel.platform === "kick") {
            const cached = this.kickIdentityCache.get(channel.login);
            if (cached && Date.now() - cached.time < (cached.id ? 86400000 : 300000)) externalId = cached.id;
            else if (!cachedOnly && this.kick.detail) {
              try {
                const detail = await this.kick.detail(channel.login);
                externalId = platformIdentityId("kick", detail?.user?.id);
              } catch {
                /* Keep following metadata when a provider is unavailable. */
              }
              this.kickIdentityCache.set(channel.login, { id: externalId, time: Date.now() });
              if (this.kickIdentityCache.size > 3000)
                this.kickIdentityCache.delete(this.kickIdentityCache.keys().next().value);
            }
          }
          const identity = !externalId
            ? null
            : cachedOnly
              ? this.identities.cached?.(channel.platform, externalId)
              : await this.identities.lookup(channel.platform, externalId);
          if (identity && hiddenCreators.has(identity.id)) {
            found.delete(channelKey(channel));
            continue;
          }
          if (identity) creators.set(identity.id, identity);
          if (channel.platform === "kick" && externalId) {
            const resolved = { ...channel, userId: externalId };
            found.set(channelKey(channel), resolved);
            byIdentity.set(`kick:${externalId}`, resolved);
          }
          const missing = PLATFORM_REGISTRY.filter(
            (platform) =>
              platform.follows &&
              platform.id !== channel.platform &&
              !identity?.connections.some((connection) => connection.platform === platform.id),
          ).map((platform) => platform.id);
          if (missing.length) {
            const resolved = channel.platform === "kick" && externalId ? { ...channel, userId: externalId } : channel;
            const matches = cachedOnly
              ? this.profiles.cached(resolved)
              : await this.profiles.discover(resolved, missing);
            for (const match of matches) {
              const edge = profileEdgeKey(
                `${channel.platform}:${match.originPlatformId}`,
                `${match.channel.platform}:${match.platformId}`,
              );
              if (hidden.has(channelKey(match.channel)) || suppressed.has(edge)) continue;
              const targetIdentity = this.identities.cached?.(match.channel.platform, match.platformId);
              if (targetIdentity && hiddenCreators.has(targetIdentity.id)) continue;
              if (targetIdentity) creators.set(targetIdentity.id, targetIdentity);
              profileMatches.push({ originKey: channelKey(channel), match });
            }
          }
        }
      }),
    );
    const connections = [...creators.values()].flatMap((identity) =>
      identity.connections.map((connection) => ({ identity, connection })),
    );
    for (const { originKey, match } of profileMatches)
      connections.push({
        source: "profile",
        originKey,
        match,
        connection: {
          platform: match.channel.platform,
          id: match.platformId,
          login: match.channel.login,
          name: match.channel.name,
        },
      });
    next = 0;
    await Promise.all(
      Array.from({ length: Math.min(4, connections.length) }, async () => {
        while (next < connections.length && (cachedOnly || version === this.libraryVersion)) {
          const { identity, connection, source, originKey, match: profileMatch } = connections[next++];
          const match = byIdentity.get(`${connection.platform}:${connection.id}`);
          let channel = match;
          const key = `${connection.platform}:${connection.id}`;
          if (!channel) {
            const cached = this.creatorChannels.get(key);
            if (cached?.invalidIdentity && (cachedOnly || Date.now() - cached.time < 60000)) continue;
            if (cached && (cachedOnly || Date.now() - cached.time < 15000)) channel = cached.channel;
            else if (cachedOnly) {
              channel =
                (profileMatch ? pendingMetadata(profileMatch.channel) : null) ||
                normalizePlatformChannel(connection.platform, {
                  id: connection.platform === "kick" ? connection.login : connection.id,
                  login: connection.login,
                  name: connection.name,
                });
              if (!profileMatch) {
                if (connection.platform === "kick") channel.userId = connection.id;
                channel.metadataStale = true;
              }
            } else {
              try {
                channel = await this.lookup(connection.platform, connection.login);
                let actualId =
                  channel[
                    PLATFORM_REGISTRY.find((platform) => platform.id === channel.platform)?.creatorIdentity?.idField
                  ];
                if (connection.platform === "kick" && !platformIdentityId("kick", actualId)) {
                  actualId = (await this.kick.detail(connection.login))?.user?.id;
                  channel = { ...channel, userId: actualId };
                }
                if (String(actualId) !== connection.id) {
                  channel = null;
                  this.creatorChannels.set(key, { channel: null, invalidIdentity: true, time: Date.now() });
                  this.creatorChannelRevision++;
                }
              } catch {
                // Exact 7TV account IDs remain useful while an adapter requires
                // sign-in or cannot supply current live metadata.
                channel =
                  cached?.channel ||
                  normalizePlatformChannel(connection.platform, {
                    id: connection.platform === "kick" ? connection.login : connection.id,
                    login: connection.login,
                    name: connection.name,
                    metadataStale: true,
                  });
                if (connection.platform === "kick") channel.userId = connection.id;
                channel.metadataStale = true;
              }
              if (channel) {
                if (JSON.stringify(cached?.channel) !== JSON.stringify(channel)) this.creatorChannelRevision++;
                this.creatorChannels.set(key, { channel, time: Date.now() });
              }
              if (this.creatorChannels.size > 3000)
                this.creatorChannels.delete(this.creatorChannels.keys().next().value);
            }
          }
          if (channel) {
            if (this[connection.platform]?.requiresAccountForMetadata && !this[connection.platform].user)
              channel = { ...channel, isLive: false, live: false, metadataStale: true };
            const existing = found.get(channelKey(channel));
            const existingId =
              existing?.[
                PLATFORM_REGISTRY.find((platform) => platform.id === channel.platform)?.creatorIdentity?.idField
              ];
            if (existing && platformIdentityId(channel.platform, existingId) && String(existingId) !== connection.id)
              continue;
            if (source === "profile") {
              profileLinks.push([originKey, channelKey(channel)]);
              const origin = found.get(originKey);
              if (origin && !isVerifiedChannel(origin))
                found.set(originKey, {
                  ...origin,
                  identitySource: "profile",
                  profileProof: profileMatch.proof,
                  profileOriginId: profileMatch.originPlatformId,
                });
              if (!isVerifiedChannel(existing))
                found.set(channelKey(channel), {
                  ...channel,
                  identitySource: "profile",
                  identityPlatformId: connection.id,
                  profileProof: profileMatch.proof,
                  profileOriginId: profileMatch.originPlatformId,
                });
            } else
              found.set(channelKey(channel), {
                ...channel,
                identitySource: "7tv",
                identityId: identity.id,
                identityPlatformId: connection.id,
              });
          }
        }
      }),
    );
    const latest = new Map(
      (this.currentLibrary?.streamers || [])
        .flatMap((streamer) => streamer.channels)
        .map((channel) => [channelKey(channel), channel]),
    );
    return {
      channels: [...found.values()].map((channel) => {
        const prior = latest.get(channelKey(channel));
        return prior?.liveCheckedAt > (channel.liveCheckedAt || 0) ? { ...channel, ...prior } : channel;
      }),
      links: profileLinks,
    };
  }
  async loginPlayback(platform, parent) {
    if (platform !== "twitch") throw new Error("This platform does not need a separate playback sign-in.");
    await this.initialize();
    await this.twitchPlayback.login(parent);
    return this.snapshots().find((entry) => entry.platform === platform);
  }
  async resolveStream(platform, login, { interactive = true, parent, isCurrent = () => true } = {}) {
    const current = () => {
      if (!isCurrent()) throw Object.assign(new Error("Playback changed."), { code: "CANCELLED" });
    };
    current();
    login = validateChannelLogin(platform, login);
    if (platform === "kick") return this.kick.detail(login, true);
    if (platform === "twitch") {
      if (!this.twitch.user)
        throw Object.assign(new Error("Connect Twitch in Accounts before opening a stream."), {
          code: "TWITCH_PLAYBACK_LOGIN",
        });
      let playbackHeaders = await this.twitchPlayback.getPlaybackHeaders();
      current();
      const signIn = async (options) => {
        const result = await this.twitchPlayback.login(parent, options);
        current();
        if (!result.connected)
          throw Object.assign(
            new Error(result.error || "Twitch playback sign-in was closed. Try again to finish signing in."),
            { code: "TWITCH_PLAYBACK_LOGIN" },
          );
      };
      if (!playbackHeaders && interactive) {
        await signIn();
        current();
        playbackHeaders = await this.twitchPlayback.getPlaybackHeaders();
        current();
      }
      if (!playbackHeaders)
        throw Object.assign(new Error("Sign in for Twitch playback in Accounts, then retry the stream."), {
          code: "TWITCH_PLAYBACK_LOGIN",
        });
      const resolve = (headers) =>
        this.twitch.resolveStream(login, {
          playbackToken: headers.Authorization.slice(6),
          playbackHeaders: headers,
        });
      try {
        const stream = await resolve(playbackHeaders);
        current();
        return stream;
      } catch (error) {
        current();
        // Some Twitch sessions require a browser-generated integrity check.
        // Only an explicit opening/retry may launch that website window.
        if (!interactive || (error.code !== "TWITCH_PLAYBACK_LOGIN" && error.status !== 403)) throw error;
        await signIn({ channel: login });
        current();
        const verifiedHeaders = await this.twitchPlayback.getPlaybackHeaders();
        current();
        if (!verifiedHeaders?.["Client-Integrity"]) throw error;
        const stream = await resolve(verifiedHeaders);
        current();
        return stream;
      }
    }
    throw new Error("YouTube playback is not available yet.");
  }
  async chatHistory(platform, login) {
    validateChannelLogin(platform, login);
    if (platform === "kick") return this.kick.chatHistory(login);
    if (platform === "twitch") return { channelId: null, roomId: null, messages: [] };
    throw new Error("YouTube chat is not available yet.");
  }
  async sendChat(request) {
    validateChannelLogin(request.platform, request.channel);
    if (request.platform === "kick") return this.kick.send(request);
    if (request.platform === "twitch") return this.twitchChat.send(request);
    throw new Error("YouTube chat is not available yet.");
  }
  async chatEmotes(request) {
    validateChannelLogin(request.platform, request.channel);
    if (request.platform === "kick") return this.kick.emotes(request);
    if (request.platform === "twitch") return this.twitchChat.emotes(request);
    throw new Error("YouTube emotes are not available yet.");
  }
}
