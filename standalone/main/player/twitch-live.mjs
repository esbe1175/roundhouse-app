import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { Fmp4Timeline } from "./fmp4-timeline.mjs";

const MAX_PLAYLIST = 512 * 1024;
const MAX_SEGMENTS = 512;
const MAX_RANGES = 128;
const MAX_INITIALIZATION = 4 * 1024 * 1024;
const MAX_MEDIA_RANGE = 64 * 1024 * 1024;
const STAGES = new Set(["playlist", "initialization", "segment", "segment-body", "transport"]);
const CODES = new Set(["FORMAT", "URL", "HTTP", "NETWORK", "TIMEOUT", "STALLED"]);

function failure(code, stage, status) {
  const message =
    code !== "FORMAT"
      ? "Twitch media request failed."
      : stage === "playlist"
        ? "Twitch stream playlist uses an unsupported or invalid media format."
        : stage === "initialization"
          ? "Twitch stream initialization data is invalid."
          : "Twitch media data is incomplete or invalid.";
  const error = Object.assign(new Error(message), { code, stage });
  if (Number.isInteger(status) && status >= 100 && status <= 599) error.status = status;
  return error;
}
function describeFailure(error, stage) {
  if (CODES.has(error?.code) && STAGES.has(error?.stage)) return failure(error.code, error.stage, error.status);
  return failure(error?.name === "TimeoutError" ? "TIMEOUT" : "NETWORK", stage);
}
function details(error) {
  const result = { code: error.code, stage: error.stage };
  if (error.status) result.status = error.status;
  return result;
}
const transient = (status) => status === 429 || status >= 500;

