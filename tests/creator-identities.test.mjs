import { test } from "node:test";
import assert from "node:assert/strict";
import { SevenTvIdentities } from "../standalone/main/services/seventv-identities.mjs";
import { normalizeSevenTvIdentity, creatorChatChannels } from "../standalone/shared/creator-identities.mjs";
import { groupStreamers, normalizePlatformChannel } from "../standalone/shared/platforms.mjs";

const profileId = "01FE9DRF000009TR6M9N941CYW";
const connections = [
  { id: "71092938", platform: "TWITCH", username: "xqc", display_name: "xQc" },
  { id: "676", platform: "KICK", username: "xqc", display_name: "xQc" },
];
const response = (platform = "TWITCH", id = "71092938", rows = connections) => ({
  id,
  platform,
  user: { id: profileId, connections: rows },
});
const requestedAccounts = ({ body }) =>
  [...JSON.parse(body).query.matchAll(/(r\d+): userByConnection\(platform: (\w+), platformId: "([\w-]+)"\)/g)].map(
    ([, alias, platform, id]) => ({ alias, platform, id }),
  );
const usersResponse = (users) => ({ data: { users } });
const channel = (platform, id, extra = {}) => normalizePlatformChannel(platform, { id, login: "xqc", ...extra });
const verified = (row, id = profileId) => ({
  ...row,
  identityId: id,
  identitySource: "7tv",
  identityPlatformId: row.platform === "kick" ? "676" : row.id,
});

test("7TV links require exact provider IDs and accept separately named connected accounts", () => {
  assert.equal(normalizeSevenTvIdentity(response(), "twitch", "71092938").id, profileId);
  const named = response("TWITCH", "71092938", [connections[0], { ...connections[1], username: "different_name" }]);
  assert.equal(normalizeSevenTvIdentity(named, "twitch", "71092938").connections[1].login, "different_name");
  for (const invalid of [
    response("KICK"),
    response("TWITCH", "668"),
    response("TWITCH", "71092938", [connections[1]]),
    response("TWITCH", "71092938", [...connections, connections[0]]),
    response("TWITCH", "71092938", [connections[0], { ...connections[1], id: "../../bad" }]),
  ])
    assert.throws(() => normalizeSevenTvIdentity(invalid, "twitch", "71092938"), /7TV/);
});

test("7TV public lookups cache all connections and retain verified links after failures and restart", async () => {
  let time = 10000,
    requests = 0,
    fail = false;
  const store = {
    data: [],
    get: () => store.data,
    set: (_, value) => {
      store.data = value;
    },
  };
  const request = async (url, options) => {
    requests++;
    assert.equal(url, "https://api.7tv.app/v4/gql");
    assert.equal(options.method, "POST");
    assert.equal(options.credentials, "omit");
    assert.deepEqual(requestedAccounts(options), [{ alias: "r0", platform: "TWITCH", id: "71092938" }]);
    if (fail) throw new Error("Fixture outage");
    return usersResponse({ r0: response().user });
  };
  const service = new SevenTvIdentities({ request, now: () => time, store });
  const first = await service.lookup("twitch", "71092938");
  service.flush();
  assert.equal((await service.lookup("kick", "676")).id, profileId);
  assert.equal(requests, 1);
  time += 6 * 3600000 + 1;
  fail = true;
  assert.deepEqual(await service.lookup("twitch", "71092938"), first);
  await service.lookup("twitch", "71092938");
  assert.equal(requests, 2, "Transient failures have a retry backoff");
  assert.match(service.error, /Using saved links/);
  const restart = new SevenTvIdentities({ request, now: () => time, store });
  assert.deepEqual(restart.cached("kick", "676"), first);
});

