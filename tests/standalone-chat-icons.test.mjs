import assert from "node:assert/strict";
import test from "node:test";
import { chatRoleKind, EMOTE_BUTTON_ICONS, nextEmoteButtonIcon } from "../standalone/renderer/src/chat/chat-icons.mjs";

test("the emote button chooses another permitted face at both ends of its random range", () => {
  assert.equal(new Set(EMOTE_BUTTON_ICONS).size, 23);
  for (const current of EMOTE_BUTTON_ICONS) {
    for (const random of [() => 0, () => 0.999999]) {
      const next = nextEmoteButtonIcon(current, random);
      assert.ok(EMOTE_BUTTON_ICONS.includes(next));
      assert.notEqual(next, current);
    }
  }
});

test("streamer roles use a broadcaster badge or the actual room login", () => {
  assert.equal(chatRoleKind({ badges: ["broadcaster"], login: "host", channel: "host" }), "broadcaster");
  assert.equal(chatRoleKind({ badges: [], login: "Host", channel: "hOsT" }), "broadcaster");
  assert.equal(chatRoleKind({ badges: ["moderator"], login: "host", channel: "host" }), "broadcaster");
  assert.equal(chatRoleKind({ badges: [], login: "viewer", name: "host", channel: "host" }), null);
  assert.equal(chatRoleKind({ badges: [], login: "", channel: "" }), null);
  assert.equal(chatRoleKind({ badges: [], login: "host", channel: "host_elsewhere" }), null);
});

test("staff remains staff and ordinary moderators remain moderators", () => {
  assert.equal(chatRoleKind({ badges: ["staff", "broadcaster"], login: "host", channel: "host" }), "staff");
  assert.equal(chatRoleKind({ badges: ["staff"], login: "host", channel: "host" }), "staff");
  assert.equal(chatRoleKind({ badges: ["moderator"], login: "mod", channel: "host" }), "moderator");
  assert.equal(chatRoleKind({ badges: [], login: "viewer", channel: "host" }), null);
});
