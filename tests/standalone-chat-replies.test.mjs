import test from "node:test";
import assert from "node:assert/strict";
import {
  ChatTimeline,
  chatMessageParts,
  normalizeChatMessage,
  normalizeChatReply,
  readTwitchLine,
  stripChatReplyMention,
} from "../standalone/shared/chat.mjs";
import { validatePlatformOperation } from "../standalone/shared/platforms.mjs";
import { kickMessage } from "../standalone/main/services/kick-model.mjs";
import { kickChatBody, validateKickChat } from "../standalone/main/services/kick-chat.mjs";
import { createTwitchChatService } from "../standalone/main/services/twitch-chat.mjs";

test("Twitch public IRC replies preserve direct recipient identity, escaped parent body and thread context", () => {
  const packet = readTwitchLine(
    "@id=reply;user-id=20;display-name=Someone;reply-parent-msg-id=parent;reply-parent-user-id=7;reply-parent-user-login=Archon;reply-parent-display-name=Archon;reply-parent-msg-body=Hello\\sKappa\\:\\swelcome\\s\\\\home;reply-thread-parent-msg-id=thread;reply-thread-parent-user-login=Another :someone!someone@host PRIVMSG #channel :@Archon thanks Kappa",
    "channel",
  );
  assert.equal(packet.event.message.login, "someone");
  assert.deepEqual(packet.event.message.replyTo, {
    id: "parent",
    content: "Hello Kappa; welcome \\home",
    userId: "7",
    login: "archon",
    name: "Archon",
    threadId: "thread",
    threadLogin: "another",
  });
  assert.equal(
    readTwitchLine("@id=plain :viewer!viewer@host PRIVMSG #channel :hello", "channel").event.message.replyTo,
    null,
  );
});

test("Kick history and live replies share explicit parent identity without copying unrelated metadata", () => {
  const wire = {
    id: "reply",
    content: "Hello [emote:25:Wave]",
    sender: { id: 20, username: "Someone" },
    metadata: {
      original_message: { id: "parent", content: "Hello", token: "must-not-copy" },
      original_sender: { id: 7, username: "Archon", email: "must-not-copy" },
    },
  };
  const live = normalizeChatMessage("kick", wire, "channel");
  const history = normalizeChatMessage("kick", kickMessage(wire), "channel");
  assert.equal(live.login, "someone");
  assert.deepEqual(live.replyTo, { id: "parent", content: "Hello", userId: "7", login: "archon", name: "Archon" });
  assert.deepEqual(history.replyTo, live.replyTo);
  assert.deepEqual(
    normalizeChatReply({
      metadata: { original_message: { id: "p", content: "Hi", sender: { id: 9, username: "Nested" } } },
    }),
    {
      id: "p",
      content: "Hi",
      userId: "9",
      login: "nested",
      name: "Nested",
    },
  );
  assert.equal(normalizeChatReply({ replyTo: [] }), null);
  assert.equal(normalizeChatReply({ replyTo: { content: "No target ID" } }), null);
});

test("bounded timeline enriches ID-only replies without confusing another platform, channel or sender", () => {
  const timeline = new ChatTimeline();
  const parent = normalizeChatMessage(
    "kick",
    { id: "parent", userId: "7", login: "archon", name: "Archon", text: "Hello", timestamp: 1 },
    "channel",
  );
  const reply = (id, fields = {}, channel = "channel", platform = "kick") =>
    normalizeChatMessage(
      platform,
      {
        id,
        text: "Thanks",
        timestamp: 2,
        replyTo: { id: "parent", content: "", ...fields },
      },
      channel,
    );
  assert.equal(timeline.append(parent), true);
  assert.equal(timeline.append(reply("new")), true);
  assert.deepEqual(timeline.get("new").replyTo, {
    id: "parent",
    content: "Hello",
    userId: "7",
    login: "archon",
    name: "Archon",
  });
  timeline.append(reply("wrong-id", { userId: "different", name: "Archon" }));
  timeline.append(reply("wrong-room", {}, "another"));
  timeline.append(reply("wrong-platform", {}, "channel", "twitch"));
  assert.equal(timeline.get("wrong-id").replyTo.login, undefined);
  assert.equal(timeline.get("wrong-room").replyTo.userId, undefined);
  assert.equal(timeline.get("wrong-platform").replyTo.userId, undefined);
  assert.equal(timeline.append(reply("new")), false);
  timeline.remove("deleted");
  assert.equal(timeline.append(reply("deleted")), true);
  assert.equal(timeline.get("deleted").moderation.kind, "deleted");
  timeline.clear(undefined, 5);
  assert.equal(timeline.append(reply("too-old")), true);
  assert.equal(timeline.get("too-old").moderation.kind, "clear");
});