test("negative lookups are cached, malformed cache entries ignored and HTTP concurrency bounded", async () => {
  let requests = 0;
  const negative = new SevenTvIdentities({
    request: async () => {
      requests++;
      return usersResponse({ r0: null });
    },
  });
  assert.equal(await negative.lookup("twitch", "10"), null);
  assert.equal(await negative.lookup("twitch", "10"), null);
  assert.equal(await negative.lookup("kick", "not_an_id"), null);
  assert.equal(requests, 1);
  const malformed = new SevenTvIdentities({
    store: { get: () => [{ key: "twitch:10", checkedAt: 1, identity: { id: profileId, connections: [] } }] },
  });
  assert.equal(malformed.cached("twitch", "10"), null);
  let active = 0,
    maximum = 0;
  const pending = [];
  const batches = [];
  const limited = new SevenTvIdentities({
    request: async (_, options) => {
      active++;
      maximum = Math.max(maximum, active);
      const accounts = requestedAccounts(options);
      batches.push(accounts.length);
      await new Promise((resolve) => pending.push(resolve));
      active--;
      return usersResponse(Object.fromEntries(accounts.map(({ alias }) => [alias, null])));
    },
  });
  const tasks = Array.from({ length: 20 }, (_, index) => limited.lookup("twitch", String(index + 1)));
  await Promise.resolve();
  while (pending.length || limited.running) {
    await new Promise(setImmediate);
    pending.splice(0).forEach((resolve) => resolve());
  }
  await Promise.all(tasks);
  assert.equal(maximum, 2);
  assert.deepEqual(batches, [8, 8, 4]);
});

test("only a valid refreshed 7TV profile can replace connections", async () => {
  let time = 10000,
    rows = connections;
  const service = new SevenTvIdentities({
    now: () => time,
    request: async () => usersResponse({ r0: response("TWITCH", "71092938", rows).user }),
  });
  await service.lookup("twitch", "71092938");
  time += 6 * 3600000 + 1;
  rows = [connections[0]];
  await service.lookup("twitch", "71092938");
  assert.equal(service.cached("kick", "676"), null);
});

test("fresh account reassignment prunes stale references in its former 7TV creator", async () => {
  let time = 10000;
  const otherId = "01FE9DRF000009TR6M9N941CYA";
  const service = new SevenTvIdentities({
    now: () => time,
    request: async (_, options) =>
      usersResponse({
        r0:
          requestedAccounts(options)[0].platform === "KICK"
            ? { id: otherId, connections: [connections[1]] }
            : response().user,
      }),
  });
  await service.lookup("twitch", "71092938");
  time += 6 * 3600000 + 1;
  assert.equal((await service.lookup("kick", "676")).id, otherId);
  assert.deepEqual(
    service.cached("twitch", "71092938").connections.map((row) => row.platform),
    ["twitch"],
  );
});

test("YouTube connected accounts keep exact channel IDs even when their handles contain punctuation", () => {
  const youtubeId = "UCzQUP1qoWDoEbmsQxvdjxgQ";
  const identity = normalizeSevenTvIdentity(
    response("TWITCH", "71092938", [
      ...connections,
      { id: youtubeId, platform: "GOOGLE", username: "@A.Creator", display_name: "Creator" },
    ]),
    "twitch",
    "71092938",
  );
  const youtube = identity.connections.find((row) => row.platform === "youtube");
  assert.equal(youtube.id, youtubeId);
  assert.equal(normalizePlatformChannel("youtube", youtube).url, `https://www.youtube.com/channel/${youtubeId}`);
});

test("a late failed lookup cannot overwrite a successful lookup through another connection", async () => {
  let fail;
  const service = new SevenTvIdentities({
    request: async (_, options) => {
      if (requestedAccounts(options)[0].platform === "KICK")
        return new Promise((resolve) => {
          fail = () => resolve(usersResponse({ r0: null }));
        });
      return usersResponse({ r0: response().user });
    },
  });
  const delayed = service.lookup("kick", "676");
  await Promise.resolve();
  await service.lookup("twitch", "71092938");
  fail();
  assert.equal((await delayed).id, profileId);
  assert.equal(service.cached("kick", "676").id, profileId);
});

test("a response cannot claim a freshly verified connection belonging to another creator", async () => {
  const otherId = "01FE9DRF000009TR6M9N941CYA";
  const service = new SevenTvIdentities({
    request: async (_, options) =>
      usersResponse({
        r0:
          requestedAccounts(options)[0].id === "99"
            ? { id: otherId, connections: [{ ...connections[0], id: "99" }, connections[1]] }
            : response().user,
      }),
  });
  await service.lookup("twitch", "71092938");
  assert.equal(await service.lookup("twitch", "99"), null);
  assert.equal(service.cached("kick", "676").id, profileId);
});

