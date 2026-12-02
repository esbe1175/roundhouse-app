import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { get } from "node:http";
import { TwitchLiveStream, parseTwitchPlaylist, isTwitchMediaUrl } from "../standalone/main/player/twitch-live.mjs";
import { initialization, fragment } from "./helpers/fmp4-fixture.mjs";

const source = "https://video-weaver.eu.hls.ttvnw.net/live.m3u8?private=signed-token";
const dated = "#EXT-X-PROGRAM-DATE-TIME:2026-10-09T12:00:00.000Z\n";
function manifest(entries, { sequence = 10, date = "", markers = "", prefetch = "", ended = false } = {}) {
  return (
    `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${sequence}\n${markers}${date}` +
    entries.map(([name, title = ""]) => `#EXTINF:2,${title}\n${name}.ts\n`).join("") +
    prefetch +
    (ended ? "#EXT-X-ENDLIST\n" : "")
  );
}
async function until(predicate, timeout = 1500) {
  const end = Date.now() + timeout;
  while (!predicate()) {
    assert.ok(Date.now() < end, "Timed out waiting for controlled transport progress.");
    await delay(5);
  }
}
const consume = async (url) => [...new Uint8Array(await (await fetch(url)).arrayBuffer())];

test("Twitch media validation allows CDN subdomains and rejects arbitrary upstreams and credentials", () => {
  assert.equal(isTwitchMediaUrl(source), true);
  assert.equal(isTwitchMediaUrl("https://video-edge.example.jtvnw.net/live.ts"), true);
  for (const url of [
    "http://video-weaver.eu.hls.ttvnw.net/live.m3u8",
    "https://ttvnw.net.attacker.test/live.m3u8",
    "https://user:password@video-weaver.eu.hls.ttvnw.net/live.m3u8",
    "https://video-weaver.eu.hls.ttvnw.net:444/live.m3u8",
    "https://127.0.0.1/live.m3u8",
    "https://video-weaver.eu.hls.ttvnw.net/live.m3u8#fragment",
  ])
    assert.equal(isTwitchMediaUrl(url), false, url);
});

test("Twitch parser marks title/date-range ads, merges end metadata, and suppresses uncertain prefetch", () => {
  const markers =
    '#EXT-X-DATERANGE:ID="stitched-ad-pod",CLASS="twitch-stitched-ad",START-DATE="2026-10-09T12:00:02Z",DURATION=4,X-TV-TWITCH-AD-ROLL-TYPE="MIDROLL"\n';
  const parsed = parseTwitchPlaylist(
    manifest([["one"], ["two"], ["three"], ["four"]], { date: dated, markers }),
    source,
  );
  assert.deepEqual(
    parsed.segments.map((segment) => segment.ad),
    [false, true, true, false],
  );
  const partial = parseTwitchPlaylist(
    manifest([["one"]], {
      date: dated,
      markers: '#EXT-X-DATERANGE:ID="stitched-ad-open",START-DATE="2026-10-09T12:00:00Z"\n',
    }),
    source,
  );
  assert.equal(partial.segments[0].ad, true);
  const completed = parseTwitchPlaylist(
    manifest([["live"]], {
      sequence: 12,
      date: dated.replace("12:00:00", "12:00:04"),
      markers: '#EXT-X-DATERANGE:ID="stitched-ad-open",END-DATE="2026-10-09T12:00:04Z"\n',
    }),
    source,
    { adRanges: partial.adRanges },
  );
  assert.equal(completed.segments[0].ad, false);
  const uncertain = parseTwitchPlaylist(
    manifest([["one"]], { date: dated, prefetch: "#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-PREFETCH:two.ts\n" }),
    source,
  );
  assert.equal(uncertain.segments[1].url, "https://video-weaver.eu.hls.ttvnw.net/two.ts");
  assert.equal(uncertain.segments[1].ad, true);
  assert.equal(parseTwitchPlaylist(manifest([["ad", "Amazon stitched ad"]]), source).segments[0].ad, true);
  assert.equal(
    parseTwitchPlaylist(manifest([["live"]], { markers }), source).segments[0].ad,
    true,
    "Undated segments cannot be safely matched to a declared advertisement interval.",
  );
});

test("Twitch live-sequence markers allow content prefetch after a redundant discontinuity but preserve ad boundaries", () => {
  const prefetch = "#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-LIVE-SEQUENCE:11\n#EXT-X-TWITCH-PREFETCH:next.ts\n";
  const live = parseTwitchPlaylist(manifest([["live"]], { date: dated, prefetch }), source);
  assert.equal(live.segments[1].ad, false);
  assert.equal(live.segments[1].discontinuity, true, "A live marker does not erase a physical media clock boundary");
  const advertisement = parseTwitchPlaylist(manifest([["ad", "Amazon"]], { date: dated, prefetch }), source);
  assert.equal(advertisement.segments[1].ad, true);
  const datedAd = parseTwitchPlaylist(
    manifest([["live"]], {
      date: dated,
      prefetch,
      markers: '#EXT-X-DATERANGE:ID="stitched-ad-next",START-DATE="2026-10-09T12:00:02Z",DURATION=2\n',
    }),
    source,
  );
  assert.equal(datedAd.segments[0].ad, false);
  assert.equal(datedAd.segments[1].ad, true);
});

