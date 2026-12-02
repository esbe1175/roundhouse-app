import test from "node:test";
import assert from "node:assert/strict";
import {
  CHAT_WINDOW,
  ChatTimeline,
  ChatDisplayOrder,
  ChatRowTones,
  chatMessageParts,
  mergeChatRooms,
  normalizeChatMessage,
  readTwitchLine,
} from "../standalone/shared/chat.mjs";
import { createTwitchChatService } from "../standalone/main/services/twitch-chat.mjs";

const message = (id, time = id, user = "reader") =>
  normalizeChatMessage("kick", { id, userId: user, name: "Viewer", text: `Message ${id}`, timestamp: time }, "channel");

test("chat shades stay with messages through deletion, buffer rollover and late history", () => {
  const tones = new ChatRowTones();
  const initial = [message(1), message(2), message(3), message(4)];
  tones.retain(initial);
  assert.deepEqual(
    initial.map((row) => tones.tone(row.key)),
    [0, 1, 0, 1],
  );
  const retained = [initial[1], initial[3]];
  tones.retain(retained);
  assert.deepEqual(
    retained.map((row) => tones.tone(row.key)),
    [1, 1],
    "Deleting intervening rows never flips survivors",
  );
  const incoming = message(5);
  tones.retain([...retained, incoming]);
  assert.equal(tones.tone(incoming.key), 0, "Admission continues the original alternation after deleted rows");
  tones.retain([message(0), ...retained, incoming]);
  assert.deepEqual(
    [...retained, incoming].map((row) => tones.tone(row.key)),
    [1, 1, 0],
  );
});

test("chat shades distinguish platform identities and retain only buffered or paused rows", () => {
  const tones = new ChatRowTones();
  const kick = message(1);
  const twitch = normalizeChatMessage("twitch", { id: 1, text: "Twitch", timestamp: 2 }, "channel");
  tones.retain([kick, twitch]);
  assert.deepEqual(
    [kick, twitch].map((row) => tones.tone(row.key)),
    [0, 1],
  );
  for (let id = 2; id < 1000; id++) tones.retain([message(id)], [kick, twitch]);
  assert.deepEqual(
    [kick, twitch].map((row) => tones.tone(row.key)),
    [0, 1],
    "Frozen rows keep their shades after rolling off live buffers",
  );
  assert.equal(tones.tones.size, 3, "No shade entries accumulate for discarded messages");
  tones.retain([]);
  assert.equal(tones.tones.size, 0);
});

test("fresh bounded timeline reconciles late history without losing newer live messages", () => {
  const timeline = new ChatTimeline();
  for (let id = 1000; id < 1800; id++) timeline.append(message(id));
  assert.equal(timeline.snapshot().length, CHAT_WINDOW);
  timeline.history(Array.from({ length: 1000 }, (_, id) => message(id)));
  assert.equal(timeline.snapshot().length, CHAT_WINDOW);
  assert.equal(timeline.snapshot().at(-1).id, "1799");
  assert.equal(timeline.snapshot()[0].id, "1200");
  const newest = timeline.get("1799");
  timeline.append(message(1799));
  assert.equal(timeline.snapshot().length, CHAT_WINDOW);
  assert.equal(timeline.get("1799"), newest, "Duplicate receipts do not change arrival metadata");
  timeline.history([message("recovered", 1500)]);
  assert.equal(timeline.snapshot().at(-1).id, "recovered", "An unseen gap appends rather than splicing by server time");
  assert.equal(timeline.get("1799"), newest);
});

