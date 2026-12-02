import { jsonRequest } from "./platform-http.mjs";
import { normalizeSevenTvIdentity, platformIdentityId } from "../../shared/creator-identities.mjs";
import { SEVEN_TV_TIMEOUT_MS } from "../../shared/seventv.mjs";

const FRESH_MS = 6 * 60 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;
const LIMIT = 3000;
const BATCH_SIZE = 8;
const MAX_REQUESTS = 2;
const QUERY_URL = "https://api.7tv.app/v4/gql";

export class SevenTvIdentities {
  constructor({ request = jsonRequest, now = Date.now, store } = {}) {
    this.request = request;
    this.now = now;
    this.store = store;
    this.cache = new Map();
    this.pending = new Map();
    this.running = 0;
    this.queue = [];
    this.scheduled = false;
    this.retryAt = 0;
    this.error = null;
    this.revision = 0;
    const saved = store?.get("creatorIdentities");
    for (const row of (Array.isArray(saved) ? saved : []).slice(-LIMIT)) {
      try {
        const [platform, id] = row.key.split(":");
        const identity =
          row.identity &&
          normalizeSevenTvIdentity(
            {
              id,
              platform: platform.toUpperCase(),
              user: {
                id: row.identity.id,
                connections: row.identity.connections.map((connection) => ({
                  ...connection,
                  platform: connection.platform.toUpperCase(),
                  username: connection.login,
                  display_name: connection.name,
                })),
              },
            },
            platform,
            id,
          );
        if (Number.isFinite(row.checkedAt) && platformIdentityId(platform, id))
          this.cache.set(row.key, { identity, checkedAt: row.checkedAt, retryAt: 0 });
      } catch {
        /* Ignore malformed public cache entries. */
      }
    }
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
      this.store?.set(
        "creatorIdentities",
        [...this.cache].map(([key, row]) => ({ key, identity: row.identity, checkedAt: row.checkedAt })),
      );
      this.dirty = false;
    } catch {
      /* Verified in-memory links survive a temporarily unwritable cache. */
    }
  }
  trim() {
    while (this.cache.size > LIMIT) this.cache.delete(this.cache.keys().next().value);
  }
  cached(platform, rawId) {
    const id = platformIdentityId(platform, rawId);
    return id ? this.cache.get(`${platform}:${id}`)?.identity || null : null;
  }
  async lookup(platform, rawId) {
    const id = platformIdentityId(platform, rawId);
    if (!id) return null;
    const key = `${platform}:${id}`;
    const cached = this.cache.get(key);
    if (this.fresh(cached) || this.retryAt > this.now()) return cached?.identity || null;
    if (this.pending.has(key)) return this.pending.get(key);
    const promise = new Promise((resolve) => this.queue.push({ key, platform, id, resolve }));
    this.pending.set(key, promise);
    if (!this.scheduled) {
      this.scheduled = true;
      queueMicrotask(() => {
        this.scheduled = false;
        this.drain();
      });
    }
    try {
      return await promise;
    } finally {
      this.pending.delete(key);
    }
  }

  fresh(row) {
    return row && (this.now() - row.checkedAt < FRESH_MS || row.retryAt > this.now());
  }

  drain() {
    while (this.running < MAX_REQUESTS && this.queue.length) {
      const batch = [];
      while (this.queue.length && batch.length < BATCH_SIZE) {
        const entry = this.queue.shift();
        const cached = this.cache.get(entry.key);
        if (this.fresh(cached) || this.retryAt > this.now()) entry.resolve(cached?.identity || null);
        else batch.push(entry);
      }
      if (!batch.length) break;
      this.running++;
      void this.refresh(batch).finally(() => {
        this.running--;
        this.drain();
      });
    }
  }

  async refresh(batch) {
    try {
      // Request only the fields needed to verify links. Aliases keep missing or
      // failed accounts independent without downloading their emote catalogs.
      const fields = batch.map(({ platform, id }, index) => {
        const provider = platform === "youtube" ? "GOOGLE" : platform.toUpperCase();
        return `r${index}: userByConnection(platform: ${provider}, platformId: ${JSON.stringify(id)}) {
          id connections { platform id: platformId username: platformUsername display_name: platformDisplayName }
        }`;
      });
      const body = await this.request(
        QUERY_URL,
        {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/json" },
          body: JSON.stringify({ query: `query { users { ${fields.join("\n")} } }` }),
          credentials: "omit",
          timeoutMs: SEVEN_TV_TIMEOUT_MS,
        },
        "7TV",
      );
      const users = body?.data?.users;
      const failed = new Set();
      for (const error of body?.errors ?? []) {
        const path = error?.path;
        if (!Array.isArray(path) || path[0] !== "users" || !/^r\d+$/.test(path[1]))
          throw new Error("7TV could not run the link query.");
        failed.add(path[1]);
      }
      let answered = false;
      const results = batch.map((entry, index) => {
        const alias = `r${index}`;
        const user = failed.has(alias) ? undefined : users?.[alias];
        try {
          const identity = user === null ? this.retain(entry.key, true) : this.verify(entry, user);
          answered = true;
          return identity;
        } catch {
          return this.retain(entry.key, false);
        }
      });
      if (!answered) throw new Error("7TV did not return any usable link results.");
      if (this.retryAt <= this.now()) this.error = null;
      batch.forEach((entry, index) => entry.resolve(results[index]));
    } catch {
      // Pause the whole provider after a failed request. Other library batches
      // can continue with saved links without sending more requests into an outage.
      this.retryAt = this.now() + RETRY_MS;
      this.error = [...this.cache.values()].some((row) => row.identity)
        ? "7TV link refresh is paused. Using saved links."
        : "7TV links are temporarily unavailable. Retrying in the background.";
      for (const entry of batch) entry.resolve(this.cache.get(entry.key)?.identity || null);
    }
  }

  retain(key, missing) {
    const current = this.cache.get(key);
    if (this.fresh(current)) return current.identity;
    const now = this.now();
    if (missing && !current?.identity) {
      this.cache.set(key, { identity: null, checkedAt: now, retryAt: 0 });
      this.persist();
    } else {
      // A missing or failed result cannot invalidate a verified connection.
      this.cache.set(key, {
        identity: current?.identity || null,
        checkedAt: current?.checkedAt ?? now - FRESH_MS,
        retryAt: now + RETRY_MS,
      });
    }
    this.trim();
    return current?.identity || null;
  }

  verify({ key, platform, id }, user) {
    const identity = normalizeSevenTvIdentity({ id, platform: platform.toUpperCase(), user }, platform, id);
    const now = this.now();
    for (const connection of identity.connections) {
      const connectionKey = `${connection.platform}:${connection.id}`;
      const current = this.cache.get(connectionKey);
      if (
        connectionKey !== key &&
        current?.identity &&
        current.identity.id !== identity.id &&
        now - current.checkedAt < FRESH_MS
      )
        return this.retain(key, false);
    }
    const currentKeys = new Set(identity.connections.map((connection) => `${connection.platform}:${connection.id}`));
    // A connected account can move between 7TV profiles. Remove stale
    // references to it in the former profile.
    for (const [priorKey, row] of this.cache) {
      if (!row.identity) continue;
      if (row.identity.id === identity.id) {
        if (!currentKeys.has(priorKey)) this.cache.set(priorKey, { identity: null, checkedAt: now, retryAt: 0 });
        continue;
      }
      const remaining = row.identity.connections.filter(
        (connection) => !currentKeys.has(`${connection.platform}:${connection.id}`),
      );
      if (remaining.length !== row.identity.connections.length)
        this.cache.set(priorKey, {
          ...row,
          identity: remaining.some((connection) => `${connection.platform}:${connection.id}` === priorKey)
            ? { ...row.identity, connections: remaining }
            : null,
        });
    }
    for (const connection of identity.connections)
      this.cache.set(`${connection.platform}:${connection.id}`, { identity, checkedAt: now, retryAt: 0 });
    this.trim();
    this.revision++;
    this.persist();
    return identity;
  }
}