test("a live marker keeps same-map prefetch timestamp resets continuous", { timeout: 5000 }, async () => {
  let after = false;
  const init = initialization(),
    before = fragment(1);
  const jumped = fragment(2, { tracks: [{ id: 1, time: 62000n }] });
  const resumed = fragment(2, { tracks: [{ id: 1, time: 2000n }] });
  const stream = new TwitchLiveStream({
    lowLatency: true,
    fetchMedia: async (url) => {
      if (url === source)
        return new Response(
          manifest([["before"]], {
            date: dated,
            markers: '#EXT-X-MAP:URI="init.mp4"\n',
            ended: after,
            prefetch: after
              ? "#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-LIVE-SEQUENCE:11\n#EXT-X-TWITCH-PREFETCH:after.m4s\n"
              : "",
          }).replace("before.ts", "before.m4s"),
        );
      if (url.endsWith("/init.mp4")) return new Response(init);
      if (url.endsWith("/before.m4s")) {
        after = true;
        return new Response(before);
      }
      assert.ok(url.endsWith("/after.m4s"));
      return new Response(jumped);
    },
  });
  try {
    assert.deepEqual(
      Buffer.from(await consume(await stream.start(source))),
      Buffer.concat([init, before, init, resumed]),
    );
  } finally {
    stream.close();
  }
});

test("Twitch playlists fail closed for encryption, unsupported partial playlists, oversized/malformed metadata or foreign segments", () => {
  const valid = manifest([["one"]]);
  for (const text of [
    valid + '#EXT-X-KEY:METHOD=AES-128,URI="secret.key"\n',
    valid + "#EXT-X-BYTERANGE:100@0\n",
    valid + '#EXT-X-PART:DURATION=0.25,URI="part.ts"\n',
    valid.replace("MEDIA-SEQUENCE:10", "MEDIA-SEQUENCE:bogus"),
    valid.replace("TARGETDURATION:2", "TARGETDURATION:bogus"),
    valid.replace("#EXTINF:2,", "#EXTINF:bogus,"),
    valid.replace("one.ts", "https://foreign.test/private-token.ts"),
    valid + '#EXT-X-DATERANGE:ID="stitched-ad-bad",START-DATE="invalid"\n',
    valid + "x".repeat(512 * 1024),
    "#EXTM3U\n" + Array.from({ length: 513 }, (_, i) => `#EXTINF:2,\n${i}.ts\n`).join(""),
    "#EXTM3U\n#EXT-X-TWITCH-PREFETCH:one.ts\n",
  ])
    assert.throws(
      () => parseTwitchPlaylist(text, source),
      (error) => ["FORMAT", "URL"].includes(error.code) && error.stage === "playlist",
    );
  assert.equal(parseTwitchPlaylist(valid + "#EXT-X-KEY:METHOD=NONE\n", source).segments.length, 1);
  assert.equal(parseTwitchPlaylist(valid.replaceAll("\n", "\r\n"), source).segments[0].sequence, 10);
  const tooManyRanges = Array.from(
    { length: 129 },
    (_, i) => `#EXT-X-DATERANGE:ID="stitched-ad-${i}",START-DATE="2026-10-09T12:00:00Z",DURATION=2\n`,
  ).join("");
  assert.throws(
    () => parseTwitchPlaylist(valid + tooManyRanges, source),
    (error) => error.code === "FORMAT" && error.stage === "playlist",
  );
});