test("chat admission uses local receipt clocks and preserves initial history then live/recovery order", () => {
  const actualNow = Date.now;
  let now = 10000;
  Date.now = () => now;
  try {
    const timeline = new ChatTimeline();
    timeline.history([message("second", 200), message("first", 100)]);
    const first = timeline.get("first");
    assert.deepEqual(
      timeline.snapshot().map((row) => row.id),
      ["first", "second"],
    );
    assert.equal(first.receivedAt, 10000);
    now++;
    timeline.append(message("late-clock", 50));
    const live = timeline.get("late-clock");
    assert.equal(live.receivedAt, 10001);
    assert.equal(live.timestamp, 50, "Provider time remains available for moderation cutoffs");
    assert.deepEqual(
      timeline.snapshot().map((row) => row.id),
      ["first", "second", "late-clock"],
    );
    now++;
    timeline.history([message("gap", 150), message("first", 999)]);
    assert.deepEqual(
      timeline.snapshot().map((row) => row.id),
      ["first", "second", "late-clock", "gap"],
    );
    assert.equal(timeline.get("first"), first);
    assert.equal(timeline.get("gap").receivedAt, 10002);
    assert.ok(
      timeline.snapshot().every((row, index, rows) => !index || row.arrivalOrder > rows[index - 1].arrivalOrder),
    );
    timeline.clear(undefined, 75);
    assert.equal(timeline.get("late-clock").moderation.kind, "clear");
    assert.equal(timeline.get("gap").moderation, undefined);
    assert.equal(timeline.get("late-clock").receivedAt, live.receivedAt);
  } finally {
    Date.now = actualNow;
  }
});

test("combined chat uses one receipt sequence across platforms even for tied local clocks", () => {
  const actualNow = Date.now;
  Date.now = () => 10000;
  try {
    const kick = new ChatTimeline(),
      twitch = new ChatTimeline();
    const tw = (id, timestamp) => normalizeChatMessage("twitch", { id, text: id, timestamp }, "channel");
    twitch.append(tw("twitch-first", 9000));
    kick.append(message("kick-second", 100));
    twitch.append(tw("twitch-third", 100));
    const rows = mergeChatRooms([{ messages: kick.snapshot() }, { messages: twitch.snapshot() }]);
    assert.deepEqual(
      rows.map((row) => row.id),
      ["twitch-first", "kick-second", "twitch-third"],
    );
    assert.ok(rows.every((row) => row.receivedAt === 10000));
    const display = new ChatDisplayOrder();
    assert.deepEqual(
      display.retain([...kick.snapshot(), ...twitch.snapshot()]).map((row) => row.id),
      rows.map((row) => row.id),
    );
  } finally {
    Date.now = actualNow;
  }
});

test("display order keeps published rows fixed when another source publishes an earlier receipt later", () => {
  const kick = new ChatTimeline(),
    twitch = new ChatTimeline(),
    display = new ChatDisplayOrder();
  twitch.append(normalizeChatMessage("twitch", { id: "first", text: "First", timestamp: 300 }, "channel"));
  display.retain(twitch.snapshot());
  twitch.append(normalizeChatMessage("twitch", { id: "pending", text: "Pending", timestamp: 100 }, "channel"));
  kick.append(message("published", 100));
  const firstSnapshot = twitch.snapshot().slice(0, 1);
  assert.deepEqual(
    display.retain([...kick.snapshot(), ...firstSnapshot]).map((row) => row.id),
    ["first", "published"],
  );
  const rows = display.retain([...kick.snapshot(), ...twitch.snapshot()]);
  assert.deepEqual(
    rows.map((row) => row.id),
    ["first", "published", "pending"],
  );
  const tones = new ChatRowTones();
  tones.retain(rows);
  const originalTones = rows.map((row) => tones.tone(row.key));
  kick.remove("published");
  const moderated = display.retain([...kick.snapshot(), ...twitch.snapshot()]);
  tones.retain(moderated);
  assert.deepEqual(
    moderated.map((row) => row.id),
    rows.map((row) => row.id),
  );
  assert.deepEqual(
    moderated.map((row) => tones.tone(row.key)),
    originalTones,
  );
  assert.equal(moderated[1].moderation.kind, "deleted");
});