// Signed media addresses are private main-process state. The loopback endpoint
// never accepts an arbitrary upstream address or forwards browser credentials.
export function isTwitchMediaUrl(value) {
  try {
    const url = new URL(value);
    return (
      value.length <= 64 * 1024 &&
      url.protocol === "https:" &&
      (!url.port || url.port === "443") &&
      !url.username &&
      !url.password &&
      !url.hash &&
      ["ttvnw.net", "twitchcdn.net", "jtvnw.net"].some(
        (domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`),
      )
    );
  } catch {
    return false;
  }
}
function mediaUrl(value, base) {
  let url;
  try {
    url = new URL(value, base).href;
  } catch {
    throw failure("URL", "playlist");
  }
  if (!isTwitchMediaUrl(url)) throw failure("URL", "playlist");
  return url;
}
function attributes(text) {
  const result = {};
  const pattern = /([A-Z0-9-]+)=(?:"([^"\r\n]*)"|([^,\r\n]+))(?:,|$)/gy;
  let position = 0;
  while (position < text.length) {
    pattern.lastIndex = position;
    const match = pattern.exec(text);
    if (!match || Object.hasOwn(result, match[1])) throw failure("FORMAT", "playlist");
    result[match[1]] = match[2] ?? match[3];
    position = pattern.lastIndex;
  }
  return result;
}
function date(value) {
  const parsed = Date.parse(value);
  if (!value || !Number.isFinite(parsed)) throw failure("FORMAT", "playlist");
  return parsed;
}
function seconds(value) {
  if (!/^\d+(?:\.\d+)?$/.test(value || "")) throw failure("FORMAT", "playlist");
  const number = Number(value);
  if (!Number.isFinite(number) || number > 86400) throw failure("FORMAT", "playlist");
  return number;
}
function inAdRange(start, duration, ranges) {
  if (start === null) return false;
  return ranges.some((range) => start < range.end && start + duration * 1000 > range.start);
}

function byteRange(value, previous, url, maximum) {
  const match = /^([1-9]\d*)(?:@(\d+))?$/.exec(value || "");
  if (!match) throw failure("FORMAT", "playlist");
  const length = Number(match[1]);
  const offset =
    match[2] === undefined
      ? previous?.url === url
        ? previous.range?.offset + previous.range?.length
        : NaN
      : Number(match[2]);
  if (
    !Number.isSafeInteger(length) ||
    length > maximum ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(offset + length)
  )
    throw failure("FORMAT", "playlist");
  return Object.freeze({ offset, length });
}

function validateRangeResponse(response, range, stage) {
  if (!range) return;
  const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(response.headers?.get("content-range") || "");
  const start = Number(match?.[1]),
    end = Number(match?.[2]);
  const total = match?.[3] === "*" ? null : Number(match?.[3]);
  const length = response.headers?.get("content-length");
  const encoding = response.headers?.get("content-encoding");
  if (
    response.status !== 206 ||
    !match ||
    start !== range.offset ||
    end !== range.offset + range.length - 1 ||
    (total !== null && (!Number.isSafeInteger(total) || total <= end)) ||
    (length !== null && length !== undefined && (!/^\d+$/.test(length) || Number(length) !== range.length)) ||
    (encoding && encoding !== "identity")
  )
    throw failure("FORMAT", stage);
}

// This parser is written independently for Roundhouse's bounded media pump.
// Twitch marks stitched ads with EXTINF's Amazon title or an ad DATERANGE.
// Retained ranges account for markers that scroll out of the live window.
export function parseTwitchPlaylist(text, base, { adRanges = [] } = {}) {
  if (
    typeof text !== "string" ||
    !text.startsWith("#EXTM3U") ||
    Buffer.byteLength(text) > MAX_PLAYLIST ||
    !isTwitchMediaUrl(base)
  )
    throw failure("FORMAT", "playlist");
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  if (lines[0] !== "#EXTM3U" || lines.some((line) => line.length > 64 * 1024)) throw failure("FORMAT", "playlist");
  const ranges = new Map(adRanges.map((range) => [range.id, { ...range }]));
  for (const line of lines) {
    if (/^#EXT-X-(?:PART|PRELOAD-HINT|STREAM-INF|I-FRAME-STREAM-INF|SESSION-KEY|SKIP):/.test(line))
      throw failure("FORMAT", "playlist");
    if (line.startsWith("#EXT-X-KEY:")) {
      const key = attributes(line.slice(11));
      if (key.METHOD !== "NONE" || key.URI) throw failure("FORMAT", "playlist");
    }
    if (!line.startsWith("#EXT-X-DATERANGE:")) continue;
    const attr = attributes(line.slice(17));
    const id = attr.ID;
    if (attr.CLASS !== "twitch-stitched-ad" && !id?.startsWith("stitched-ad-")) continue;
    if (!id || id.length > 256) throw failure("FORMAT", "playlist");
    const prior = ranges.get(id);
    const start = attr["START-DATE"] ? date(attr["START-DATE"]) : prior?.start;
    if (!Number.isFinite(start)) throw failure("FORMAT", "playlist");
    if (prior && prior.start !== start) throw failure("FORMAT", "playlist");
    let end = prior?.end ?? Infinity;
    if (attr.DURATION !== undefined) end = start + seconds(attr.DURATION) * 1000;
    if (attr["END-DATE"] !== undefined) {
      const endDate = date(attr["END-DATE"]);
      if (attr.DURATION !== undefined && Math.abs(endDate - end) > 1) throw failure("FORMAT", "playlist");
      end = endDate;
    }
    if (end < start) throw failure("FORMAT", "playlist");
    ranges.set(id, { id, start, end });
    if (ranges.size > MAX_RANGES) throw failure("FORMAT", "playlist");
  }
  const sequenceLines = lines.filter((line) => line.startsWith("#EXT-X-MEDIA-SEQUENCE:"));
  const sequenceMatch = /^#EXT-X-MEDIA-SEQUENCE:(\d+)$/.exec(sequenceLines[0] || "");
  if (sequenceLines.length > 1 || (sequenceLines.length && !sequenceMatch)) throw failure("FORMAT", "playlist");
  let sequence = sequenceMatch ? Number(sequenceMatch[1]) : 0;
  if (!Number.isSafeInteger(sequence)) throw failure("FORMAT", "playlist");
  const targetLines = lines.filter((line) => line.startsWith("#EXT-X-TARGETDURATION:"));
  const target = /^#EXT-X-TARGETDURATION:(\d+)$/.exec(targetLines[0] || "")?.[1];
  if (targetLines.length > 1 || (targetLines.length && !target)) throw failure("FORMAT", "playlist");
  const targetDuration = target ? seconds(target) : 2;
  let inf = null;
  let start = null;
  let boundary = false;
  let prefetchAdBoundary = false;
  let gap = false;
  let initialization = null;
  let previousInitialization = null;
  let pendingRange = null;
  let previousRange = null;
  let totalDuration = 0;
  let regularCount = 0;
  const segments = [];
  for (const line of lines) {
    if (line.startsWith("#EXT-X-MAP:")) {
      const attr = attributes(line.slice(11));
      if (!attr.URI) throw failure("FORMAT", "playlist");
      const url = mediaUrl(attr.URI, base);
      const range =
        attr.BYTERANGE === undefined
          ? null
          : byteRange(attr.BYTERANGE, previousInitialization, url, MAX_INITIALIZATION);
      initialization = Object.freeze({ url, ...(range ? { range } : {}) });
      previousInitialization = initialization;
      continue;
    }
    if (line.startsWith("#EXT-X-BYTERANGE:")) {
      if (pendingRange !== null) throw failure("FORMAT", "playlist");
      pendingRange = line.slice(17);
      continue;
    }
    if (line.startsWith("#EXTINF:")) {
      if (inf) throw failure("FORMAT", "playlist");
      const match = /^#EXTINF:([^,]+),(.*)$/.exec(line);
      if (!match) throw failure("FORMAT", "playlist");
      const duration = seconds(match[1]);
      if (duration <= 0) throw failure("FORMAT", "playlist");
      inf = { duration, title: match[2] };
      continue;
    }
    if (line.startsWith("#EXT-X-PROGRAM-DATE-TIME:")) {
      start = date(line.slice(25));
      continue;
    }
    if (line === "#EXT-X-DISCONTINUITY") {
      boundary = true;
      prefetchAdBoundary = true;
      continue;
    }
    if (line.startsWith("#EXT-X-TWITCH-LIVE-SEQUENCE:")) {
      // Twitch can announce a live-content boundary immediately before its
      // prefetch list. A preceding content segment makes that boundary safe;
      // ad titles and dated ad intervals still take precedence below.
      if (segments.length && !segments.at(-1).ad) prefetchAdBoundary = false;
      continue;
    }
    if (line === "#EXT-X-GAP") {
      gap = true;
      continue;
    }
    const prefetch = line.startsWith("#EXT-X-TWITCH-PREFETCH:");
    if (!line || (line.startsWith("#") && !prefetch)) continue;
    const previous = segments.at(-1);
    if (prefetch) {
      if (inf || pendingRange !== null || !previous || !regularCount) throw failure("FORMAT", "playlist");
      const duration = totalDuration / regularCount;
      segments.push({
        sequence: sequence++,
        url: mediaUrl(line.slice(23), base),
        duration,
        start,
        prefetch: true,
        safe: start !== null,
        ad: prefetchAdBoundary || previous.ad || inAdRange(start, duration, [...ranges.values()]),
        gap: false,
        init: initialization,
        discontinuity: boundary,
      });
      if (start !== null) start += duration * 1000;
      boundary = false;
    } else {
      if (!inf || previous?.prefetch) throw failure("FORMAT", "playlist");
      const ad = inf.title.includes("Amazon") || inAdRange(start, inf.duration, [...ranges.values()]);
      // An ad marker with no segment dates cannot safely be associated with
      // individual content segments; suppress the affected window instead.
      const undatedAd = start === null && ranges.size > 0;
      const url = mediaUrl(line, base);
      const range = pendingRange === null ? null : byteRange(pendingRange, previousRange, url, MAX_MEDIA_RANGE);
      segments.push({
        sequence: sequence++,
        url,
        duration: inf.duration,
        start,
        prefetch: false,
        safe: true,
        ad: ad || undatedAd,
        gap,
        init: initialization,
        discontinuity: boundary,
        ...(range ? { range } : {}),
      });
      previousRange = { url, range };
      pendingRange = null;
      if (start !== null) start += inf.duration * 1000;
      totalDuration += inf.duration;
      regularCount++;
      boundary = false;
      prefetchAdBoundary = false;
      gap = false;
      inf = null;
    }
    if (segments.length > MAX_SEGMENTS || !Number.isSafeInteger(sequence)) throw failure("FORMAT", "playlist");
  }
  if (inf || pendingRange !== null || !regularCount) throw failure("FORMAT", "playlist");
  const earliestDate = segments.find((segment) => segment.start !== null)?.start;
  const retained = [...ranges.values()].filter((range) => earliestDate === undefined || range.end > earliestDate);
  return {
    segments,
    adRanges: retained,
    targetDuration,
    ended: lines.includes("#EXT-X-ENDLIST"),
    format: segments.some((segment) => segment.init) ? "fmp4" : "mpegts",
  };
}

async function* readBody(response, signal) {
  const reader = response.body.getReader();
  const cancelled = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", cancelled, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) return;
      yield chunk.value;
    }
  } finally {
    signal.removeEventListener("abort", cancelled);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
async function boundedText(response, signal) {
  const length = Number(response.headers?.get("content-length"));
  if (length > MAX_PLAYLIST) {
    await response.body?.cancel();
    throw failure("FORMAT", "playlist");
  }
  if (!response.body) throw failure("FORMAT", "playlist");
  const chunks = [];
  let bytes = 0;
  for await (const chunk of readBody(response, signal)) {
    bytes += chunk.byteLength;
    if (bytes > MAX_PLAYLIST) throw failure("FORMAT", "playlist");
    chunks.push(Buffer.from(chunk));
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw failure("FORMAT", "playlist");
  }
}

async function initializationBytes(response, signal, range) {
  try {
    validateRangeResponse(response, range, "initialization");
    const declared = response.headers?.get("content-length");
    if (
      declared !== null &&
      declared !== undefined &&
      (!/^\d+$/.test(declared) || Number(declared) > MAX_INITIALIZATION)
    )
      throw failure("FORMAT", "initialization");
    if (!response.body) throw failure("FORMAT", "initialization");
    const chunks = [];
    let bytes = 0;
    for await (const chunk of readBody(response, signal)) {
      bytes += chunk.byteLength;
      if (bytes > MAX_INITIALIZATION || (range && bytes > range.length)) throw failure("FORMAT", "initialization");
      chunks.push(Buffer.from(chunk));
    }
    if (
      !bytes ||
      (range && bytes !== range.length) ||
      (declared !== null && declared !== undefined && bytes !== Number(declared))
    )
      throw failure("FORMAT", "initialization");
    return Buffer.concat(chunks, bytes);
  } catch (error) {
    await response.body?.cancel().catch(() => {});
    throw describeFailure(error, "initialization");
  }
}

export class TwitchLiveStream {
  constructor({
    fetchMedia = fetch,
    lowLatency = false,
    allowPrefetch = true,
    onAdBreak = () => {},
    onFailure = () => {},
    onDiagnostic = () => {},
    pollIntervalMs,
    stallTimeoutMs = 20000,
    adStallTimeoutMs = 15 * 60 * 1000,
    now = Date.now,
  } = {}) {
    this.fetchMedia = fetchMedia;
    this.lowLatency = lowLatency;
    this.allowPrefetch = allowPrefetch;
    this.onAdBreak = onAdBreak;
    this.onFailure = onFailure;
    this.onDiagnostic = onDiagnostic;
    this.pollIntervalMs = pollIntervalMs;
    this.stallTimeoutMs = stallTimeoutMs;
    this.adStallTimeoutMs = adStallTimeoutMs;
    this.now = now;
    this.abort = new AbortController();
    this.responseSignals = new WeakMap();
    this.responseUrls = new WeakMap();
    this.adRanges = [];
    this.adBreak = false;
  }
  ad(active) {
    if (this.adBreak === active) return;
    this.adBreak = active;
    this.onAdBreak(active);
  }
  async request(url, stage, timeout, range) {
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(timeout)]);
    for (let redirects = 0; redirects <= 4; redirects++) {
      if (!isTwitchMediaUrl(url)) throw failure("URL", stage);
      let response;
      try {
        response = await this.fetchMedia(url, {
          signal,
          cache: "no-store",
          redirect: "manual",
          credentials: "omit",
          ...(range
            ? {
                headers: {
                  Range: `bytes=${range.offset}-${range.offset + range.length - 1}`,
                  "Accept-Encoding": "identity",
                },
              }
            : {}),
        });
      } catch (error) {
        this.abort.signal.throwIfAborted();
        throw describeFailure(signal.aborted ? signal.reason : error, stage);
      }
      if (response.url && !isTwitchMediaUrl(response.url)) {
        await response.body?.cancel();
        throw failure("URL", stage);
      }
      if (![301, 302, 303, 307, 308].includes(response.status)) {
        this.responseSignals.set(response, signal);
        this.responseUrls.set(response, response.url || url);
        return response;
      }
      const location = response.headers?.get("location");
      await response.body?.cancel();
      if (!location || redirects === 4) throw failure("HTTP", stage, response.status);
      try {
        url = new URL(location, url).href;
      } catch {
        throw failure("URL", stage);
      }
    }
  }
  async playlist() {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await this.request(this.source, "playlist", 10000);
        if (!response.ok) {
          await response.body?.cancel();
          throw failure("HTTP", "playlist", response.status);
        }
        let parsed;
        try {
          const text = await boundedText(response, this.responseSignals.get(response));
          parsed = parseTwitchPlaylist(text, this.responseUrls.get(response), { adRanges: this.adRanges });
        } catch (error) {
          if (error?.code === "FORMAT" || error?.code === "URL") throw error;
          throw describeFailure(error, "playlist");
        }
        this.adRanges = parsed.adRanges;
        return parsed;
      } catch (error) {
        this.abort.signal.throwIfAborted();
        const failed = describeFailure(error, "playlist");
        if (attempt >= 2 || ["FORMAT", "URL"].includes(failed.code) || (failed.status && !transient(failed.status)))
          throw failed;
        this.onDiagnostic({ ...details(failed), attempt: attempt + 1 });
        await delay(250 * 2 ** attempt, undefined, { signal: this.abort.signal });
      }
    }
  }
  available(playlist) {
    return playlist.segments.filter(
      (segment) => !segment.prefetch || (this.lowLatency && this.allowPrefetch && segment.safe),
    );
  }
  interval(playlist) {
    return (
      this.pollIntervalMs ?? (this.lowLatency ? 250 : Math.max(250, Math.min(2000, playlist.targetDuration * 500)))
    );
  }
  async initialization(init) {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await this.request(init.url, "initialization", 15000, init.range);
        if (!response.ok) {
          await response.body?.cancel();
          throw failure("HTTP", "initialization", response.status);
        }
        return await initializationBytes(response, this.responseSignals.get(response), init.range);
      } catch (error) {
        this.abort.signal.throwIfAborted();
        const failed = describeFailure(error, "initialization");
        if (attempt >= 2 || ["FORMAT", "URL"].includes(failed.code) || (failed.status && !transient(failed.status)))
          throw failed;
        this.onDiagnostic({ ...details(failed), attempt: attempt + 1 });
        await delay(250 * 2 ** attempt, undefined, { signal: this.abort.signal });
      }
    }
  }
  async start(source) {
    if (this.source || !isTwitchMediaUrl(source)) throw failure("URL", "playlist");
    this.source = source;
    const initial = await this.playlist();
    this.abort.signal.throwIfAborted();
    const edge = this.available(initial).at(-1);
    this.ad(Boolean(edge?.ad));
    const fragmented = initial.format === "fmp4";
    const route = `/${randomBytes(24).toString("hex")}/live.${fragmented ? "mp4" : "ts"}`;
    this.server = createServer((request, response) => {
      const expectedHost = `127.0.0.1:${this.server.address()?.port}`;
      if (
        request.method !== "GET" ||
        request.url !== route ||
        request.headers.origin ||
        request.headers.host !== expectedHost ||
        request.socket.remoteAddress !== "127.0.0.1" ||
        this.connected ||
        this.abort.signal.aborted
      ) {
        response.writeHead(404).end();
        return;
      }
      this.connected = true;
      response.writeHead(200, {
        "Content-Type": fragmented ? "video/mp4" : "video/mp2t",
        "Cache-Control": "no-store",
        Connection: "close",
      });
      response.flushHeaders();
      response.on("close", () => this.abort.abort());
      void this.pump(response, initial).catch((error) => {
        if (!this.abort.signal.aborted) this.onFailure(details(describeFailure(error, "segment")));
        response.destroy();
      });
    });
    this.server.listen(0, "127.0.0.1");
    try {
      await once(this.server, "listening", { signal: this.abort.signal });
      this.abort.signal.throwIfAborted();
    } catch (error) {
      this.close();
      throw describeFailure(error, "transport");
    }
    return `http://127.0.0.1:${this.server.address().port}${route}`;
  }
  async pump(output, playlist) {
    const initial = this.available(playlist);
    // A fixed two-entry window includes a whole completed segment before a
    // lone prefetch (or two completed segments when prefetch is absent). Start
    // at the first fetchable edge instead; later prefetches may still be future.
    const first = this.lowLatency
      ? initial.find((segment) => segment.prefetch) || initial.at(-1)
      : initial[Math.max(0, initial.length - 3)];
    let next = first.sequence;
    if (initial.at(-1).ad) {
      const lastContent = initial.findLastIndex((segment) => !segment.ad);
      next = initial[lastContent + 1].sequence;
    }
    let progressedAt = this.now();
    let retries = 0;
    let cachedInit = null;
    let emittedInit = null;
    let initializationNeeded = false;
    const timeline = new Fmp4Timeline();
    while (!this.abort.signal.aborted) {
      let wasPaused = false;
      while (this.paused) {
        wasPaused = true;
        await delay(250, undefined, { signal: this.abort.signal });
      }
      if (wasPaused) {
        playlist = await this.playlist();
        progressedAt = this.now();
      }
      const available = this.available(playlist);
      if ((available[0]?.sequence ?? next) > next) initializationNeeded = true;
      next = Math.max(next, available[0]?.sequence ?? next);
      const segment = available.find((item) => item.sequence === next);
      if (segment?.ad || segment?.gap) {
        if (segment.ad) this.ad(true);
        initializationNeeded = true;
        next++;
        progressedAt = this.now();
        retries = 0;
        // Do not request marked advertisements, even to discard their bytes.
        // Keep the placeholder until actual live content is available again.
        continue;
      }
      if (segment) {
        if (segment.init) {
          const key = JSON.stringify(segment.init);
          if (
            initializationNeeded ||
            emittedInit?.key !== key ||
            (segment.discontinuity && emittedInit?.sequence !== segment.sequence)
          ) {
            if (cachedInit?.key !== key) cachedInit = { key, bytes: await this.initialization(segment.init) };
            timeline.initialize(cachedInit.bytes);
            timeline.discontinuity();
            if (!output.write(cachedInit.bytes)) await once(output, "drain", { signal: this.abort.signal });
            emittedInit = { key, sequence: segment.sequence };
            initializationNeeded = false;
          }
        } else emittedInit = null;
        const response = await this.request(segment.url, "segment", 15000, segment.range);
        if (!response.ok || !response.body) {
          await response.body?.cancel();
          const retryable = transient(response.status) || (segment.prefetch && [404, 425].includes(response.status));
          if (!retryable) throw failure("HTTP", "segment", response.status);
          this.onDiagnostic({ code: "HTTP", stage: "segment", status: response.status, attempt: ++retries });
        } else {
          let bytes = 0;
          try {
            validateRangeResponse(response, segment.range, "segment-body");
            const body = readBody(response, this.responseSignals.get(response));
            const chunks = segment.init ? timeline.rewrite(body) : body;
            for await (const chunk of chunks) {
              if (!chunk.byteLength) continue;
              bytes += chunk.byteLength;
              if (segment.range && bytes > segment.range.length) throw failure("FORMAT", "segment-body");
              this.ad(false);
              if (!output.write(chunk)) await once(output, "drain", { signal: this.abort.signal });
            }
          } catch (error) {
            await response.body?.cancel().catch(() => {});
            throw describeFailure(error, "segment-body");
          }
          if (!bytes || (segment.range && bytes !== segment.range.length)) throw failure("FORMAT", "segment-body");
          next++;
          progressedAt = this.now();
          retries = 0;
          // The next growing segment may already be in this playlist. Do not
          // insert another playlist round trip before opening that response.
          if (!this.lowLatency || !this.available(playlist).some((item) => item.sequence === next))
            playlist = await this.playlist();
          continue;
        }
      } else if (playlist.ended) {
        output.end();
        return;
      }
      if (this.now() - progressedAt > (this.adBreak ? this.adStallTimeoutMs : this.stallTimeoutMs))
        throw failure("STALLED", "playlist");
      await delay(this.interval(playlist), undefined, { signal: this.abort.signal });
      playlist = await this.playlist();
    }
  }
  setPaused(paused) {
    this.paused = Boolean(paused);
  }
  close() {
    this.abort.abort();
    this.server?.closeAllConnections();
    this.server?.close();
    this.ad(false);
  }
}
