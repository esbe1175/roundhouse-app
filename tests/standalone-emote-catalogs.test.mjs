import test from "node:test";
import assert from "node:assert/strict";
import { createSevenTVLoader } from "../standalone/renderer/src/chat/emote-catalogs.js";

const emote = (name, id = name) => ({
  id,
  name,
  data: {
    animated: true,
    host: { url: `//cdn.7tv.app/emote/${id}`, files: [{ name: "2x.webp", width: 224, height: 56, frame_count: 8 }] },
  },
});
const response = (body, status = 200) => new Response(JSON.stringify(body), { status });

test("7TV coalesces public catalogs and resolves a channel set reference without using a name to link identities", async () => {
  const calls = [];
  const load = createSevenTVLoader(async (url) => {
    calls.push(url);
    if (url.endsWith("global")) return response({ emotes: [emote("Common", "global"), emote("Global")] });
    if (url.endsWith("users/twitch/1")) return response({ emote_set_id: "channel-set" });
    if (url.endsWith("emote-sets/channel-set")) return response({ emotes: [emote("Common", "channel")] });
    if (url.endsWith("users/kick/1")) return response({}, 404);
    throw new Error("Unexpected fixture request");
  });
  const [one, repeat, kick] = await Promise.all([load("twitch", "1"), load("twitch", "1"), load("kick", "1")]);
  assert.deepEqual(one, repeat);
  assert.match(one.Common.image, /\/channel\/2x\.webp$/);
  assert.match(kick.Common.image, /\/global\/2x\.webp$/);
  assert.equal(one.Common.width, 224);
  assert.equal(one.Common.animated, true);
  assert.equal(calls.filter((url) => url.endsWith("global")).length, 1);
  assert.equal(calls.filter((url) => url.endsWith("users/twitch/1")).length, 1);
  assert.equal(calls.filter((url) => url.endsWith("emote-sets/channel-set")).length, 1);
  await load("kick", "../../1");
  assert.equal(calls.length, 4);
  assert.deepEqual(await load("unknown", "1"), {});
});

test("7TV retries a transient failure and retains a previous successful catalog through repeated failures", async () => {
  const originalNow = Date.now;
  let clock = originalNow(),
    failed = true,
    calls = 0;
  Date.now = () => clock;
  const load = createSevenTVLoader(async () => {
    calls++;
    if (failed) throw new Error("Temporary network failure");
    return response({ emotes: [emote("Recovered")] });
  });
  try {
    assert.equal(await load("twitch", ""), undefined);
    failed = false;
    assert.ok((await load("twitch", "")).Recovered);
    failed = true;
    clock += 300001;
    assert.ok((await load("twitch", "")).Recovered);
    assert.ok((await load("twitch", "")).Recovered);
    assert.equal(calls, 4);
  } finally {
    Date.now = originalNow;
  }
});
