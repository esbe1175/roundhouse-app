import assert from "node:assert/strict";
import test from "node:test";
import { applyMentionCompletion, mentionCompletion, mentionRange } from "../standalone/shared/chat-mentions.mjs";

test("mention suggestions match recent room chatters and available room participants", () => {
  const room = {
    messages: [
      { login: "quietuser", name: "Quiet User" },
      { login: "quietuser", name: "Quiet User" },
      { login: "quick", name: "Off Topic" },
      { login: "quips", name: "Quips", moderation: { kind: "ban" } },
    ],
    participants: [{ login: "quietuser" }, { login: "Quiet" }, { login: "query" }],
  };
  const range = mentionRange("Hi @QUI", 7);
  assert.deepEqual(
    mentionCompletion(range, "quinn", room).candidates.map(({ login }) => login),
    ["quick", "quietuser", "quinn", "quiet"],
  );
  assert.equal(mentionCompletion(mentionRange("@QUIET", 6), "channel", room).candidates[0].login, "quiet");
  assert.equal(mentionCompletion(mentionRange("@off", 4), "channel", room).candidates[0].login, "quick");
  assert.equal(mentionCompletion(range, "channel", { messages: [], participants: [] }), null);
});

test("mention completion replaces the complete username under the caret and keeps surrounding punctuation", () => {
  const user = { login: "reader" };
  const punctuation = "Hi (@reaTypo), again";
  assert.deepEqual(applyMentionCompletion(punctuation, mentionRange(punctuation, 8), user), {
    text: "Hi (@reader), again",
    caret: 11,
  });
  assert.deepEqual(applyMentionCompletion("Hi @rea", mentionRange("Hi @rea", 7), user), {
    text: "Hi @reader ",
    caret: 11,
  });
  assert.equal(mentionRange("email@example", 13), null);
  assert.equal(mentionRange("https://example/@reader", 23), null);
});