test("fMP4 parser retains immutable per-segment initialization, discontinuities and explicit/implicit byte ranges", () => {
  const text = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXT-X-MEDIA-SEQUENCE:20
#EXT-X-MAP:URI="init.mp4",BYTERANGE="4@0"
${dated}#EXTINF:2,
#EXT-X-BYTERANGE:3@20
media.mp4
#EXTINF:2,
#EXT-X-BYTERANGE:3
media.mp4
#EXT-X-DISCONTINUITY
#EXT-X-MAP:URI="init.mp4",BYTERANGE="4"
#EXTINF:2,
fragment.m4s
#EXT-X-TWITCH-PREFETCH:next.m4s
`;
  const parsed = parseTwitchPlaylist(text, source);
  assert.equal(parsed.format, "fmp4");
  assert.deepEqual(
    parsed.segments.map((segment) => segment.range),
    [{ offset: 20, length: 3 }, { offset: 23, length: 3 }, undefined, undefined],
  );
  assert.equal(parsed.segments[0].init, parsed.segments[1].init);
  assert.deepEqual(parsed.segments[0].init.range, { offset: 0, length: 4 });
  assert.deepEqual(parsed.segments[2].init.range, { offset: 4, length: 4 });
  assert.equal(parsed.segments[2].init, parsed.segments[3].init);
  assert.deepEqual(
    parsed.segments.map((segment) => segment.discontinuity),
    [false, false, true, false],
  );
  assert.throws(() => {
    parsed.segments[0].init.range.offset = 100;
  }, TypeError);
  assert.equal(parseTwitchPlaylist(manifest([["ordinary"]]), source).format, "mpegts");
});

test("initialization and media ranges reject foreign addresses, ambiguity, overflow and oversized data declarations", () => {
  const prefix = "#EXTM3U\n#EXT-X-TARGETDURATION:2\n";
  const suffix = "#EXTINF:2,\nsegment.m4s\n";
  for (const tags of [
    '#EXT-X-MAP:URI="https://foreign.test/private-init.mp4"\n',
    '#EXT-X-MAP:URI="init.mp4",URI="other.mp4"\n',
    '#EXT-X-MAP:BYTERANGE="4@0"\n',
    '#EXT-X-MAP:URI="init.mp4",BYTERANGE="0@0"\n',
    '#EXT-X-MAP:URI="init.mp4",BYTERANGE="4"\n',
    '#EXT-X-MAP:URI="init.mp4",BYTERANGE="4.5@0"\n',
    '#EXT-X-MAP:URI="init.mp4",BYTERANGE="4194305@0"\n',
    '#EXT-X-MAP:URI="init.mp4",BYTERANGE="4@9007199254740990"\n',
    "#EXT-X-BYTERANGE:67108865@0\n",
    "#EXT-X-BYTERANGE:4\n",
    "#EXT-X-BYTERANGE:4@0\n#EXT-X-BYTERANGE:4@4\n",
    '#EXT-X-MAP:URI="first.mp4",BYTERANGE="4@0"\n#EXT-X-MAP:URI="second.mp4",BYTERANGE="4"\n',
    "#EXT-X-BYTERANGE:4@0\n#EXTINF:2,\nfirst.m4s\n#EXT-X-BYTERANGE:4\n",
  ])
    assert.throws(
      () => parseTwitchPlaylist(prefix + tags + suffix, source),
      (error) => ["FORMAT", "URL"].includes(error.code),
    );
});

test(
  "fMP4 live and prefetch fragments include their initialization exactly once with the correct loopback media type",
  { timeout: 5000 },
  async () => {
    for (const lowLatency of [false, true]) {
      const calls = [];
      const init = initialization(),
        first = fragment(1),
        second = fragment(2, { tracks: [{ id: 1, time: 2000n }] });
      const text = manifest([["one"]], {
        date: dated,
        markers: '#EXT-X-MAP:URI="init.mp4"\n',
        prefetch: "#EXT-X-TWITCH-PREFETCH:two.m4s\n",
        ended: true,
      }).replace("one.ts", "one.m4s");
      const stream = new TwitchLiveStream({
        lowLatency,
        fetchMedia: async (url) => {
          calls.push(url);
          if (url === source) return new Response(text);
          if (url.endsWith("/init.mp4")) return new Response(init);
          return new Response(url.endsWith("/one.m4s") ? first : second);
        },
      });
      try {
        const url = await stream.start(source);
        assert.match(url, /\/[a-f0-9]{48}\/live\.mp4$/);
        const response = await fetch(url);
        assert.equal(response.headers.get("content-type"), "video/mp4");
        assert.deepEqual(
          Buffer.from(await response.arrayBuffer()),
          Buffer.concat(lowLatency ? [init, second] : [init, first]),
        );
        assert.equal(calls.filter((url) => url.endsWith("/init.mp4")).length, 1);
      } finally {
        stream.close();
      }
    }
  },
);

test(
  "initialization repeats at discontinuities or map changes without duplicating it on a transient segment retry",
  { timeout: 5000 },
  async () => {
    const calls = [];
    let retried = false;
    const oldInit = initialization(9),
      newInit = initialization(8),
      fragments = [
        fragment(1),
        fragment(2, { tracks: [{ id: 1, time: 2000n }] }),
        fragment(3, { tracks: [{ id: 1, time: 4000n }] }),
      ];
    const text = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXT-X-MEDIA-SEQUENCE:10
#EXT-X-MAP:URI="old.mp4"
#EXTINF:2,
one.m4s
#EXT-X-DISCONTINUITY
#EXTINF:2,
two.m4s
#EXT-X-MAP:URI="new.mp4"
#EXTINF:2,
three.m4s
#EXT-X-ENDLIST
`;
    const stream = new TwitchLiveStream({
      pollIntervalMs: 1,
      fetchMedia: async (url) => {
        calls.push(url);
        if (url === source) return new Response(text);
        if (url.endsWith("/old.mp4")) return new Response(oldInit);
        if (url.endsWith("/new.mp4")) return new Response(newInit);
        if (url.endsWith("/two.m4s") && !retried) {
          retried = true;
          return new Response(null, { status: 503 });
        }
        return new Response(fragments[url.endsWith("/one.m4s") ? 0 : url.endsWith("/two.m4s") ? 1 : 2]);
      },
    });
    try {
      assert.deepEqual(
        Buffer.from(await consume(await stream.start(source))),
        Buffer.concat([oldInit, fragments[0], oldInit, fragments[1], newInit, fragments[2]]),
      );
      assert.equal(
        calls.filter((url) => url.endsWith("/old.mp4")).length,
        1,
        "Repeated initialization can reuse the bounded current map",
      );
      assert.equal(calls.filter((url) => url.endsWith("/new.mp4")).length, 1);
    } finally {
      stream.close();
    }
  },
);