test("bounded display/timeline registries reject source-buffer replay and admit a re-added source once", () => {
  const timeline = new ChatTimeline(3),
    display = new ChatDisplayOrder(3);
  for (let id = 0; id < 20; id++) timeline.append(message(id, 1000 - id));
  assert.equal(timeline.rows.size, 3);
  assert.equal(timeline.seen.size, 12);
  const original = timeline.snapshot();
  assert.equal(timeline.append(message(18, 1)), false);
  assert.equal(timeline.get("18"), original[1]);
  const rows = [];
  for (let id = 0; id < 100; id++) {
    timeline.append(message(`new-${id}`, id));
    rows.push(timeline.snapshot().at(-1));
  }
  const expected = display.retain(rows).map((row) => row.key);
  assert.equal(display.rows.size, 3);
  assert.equal(display.seen.size, 12);
  assert.deepEqual(
    display.retain(rows).map((row) => row.key),
    expected,
    "Old source rows cannot return after registry rollover",
  );
  display.retain([]);
  const restarted = new ChatTimeline(3);
  restarted.history(rows.slice(-3));
  assert.deepEqual(
    display.retain(restarted.snapshot()).map((row) => row.key),
    expected,
    "A freshly re-added reader restores its history",
  );
  const receipt = display.retain(restarted.snapshot())[0];
  const replacement = new ChatTimeline(3);
  replacement.history(restarted.snapshot());
  const retained = display.retain(replacement.snapshot());
  assert.equal(retained[0].receivedAt, receipt.receivedAt);
  assert.equal(
    retained[0].arrivalOrder,
    receipt.arrivalOrder,
    "A retained key does not restamp or move on source replacement",
  );
});

test("moderation retains originals, prevents replay and marks history without reviving deleted content", () => {
  const timeline = new ChatTimeline();
  const original = message(1, 100, "one");
  timeline.append(original);
  timeline.append(message(2, 200, "two"));
  timeline.remove("1", { timestamp: 250, reason: "Spam\u0000\n links" });
  assert.equal(original.moderation, undefined, "Moderation never mutates a previously published snapshot");
  timeline.history([message(1, 100, "one")]);
  assert.deepEqual(
    timeline.snapshot().map((row) => row.id),
    ["1", "2"],
  );
  assert.equal(timeline.get("1").text, original.text);
  assert.deepEqual(timeline.get("1").moderation, { kind: "deleted", timestamp: 250, reason: "Spam   links" });
  assert.equal(timeline.append(message(1, 400, "one")), false);
  timeline.clear("two", 300);
  assert.equal(timeline.append(message(3, 250, "two")), true, "Late originals are retained for reveal");
  assert.equal(timeline.get("3").moderation.kind, "ban", "Late originals never become unmoderated");
  timeline.append(message(4, 350, "one"));
  assert.deepEqual(
    timeline.snapshot().map((row) => row.id),
    ["1", "2", "3", "4"],
  );
  assert.equal(timeline.get("2").moderation.kind, "ban");
  assert.equal(timeline.get("4").moderation, undefined);
  timeline.clear(undefined, 400);
  timeline.history([message(5, 390)]);
  timeline.append(message(6, 450));
  assert.deepEqual(
    timeline.snapshot().map((row) => row.id),
    ["1", "2", "3", "4", "5", "6"],
  );
  assert.equal(timeline.get("5").moderation.kind, "clear");
  assert.equal(timeline.get("6").moderation, undefined);
  assert.equal(timeline.visible(message(5, 390)), false);
});

test("late targeted clears never moderate newer messages and login-only targets cannot clear the room", () => {
  const timeline = new ChatTimeline();
  const row = (id, timestamp, userId, login) =>
    normalizeChatMessage("twitch", { id, timestamp, userId, login, text: id }, "channel");
  timeline.history([row("old", 100, "1", "target"), row("new", 300, "1", "target"), row("other", 100, "2", "other")]);
  timeline.clear(undefined, 200, { kind: "timeout", duration: 60 }, "TARGET");
  assert.deepEqual(timeline.get("old").moderation, { kind: "timeout", timestamp: 200, duration: 60 });
  assert.equal(timeline.get("new").moderation, undefined);
  assert.equal(timeline.get("other").moderation, undefined);
  assert.equal(timeline.append(row("late-old", 150, "1", "target")), true);
  assert.equal(timeline.get("late-old").moderation.kind, "timeout");
  assert.equal(timeline.append(row("newer", 350, "1", "target")), true);
  timeline.clear(undefined, 50, { kind: "ban" }, "target");
  assert.equal(timeline.cutoffs.get("login:target").timestamp, 200, "Out-of-order events cannot weaken a cutoff");
});

