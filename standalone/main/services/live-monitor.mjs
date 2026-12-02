import { PLATFORM_REGISTRY, channelKey } from "../../shared/platforms.mjs";
import { indexLibraryVisibility } from "../../shared/library-visibility.mjs";
import { TwitchLiveEvents } from "./twitch-live-events.mjs";

// One monitor owns notifications for the lifetime of the process, independently
// of renderer navigation, visibility, playback and the existence of any window.
export class LiveMonitor {
  constructor({ platforms, notify, enabled = () => true, schedule = setTimeout, cancel = clearTimeout, events }) {
    Object.assign(this, { platforms, notify, enabled, schedule, cancel });
    this.channels = new Map();
    this.states = new Map();
    this.epochs = new Map();
    this.pendingEvents = new Map();
    this.polls = new Map();
    this.running = false;
    this.events =
      events ||
      new TwitchLiveEvents({ account: platforms.twitch, onEvent: (event) => void this.event(event).catch(() => {}) });
  }
  start() {
    if (this.running) return;
    this.running = true;
    this.sync(this.platforms.currentLibrary);
    for (const descriptor of PLATFORM_REGISTRY)
      if (this.platforms[descriptor.id]?.liveStatuses) this.schedulePoll(descriptor.id, 1000);
  }
  sync(library) {
    if (!library) return;
    this.visibility = indexLibraryVisibility(library.visibility);
    this.hiddenChannels = new Set(
      library.streamers.filter(this.visibility.hiddenStreamer).flatMap(({ channels }) => channels.map(channelKey)),
    );
    const next = new Map(
      library.streamers.flatMap(({ channels }) => channels).map((channel) => [channelKey(channel), channel]),
    );
    for (const key of this.channels.keys())
      if (!next.has(key)) {
        this.states.delete(key);
        this.epochs.set(key, (this.epochs.get(key) || 0) + 1);
      }
    this.channels = next;
    for (const channel of next.values()) this.observe(channel);
    if (this.running) this.events.sync([...next.values()].filter(({ platform }) => platform === "twitch"));
  }
  observe(channel, explicit = false) {
    if (channel.metadataStale) return;
    const key = channelKey(channel),
      live = channel.isLive === true;
    const previous = this.states.get(key);
    if ((channel.liveCheckedAt || 0) < (previous?.liveCheckedAt || 0)) return;
    const startedAt = channel.startedAt || null;
    const newSession = live && previous?.live && startedAt && previous.startedAt && startedAt !== previous.startedAt;
    const alert = live && ((previous && !previous.live) || newSession || (!previous && explicit));
    // A duplicate delivery or an offline/live flap within the same broadcast
    // must not produce repeated Windows toasts.
    const alreadyNotified = startedAt && previous?.notifiedSession === startedAt;
    const recentUnknownSession = !startedAt && previous?.notifiedAt && Date.now() - previous.notifiedAt < 120000;
    const state = {
      ...previous,
      live,
      startedAt,
      liveCheckedAt: channel.liveCheckedAt || 0,
      notifiedSession: previous?.notifiedSession || (!previous && !explicit && live ? startedAt : null),
    };
    if (alert && !alreadyNotified && !recentUnknownSession) {
      state.notifiedSession = startedAt;
      state.notifiedAt = Date.now();
      if (
        this.running &&
        this.enabled() &&
        !this.hiddenChannels?.has(key) &&
        this.visibility?.categoryMode(channel.category) !== "hide"
      ) {
        const platform = PLATFORM_REGISTRY.find(({ id }) => id === channel.platform);
        try {
          this.notify({
            title: `${channel.name || channel.login} just went live on ${platform.label}`,
            body: channel.title || "",
            channel: { platform: channel.platform, login: channel.login },
          });
        } catch {
          /* Windows notifications can be disabled independently. */
        }
      }
    }
    this.states.set(key, state);
  }
  schedulePoll(platform, delay) {
    if (!this.running) return;
    const poll = this.polls.get(platform) || { failures: 0 };
    this.polls.set(platform, poll);
    this.cancel(poll.timer);
    poll.timer = this.schedule(() => {
      poll.timer = undefined;
      void this.poll(platform);
    }, delay);
    poll.timer?.unref?.();
  }
  async poll(platform) {
    const poll = this.polls.get(platform);
    if (!this.running || !poll || poll.busy) return;
    poll.busy = true;
    poll.controller = new AbortController();
    const channels = [...this.channels.values()].filter((channel) => channel.platform === platform);
    const epochs = new Map(channels.map((channel) => [channelKey(channel), this.epochs.get(channelKey(channel)) || 0]));
    try {
      const adapter = this.platforms[platform];
      if (channels.length && (!adapter.requiresAccountForMetadata || adapter.user)) {
        const rows = await adapter.liveStatuses(channels, {
          signal: AbortSignal.any([poll.controller.signal, AbortSignal.timeout(15000)]),
        });
        const current = rows.filter(
          (channel) =>
            this.channels.has(channelKey(channel)) &&
            !this.pendingEvents.has(channelKey(channel)) &&
            (channel.liveCheckedAt || 0) >= (this.states.get(channelKey(channel))?.liveCheckedAt || 0) &&
            epochs.get(channelKey(channel)) === (this.epochs.get(channelKey(channel)) || 0),
        );
        if (this.running) {
          for (const channel of current) this.observe(channel);
          await this.platforms.applyLiveStatuses(current);
        }
      }
      poll.failures = 0;
    } catch {
      poll.failures++;
    } finally {
      poll.busy = false;
      const interval = PLATFORM_REGISTRY.find(({ id }) => id === platform)?.livePollMs || 30000;
      this.schedulePoll(platform, Math.min(300000, interval * 2 ** Math.min(poll.failures, 5)));
    }
  }
  async event({ id, live, startedAt }) {
    const channel = [...this.channels.values()].find((row) => row.platform === "twitch" && row.id === id);
    if (!this.running || !channel) return;
    const key = channelKey(channel),
      epoch = (this.epochs.get(key) || 0) + 1;
    const liveCheckedAt = Date.now();
    this.epochs.set(key, epoch);
    this.pendingEvents.set(key, epoch);
    let title = channel.title;
    let category = channel.category;
    if (live) {
      try {
        // stream.online deliberately omits the title. Fetch just this channel's
        // current title rather than waiting for the next full library refresh.
        const response = await this.platforms.twitch.request(
          "channels",
          { broadcaster_id: id },
          { cache: "no-store", timeoutMs: 5000 },
        );
        const row = response?.data?.find((row) => row.broadcaster_id === id);
        if (typeof row?.title === "string") title = row.title.slice(0, 500);
        if (typeof row?.game_name === "string") category = row.game_name.slice(0, 150);
      } catch {
        /* Retain the last title if the metadata endpoint is unavailable. */
      }
    }
    if (this.pendingEvents.get(key) === epoch) this.pendingEvents.delete(key);
    if (!this.running || !this.channels.has(key) || this.epochs.get(key) !== epoch) return;
    if ((this.states.get(key)?.liveCheckedAt || 0) > liveCheckedAt) return;
    this.epochs.set(key, epoch + 1);
    const next = {
      ...this.channels.get(key),
      isLive: live,
      live,
      startedAt: live ? startedAt : null,
      title,
      category,
      metadataStale: false,
      liveCheckedAt,
    };
    this.observe(next, true);
    await this.platforms.applyLiveStatuses([next]);
  }
  dispose() {
    this.running = false;
    this.events.dispose();
    for (const poll of this.polls.values()) {
      this.cancel(poll.timer);
      poll.controller?.abort();
    }
    this.polls.clear();
  }
}
