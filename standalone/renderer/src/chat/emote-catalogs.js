import { normalizeSevenTV } from "../../../shared/emotes.mjs";
import { SEVEN_TV_TIMEOUT_MS } from "../../../shared/seventv.mjs";

const CACHE_MS = 5 * 60 * 1000;
const SET_ID = /^[a-zA-Z0-9_-]{1,100}$/;
const EMPTY_CATALOG = Object.freeze({});

// Public catalogs are shared by all active rooms. An unavailable provider must
// not hold up either chat or another provider's emotes.
export function createSevenTVLoader(request = (...args) => fetch(...args)) {
  const cache = new Map();
  const get = (path) => {
    const previous = cache.get(path);
    if (previous && Date.now() - previous.time < CACHE_MS) return previous.promise;
    const entry = { time: Date.now(), promise: null };
    cache.set(path, entry);
    entry.promise = (async () => {
      try {
        const response = await request(`https://7tv.io/v3/${path}`, {
          credentials: "omit",
          signal: AbortSignal.timeout(SEVEN_TV_TIMEOUT_MS),
        });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error("Emote catalog unavailable");
        return await response.json();
      } catch {
        // Preserve an earlier successful catalog, but let the next metadata
        // refresh retry a transient failure rather than caching an empty set.
        if (cache.get(path) === entry) {
          if (previous) cache.set(path, previous);
          else cache.delete(path);
        }
        return previous ? previous.promise : undefined;
      }
    })();
    if (cache.size > 250) cache.delete(cache.keys().next().value);
    return entry.promise;
  };
  return async (platform, id) => {
    const identity = String(id || "");
    const valid =
      platform === "youtube"
        ? /^UC[a-zA-Z0-9_-]{22}$/.test(identity)
        : ["kick", "twitch"].includes(platform) && /^\d+$/.test(identity);
    if (!["kick", "twitch", "youtube"].includes(platform)) return EMPTY_CATALOG;
    const [global, connection] = await Promise.all([
      get("emote-sets/global"),
      valid ? get(`users/${platform}/${identity}`) : null,
    ]);
    let channel = connection?.emote_set;
    if (!Array.isArray(channel?.emotes) && SET_ID.test(connection?.emote_set_id || ""))
      channel = await get(`emote-sets/${connection.emote_set_id}`);
    if (global === undefined && (connection === undefined || channel === undefined)) return undefined;
    return { ...normalizeSevenTV(global), ...normalizeSevenTV(channel) };
  };
}

export const loadSevenTV = createSevenTVLoader();