test(
  "fMP4 preroll and midroll never download advertisement maps or fragments and reinitialize resumed content",
  { timeout: 5000 },
  async () => {
    for (const preroll of [true, false]) {
      let phase = preroll ? 1 : 0,
        adReads = 0;
      const calls = [],
        ads = [];
      const init = initialization(),
        before = fragment(1),
        after = fragment(2, { tracks: [{ id: 1, time: 62000n }], sidx: true }),
        resumed = fragment(2, { tracks: [{ id: 1, time: 2000n }], sidx: true });
      const stream = new TwitchLiveStream({
        pollIntervalMs: 1,
        onAdBreak: (value) => ads.push(value),
        fetchMedia: async (url) => {
          calls.push(url);
          if (url === source) {
            if (phase === 1 && ++adReads > 2) phase = 2;
            return new Response(
              manifest([[phase === 0 ? "before" : phase === 1 ? "commercial" : "after", phase === 1 ? "Amazon" : ""]], {
                sequence: 10 + phase,
                markers: `#EXT-X-MAP:URI="${phase === 1 ? "ad" : "content"}-init.mp4"\n`,
                ended: phase === 2,
              }).replaceAll(".ts", ".m4s"),
            );
          }
          assert.ok(
            !url.includes("/ad-init") && !url.includes("/commercial"),
            "No advertisement initialization or media may be requested",
          );
          if (url.endsWith("/content-init.mp4")) return new Response(init);
          if (url.endsWith("/before.m4s")) {
            phase = 1;
            return new Response(before);
          }
          return new Response(after);
        },
      });
      try {
        assert.deepEqual(
          Buffer.from(await consume(await stream.start(source))),
          Buffer.concat(preroll ? [init, after] : [init, before, init, resumed]),
        );
        assert.deepEqual(ads, [true, false]);
        assert.equal(calls.filter((url) => url.endsWith("/content-init.mp4")).length, 1);
      } finally {
        stream.close();
      }
    }
  },
);

