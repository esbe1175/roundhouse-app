import test from "node:test";
import assert from "node:assert/strict";
import { LiveMonitor } from "../standalone/main/services/live-monitor.mjs";
import { PLATFORM_REGISTRY, channelKey } from "../standalone/shared/platforms.mjs";
import {
  EMPTY_LIBRARY_VISIBILITY,
  updateCategoryRule,
  updateHiddenStreamer,
} from "../standalone/shared/library-visibility.mjs";

const settle = () => new Promise(setImmediate);
const startedAt = "2026-11-06T16:00:00Z";
const channel = (platform = "twitch", extras = {}) => ({
  platform,
  id: "123",
  login: "xqc",
  name: "xQc",
  title: "Fixture stream title",
  isLive: false,
  live: false,
  ...extras,
});
const library = (channels) => ({ streamers: channels.map((row) => ({ channels: [row] })) });
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

function fixture(context, options = {}) {
  const state = { timers: [], notices: [], polls: [], requests: [], applied: [], memberships: [], enabled: true };
  const events = {
    sync: (rows) => state.memberships.push(rows),
    dispose: () => {
      state.disposed = true;
    },
  };
  let monitor;
  const platforms = {
    currentLibrary: library(options.channels || [channel()]),
    async applyLiveStatuses(rows) {
      state.applied.push(rows);
      const current = new Map(
        platforms.currentLibrary.streamers.flatMap(({ channels }) => channels).map((row) => [channelKey(row), row]),
      );
      for (const row of rows) if (current.has(channelKey(row))) current.set(channelKey(row), row);
      platforms.currentLibrary = { ...platforms.currentLibrary, ...library([...current.values()]) };
      monitor.sync(platforms.currentLibrary);
    },
  };
  for (const platform of ["kick", "twitch"])
    platforms[platform] = {
      user: { id: "999" },
      requiresAccountForMetadata: platform === "twitch",
      async liveStatuses(rows, request) {
        state.polls.push({ platform, rows, request });
        return options.statuses ? options.statuses(platform, rows, request, state) : rows;
      },
      async request(path, params, request) {
        state.requests.push({ path, params, request });
        return options.request
          ? options.request(path, params, request)
          : { data: [{ broadcaster_id: "123", title: "Fresh live title" }] };
      },
    };
  monitor = new LiveMonitor({
    platforms,
    events,
    notify: (notice) => state.notices.push(notice),
    enabled: () => state.enabled,
    schedule: (callback, ms) => {
      const timer = { callback, ms, cancelled: false, fired: false, unref() {} };
      state.timers.push(timer);
      return timer;
    },
    cancel: (timer) => {
      if (timer) timer.cancelled = true;
    },
  });
  context.after(() => monitor.dispose());
  monitor.start();
  return { monitor, platforms, state };
}

test("Live monitoring establishes a quiet baseline and sends exact go-live title/body once", async (context) => {
  const { monitor, state } = fixture(context, {
    channels: [channel("kick", { isLive: true, live: true, startedAt }), channel()],
  });
  assert.deepEqual(state.notices, [], "Already-live followed channels do not flood startup notifications");
  assert.equal(state.memberships[0].length, 1);
  await monitor.event({ id: "123", live: true, startedAt });
  assert.deepEqual(state.notices, [
    {
      title: "xQc just went live on Twitch",
      body: "Fresh live title",
      channel: { platform: "twitch", login: "xqc" },
    },
  ]);
  assert.equal(state.requests[0].path, "channels");
  assert.deepEqual(state.requests[0].params, { broadcaster_id: "123" });
  assert.equal(state.requests[0].request.cache, "no-store");
  await monitor.event({ id: "123", live: true, startedAt });
  await monitor.event({ id: "123", live: false });
  await monitor.event({ id: "123", live: true, startedAt });
  assert.equal(state.notices.length, 1, "Duplicate events and same-session flapping do not duplicate notifications");
  await monitor.event({ id: "123", live: true, startedAt: "2026-11-06T17:00:00Z" });
  assert.equal(state.notices.length, 2, "A different confirmed broadcast can notify again");
});

test("Disabled notices still track broadcasts without delayed duplicates when re-enabled", async (context) => {
  const { monitor, state } = fixture(context);
  state.enabled = false;
  await monitor.event({ id: "123", live: true, startedAt });
  state.enabled = true;
  await monitor.event({ id: "123", live: true, startedAt });
  assert.deepEqual(state.notices, []);
  await monitor.event({ id: "123", live: false });
  await monitor.event({ id: "123", live: true, startedAt: "2026-11-06T17:00:00Z" });
  assert.equal(state.notices.length, 1);
});

test("Hidden categories and streamers stay monitored without go-live notifications", async (context) => {
  const { monitor, platforms, state } = fixture(context, {
    channels: [channel("kick"), channel()],
    request: () => ({ data: [{ broadcaster_id: "123", title: "Tournament", game_name: "Fortnite" }] }),
    statuses: (_platform, rows) => rows.map((row) => ({ ...row, isLive: true, live: true, startedAt })),
  });
  platforms.currentLibrary.visibility = updateHiddenStreamer(
    updateCategoryRule(EMPTY_LIBRARY_VISIBILITY, "fortnite", "hide"),
    { channels: [channel("kick")] },
    true,
  );
  monitor.sync(platforms.currentLibrary);
  await monitor.event({ id: "123", live: true, startedAt });
  await monitor.poll("kick");
  assert.equal(state.applied.flat().length, 2);
  assert.equal(monitor.channels.size, 2);
  assert.deepEqual(state.notices, []);
});