test("late history supplies reply context while remaining bounded and preserving the live message", () => {
  const timeline = new ChatTimeline(2);
  const reply = normalizeChatMessage(
    "kick",
    { id: "reply", text: "Thanks", timestamp: 2, replyTo: { id: "parent", content: "" } },
    "channel",
  );
  timeline.append(reply);
  timeline.history([
    normalizeChatMessage(
      "kick",
      { id: "parent", userId: "7", login: "archon", name: "Archon", text: "Hello", timestamp: 1 },
      "channel",
    ),
  ]);
  const resolved = timeline.snapshot().find((row) => row.id === "reply");
  assert.equal(resolved.replyTo.userId, "7");
  assert.equal(
    timeline.snapshot().find((row) => row.id === "reply"),
    resolved,
  );
  assert.equal(timeline.snapshot().length, 2);
});

test("reply rendering removes only the exact leading parent mention and preserves the original body", () => {
  const render = (text, replyTo = { id: "parent", login: "parent_login", name: "Parent.Name" }) => {
    const message = normalizeChatMessage("twitch", { id: "reply", text, replyTo }, "channel");
    const parts = chatMessageParts(message);
    const rendered = stripChatReplyMention(message, parts);
    assert.equal(message.text, text);
    return { parts, rendered, text: rendered.map((part) => part.text).join("") };
  };
  for (const [body, expected] of [
    ["@PARENT_LOGIN hello @Other", "hello @Other"],
    ["  @parent_login, hello @parent_login later", "hello @parent_login later"],
    ["@PARENT.NAME: hello", "hello"],
    ["@Parent.Name", ""],
    ["@parent_login https://example.test/@Other", "https://example.test/@Other"],
  ])
    assert.equal(render(body).text, expected);
  for (const body of [
    "@Other hello @parent_login",
    "hello @parent_login",
    "@parent_login_extra hello",
    "@Parent.NameLonger hello",
    "https://example.test/@parent_login hello",
  ]) {
    const result = render(body);
    assert.equal(result.rendered, result.parts, "Non-parent and inline mentions are unchanged");
  }
  const noReply = render("@parent_login hello", null);
  assert.equal(noReply.rendered, noReply.parts);
  const idOnly = render("@parent_login hello", { id: "parent" });
  assert.equal(idOnly.rendered, idOnly.parts, "An unknown parent name cannot remove a guessed mention");
});

test("reply mention trimming preserves native codepoint ranges, wide emotes and third-party animation/overlays", () => {
  const text = "@Parent, 👋 Kappa @Other and @Parent later";
  const start = Array.from(text.slice(0, text.indexOf("Kappa"))).length;
  const twitch = normalizeChatMessage("twitch", {
    id: "reply",
    text,
    emotes: `25:${start}-${start + 4}`,
    replyTo: { id: "parent", login: "parent" },
  });
  const native = [
    {
      id: "25",
      name: "Kappa",
      image: "https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/2.0",
      width: 180,
      height: 64,
    },
  ];
  const parts = chatMessageParts(twitch, {}, native);
  const rendered = stripChatReplyMention(twitch, parts);
  assert.equal(rendered[0].text, "👋 ");
  assert.equal(rendered[1], parts[1], "The emote part is preserved after offset-based tokenization");
  assert.equal(rendered[1].width, 180);
  assert.equal(rendered[1].image, native[0].image);
  assert.equal(rendered[2].text, " @Other and @Parent later");
  assert.equal(twitch.text, text);
  assert.equal(twitch.emotes, `25:${start}-${start + 4}`);

  const kick = normalizeChatMessage("kick", {
    id: "reply-kick",
    text: "@PARENT: [emote:25:Kappa] Overlay https://example.test @Other",
    replyTo: { id: "parent", name: "Parent" },
  });
  const kickParts = chatMessageParts(kick, {
    Overlay: { image: "https://images.example/animated.webp", animated: true, overlay: true },
  });
  const kickRendered = stripChatReplyMention(kick, kickParts);
  assert.equal(kickRendered[0], kickParts[1]);
  assert.equal(kickRendered[0].image, "https://files.kick.com/emotes/25/fullsize");
  assert.equal(kickRendered[0].overlays[0].animated, true);
  assert.equal(kickRendered[1].text, " https://example.test @Other");

  const unrelated = normalizeChatMessage("twitch", {
    id: "unrelated",
    text: "@ParentKappa hi",
    emotes: "25:7-11",
    replyTo: { id: "parent", login: "parent" },
  });
  const unrelatedParts = chatMessageParts(unrelated);
  assert.equal(
    stripChatReplyMention(unrelated, unrelatedParts),
    unrelatedParts,
    "An emote boundary cannot turn a longer username into a parent mention",
  );
});

