import { channelKey, normalizePlatformChannel, PLATFORM_REGISTRY } from "../../shared/platforms.mjs";
import { platformIdentityId } from "../../shared/creator-identities.mjs";
import { creatorSpecificContacts, profilesShareCreatorContact } from "./creator-profile.mjs";

const FRESH_MS = 6 * 3600000;
const RETRY_MS = 5 * 60000;
const LIMIT = 2000;
export const profileEdgeKey = (origin, target) => [origin, target].sort().join("+");
const publicChannel = (channel, id) => ({
  ...normalizePlatformChannel(channel.platform, channel),
  ...(channel.platform === "kick" ? { userId: id } : {}),
  ...(channel.metadataStale === true ? { metadataStale: true } : {}),
});

export class ProfileConnections {
  constructor({ profile, lookup, compatible = async () => true, store, now = Date.now }) {
    Object.assign(this, { profile, lookup, compatible, store, now });
    this.cache = new Map();
    this.pending = new Map();
    this.latest = new Map();
    this.revision = 0;
    const saved = store?.get("profileConnections");
    for (const row of (Array.isArray(saved) ? saved : []).slice(-LIMIT)) {
      try {
        if (
          !/^(kick|twitch):[a-zA-Z0-9_-]{1,100}$/.test(row.key) ||
          !platformIdentityId(row.key.split(":")[0], row.originId) ||
          !Number.isFinite(row.checkedAt) ||
          !Array.isArray(row.connections) ||
          row.connections.length > 16
        )
          continue;
        const connections = row.connections.map((connection) => {
          if (
            !["profile_url", "verified_contact"].includes(connection.proof) ||
            !platformIdentityId(connection.channel.platform, connection.platformId)
          )
            throw new Error("Invalid profile connection.");
          return {
            channel: publicChannel(connection.channel, connection.platformId),
            platformId: connection.platformId,
            originPlatformId: row.originId,
            proof: connection.proof,
          };
        });
        this.cache.set(row.key, { originId: row.originId, checkedAt: row.checkedAt, connections, retryAt: 0 });
      } catch {
        /* Ignore malformed public connection metadata. */
      }
    }
  }
  cachedRow(channel) {
    const row = this.cache.get(channelKey(channel));
    const expected = platformIdentityId(
      channel.platform,
      channel[PLATFORM_REGISTRY.find((platform) => platform.id === channel.platform)?.creatorIdentity?.idField],
    );
    return row && expected && row.originId === expected ? row : null;
  }
  cached(channel) {
    return this.cachedRow(channel)?.connections || [];
  }
  persist() {
    if (!this.store) return;
    this.dirty = true;
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => this.flush(), 250);
    this.persistTimer.unref?.();
  }
  flush() {
    clearTimeout(this.persistTimer);
    this.persistTimer = null;
    if (!this.dirty) return;
    try {
      this.store.set(
        "profileConnections",
        [...this.cache].map(([key, row]) => ({
          key,
          originId: row.originId,
          checkedAt: row.checkedAt,
          connections: row.connections,
        })),
      );
      this.dirty = false;
    } catch {
      /* Temporary cache-write failure does not discard matches. */
    }
  }
  trim() {
    while (this.cache.size > LIMIT) {
      const key = this.cache.keys().next().value;
      this.cache.delete(key);
      this.latest.delete(key);
    }
    while (this.latest.size > LIMIT) this.latest.delete(this.latest.keys().next().value);
  }
  async discover(channel, missingPlatforms) {
    const key = channelKey(channel),
      cached = this.cachedRow(channel);
    if (cached && (this.now() - cached.checkedAt < FRESH_MS || cached.retryAt > this.now()))
      return cached.connections.filter((row) => missingPlatforms.includes(row.channel.platform));
    const expectedId = platformIdentityId(
      channel.platform,
      channel[PLATFORM_REGISTRY.find((platform) => platform.id === channel.platform)?.creatorIdentity?.idField],
    );
    const pendingKey = `${key}:${expectedId || "unknown"}`;
    if (this.pending.has(pendingKey)) return this.pending.get(pendingKey);
    const request = {};
    this.latest.set(key, request);
    this.trim();
    let originId = cached?.originId || expectedId;
    const task = (async () => {
      try {
        const origin = await this.profile(channel.platform, channel.login);
        const expected = platformIdentityId(
          channel.platform,
          channel[PLATFORM_REGISTRY.find((row) => row.id === channel.platform)?.creatorIdentity?.idField],
        );
        if (
          origin.platform !== channel.platform ||
          origin.login !== channel.login ||
          (expected && origin.id !== expected)
        )
          throw Object.assign(new Error("The creator profile changed identity."), { code: "PROFILE_ID_CHANGED" });
        originId = origin.id;
        const candidates = origin.links
          .filter((link) => missingPlatforms.includes(link.platform))
          .map((link) => ({ ...link, proof: "profile_url" }));
        if (origin.verified && creatorSpecificContacts(origin).size)
          for (const platform of missingPlatforms) {
            if (!candidates.some((row) => row.platform === platform))
              candidates.push({ platform, login: origin.login, proof: "verified_contact" });
          }
        const connections = [];
        let failed = false;
        for (const candidate of candidates.slice(0, 16)) {
          try {
            let target = await this.lookup(candidate.platform, candidate.login);
            if (target.platform !== candidate.platform || target.login !== candidate.login) continue;
            let id = platformIdentityId(
              target.platform,
              target[PLATFORM_REGISTRY.find((row) => row.id === target.platform)?.creatorIdentity?.idField],
            );
            if (candidate.proof === "verified_contact" || !id) {
              const targetProfile = await this.profile(candidate.platform, candidate.login);
              if (
                targetProfile.platform !== candidate.platform ||
                targetProfile.login !== candidate.login ||
                (id && id !== targetProfile.id)
              )
                continue;
              id = targetProfile.id;
              if (candidate.proof === "verified_contact" && !profilesShareCreatorContact(origin, targetProfile))
                continue;
            }
            if (!id || !(await this.compatible(origin, { platform: target.platform, id }))) continue;
            target = publicChannel(target, id);
            if (connections.some((row) => channelKey(row.channel) === channelKey(target))) continue;
            connections.push({ channel: target, platformId: id, originPlatformId: origin.id, proof: candidate.proof });
          } catch (error) {
            if (error.status !== 404) {
              failed = true;
              for (const previous of cached?.connections || [])
                if (
                  previous.channel.platform === candidate.platform &&
                  previous.channel.login === candidate.login &&
                  !connections.some((row) => channelKey(row.channel) === channelKey(previous.channel))
                )
                  connections.push(previous);
            }
          }
        }
        if (this.latest.get(key) !== request) return connections;
        this.cache.set(key, {
          originId,
          connections,
          checkedAt: failed ? this.now() - FRESH_MS : this.now(),
          retryAt: failed ? this.now() + RETRY_MS : 0,
        });
        this.trim();
        this.revision++;
        this.persist();
        return connections;
      } catch (error) {
        if (this.latest.get(key) !== request) return [];
        if (error.code === "PROFILE_ID_CHANGED") {
          this.cache.delete(key);
          this.revision++;
          this.persist();
          return [];
        }
        this.cache.set(key, {
          originId,
          connections: cached?.connections || [],
          checkedAt: cached?.checkedAt ?? this.now() - FRESH_MS,
          retryAt: this.now() + RETRY_MS,
        });
        this.trim();
        return cached?.connections || [];
      }
    })();
    this.pending.set(pendingKey, task);
    try {
      return await task;
    } finally {
      this.pending.delete(pendingKey);
    }
  }
}