test("A broadcast already seen at startup cannot notify after a same-session offline flap", async (context) => {
  const live = channel("twitch", { isLive: true, live: true, startedAt });
  const { monitor, state } = fixture(context, { channels: [live] });
  await monitor.event({ id: "123", live: false });
  await monitor.event({ id: "123", live: true, startedAt });
  assert.deepEqual(state.notices, []);
});

test("Newer checked library evidence supersedes an online event awaiting its title", async (context) => {
  const pending = deferred();
  const { monitor, state } = fixture(context, { request: () => pending.promise });
  const online = monitor.event({ id: "123", live: true, startedAt });
  monitor.sync(library([channel("twitch", { liveCheckedAt: Date.now() + 1000 })]));
  pending.resolve({ data: [{ broadcaster_id: "123", title: "Late title" }] });
  await online;
  assert.deepEqual(state.notices, []);
  assert.equal(state.applied.length, 0);
  assert.equal(monitor.states.get("twitch:123").live, false);
});

test("Main-process polling reschedules independently of UI and retains live state on failures", async (context) => {
  let failing = false;
  const { monitor, state } = fixture(context, {
    channels: [channel("kick")],
    statuses: (_platform, rows) => {
      if (failing) throw new Error("Fixture network unavailable");
      return rows.map((row) => ({ ...row, isLive: true, live: true, startedAt }));
    },
  });
  const startup = state.timers[0];
  assert.equal(startup.ms, 1000);
  startup.fired = true;
  startup.callback();
  await settle();
  assert.equal(state.notices[0].title, "xQc just went live on Kick");
  assert.equal(state.notices[0].body, "Fixture stream title");
  const interval = PLATFORM_REGISTRY.find(({ id }) => id === "kick").livePollMs || 30000;
  assert.equal(state.timers.at(-1).ms, interval);
  const applied = state.applied.length;
  failing = true;
  await monitor.poll("kick");
  assert.equal(state.timers.at(-1).ms, Math.min(300000, interval * 2));
  assert.equal(state.applied.length, applied, "A failed request cannot manufacture an offline snapshot");
  assert.equal(monitor.states.get("kick:123").live, true);
  for (let index = 0; index < 8; index++) await monitor.poll("kick");
  assert.ok(state.timers.at(-1).ms <= 300000, "Backoff stays bounded");
});

test("Stale metadata and missing account access cannot manufacture live transitions", async (context) => {
  const { monitor, platforms, state } = fixture(context);
  monitor.sync(library([channel("twitch", { isLive: true, metadataStale: true, startedAt })]));
  assert.equal(monitor.states.get("twitch:123").live, false);
  platforms.twitch.user = null;
  await monitor.poll("twitch");
  assert.equal(state.polls.length, 0);
  assert.deepEqual(state.notices, []);
});

test("An offline event supersedes an online title lookup still in flight", async (context) => {
  const pending = deferred();
  const { monitor, state } = fixture(context, { request: () => pending.promise });
  const online = monitor.event({ id: "123", live: true, startedAt });
  await monitor.event({ id: "123", live: false });
  pending.resolve({ data: [{ broadcaster_id: "123", title: "Late online title" }] });
  await online;
  assert.equal(monitor.states.get("twitch:123").live, false);
  assert.deepEqual(state.notices, []);
  assert.equal(state.applied.length, 1);
  assert.equal(state.applied[0][0].isLive, false);
});

test("A polling response started before a push event cannot overwrite its newer state", async (context) => {
  const pending = deferred();
  const { monitor, state } = fixture(context, { statuses: () => pending.promise });
  const poll = monitor.poll("twitch");
  await monitor.event({ id: "123", live: true, startedAt });
  pending.resolve([channel()]);
  await poll;
  assert.equal(monitor.states.get("twitch:123").live, true);
  assert.equal(state.notices.length, 1);
  assert.equal(
    state.applied.flat().some((row) => !row.isLive),
    false,
  );
});

test("Removing and re-adding a follow invalidates polling and push work from its old membership", async (context) => {
  const title = deferred(),
    status = deferred();
  const { monitor, platforms, state } = fixture(context, {
    request: () => title.promise,
    statuses: () => status.promise,
  });
  const online = monitor.event({ id: "123", live: true, startedAt });
  const poll = monitor.poll("twitch");
  platforms.currentLibrary = library([]);
  monitor.sync(platforms.currentLibrary);
  assert.equal(state.memberships.at(-1).length, 0);
  platforms.currentLibrary = library([channel()]);
  monitor.sync(platforms.currentLibrary);
  title.resolve({ data: [{ broadcaster_id: "123", title: "Removed follow" }] });
  status.resolve([channel("twitch", { isLive: true, live: true, startedAt })]);
  await Promise.all([online, poll]);
  assert.deepEqual(state.notices, []);
  assert.equal(state.applied.flat().length, 0);
  assert.equal(monitor.states.get("twitch:123").live, false);
});

test("Disposal cancels timers and prevents late requests from updating or notifying", async (context) => {
  const pending = deferred();
  const { monitor, state } = fixture(context, { statuses: () => pending.promise });
  const polling = monitor.poll("twitch");
  const signal = state.polls[0].request.signal;
  monitor.dispose();
  assert.equal(signal.aborted, true);
  assert.equal(state.disposed, true);
  assert.ok(state.timers.every(({ cancelled }) => cancelled));
  pending.resolve([channel("twitch", { isLive: true, startedAt })]);
  await polling;
  assert.deepEqual(state.notices, []);
  assert.deepEqual(state.applied, []);
});