test("named send validation rejects malformed replies and binds reply context to the selected platform and room", () => {
  const input = {
    platform: "kick",
    channel: "channel",
    content: "Hi",
    replyTo: { id: "parent", content: "Hello", platform: "kick", channel: "CHANNEL" },
  };
  assert.doesNotThrow(() => validatePlatformOperation("platformSendChat", [input]));
  for (const replyTo of [
    false,
    1,
    [],
    { id: "../../parent", content: "Hi" },
    { id: "parent", content: "Hi", token: "secret" },
    { ...input.replyTo, platform: "twitch" },
    { ...input.replyTo, channel: "other" },
  ])
    assert.throws(
      () => validatePlatformOperation("platformSendChat", [{ ...input, replyTo }]),
      /reply|different chat/i,
    );
});

test("Kick reply wire body uses the parent message and does not send renderer routing metadata upstream", () => {
  const parsed = validateKickChat({
    platform: "kick",
    channel: "CHANNEL",
    content: " Hi [emote:25:Wave] ",
    replyTo: { id: "parent", content: "Hello", platform: "kick", channel: "channel" },
  });
  assert.equal(parsed.channel, "channel");
  assert.deepEqual(kickChatBody(parsed), {
    content: "Hi [emote:25:Wave]",
    type: "reply",
    metadata: { original_message: { id: "parent", content: "Hello" } },
  });
  assert.deepEqual(kickChatBody(validateKickChat({ channel: "channel", content: "Hi" })), {
    content: "Hi",
    type: "message",
  });
  assert.throws(() => validateKickChat({ channel: "channel", content: "Hi", replyTo: { id: "parent" } }), /reply/);
  assert.throws(() => validateKickChat({ platform: "twitch", channel: "channel", content: "Hi" }), /destination/);
  assert.throws(() => validateKickChat({ channel: "channel", content: "Hi\u0000" }), /characters/);
});

test("Twitch main sends native replies under the authenticated sender and rejects wrong routes before requests", async () => {
  const writes = [];
  const twitch = {
    user: { id: "7" },
    lookup: async () => ({ id: "20" }),
    request: async (...args) => {
      writes.push(args);
      return { data: [{ is_sent: true, message_id: "new" }] };
    },
  };
  const service = createTwitchChatService({ twitch });
  await service.send({
    platform: "twitch",
    channel: "channel",
    content: "Thanks",
    sender_id: "forged",
    replyTo: { id: "parent", content: "Hi", platform: "twitch", channel: "channel" },
  });
  assert.deepEqual(writes[0][2].body, {
    broadcaster_id: "20",
    sender_id: "7",
    message: "Thanks",
    reply_parent_message_id: "parent",
  });
  await assert.rejects(
    service.send({
      platform: "twitch",
      channel: "channel",
      content: "Thanks",
      replyTo: { id: "parent", platform: "kick", channel: "channel" },
    }),
    /different chat/,
  );
  await assert.rejects(
    service.send({
      platform: "twitch",
      channel: "channel",
      content: "Thanks",
      replyTo: { id: "parent", platform: "twitch", channel: "another" },
    }),
    /different chat/,
  );
  assert.equal(writes.length, 1);
});