test("negative lookup cache stays bounded and persistence is coalesced", async () => {
  let writes = 0;
  const store = {
    get: () => [],
    set: () => {
      writes++;
    },
  };
  const service = new SevenTvIdentities({
    store,
    request: async () => usersResponse({ r0: null }),
  });
  for (let index = 1; index <= 3020; index++) await service.lookup("twitch", String(index));
  assert.equal(service.cache.size, 3000);
  assert.equal(writes, 0);
  service.flush();
  service.flush();
  assert.equal(writes, 1);
});

test("a 7TV outage pauses requests across accounts until a background refresh succeeds", async () => {
  let time = 10000;
  let requests = 0;
  const service = new SevenTvIdentities({
    now: () => time,
    request: async () => {
      if (++requests === 1) throw new Error("Offline");
      if (requests === 2) return usersResponse({ r0: {} });
      return usersResponse({ r0: null });
    },
  });
  for (let index = 1; index <= 12; index++) assert.equal(await service.lookup("twitch", String(index)), null);
  assert.equal(requests, 1);
  assert.match(service.error, /temporarily unavailable/);
  time += 5 * 60000 + 1;
  assert.equal(await service.lookup("twitch", "12"), null);
  assert.equal(await service.lookup("twitch", "13"), null);
  assert.equal(requests, 2);
  assert.match(service.error, /temporarily unavailable/);
  time += 5 * 60000 + 1;
  assert.equal(await service.lookup("twitch", "13"), null);
  assert.equal(requests, 3);
  assert.equal(service.error, null);
});

test("a partial GraphQL failure keeps valid and missing results independent", async () => {
  let requests = 0;
  const service = new SevenTvIdentities({
    request: async (_, options) => {
      requests++;
      assert.deepEqual(requestedAccounts(options), [
        { alias: "r0", platform: "TWITCH", id: "71092938" },
        { alias: "r1", platform: "KICK", id: "999" },
        { alias: "r2", platform: "GOOGLE", id: "UCzQUP1qoWDoEbmsQxvdjxgQ" },
      ]);
      return {
        ...usersResponse({ r0: response().user, r1: null, r2: null }),
        errors: [{ path: ["users", "r2"], message: "Fixture failure" }],
      };
    },
  });
  const [verified, missing, failed] = await Promise.all([
    service.lookup("twitch", "71092938"),
    service.lookup("kick", "999"),
    service.lookup("youtube", "UCzQUP1qoWDoEbmsQxvdjxgQ"),
  ]);
  assert.equal(verified.id, profileId);
  assert.equal(missing, null);
  assert.equal(failed, null);
  assert.equal(requests, 1);
  assert.equal(service.cache.get("kick:999").retryAt, 0);
  assert.ok(service.cache.get("youtube:UCzQUP1qoWDoEbmsQxvdjxgQ").retryAt > 0);
  assert.equal(service.error, null);
});

test("verified edges survive manual unlinking and cannot bridge two verified creators", () => {
  const kick = verified(channel("kick", "xqc"));
  const twitch = verified(channel("twitch", "71092938"));
  const manual = channel("youtube", "UCzQUP1qoWDoEbmsQxvdjxgQ");
  const other = verified(channel("twitch", "99", { login: "other" }), "01FE9DRF000009TR6M9N941CYA");
  assert.equal(groupStreamers([kick, twitch]).length, 1);
  const linked = groupStreamers([kick, twitch, manual], [["kick:xqc", "youtube:UCzQUP1qoWDoEbmsQxvdjxgQ"]]);
  assert.equal(linked.length, 1);
  assert.equal(groupStreamers([kick, twitch, manual]).length, 2);
  const conflict = groupStreamers([kick, twitch, other], [["kick:xqc", "twitch:99"]]);
  assert.equal(conflict.length, 2);
  assert.deepEqual(
    conflict.find((row) => row.channels.length === 2).channels.map((row) => row.identityId),
    [profileId, profileId],
  );
});

test("multiple same-platform accounts expose exactly one chat destination for the watched channel", () => {
  const first = channel("twitch", "1", { login: "first", isLive: true });
  const second = channel("twitch", "2", { login: "second" });
  const kick = channel("kick", "xqc");
  const result = creatorChatChannels([first, second, kick], { platform: "twitch", slug: "second" });
  assert.deepEqual(
    result.map((row) => row.login),
    ["xqc", "second"],
  );
});
