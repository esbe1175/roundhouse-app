const ENDPOINT = "wss://eventsub.wss.twitch.tv/ws";
const ID = /^[1-9][0-9]{0,19}$/;

function reconnectURL(value) {
  try {
    const url = new URL(value);
    return url.protocol === "wss:" &&
      url.hostname === "eventsub.wss.twitch.tv" &&
      url.pathname === "/ws" &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.hash
      ? url.href
      : null;
  } catch {
    return null;
  }
}

// EventSub subscriptions and their user access token stay in the main process.
// Each socket has at most 300 subscriptions; overflow remains covered by the
// monitor's batched streams checks. No chat rooms are opened for live alerts.
export class TwitchLiveEvents {
  constructor({ account, onEvent, socket, schedule = setTimeout, cancel = clearTimeout }) {
    Object.assign(this, { account, onEvent, Socket: socket, schedule, cancel });
    this.groups = [];
    this.signature = "";
  }
  sync(channels) {
    const ids = [...new Set(channels.map(({ id }) => String(id)).filter((id) => ID.test(id)))].sort();
    const signature = this.account.user ? `${this.account.user.id}:${this.account.generation}:${ids.join(",")}` : "";
    if (signature === this.signature) return;
    this.dispose();
    this.signature = signature;
    if (!signature || !(this.Socket || globalThis.WebSocket)) return;
    for (let offset = 0; offset < Math.min(ids.length, 450); offset += 150) {
      const group = { ids: new Set(ids.slice(offset, offset + 150)), failures: 0, subscriptions: new Set() };
      this.groups.push(group);
      this.connect(group);
    }
  }
  active(group) {
    return this.groups.includes(group);
  }
  clear(group, key) {
    if (group[key] !== undefined) this.cancel(group[key]);
    group[key] = undefined;
  }
  close(group) {
    this.clear(group, "health");
    this.clear(group, "retry");
    group.controller?.abort();
    for (const key of ["socket", "replacement"]) {
      const socket = group[key];
      group[key] = null;
      try {
        socket?.close();
      } catch {
        /* Already closed. */
      }
    }
  }
  dispose() {
    const groups = this.groups;
    this.groups = [];
    this.signature = "";
    for (const group of groups) this.close(group);
  }
  retry(group, minimum = 0) {
    if (!this.active(group) || group.retry !== undefined) return;
    this.close(group);
    const delay = Math.max(minimum, Math.min(120000, 1000 * 2 ** Math.min(group.failures++, 7)));
    group.retry = this.schedule(() => {
      group.retry = undefined;
      if (this.active(group)) this.connect(group);
    }, delay);
    group.retry?.unref?.();
  }
  heartbeat(group, seconds) {
    this.clear(group, "health");
    group.health = this.schedule(() => this.retry(group), seconds * 1000 + 2000);
    group.health?.unref?.();
  }
  connect(group, url = ENDPOINT) {
    if (!this.active(group)) return;
    let socket;
    try {
      const Socket = this.Socket || globalThis.WebSocket;
      socket = new Socket(url);
    } catch {
      return this.retry(group);
    }
    let welcomed = false;
    const migrating = url !== ENDPOINT;
    if (migrating) group.replacement = socket;
    else {
      group.socket = socket;
      group.subscriptions.clear();
      group.controller = new AbortController();
      this.heartbeat(group, 20);
    }
    const current = () => this.active(group) && (group.socket === socket || group.replacement === socket);
    socket.addEventListener("close", () => {
      if (current()) this.retry(group);
    });
    socket.addEventListener("error", () => {
      if (current()) this.retry(group);
    });
    socket.addEventListener("message", ({ data }) => {
      if (!current() || typeof data !== "string" || data.length > 100000) return;
      let envelope;
      try {
        envelope = JSON.parse(data);
      } catch {
        return;
      }
      const { metadata, payload } = envelope || {};
      if (!metadata || !payload) return;
      if (metadata.message_type === "session_welcome") {
        if (welcomed) return;
        welcomed = true;
        const session = payload.session;
        if (typeof session?.id !== "string" || !session.id || session.id.length > 512) return this.retry(group);
        if (migrating) {
          const old = group.socket;
          group.socket = socket;
          group.replacement = null;
          try {
            old?.close();
          } catch {
            /* Superseded socket. */
          }
        }
        group.keepalive = Math.min(600, Math.max(10, Number(session.keepalive_timeout_seconds) || 30));
        group.sessionId = session.id;
        group.failures = 0;
        this.heartbeat(group, group.keepalive);
        if (!migrating) void this.subscribe(group, socket, session.id);
      } else if (metadata.message_type === "session_keepalive") this.heartbeat(group, group.keepalive || 30);
      else if (metadata.message_type === "session_reconnect") {
        const target = reconnectURL(payload.session?.reconnect_url);
        if (!target) return this.retry(group);
        if (!group.replacement) this.connect(group, target);
      } else if (metadata.message_type === "revocation") this.retry(group);
      else if (metadata.message_type === "notification") {
        this.heartbeat(group, group.keepalive || 30);
        const subscription = payload.subscription,
          event = payload.event;
        const id = String(event?.broadcaster_user_id || "");
        const type = subscription?.type;
        if (
          !group.ids.has(id) ||
          subscription?.condition?.broadcaster_user_id !== id ||
          !["stream.online", "stream.offline"].includes(type) ||
          (type === "stream.online" &&
            (event.type !== "live" ||
              typeof event.started_at !== "string" ||
              !Number.isFinite(Date.parse(event.started_at))))
        )
          return;
        try {
          this.onEvent({ id, live: type === "stream.online", startedAt: event.started_at || null });
        } catch {
          /* A consumer cannot break the transport. */
        }
      }
    });
  }
  async subscribe(group, socket, sessionId) {
    const controller = group.controller;
    // A migration transfers existing subscriptions. Continue any not-yet-issued
    // requests against the replacement session instead of silently losing them.
    const current = () => this.active(group) && group.controller === controller && !controller.signal.aborted;
    for (const id of group.ids) {
      for (const type of ["stream.online", "stream.offline"]) {
        if (!current()) return;
        try {
          const response = await this.account.request(
            "eventsub/subscriptions",
            {},
            {
              method: "POST",
              signal: group.controller.signal,
              body: {
                type,
                version: "1",
                condition: { broadcaster_user_id: id },
                transport: { method: "websocket", session_id: group.sessionId || sessionId },
              },
            },
          );
          if (current() && response?.data?.[0]?.status === "enabled") group.subscriptions.add(`${id}:${type}`);
        } catch (error) {
          // Auth/rate/cost limits fall back to batched polling, without a tight
          // subscription/reconnection loop or repeating a possibly accepted POST.
          if ([400, 401, 403, 429].includes(error.status)) {
            // A cost/rate limit can arrive after some channels were accepted.
            // Keep those push subscriptions alive; polling covers the rest.
            // An empty socket needs a long retry floor because Twitch closes it.
            if (!group.subscriptions.size) this.retry(group, 120000);
            return;
          }
        }
      }
    }
  }
}
