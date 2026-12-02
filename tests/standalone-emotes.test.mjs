import test from "node:test";
import assert from "node:assert/strict";
import {
  applyEmoteCompletion,
  draftEmoteParts,
  emoteCompletion,
  emoteDisplayWidth,
  messageLinkParts,
  isWritingEmote,
  normalizeEmoteAliases,
  normalizeSevenTV,
} from "../standalone/shared/emotes.mjs";
import { chatMessageParts, normalizeChatMessage, readTwitchLine } from "../standalone/shared/chat.mjs";
import { createTwitchChatService } from "../standalone/main/services/twitch-chat.mjs";

const catalog = [
  { id: "25", name: "Kappa", platform: "twitch" },
  { id: "123", name: "WideSmile", platform: "kick" },
  { id: "seven", name: "WideDance", platform: "7tv" },
  { id: "subscriber", name: "Locked", platform: "kick", allowed: false },
  { id: "collision", name: "locked", platform: "7tv" },
];

test("colon completion closes aliases, follows arrow-selected candidate, and retains suffix/caret", () => {
  const range = emoteCompletion("hello :Wide", 11, catalog);
  assert.deepEqual(
    range.candidates.map((emote) => emote.name),
    ["WideSmile", "WideDance"],
  );
  assert.deepEqual(applyEmoteCompletion("hello :Wide", range, range.candidates[1], "kick"), {
    text: "hello :WideDance: ",
    caret: 18,
  });
  const existing = "hello :Wid: world";
  const inner = emoteCompletion(existing, 10, catalog);
  assert.deepEqual(applyEmoteCompletion(existing, inner, inner.candidates[0], "kick"), {
    text: "hello :WideSmile: world",
    caret: 17,
  });
  assert.equal(emoteCompletion("19:24", 5, catalog), null);
  assert.equal(emoteCompletion("https://foo", 11, catalog), null);
  assert.equal(emoteCompletion("word:Wide", 9, catalog), null);
  assert.equal(emoteCompletion(":Kappa:", 7, catalog), null);
  assert.equal(emoteCompletion(":Locked", 7, catalog), null);
  assert.equal(emoteCompletion("Kap", 3, catalog, { plain: true }).candidates[0].name, "Kappa");
  assert.equal(isWritingEmote(":Unknown", 8), true);
  assert.equal(isWritingEmote(":Kappa", 6), true);
  assert.equal(isWritingEmote(":Kappa:", 7), false);
  assert.equal(isWritingEmote("https://example.com/:Unknown", 27), false);
});

test("closed aliases validate permissions and send actual platform tokens without changing ordinary text", () => {
  const draft = ":kappa::WideDance: :Locked: :Unknown: https://site/:Kappa: 19:24 word:Kappa:";
  assert.equal(
    normalizeEmoteAliases(draft, catalog, "twitch"),
    "Kappa WideDance :Locked: :Unknown: https://site/:Kappa: 19:24 word:Kappa:",
  );
  assert.equal(normalizeEmoteAliases(":WideSmile: :WideDance:", catalog, "kick"), "[emote:123:WideSmile] WideDance");
  assert.deepEqual(
    draftEmoteParts(":Kappa: :locked: :Unknown:", catalog)
      .filter((part) => part.invalid)
      .map((part) => part.text),
    [":locked:", ":Unknown:"],
  );
  assert.equal(normalizeEmoteAliases(":locked:", catalog, "kick"), ":locked:");
  assert.deepEqual(draftEmoteParts("https://example.com/?query=:Unknown:", catalog), [
    { text: "https://example.com/?query=:Unknown:" },
  ]);
});

test("7TV aliases use animated file hosts, wide dimensions, and active/default zero-width flags", () => {
  const body = {
    emotes: [
      {
        id: "wide",
        name: "ChannelAlias",
        flags: 1,
        data: {
          name: "Original",
          animated: true,
          host: {
            url: "//cdn.7tv.app/emote/wide",
            files: [{ name: "2x.webp", width: 224, height: 56, frame_count: 8 }],
          },
        },
      },
      {
        id: "overlay",
        name: "Overlay",
        data: { flags: 256, host: { files: [{ name: "2x.avif", width: 56, height: 56 }] } },
      },
      { id: "unsafe", name: "Unsafe", data: { host: { url: "javascript:unsafe", files: [{ name: "2x.webp" }] } } },
    ],
  };
  const emotes = normalizeSevenTV(body);
  assert.deepEqual(Object.keys(emotes), ["ChannelAlias", "Overlay"]);
  assert.equal(emotes.ChannelAlias.image, "https://cdn.7tv.app/emote/wide/2x.webp");
  assert.equal(emotes.ChannelAlias.animated, true);
  assert.equal(emotes.ChannelAlias.overlay, true);
  assert.equal(emotes.Overlay.overlay, true);
  assert.equal(emoteDisplayWidth(emotes.ChannelAlias), 88);
  assert.equal(emoteDisplayWidth({}, 400, 100), 88);
  assert.equal(emoteDisplayWidth({}, 10000, 100), 150);
});

