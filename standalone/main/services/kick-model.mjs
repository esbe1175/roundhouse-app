import { normalizePlatformChannel, platformImage, refreshLiveThumbnail } from "../../shared/platforms.mjs";
import { normalizeChatReply } from "../../shared/chat.mjs";

const imageURL = (value) =>
  typeof value === "string" ? platformImage(value) : platformImage(value?.url) || platformImage(value?.src);

export function kickChannel(raw) {
  if (!raw || typeof raw !== "object") throw new Error("Kick returned an unfamiliar channel.");
  const row = raw.channel || raw;
  const live = row.livestream || raw.livestream || row.stream || raw.stream;
  const slug = row.slug || row.channel_slug;
  const ended = [live?.ended_at, live?.end_time, live?.finished_at].some(
    (value) => value !== undefined && value !== null && value !== "",
  );
  const isLive = !ended && (row.is_live ?? live?.is_live ?? !!live) === true;
  const preview =
    imageURL(live?.thumbnail) ||
    imageURL(live?.thumbnail_url) ||
    imageURL(row.thumbnail) ||
    imageURL(row.thumbnail_url);
  const poster =
    imageURL(row.offline_banner_image) ||
    imageURL(row.offline_banner) ||
    imageURL(row.banner_picture) ||
    imageURL(row.banner_image);
  return {
    ...normalizePlatformChannel("kick", {
      // Kick's following response omits its remote ID for some offline channels.
      // A canonical login remains stable across online/offline response shapes.
      id: slug,
      login: slug,
      name: row.user?.username || row.user_username || row.username || slug,
      avatar: row.user?.profile_pic || row.profile_picture,
      isLive,
      liveThumbnail: isLive ? refreshLiveThumbnail(preview) : null,
      offlineThumbnail: poster || (!isLive ? preview : null),
      title: live?.session_title || live?.title || row.session_title || row.stream_title || "",
      category: live?.categories?.[0]?.name || live?.category?.name || row.category?.name || row.category_name || "",
      viewers:
        (row.show_view_count ?? live?.show_view_count) === false
          ? null
          : (live?.viewer_count ?? row.viewer_count ?? null),
      startedAt: live?.started_at || live?.created_at || live?.start_time || null,
    }),
    channelId: row.id || row.channel_id || null,
    userId: row.user?.id || row.user_id || null,
    roomId: row.chatroom?.id || null,
  };
}

export function mergeKickMetadata(prior, detail) {
  // Follow pages can retain the previous broadcast after it ends. A checked
  // channel response must be allowed to clear that stale live flag.
  return {
    ...prior,
    ...detail,
    avatar: detail.avatar || prior.avatar,
    userId: detail.userId || prior.userId,
    channelId: detail.channelId || prior.channelId,
    liveThumbnail: detail.isLive ? detail.liveThumbnail || prior.liveThumbnail : null,
    offlineThumbnail: detail.offlineThumbnail || prior.offlineThumbnail,
    thumbnail: detail.isLive
      ? detail.liveThumbnail || prior.liveThumbnail || detail.offlineThumbnail || prior.offlineThumbnail
      : detail.offlineThumbnail || prior.offlineThumbnail,
    viewers: prior.viewers === null ? null : detail.viewers,
    metadataStale: false,
  };
}

export function kickFollowPage(body, previous) {
  const rows = [body, body?.channels, body?.data, body?.data?.channels, body?.data?.data].find(Array.isArray);
  if (!rows) throw new Error("Kick returned an unfamiliar following list.");
  let next = body.next_page_url || body.links?.next || body.data?.next_page_url || null;
  const cursor = body.nextCursor ?? body.data?.nextCursor;
  if (!next && cursor !== undefined && cursor !== null) {
    if (!["string", "number"].includes(typeof cursor) || !String(cursor).length)
      throw new Error("Invalid Kick follow cursor.");
    const url = new URL(previous);
    url.searchParams.set("cursor", String(cursor));
    next = url.href;
  }
  const pages = body.meta || body.data?.meta || body;
  if (!next && pages.current_page < pages.last_page) {
    const url = new URL(previous);
    url.searchParams.set("page", String(pages.current_page + 1));
    next = url.href;
  }
  if (next) {
    const url = new URL(next, previous);
    if (
      url.origin !== "https://kick.com" ||
      url.pathname !== "/api/v2/channels/followed-page" ||
      url.username ||
      url.password
    )
      throw new Error("Kick returned an invalid follow page.");
    next = url.href;
  }
  return { channels: rows.map(kickChannel), next };
}

export function kickMessage(row) {
  if (!row || row.id === undefined || typeof row.content !== "string") return null;
  const sender = row.sender || row.user || {};
  return {
    id: String(row.id),
    platform: "kick",
    userId: String(sender.id || row.user_id || ""),
    login: String(sender.login || sender.username || row.username || "").toLowerCase(),
    name: String(sender.username || row.username || "Viewer"),
    color: sender.identity?.color || sender.color || null,
    text: row.content,
    timestamp: row.created_at || row.timestamp || new Date().toISOString(),
    badges: sender.identity?.badges || [],
    replyTo: normalizeChatReply(row),
  };
}

export function kickParticipants(body) {
  const participants = new Map();
  for (const role of ["moderators", "vips", "ogs", "bots", "chatters"]) {
    const rows = body?.data?.[role];
    if (!Array.isArray(rows)) continue;
    for (const row of rows.slice(0, 1000)) {
      if (typeof row?.slug !== "string" || !/^[a-z0-9_-]{1,100}$/i.test(row.slug)) continue;
      const login = row.slug.toLowerCase();
      if (participants.has(login)) continue;
      const name = typeof row.username === "string" ? row.username.slice(0, 100).trim() : "";
      participants.set(login, { login, name: name || login });
      if (participants.size === 1000) return [...participants.values()];
    }
  }
  return [...participants.values()];
}

export function kickEmotes(body, subscriber = false) {
  const sets = Array.isArray(body) ? body : body?.data;
  if (!Array.isArray(sets)) throw new Error("Kick returned unfamiliar emotes.");
  const result = new Map();
  for (const set of sets)
    for (const emote of set.emotes || []) {
      const id = String(emote.id || "");
      if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id) || typeof emote.name !== "string") continue;
      result.set(id, {
        id,
        name: emote.name,
        platform: "kick",
        image: `https://files.kick.com/emotes/${id}/fullsize`,
        ...(Number.isFinite(emote.width) && Number.isFinite(emote.height) && emote.width > 0 && emote.height > 0
          ? { width: emote.width, height: emote.height }
          : {}),
        animated: !!emote.animated,
        allowed: !emote.subscribers_only || subscriber,
        subscriberOnly: !!emote.subscribers_only,
      });
    }
  return [...result.values()];
}