test(
  "a skipped gap reinitializes the same map without a surviving discontinuity marker",
  { timeout: 5000 },
  async () => {
    const calls = [];
    const init = initialization(),
      before = fragment(1),
      after = fragment(3, { tracks: [{ id: 1, time: 4000n }] }),
      resumed = fragment(3, { tracks: [{ id: 1, time: 2000n }] });
    const text = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXT-X-MEDIA-SEQUENCE:10
#EXT-X-MAP:URI="init.mp4"
#EXTINF:2,
before.m4s
#EXT-X-GAP
#EXTINF:2,
missing.m4s
#EXTINF:2,
after.m4s
#EXT-X-ENDLIST
`;
    const stream = new TwitchLiveStream({
      fetchMedia: async (url) => {
        calls.push(url);
        if (url === source) return new Response(text);
        assert.ok(!url.endsWith("/missing.m4s"));
        return new Response(url.endsWith("/init.mp4") ? init : url.endsWith("/before.m4s") ? before : after);
      },
    });
    try {
      assert.deepEqual(
        Buffer.from(await consume(await stream.start(source))),
        Buffer.concat([init, before, init, resumed]),
      );
      assert.equal(calls.filter((url) => url.endsWith("/init.mp4")).length, 1);
    } finally {
      stream.close();
    }
  },
);

test(
  "map and fragment byte ranges are requested exactly, including implicit continuation ranges",
  { timeout: 5000 },
  async () => {
    const ranges = [];
    const init = initialization(),
      first = fragment(1),
      second = fragment(2, { tracks: [{ id: 1, time: 2000n }] }),
      firstOffset = 4 + init.length + 6,
      secondOffset = firstOffset + first.length,
      file = Buffer.concat([Buffer.alloc(4), init, Buffer.alloc(6), first, second]);
    const text = `#EXTM3U
#EXT-X-TARGETDURATION:2
#EXT-X-MEDIA-SEQUENCE:10
#EXT-X-MAP:URI="file.mp4",BYTERANGE="${init.length}@4"
#EXTINF:2,
#EXT-X-BYTERANGE:${first.length}@${firstOffset}
file.mp4
#EXTINF:2,
#EXT-X-BYTERANGE:${second.length}
file.mp4
#EXT-X-ENDLIST
`;
    const expectedRanges = [
      `bytes=4-${4 + init.length - 1}`,
      `bytes=${firstOffset}-${secondOffset - 1}`,
      `bytes=${secondOffset}-${file.length - 1}`,
    ];
    const stream = new TwitchLiveStream({
      fetchMedia: async (url, options) => {
        if (url === source) return new Response(text);
        const range = options.headers.Range;
        ranges.push(range);
        assert.equal(options.credentials, "omit");
        assert.equal(options.headers["Accept-Encoding"], "identity");
        assert.equal(options.headers.Authorization, undefined);
        assert.ok(expectedRanges.includes(range));
        const [, start, end] = range.match(/^bytes=(\d+)-(\d+)$/),
          bytes = file.subarray(Number(start), Number(end) + 1);
        return new Response(bytes, {
          status: 206,
          headers: {
            "Content-Range": range.replace("=", " ") + `/${file.length}`,
            "Content-Length": String(bytes.length),
          },
        });
      },
    });
    try {
      assert.deepEqual(Buffer.from(await consume(await stream.start(source))), Buffer.concat([init, first, second]));
      assert.deepEqual(ranges, expectedRanges);
    } finally {
      stream.close();
    }
  },
);

test(
  "initialization rejects ignored/mismatched ranges, short bodies, oversized responses and unsafe redirects before emission",
  { timeout: 5000 },
  async () => {
    const init = { url: "https://video-weaver.eu.hls.ttvnw.net/init.mp4", range: { offset: 4, length: 2 } };
    for (const [status, headers, bytes] of [
      [200, {}, [1, 2]],
      [206, { "Content-Range": "bytes 0-1/20" }, [1, 2]],
      [206, { "Content-Range": "bytes 4-5/5" }, [1, 2]],
      [206, { "Content-Range": "bytes 4-5/20", "Content-Length": "3" }, [1, 2]],
      [206, { "Content-Range": "bytes 4-5/20", "Content-Encoding": "gzip" }, [1, 2]],
      [206, { "Content-Range": "bytes 4-5/20" }, [1]],
      [206, { "Content-Range": "bytes 4-5/20" }, [1, 2, 3]],
    ]) {
      const stream = new TwitchLiveStream({
        fetchMedia: async () => new Response(new Uint8Array(bytes), { status, headers }),
      });
      try {
        await assert.rejects(
          stream.initialization(init),
          (error) => error.code === "FORMAT" && error.stage === "initialization" && !error.message.includes("init.mp4"),
        );
      } finally {
        stream.close();
      }
    }
    let cancelled = false;
    const oversized = new TwitchLiveStream({
      fetchMedia: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(4 * 1024 * 1024 + 1));
            },
            cancel() {
              cancelled = true;
            },
          }),
        ),
    });
    try {
      await assert.rejects(
        oversized.initialization({ url: init.url }),
        (error) => error.code === "FORMAT" && error.stage === "initialization",
      );
      assert.equal(cancelled, true);
    } finally {
      oversized.close();
    }
    const requests = [];
    const redirected = new TwitchLiveStream({
      fetchMedia: async (url) => {
        requests.push(url);
        return new Response(null, { status: 302, headers: { Location: "https://foreign.test/private-token" } });
      },
    });
    try {
      await assert.rejects(
        redirected.initialization(init),
        (error) => error.code === "URL" && error.stage === "initialization",
      );
      assert.equal(requests.length, 1);
    } finally {
      redirected.close();
    }
  },
);

test(
  "invalid fMP4 initialization and fragment headers preserve distinct safe failure stages without raw fallback",
  { timeout: 5000 },
  async () => {
    for (const stage of ["initialization", "segment-body"]) {
      const calls = [],
        failures = [];
      const stream = new TwitchLiveStream({
        onFailure: (failure) => failures.push(failure),
        fetchMedia: async (url) => {
          calls.push(url);
          if (url === source)
            return new Response(
              manifest([["live"]], { markers: '#EXT-X-MAP:URI="init.mp4"\n', ended: true }).replace(
                "live.ts",
                "live.m4s",
              ),
            );
          if (url.endsWith("/init.mp4"))
            return new Response(stage === "initialization" ? Buffer.from([9]) : initialization());
          return new Response(Buffer.from([1, 2]));
        },
      });
      try {
        await consume(await stream.start(source)).catch(() => {});
        await until(() => failures.length);
        assert.deepEqual(failures, [{ code: "FORMAT", stage }]);
        assert.equal(calls.filter((url) => url === source).length, 1);
        assert.equal(
          calls.some((url) => url.endsWith("/live.m4s")),
          stage !== "initialization",
        );
        assert.ok(!JSON.stringify(failures).includes("private"));
      } finally {
        stream.close();
      }
    }
  },
);

test(
  "closing an in-flight initialization cancels its bounded body without emitting partial initialization or failure callbacks",
  { timeout: 5000 },
  async () => {
    let started = false,
      cancelled = false,
      mediaSignal;
    const failures = [];
    const stream = new TwitchLiveStream({
      onFailure: (failure) => failures.push(failure),
      fetchMedia: async (url, { signal }) => {
        if (url === source)
          return new Response(
            manifest([["live"]], { markers: '#EXT-X-MAP:URI="init.mp4"\n' }).replace("live.ts", "live.m4s"),
          );
        assert.ok(url.endsWith("/init.mp4"));
        mediaSignal = signal;
        return new Response(
          new ReadableStream({
            start(controller) {
              started = true;
              controller.enqueue(new Uint8Array([9]));
            },
            cancel() {
              cancelled = true;
            },
          }),
        );
      },
    });
    try {
      const response = await fetch(await stream.start(source));
      const reader = response.body.getReader();
      let emitted = false;
      const reading = reader
        .read()
        .then(() => {
          emitted = true;
        })
        .catch(() => {});
      await until(() => started);
      assert.equal(emitted, false, "Initialization must finish validation before any of its bytes reach MPV");
      stream.close();
      await reading;
      await until(() => cancelled);
      assert.equal(mediaSignal.aborted, true);
      assert.deepEqual(failures, []);
    } finally {
      stream.close();
    }
  },
);

test(
  "prerolls wait without downloading ads, tolerate a simulated 120-second break and resume live",
  { timeout: 5000 },
  async () => {
    const requested = [];
    const ads = [];
    const failures = [];
    let playlists = 0;
    let clock = 0;
    const stream = new TwitchLiveStream({
      pollIntervalMs: 2,
      now: () => clock,
      onAdBreak: (active) => ads.push(active),
      onFailure: (error) => failures.push(error),
      fetchMedia: async (url) => {
        requested.push(url);
        if (url === source) {
          clock += 30000;
          return new Response(
            ++playlists <= 6 ? manifest([["advert", "Amazon"]]) : manifest([["live"]], { sequence: 11, ended: true }),
          );
        }
        assert.ok(url.endsWith("/live.ts"), "Marked advertisements must never be requested.");
        return new Response(new Uint8Array([0x47, 11]));
      },
    });
    try {
      const url = await stream.start(source);
      assert.deepEqual(ads, [true]);
      assert.deepEqual(await consume(url), [0x47, 11]);
      assert.deepEqual(ads, [true, false]);
      assert.deepEqual(failures, []);
      assert.equal(requested.filter((url) => url.endsWith(".ts")).length, 1);
      assert.ok(clock >= 120000);
    } finally {
      stream.close();
    }
  },
);

test(
  "midroll suppresses date-range segment bytes and resumes in the same loopback connection",
  { timeout: 5000 },
  async () => {
    let stage = 0;
    const ads = [];
    const requested = [];
    const adPlaylist = manifest([["commercial"]], {
      sequence: 11,
      date: dated.replace("12:00:00", "12:00:02"),
      markers:
        '#EXT-X-DATERANGE:ID="stitched-ad-mid",CLASS="twitch-stitched-ad",START-DATE="2026-10-09T12:00:02Z",DURATION=2\n',
    });
    const stream = new TwitchLiveStream({
      pollIntervalMs: 2,
      onAdBreak: (active) => ads.push(active),
      fetchMedia: async (url) => {
        requested.push(url);
        if (url === source)
          return new Response(
            stage === 0
              ? manifest([["before"]], { date: dated })
              : stage === 1
                ? adPlaylist
                : manifest([["after"]], { sequence: 12, date: dated.replace("12:00:00", "12:00:04"), ended: true }),
          );
        if (url.endsWith("/before.ts")) {
          stage = 1;
          return new Response(new Uint8Array([1]));
        }
        assert.ok(url.endsWith("/after.ts"));
        return new Response(new Uint8Array([2]));
      },
    });
    try {
      const response = await fetch(await stream.start(source));
      const reader = response.body.getReader();
      assert.deepEqual([...(await reader.read()).value], [1]);
      await until(() => ads.includes(true));
      assert.ok(!requested.some((url) => url.endsWith("/commercial.ts")));
      stage = 2;
      assert.deepEqual([...(await reader.read()).value], [2]);
      assert.equal((await reader.read()).done, true);
      assert.deepEqual(ads, [true, false]);
      assert.equal(stream.connected, true);
    } finally {
      stream.close();
    }
  },
);

test(
  "low latency starts at the first safe prefetch or newest complete segment without replaying older media",
  { timeout: 5000 },
  async () => {
    for (const [prefetch, datedSegments, expected, allowPrefetch = true] of [
      ["", true, 12],
      ["#EXT-X-TWITCH-PREFETCH:13.ts\n", true, 13],
      ["#EXT-X-TWITCH-PREFETCH:13.ts\n#EXT-X-TWITCH-PREFETCH:14.ts\n", true, 13],
      ["#EXT-X-TWITCH-PREFETCH:13.ts\n", false, 12],
      ["#EXT-X-TWITCH-PREFETCH:13.ts\n", true, 12, false],
    ]) {
      const delivered = [],
        failures = [];
      const stream = new TwitchLiveStream({
        lowLatency: true,
        allowPrefetch,
        onFailure: (event) => failures.push(event),
        fetchMedia: async (url) => {
          if (url === source)
            return new Response(manifest([["10"], ["11"], ["12"]], { date: datedSegments ? dated : "", prefetch }));
          const sequence = Number(new URL(url).pathname.match(/(\d+)\.ts$/)[1]);
          delivered.push(sequence);
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new Uint8Array([sequence]));
              },
            }),
          );
        },
      });
      try {
        const reader = (await fetch(await stream.start(source))).body.getReader();
        assert.deepEqual([...(await reader.read()).value], [expected]);
        assert.deepEqual(delivered, [expected]);
        stream.close();
        await reader.cancel().catch(() => {});
        assert.deepEqual(failures, []);
      } finally {
        stream.close();
      }
    }
  },
);

test(
  "low latency moves directly into known prefetch instead of waiting for a slow playlist reload",
  { timeout: 5000 },
  async () => {
    let playlists = 0;
    const delivered = [];
    const stream = new TwitchLiveStream({
      lowLatency: true,
      fetchMedia: async (url, { signal }) => {
        if (url === source) {
          if (++playlists > 1) await delay(10000, undefined, { signal });
          return new Response(
            manifest([["10"], ["11"]], {
              date: dated,
              prefetch: "#EXT-X-TWITCH-PREFETCH:12.ts\n#EXT-X-TWITCH-PREFETCH:13.ts\n",
            }),
          );
        }
        const sequence = Number(new URL(url).pathname.match(/(\d+)\.ts$/)[1]);
        delivered.push(sequence);
        return new Response(new Uint8Array([sequence]));
      },
    });
    try {
      const reader = (await fetch(await stream.start(source), { signal: AbortSignal.timeout(800) })).body.getReader();
      const bytes = [];
      while (bytes.length < 2) bytes.push(...(await reader.read()).value);
      assert.deepEqual(bytes, [12, 13]);
      assert.deepEqual(delivered, [12, 13]);
      await reader.cancel();
    } finally {
      stream.close();
    }
  },
);

test("low latency receives unready prefetch bytes without waiting another second", { timeout: 5000 }, async () => {
  for (const status of [404, 425]) {
    let attempts = 0;
    const diagnostics = [];
    const stream = new TwitchLiveStream({
      lowLatency: true,
      onDiagnostic: (event) => diagnostics.push(event),
      fetchMedia: async (url) => {
        if (url === source)
          return new Response(
            manifest([["10"], ["11"]], {
              date: dated,
              prefetch: "#EXT-X-TWITCH-PREFETCH:12.ts\n",
              ended: true,
            }),
          );
        assert.ok(url.endsWith("/12.ts"), "Never replay older media while waiting for the edge");
        return ++attempts === 1 ? new Response(null, { status }) : new Response(new Uint8Array([12]));
      },
    });
    try {
      const response = await fetch(await stream.start(source), { signal: AbortSignal.timeout(800) });
      assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [12]);
      assert.equal(attempts, 2);
      assert.deepEqual(diagnostics, [{ code: "HTTP", stage: "segment", status, attempt: 1 }]);
    } finally {
      stream.close();
    }
  }
});

test(
  "an entitled ad-free playlist still uses the filtered transport and normal latency excludes prefetch",
  { timeout: 5000 },
  async () => {
    for (const lowLatency of [false, true]) {
      const delivered = [];
      const ads = [];
      const text = manifest([["10"], ["11"]], {
        date: dated,
        prefetch: "#EXT-X-TWITCH-PREFETCH:12.ts\n",
        ended: true,
      });
      const stream = new TwitchLiveStream({
        lowLatency,
        onAdBreak: (active) => ads.push(active),
        fetchMedia: async (url) => {
          if (url === source) return new Response(text);
          const number = Number(new URL(url).pathname.match(/(\d+)\.ts$/)[1]);
          delivered.push(number);
          return new Response(new Uint8Array([number]));
        },
      });
      try {
        const loopback = await stream.start(source);
        assert.match(loopback, /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/live\.ts$/);
        assert.deepEqual(await consume(loopback), lowLatency ? [12] : [10, 11]);
        assert.deepEqual(delivered, lowLatency ? [12] : [10, 11]);
        assert.deepEqual(ads, []);
      } finally {
        stream.close();
      }
    }
  },
);

test(
  "prefetch at an ad discontinuity is not downloaded until its finalized live replacement appears",
  { timeout: 5000 },
  async () => {
    let ready = false;
    const requested = [];
    const ads = [];
    const stream = new TwitchLiveStream({
      lowLatency: true,
      pollIntervalMs: 2,
      onAdBreak: (value) => ads.push(value),
      fetchMedia: async (url) => {
        requested.push(url);
        if (url === source)
          return new Response(
            ready
              ? manifest([["final-live"]], { sequence: 12, date: dated.replace("12:00:00", "12:00:04"), ended: true })
              : manifest([["old-live"]], {
                  date: dated,
                  prefetch: "#EXT-X-DISCONTINUITY\n#EXT-X-TWITCH-PREFETCH:uncertain.ts\n",
                }),
          );
        assert.ok(url.endsWith("/final-live.ts"));
        return new Response(new Uint8Array([12]));
      },
    });
    try {
      const url = await stream.start(source);
      const reading = consume(url);
      await until(() => requested.filter((url) => url === source).length >= 3);
      assert.deepEqual(ads, [true]);
      assert.equal(requested.filter((url) => url.endsWith(".ts")).length, 0);
      ready = true;
      assert.deepEqual(await reading, [12]);
      assert.deepEqual(ads, [true, false]);
    } finally {
      stream.close();
    }
  },
);

test(
  "loopback route rejects foreign origins/hosts/methods and closes an in-flight media body on cancellation",
  { timeout: 5000 },
  async () => {
    let cancelled = false;
    let mediaSignal;
    let segments = 0;
    const failures = [];
    const stream = new TwitchLiveStream({
      lowLatency: true,
      onFailure: (error) => failures.push(error),
      fetchMedia: async (url, options) => {
        if (url === source) return new Response(manifest([["one"]], { date: dated }));
        segments++;
        mediaSignal = options.signal;
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([0x47]));
            },
            cancel() {
              cancelled = true;
            },
          }),
        );
      },
    });
    try {
      const url = await stream.start(source);
      assert.equal((await fetch(new URL("/wrong/live.ts", url))).status, 404);
      assert.equal((await fetch(url, { method: "POST" })).status, 404);
      assert.equal((await fetch(url, { headers: { Origin: "https://untrusted.test" } })).status, 404);
      const foreignHostStatus = await new Promise((resolve, reject) => {
        get(url, { headers: { Host: "untrusted.test" } }, (response) => {
          response.resume();
          resolve(response.statusCode);
        }).on("error", reject);
      });
      assert.equal(foreignHostStatus, 404);
      const response = await fetch(url);
      const reader = response.body.getReader();
      assert.deepEqual([...(await reader.read()).value], [0x47]);
      assert.equal((await fetch(url)).status, 404);
      stream.close();
      await until(() => cancelled);
      assert.equal(mediaSignal.aborted, true);
      assert.equal(segments, 1);
      assert.deepEqual(failures, []);
      await reader.cancel().catch(() => {});
    } finally {
      stream.close();
    }
  },
);

test(
  "safe CDN redirects work and unsafe upstream redirects fail before contacting the new host",
  { timeout: 5000 },
  async () => {
    for (const safe of [true, false]) {
      const calls = [];
      const stream = new TwitchLiveStream({
        fetchMedia: async (url, options) => {
          calls.push(url);
          assert.equal(options.redirect, "manual");
          if (url === source)
            return new Response(null, {
              status: 302,
              headers: {
                location: safe ? "https://edge.jtvnw.net/live.m3u8" : "https://foreign.test/private-signed-token",
              },
            });
          if (url.endsWith(".m3u8")) return new Response(manifest([["one"]], { ended: true }));
          assert.equal(new URL(url).hostname, "edge.jtvnw.net");
          return new Response(new Uint8Array([1]));
        },
      });
      try {
        if (safe) assert.deepEqual(await consume(await stream.start(source)), [1]);
        else {
          await assert.rejects(
            stream.start(source),
            (error) => error.code === "URL" && !error.message.includes("signed-token"),
          );
          assert.equal(calls.length, 1);
        }
      } finally {
        stream.close();
      }
    }
  },
);

test(
  "stalled content and authorization expiry report only structured safe failure fields",
  { timeout: 5000 },
  async () => {
    for (const expired of [false, true]) {
      let playlists = 0;
      let clock = 0;
      const failures = [];
      const stream = new TwitchLiveStream({
        pollIntervalMs: 1,
        stallTimeoutMs: 10,
        now: () => clock,
        onFailure: (error) => failures.push(error),
        fetchMedia: async (url) => {
          if (url === source) {
            clock += 20;
            if (++playlists > 1 && expired) return new Response("private token error", { status: 403 });
            return new Response(manifest([["one"]]));
          }
          return new Response(new Uint8Array([1]));
        },
      });
      try {
        await consume(await stream.start(source)).catch(() => {});
        assert.deepEqual(failures, [
          expired ? { code: "HTTP", stage: "playlist", status: 403 } : { code: "STALLED", stage: "playlist" },
        ]);
        assert.ok(!JSON.stringify(failures).includes("private"));
      } finally {
        stream.close();
      }
    }
  },
);

test(
  "partial media failures do not replay bytes; paused streams and aborted startup stay bounded",
  { timeout: 5000 },
  async () => {
    let attempts = 0;
    const failures = [];
    const stream = new TwitchLiveStream({
      onFailure: (error) => failures.push(error),
      fetchMedia: async (url) => {
        if (url === source) return new Response(manifest([["one"]]));
        attempts++;
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([1]));
              setTimeout(() => controller.error(new Error("private signed URL error")), 10);
            },
          }),
        );
      },
    });
    try {
      stream.setPaused(true);
      const consuming = consume(await stream.start(source)).catch(() => {});
      await delay(20);
      assert.equal(attempts, 0);
      stream.setPaused(false);
      await consuming;
      assert.equal(attempts, 1);
      assert.deepEqual(failures, [{ code: "NETWORK", stage: "segment-body" }]);
    } finally {
      stream.close();
    }
    const starting = new TwitchLiveStream({
      fetchMedia: async (_url, { signal }) => {
        await delay(5000, undefined, { signal });
        return new Response(manifest([["one"]]));
      },
    });
    const pending = starting.start(source);
    starting.close();
    await assert.rejects(pending);
    assert.equal(starting.server, undefined);
  },
);

test(
  "transient playlists and unready prefetch retry without leaking failures or replaying emitted media",
  { timeout: 5000 },
  async () => {
    let playlists = 0;
    let prefetchAttempts = 0;
    let ready = false;
    const delivered = [];
    const diagnostics = [];
    const failures = [];
    const initial = manifest([["10"], ["11"]], { date: dated, prefetch: "#EXT-X-TWITCH-PREFETCH:12.ts\n" });
    const stream = new TwitchLiveStream({
      lowLatency: true,
      pollIntervalMs: 2,
      onDiagnostic: (event) => diagnostics.push(event),
      onFailure: (event) => failures.push(event),
      fetchMedia: async (url) => {
        if (url === source) {
          playlists++;
          if (playlists === 2) return new Response("private error", { status: 503 });
          if (playlists === 3) throw new TypeError("upstream private signed-token URL");
          return new Response(ready ? manifest([["12"], ["13"]], { sequence: 12, ended: true }) : initial);
        }
        const sequence = Number(new URL(url).pathname.match(/(\d+)\.ts$/)[1]);
        if (sequence === 12 && ++prefetchAttempts <= 2) return new Response(null, { status: 404 });
        if (sequence === 12) ready = true;
        delivered.push(sequence);
        return new Response(new Uint8Array([sequence]));
      },
    });
    try {
      assert.deepEqual(await consume(await stream.start(source)), [12, 13]);
      assert.deepEqual(delivered, [12, 13]);
      assert.equal(prefetchAttempts, 3);
      assert.deepEqual(
        diagnostics.map((event) => [event.code, event.stage]),
        [
          ["HTTP", "segment"],
          ["HTTP", "playlist"],
          ["NETWORK", "playlist"],
          ["HTTP", "segment"],
        ],
      );
      assert.ok(!JSON.stringify(diagnostics).includes("private"));
      assert.deepEqual(failures, []);
    } finally {
      stream.close();
    }
  },
);

test(
  "oversized playlist bodies cancel early and unsupported playback never falls through to the raw stream",
  { timeout: 5000 },
  async () => {
    for (const oversized of [false, true]) {
      let cancelled = false;
      const calls = [];
      const stream = new TwitchLiveStream({
        fetchMedia: async (url) => {
          calls.push(url);
          if (!oversized) return new Response(manifest([["encrypted"]]) + '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n');
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new Uint8Array(256 * 1024));
                controller.enqueue(new Uint8Array(256 * 1024));
                controller.enqueue(new Uint8Array(1));
              },
              cancel() {
                cancelled = true;
              },
            }),
          );
        },
      });
      try {
        await assert.rejects(stream.start(source), (error) => error.code === "FORMAT" && error.stage === "playlist");
        assert.equal(calls.length, 1);
        assert.equal(stream.server, undefined);
        if (oversized) assert.equal(cancelled, true);
      } finally {
        stream.close();
      }
    }
  },
);