test("deletions received before their originals retain late text in receipt order without replays", () => {
  const timeline = new ChatTimeline(3);
  timeline.append(message(2, 200));
  timeline.remove("1", { timestamp: 150 });
  const late = message(1, 100);
  assert.equal(timeline.append(late), true);
  assert.equal(timeline.get("1").text, late.text);
  assert.equal(timeline.get("1").moderation.kind, "deleted");
  assert.equal(timeline.append(message(1, 300)), false);
  assert.equal(timeline.get("1").text, late.text, "A duplicate cannot replace an original's content");
  timeline.append(message(3, 300));
  timeline.append(message(4, 400));
  assert.deepEqual(
    timeline.snapshot().map((row) => row.id),
    ["1", "3", "4"],
  );
  assert.equal(timeline.append(late), false, "A replay never receives a second arrival stamp");
  assert.deepEqual(
    timeline.snapshot().map((row) => row.id),
    ["1", "3", "4"],
  );
});

test("moderation metadata and rows stay bounded while paused originals can be reconciled", () => {
  const timeline = new ChatTimeline(3);
  const paused = message(1, 100, "one");
  timeline.append(paused);
  for (let id = 2; id <= 6; id++) timeline.append(message(id, 100 + id, "other"));
  assert.equal(timeline.get("1"), null, "The frozen original may outlive the source buffer");
  timeline.remove("1", { timestamp: 200 });
  const moderated = timeline.reconcile(paused);
  assert.equal(moderated.text, paused.text);
  assert.equal(moderated.moderation.kind, "deleted");
  assert.equal(paused.moderation, undefined);
  assert.equal(timeline.reconcile(moderated), moderated);
  for (let id = 10; id < 1000; id++) {
    timeline.remove(String(id));
    timeline.clear(String(id));
  }
  assert.equal(timeline.rows.size, 3);
  assert.equal(timeline.removed.size, 12);
  assert.equal(timeline.cutoffs.size, 3);
  assert.ok(
    timeline.snapshot().every((row) => row.id !== "1"),
    "Metadata alone never creates a synthetic message",
  );
});

test("fresh IRC parsing reads escaped identities, emote offsets and moderation events", () => {
  const parsed = readTwitchLine(
    "@id=1;display-name=Name\\sHere;user-id=7;tmi-sent-ts=1000;emotes=25:2-6;badges=moderator/1;color=#a970ff :name!name@host PRIVMSG #channel :😀 Kappa",
    "channel",
  );
  assert.equal(parsed.event.message.name, "Name Here");
  assert.equal(parsed.event.message.key, "twitch:channel:1");
  assert.equal(parsed.event.message.badges[0], "moderator");
  assert.deepEqual(chatMessageParts(parsed.event.message), [
    { text: "😀 " },
    { text: "Kappa", image: "https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/2.0" },
  ]);
  assert.deepEqual(readTwitchLine("@target-msg-id=1 :tmi CLEARMSG #channel :removed").event, {
    kind: "remove",
    id: "1",
  });
  assert.deepEqual(readTwitchLine("@target-user-id=7 :tmi CLEARCHAT #channel :user").event, {
    kind: "clear",
    userId: "7",
    login: "user",
    moderation: { kind: "ban" },
  });
  assert.deepEqual(readTwitchLine("@ban-duration=60 :tmi CLEARCHAT #channel :User").event, {
    kind: "clear",
    login: "user",
    moderation: { kind: "timeout", duration: 60 },
  });
  assert.deepEqual(readTwitchLine(":tmi CLEARCHAT #channel").event, {
    kind: "clear",
    moderation: { kind: "clear" },
  });
  assert.equal(readTwitchLine(":tmi CLEARCHAT #channel :malformed target").event, undefined);
  assert.equal(readTwitchLine("PING :tmi.twitch.tv").text, "tmi.twitch.tv");
  assert.equal(
    readTwitchLine("@target-user-id=7;tmi-sent-ts=1791384100000 :tmi CLEARCHAT #channel :user").event.timestamp,
    1791384100000,
  );
});

