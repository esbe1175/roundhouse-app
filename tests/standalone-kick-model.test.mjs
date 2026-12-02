import { test } from "node:test";
import assert from "node:assert/strict";
import {
  kickChannel,
  kickFollowPage,
  kickMessage,
  kickEmotes,
  kickParticipants,
} from "../standalone/main/services/kick-model.mjs";

test("Kick active chatters keep only validated login and display information", () => {
  assert.deepEqual(
    kickParticipants({
      data: {
        moderators: [{ slug: "FixtureMod", username: "Fixture Mod", profile_picture: "https://example.com/avatar" }],
        chatters: [{ slug: "fixturemod" }, { slug: "quiet_reader" }, { slug: "invalid/" }],
        total_count: 7,
      },
    }),
    [
      { login: "fixturemod", name: "Fixture Mod" },
      { login: "quiet_reader", name: "quiet_reader" },
    ],
  );
});

test("own Kick normalization recognizes follows and live details without revealing hidden viewers", () => {
  const channel = kickChannel({
    channel_slug: "creator",
    is_live: true,
    user_username: "Creator",
    viewer_count: 99,
    show_view_count: false,
    banner_picture: "https://images.example/kick.jpg",
  });
  assert.equal(channel.isLive, true);
  assert.equal(channel.viewers, null);
  assert.equal(channel.thumbnail, "https://images.example/kick.jpg");
  assert.equal(channel.liveThumbnail, null);
  assert.equal(channel.offlineThumbnail, channel.thumbnail);
  assert.equal(channel.platform, "kick");
  assert.equal(channel.id, "creator");
  const resolved = kickChannel({
    id: 42,
    slug: "creator",
    user: { id: 99 },
    chatroom: { id: 43 },
    livestream: { is_live: true },
  });
  assert.equal(resolved.id, channel.id);
  assert.equal(resolved.channelId, 42);
  assert.equal(resolved.userId, 99);
  assert.equal(resolved.roomId, 43);
  assert.equal(kickChannel({ slug: "creator", livestream: null }).isLive, false);
  assert.throws(() => kickChannel({ slug: "../other" }), /channel/);
});

test("Kick previews and channel posters stay distinct across live response shapes", () => {
  const poster = "https://images.example/poster.jpg";
  for (const thumbnail of [
    "https://images.example/live.jpg",
    { url: "https://images.example/live.jpg" },
    { src: "https://images.example/live.jpg" },
  ]) {
    const channel = kickChannel({ slug: "creator", banner_picture: poster, livestream: { is_live: true, thumbnail } });
    assert.equal(new URL(channel.liveThumbnail).pathname, "/live.jpg");
    assert.match(new URL(channel.liveThumbnail).searchParams.get("_roundhouse"), /^\d+$/);
    assert.equal(channel.thumbnail, channel.liveThumbnail);
    assert.equal(channel.offlineThumbnail, poster);
  }
  const missing = kickChannel({ slug: "creator", banner_picture: poster, livestream: { is_live: true } });
  assert.equal(missing.liveThumbnail, null);
  assert.equal(missing.thumbnail, poster);
  const offline = kickChannel({
    slug: "creator",
    banner_picture: poster,
    livestream: { is_live: false, thumbnail: "https://images.example/old-preview.jpg" },
  });
  assert.equal(offline.liveThumbnail, null);
  assert.equal(offline.thumbnail, poster);
  assert.equal(new URL(offline.thumbnail).searchParams.has("_roundhouse"), false);
  const alternate = kickChannel({
    slug: "creator",
    banner_picture: "http://images.example/unsafe-poster.jpg",
    banner_image: { url: poster },
    livestream: {
      is_live: true,
      thumbnail: { url: "http://images.example/unsafe-preview.jpg", src: "https://images.example/alternate-live.jpg" },
    },
  });
  assert.equal(new URL(alternate.liveThumbnail).pathname, "/alternate-live.jpg");
  assert.equal(alternate.offlineThumbnail, poster);
});

test("Kick documented stream metadata supports direct preview URLs without treating the banner as live", () => {
  const channel = kickChannel({
    slug: "creator",
    banner_picture: "https://images.example/banner.jpg",
    stream_title: "Current stream",
    category: { name: "Games" },
    stream: { is_live: true, thumbnail: "https://images.example/current.webp", start_time: "2026-10-07T12:00:00Z" },
  });
  assert.equal(channel.isLive, true);
  assert.equal(new URL(channel.liveThumbnail).pathname, "/current.webp");
  assert.equal(channel.title, "Current stream");
  assert.equal(channel.category, "Games");
  assert.equal(channel.startedAt, "2026-10-07T12:00:00Z");
});

test("ended Kick broadcast records never count as current live streams", () => {
  for (const field of ["ended_at", "end_time", "finished_at"]) {
    const channel = kickChannel({
      slug: "creator",
      stream: { is_live: true, [field]: "2026-10-07T13:00:00Z", title: "Previous broadcast" },
    });
    assert.equal(channel.isLive, false);
    assert.equal(channel.liveThumbnail, null);
  }
});

test("own Kick pagination honors cursor zero and confines remote follow pages to Kick", () => {
  const initial = "https://kick.com/api/v2/channels/followed-page";
  const page = kickFollowPage({ channels: [{ channel_slug: "creator" }], nextCursor: 0 }, initial);
  assert.equal(new URL(page.next).searchParams.get("cursor"), "0");
  assert.throws(
    () => kickFollowPage({ channels: [], next_page_url: "https://evil.example/follows" }, initial),
    /invalid/,
  );
  assert.throws(() => kickFollowPage({ channels: [null] }, initial), /unfamiliar/);
  assert.throws(() => kickFollowPage({ error: "failed" }, initial), /unfamiliar/);
});

test("own Kick chat history preserves platform identity, replies and native emote text", () => {
  const message = kickMessage({
    id: "message",
    content: "Hi [emote:12:Smile]",
    sender: { id: 4, username: "Viewer", identity: { color: "#ff0000", badges: [{ type: "subscriber" }] } },
    created_at: "2026-10-07T12:00:00Z",
    metadata: { original_message: { id: "prior", content: "Hello" } },
  });
  assert.equal(message.platform, "kick");
  assert.equal(message.name, "Viewer");
  assert.equal(message.text, "Hi [emote:12:Smile]");
  assert.equal(message.replyTo.id, "prior");
  assert.equal(message.timestamp, "2026-10-07T12:00:00Z");
  assert.equal(kickMessage({ id: "empty" }), null);
});

test("Kick emote availability follows subscription metadata while avoiding unsafe image input", () => {
  const source = [
    {
      emotes: [
        { id: 12, name: "Smile", subscribers_only: false },
        { id: 13, name: "Special", subscribers_only: true },
        { id: "../escape", name: "Bad" },
      ],
    },
  ];
  const guest = kickEmotes(source);
  assert.equal(guest.length, 2);
  assert.equal(guest[0].image, "https://files.kick.com/emotes/12/fullsize");
  assert.equal(guest[1].allowed, false);
  assert.equal(kickEmotes(source, true)[1].allowed, true);
});