test("shared native ranges support a future YouTube adapter and Unicode offsets without treating it as Twitch IRC", () => {
  const row = normalizeChatMessage("youtube", {
    id: "future",
    text: "😀 Wide Overlay",
    emotes: "25:2-5",
    emoteRanges: [
      { id: "native", start: 2, end: 5, image: "https://yt3.ggpht.com/emote.webp", width: 200, height: 50 },
    ],
  });
  const parts = chatMessageParts(row, {
    Overlay: { image: "https://cdn.7tv.app/emote/overlay/2x.webp", overlay: true },
  });
  assert.equal(parts[0].text, "😀 ");
  assert.equal(parts[1].image, "https://yt3.ggpht.com/emote.webp");
  assert.equal(parts[1].width, 200);
  assert.equal(parts[1].overlays.length, 1);
  assert.deepEqual(chatMessageParts(normalizeChatMessage("youtube", { id: "plain", text: "Wide", emotes: "25:0-3" })), [
    { text: "Wide" },
  ]);
  const kick = normalizeChatMessage("kick", { id: "wide", text: "[emote:123:WideSmile]" });
  assert.equal(chatMessageParts(kick, {}, [{ id: "123", width: 224, height: 56 }])[0].width, 224);
});

test("shared content makes only safe HTTPS links actionable and leaves punctuation outside the link", () => {
  assert.deepEqual(
    messageLinkParts("See (https://example.com/path?q=1). and https://user:secret@example.com/ http://example.com/"),
    [
      { text: "See (" },
      { text: "https://example.com/path?q=1", url: "https://example.com/path?q=1" },
      { text: "). and https://user:secret@example.com/ http://example.com/" },
    ],
  );
});

test("Twitch announcements preserve their actual source and emote tags", () => {
  const packet = readTwitchLine(
    "@id=pin;msg-id=announcement;display-name=Moderator;user-id=7;tmi-sent-ts=1000;emotes=25:0-4 :moderator!mod@host USERNOTICE #channel :Kappa https://example.com/",
    "channel",
  );
  assert.equal(packet.event.kind, "announcement");
  assert.equal(packet.event.message.platform, "twitch");
  assert.equal(packet.event.message.channel, "channel");
  assert.equal(packet.event.message.name, "Moderator");
  assert.equal(
    chatMessageParts(packet.event.message)[0].image,
    "https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/2.0",
  );
});

test("available Twitch catalog keeps animated default URLs and paged user entitlements", async () => {
  const calls = [];
  const service = createTwitchChatService({
    twitch: {
      user: { id: "sender" },
      lookup: async () => ({ id: "owner" }),
      request: async (endpoint, params) => {
        calls.push([endpoint, params]);
        if (endpoint.endsWith("global")) return { data: [{ id: "25", name: "Kappa", format: ["static"] }] };
        return params.after
          ? { data: [{ id: "animated", name: "Animated", format: ["static", "animated"] }] }
          : { data: [], pagination: { cursor: "next" } };
      },
    },
  });
  const result = await service.emotes({ channel: "channel" });
  assert.equal(result[1].animated, true);
  assert.match(result[1].image, /\/default\/dark\/2\.0$/);
  assert.equal(calls.length, 3);
});

test("native catalog codes render when history omits ranges, with native precedence and exact word boundaries", () => {
  const native = [
    { id: "25", name: "Kappa", image: "https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/2.0" },
    {
      id: "123",
      name: "WideSmile",
      image: "https://files.kick.com/emotes/123/fullsize",
      allowed: false,
      width: 224,
      height: 56,
    },
  ];
  const row = normalizeChatMessage("kick", { id: "history", text: "Kappa WideSmile Kappa-ish kappa" });
  const parts = chatMessageParts(row, { Kappa: { image: "https://cdn.7tv.app/emote/collision/2x.webp" } }, native);
  assert.equal(parts[0].image, native[0].image);
  assert.equal(parts[2].image, native[1].image);
  assert.equal(parts[2].width, 224);
  assert.equal(parts.at(-1).text, " Kappa-ish kappa");
  assert.equal(chatMessageParts({ ...row, text: "[emote:123:WideSmile]" }, {}, native)[0].width, 224);
});

test("one unavailable Twitch catalog does not suppress successfully loaded global emotes", async () => {
  const service = createTwitchChatService({
    twitch: {
      user: { id: "sender" },
      lookup: async () => ({ id: "owner" }),
      request: async (endpoint) => {
        if (endpoint.endsWith("global")) return { data: [{ id: "25", name: "Kappa" }] };
        throw new Error("User emotes temporarily unavailable");
      },
    },
  });
  const result = await service.emotes({ channel: "channel" });
  assert.equal(result.length, 1);
  assert.equal(result[0].name, "Kappa");
});