test("fresh Kick/native Twitch emotes take precedence and third-party overlays consume no separate row", () => {
  const kick = normalizeChatMessage(
    "kick",
    { id: "k", text: "[emote:123:Smile] Overlay text", timestamp: 1 },
    "channel",
  );
  const parts = chatMessageParts(kick, { Smile: { image: "wrong" }, Overlay: { image: "overlay", overlay: true } });
  assert.equal(parts[0].image, "https://files.kick.com/emotes/123/fullsize");
  assert.equal(parts[0].overlays[0].image, "overlay");
  assert.equal(parts.map((part) => part.text).join(""), "Smile text");
  const malformed = normalizeChatMessage("twitch", {
    id: "bad",
    text: "plain",
    emotes: "../../evil$:0-2/25:-1-100",
    timestamp: 1,
  });
  assert.deepEqual(chatMessageParts(malformed), [{ text: "plain" }]);
  assert.equal(
    normalizeChatMessage("kick", { id: "bad", text: "abc", color: "url(secret)", timestamp: Infinity }).color,
    "",
  );
});

test("fresh merged views retain channel identity and always bound visible chat to 600", () => {
  const kick = { messages: Array.from({ length: 700 }, (_, id) => message(id, id)) };
  const twitch = {
    messages: [normalizeChatMessage("twitch", { id: "t", text: "Twitch", timestamp: 999 }, "twitch_channel")],
  };
  const merged = mergeChatRooms([kick, twitch]);
  assert.equal(merged.length, CHAT_WINDOW);
  assert.equal(merged.at(-1).channel, "twitch_channel");
  assert.equal(mergeChatRooms([kick, twitch], "twitch").length, 1);
  assert.equal(mergeChatRooms([kick, twitch], "kick").at(-1).platform, "kick");
});

test("fresh Kick sender roles normalize to platform-neutral strings and preserve reply context", () => {
  const row = normalizeChatMessage(
    "kick",
    {
      id: "role",
      content: "A reply",
      created_at: new Date().toISOString(),
      sender: {
        id: 7,
        username: "Reader",
        identity: { badges: [{ type: "moderator" }, { type: "subscriber" }], color: "#53fc18" },
      },
      replyTo: { id: "original", content: "Earlier message" },
    },
    "channel",
  );
  assert.deepEqual(row.badges, ["moderator", "subscriber"]);
  assert.deepEqual(row.replyTo, { id: "original", content: "Earlier message" });
});

test("staff, broadcaster and moderator roles remain readable across platform badge names", () => {
  const kick = normalizeChatMessage("kick", {
    id: "roles",
    content: "Platform roles",
    sender: { identity: { badges: [{ type: "staff" }, { type: "owner" }, { type: "mod" }] } },
  });
  assert.deepEqual(kick.badges, ["staff", "broadcaster", "moderator"]);
  const twitch = readTwitchLine(
    "@id=roles;badges=admin/1,broadcaster/1,moderator/1 :host!host@host PRIVMSG #channel :Platform roles",
    "channel",
  );
  assert.deepEqual(twitch.event.message.badges, ["staff", "broadcaster", "moderator"]);
});

test("fresh Twitch replies are explicit and account switches stop the write", async () => {
  const requests = [];
  const twitch = {
    user: { id: "sender" },
    lookup: async () => ({ id: "broadcaster" }),
    request: async (...args) => {
      requests.push(args);
      return { data: [{ is_sent: true, message_id: "result" }] };
    },
  };
  const chat = createTwitchChatService({ twitch });
  await chat.send({
    channel: "channel",
    content: "Reply text",
    replyTo: { id: "original", content: "ignored" },
    sender_id: "forged",
  });
  assert.deepEqual(requests[0][2].body, {
    broadcaster_id: "broadcaster",
    sender_id: "sender",
    message: "Reply text",
    reply_parent_message_id: "original",
  });
  await assert.rejects(chat.send({ channel: "channel", content: "Reply", replyTo: { id: "../../wrong" } }), /reply/);
  twitch.lookup = async () => {
    twitch.user = { id: "new-account" };
    return { id: "broadcaster" };
  };
  await assert.rejects(chat.send({ channel: "channel", content: "Pending" }), /account changed/);
  assert.equal(requests.length, 1);
});
