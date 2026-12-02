import { validateChatReplyTarget } from "../../shared/platforms.mjs";

const CHANNEL = /^[a-z0-9_]{1,25}$/;
const EMOTE_ID = /^[a-zA-Z0-9_-]{1,100}$/;
const CACHE_MS = 5 * 60 * 1000;

export function validateTwitchChat({ platform, channel, content, replyTo } = {}) {
  if (platform !== undefined && platform !== "twitch") throw new Error("Invalid Twitch destination.");
  if (typeof channel !== "string" || !CHANNEL.test(channel)) throw new Error("Invalid Twitch channel.");
  if (typeof content !== "string" || !content.trim() || Array.from(content).length > 500)
    throw new Error("Twitch messages must contain between 1 and 500 characters.");
  if (
    [...content].some((character) => {
      const code = character.codePointAt(0);
      return (code < 32 && ![9, 10, 13].includes(code)) || code === 127;
    })
  )
    throw new Error("Invalid chat characters.");
  const target = validateChatReplyTarget("twitch", channel, replyTo);
  return { channel, content: content.trim(), ...(target ? { replyId: target.id } : {}) };
}

function normalizeEmote(emote) {
  if (!EMOTE_ID.test(emote?.id || "") || typeof emote.name !== "string" || !emote.name || emote.name.length > 100)
    return null;
  return {
    id: emote.id,
    name: emote.name,
    platform: "twitch",
    image: `https://static-cdn.jtvnw.net/emoticons/v2/${emote.id}/default/dark/2.0`,
    animated: emote.format?.includes("animated") || false,
  };
}

// Only this main-process service knows the authenticated sender. Never retry a
// chat write: a lost response must not cause duplicate messages.
export function createTwitchChatService({ twitch }) {
  const emoteCache = new Map();
  const pending = new Set();
  return {
    async send(input) {
      const { channel, content, replyId } = validateTwitchChat(input);
      const sender = twitch.user;
      if (!sender?.id) throw new Error("Link Twitch to send messages.");
      if (pending.has(sender.id)) throw new Error("Your previous message is still sending.");
      pending.add(sender.id);
      try {
        const broadcaster = await twitch.lookup(channel);
        if (!broadcaster?.id) throw new Error("Twitch channel not found.");
        if (twitch.user?.id !== sender.id)
          throw new Error("Your Twitch account changed. Review the draft before sending again.");
        const response = await twitch.request(
          "chat/messages",
          {},
          {
            method: "POST",
            body: {
              broadcaster_id: broadcaster.id,
              sender_id: sender.id,
              message: content,
              ...(replyId ? { reply_parent_message_id: replyId } : {}),
            },
          },
        );
        const result = response?.data?.[0];
        if (!result?.is_sent) throw new Error(result?.drop_reason?.message || "Twitch did not accept this message.");
        return { sent: true, id: result.message_id };
      } finally {
        pending.delete(sender.id);
      }
    },
    async emotes({ channel } = {}) {
      if (typeof channel !== "string" || !CHANNEL.test(channel)) throw new Error("Invalid Twitch channel.");
      const user = twitch.user;
      if (!user?.id) return [];
      const key = `${user.id}:${channel}`;
      const cached = emoteCache.get(key);
      if (cached && Date.now() - cached.time < CACHE_MS) return cached.promise;
      const promise = (async () => {
        const broadcaster = await twitch.lookup(channel);
        if (!broadcaster?.id) return [];
        const results = await Promise.allSettled([
          twitch.request("chat/emotes/global"),
          (async () => {
            const list = [];
            const cursors = new Set();
            let after;
            do {
              const page = await twitch.request("chat/emotes/user", {
                user_id: user.id,
                broadcaster_id: broadcaster.id,
                ...(after ? { after } : {}),
              });
              list.push(...(page?.data || []));
              after = page?.pagination?.cursor;
              if (cursors.has(after)) break;
              cursors.add(after);
            } while (after && list.length < 10000);
            return list;
          })(),
        ]);
        if (results.every((result) => result.status === "rejected")) throw results[0].reason;
        const global = results[0].status === "fulfilled" ? results[0].value?.data || [] : [];
        const available = results[1].status === "fulfilled" ? results[1].value : [];
        const normalized = new Map();
        for (const item of [...global, ...available]) {
          const emote = normalizeEmote(item);
          if (emote) normalized.set(emote.name, emote);
        }
        return [...normalized.values()];
      })();
      emoteCache.set(key, { time: Date.now(), promise });
      if (emoteCache.size > 100) emoteCache.delete(emoteCache.keys().next().value);
      promise.catch(() => {
        if (emoteCache.get(key)?.promise === promise) emoteCache.delete(key);
      });
      return promise;
    },
  };
}
