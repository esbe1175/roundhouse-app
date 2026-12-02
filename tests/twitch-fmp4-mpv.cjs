const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { pathToFileURL } = require("node:url");
const { setTimeout: delay } = require("node:timers/promises");

const root = path.resolve(__dirname, "..");
const mpvPath = path.join(root, "resources", "mpv", "mpv.exe");

async function until(check, description, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(50);
  }
  throw new Error(`Timed out: ${description}`);
}

function boxes(bytes, start = 0, end = bytes.length) {
  const result = [];
  let offset = start;
  while (offset < end) {
    assert.ok(offset + 8 <= end, "complete ISO box header");
    let size = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    let header = 8;
    if (size === 1) {
      assert.ok(offset + 16 <= end);
      size = Number(bytes.readBigUInt64BE(offset + 8));
      header = 16;
    } else if (size === 0) size = end - offset;
    assert.ok(Number.isSafeInteger(size) && size >= header && offset + size <= end, `bounded ${type} box`);
    result.push({ type, offset, size, header });
    offset += size;
  }
  return result;
}

function descendants(bytes, type, start = 0, end = bytes.length) {
  const found = [];
  for (const box of boxes(bytes, start, end)) {
    if (box.type === type) found.push(box);
    if (["moov", "trak", "mdia", "moof", "traf"].includes(box.type))
      found.push(...descendants(bytes, type, box.offset + box.header, box.offset + box.size));
  }
  return found;
}

function shiftDecodeTime(fragment, seconds, tracks) {
  const result = Buffer.from(fragment);
  const containers = descendants(result, "traf");
  assert.equal(containers.length, 2, "both generated H.264 and AAC tracks per fragment");
  for (const container of containers) {
    const children = boxes(result, container.offset + container.header, container.offset + container.size);
    const header = children.find((box) => box.type === "tfhd");
    const box = children.find((box) => box.type === "tfdt");
    assert.ok(header && box);
    const timescale = tracks.get(result.readUInt32BE(header.offset + header.header + 4));
    assert.ok(timescale > 0);
    const ticks = timescale * seconds;
    const version = result[box.offset + box.header];
    const offset = box.offset + box.header + 4;
    if (version === 1) result.writeBigUInt64BE(result.readBigUInt64BE(offset) + BigInt(ticks), offset);
    else {
      assert.equal(version, 0);
      result.writeUInt32BE(result.readUInt32BE(offset) + ticks, offset);
    }
  }
  const indices = boxes(result).filter((box) => box.type === "sidx");
  assert.equal(indices.length, 2, "real segment indexes for both tracks");
  for (const box of indices) {
    const ticks = result.readUInt32BE(box.offset + box.header + 8) * seconds;
    const version = result[box.offset + box.header];
    const offset = box.offset + box.header + 12;
    if (version === 1) result.writeBigUInt64BE(result.readBigUInt64BE(offset) + BigInt(ticks), offset);
    else {
      assert.equal(version, 0);
      result.writeUInt32BE(result.readUInt32BE(offset) + ticks, offset);
    }
  }
  return result;
}

function mediaResponse(bytes) {
  let offset = 0;
  let index = 0;
  const chunks = [1, 7, 19, 253, 8191];
  return new Response(
    new ReadableStream({
      pull(controller) {
        if (offset === bytes.length) {
          controller.close();
          return;
        }
        const end = Math.min(bytes.length, offset + chunks[index++ % chunks.length]);
        controller.enqueue(bytes.subarray(offset, end));
        offset = end;
      },
    }),
    { headers: { "Content-Length": String(bytes.length) } },
  );
}

async function encodeFixture(directory, { gopFrames = 60, timestampGap = 60, timestampOffset = 6 * 3600 } = {}) {
  const output = path.join(directory, "fixture.mp4");
  const child = spawn(
    mpvPath,
    [
      "--no-config",
      "--no-terminal",
      "--ovc=libx264",
      `--ovcopts=preset=ultrafast,g=${gopFrames},bf=0,sc_threshold=0`,
      "--oac=aac",
      "--of=mp4",
      "--ofopts=movflags=frag_keyframe+empty_moov+default_base_moof+dash",
      `--o=${output}`,
      `--frames=${gopFrames * 4}`,
      "--vf=format=yuv420p",
      "--audio-file=av://lavfi:sine=frequency=440:sample_rate=48000",
      "av://lavfi:testsrc=size=160x90:rate=30",
    ],
    { cwd: root, windowsHide: true, stdio: "ignore" },
  );
  try {
    const exit = await Promise.race([
      once(child, "close"),
      delay(20000, undefined, { ref: false }).then(() => {
        throw new Error("MPV synthetic encoder timed out");
      }),
    ]);
    assert.equal(exit[0], 0, "pinned MPV encoded the fixture");
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  const bytes = fs.readFileSync(output);
  const top = boxes(bytes);
  const first = top.findIndex((box) => box.type === "sidx");
  assert.ok(first > 0 && top.slice(0, first).some((box) => box.type === "moov"));
  const init = bytes.subarray(0, top[first].offset);
  const tracks = new Map();
  for (const track of descendants(init, "trak")) {
    const start = track.offset + track.header;
    const end = track.offset + track.size;
    const [tkhd] = descendants(init, "tkhd", start, end);
    const [mdhd] = descendants(init, "mdhd", start, end);
    assert.ok(tkhd && mdhd);
    const id = init.readUInt32BE(tkhd.offset + (init[tkhd.offset + 8] === 1 ? 28 : 20));
    const timescale = init.readUInt32BE(mdhd.offset + (init[mdhd.offset + 8] === 1 ? 32 : 20));
    assert.ok(id > 0 && timescale > 0);
    tracks.set(id, timescale);
  }
  assert.deepEqual(
    [...tracks.values()].sort((a, b) => a - b),
    [24000, 48000],
  );
  const fragments = [];
  let fragmentStart = top[first].offset;
  for (let index = first; index < top.length; index++) {
    const box = top[index];
    if (box.type !== "moof") continue;
    const data = top[++index];
    assert.equal(data.type, "mdat");
    fragments.push(bytes.subarray(fragmentStart, data.offset + data.size));
    fragmentStart = data.offset + data.size;
  }
  assert.equal(fragments.length, 4, "four independently decodable GOPs");
  return {
    init,
    initialization: init,
    fragments: fragments.map((fragment, index) =>
      shiftDecodeTime(fragment, timestampOffset + (index >= 2 ? timestampGap : 0), tracks),
    ),
  };
}

async function decodeRelay({
  directory,
  fixture,
  lowLatency,
  timed = false,
  TwitchLiveStream,
  MpvIPC,
  latencyOptions,
}) {
  const framesDirectory = path.join(directory, `${lowLatency ? "low-latency" : "normal"}${timed ? "-timed" : ""}`);
  fs.mkdirSync(framesDirectory);
  const source = "https://video-weaver.fixture.ttvnw.net/live.m3u8";
  let phase = "before";
  let secondSegment = false;
  const requested = [];
  const ads = [];
  const failures = [];
  const playlist = () => {
    const entries =
      phase === "before"
        ? `#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-MAP:URI="init-before.mp4"\n#EXTINF:2,\n0.m4s${secondSegment ? "\n#EXTINF:2,\n1.m4s" : ""}`
        : phase === "ad"
          ? '#EXT-X-MEDIA-SEQUENCE:102\n#EXT-X-MAP:URI="init-ad.mp4"\n#EXTINF:2,Amazon\nad-0.m4s\n#EXTINF:2,Amazon\nad-1.m4s'
          : `#EXT-X-MEDIA-SEQUENCE:104\n${timed ? "" : "#EXT-X-DISCONTINUITY\n"}#EXT-X-MAP:URI="${timed ? "init-before.mp4" : "init-after.mp4"}"\n#EXTINF:2,\n2.m4s\n#EXTINF:2,\n3.m4s\n#EXT-X-ENDLIST`;
    return `#EXTM3U\n#EXT-X-TARGETDURATION:2\n${entries}\n`;
  };
  const relay = new TwitchLiveStream({
    lowLatency,
    pollIntervalMs: 50,
    stallTimeoutMs: 20000,
    onAdBreak: (value) => ads.push({ value, at: Date.now() }),
    onFailure: (value) => failures.push(value),
    fetchMedia: async (url, options) => {
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "manual");
      const name = new URL(url).pathname.slice(1);
      requested.push(name);
      if (name === "live.m3u8") return new Response(playlist());
      assert.ok(!name.includes("ad"), "advertisement initialization and media must never be requested");
      if (name.startsWith("init-")) return mediaResponse(fixture.init);
      const index = Number(/^([0-3])\.m4s$/.exec(name)?.[1]);
      assert.ok(Number.isInteger(index), `known fixture request: ${name}`);
      if (index === 0) secondSegment = true;
      if (index === 1) phase = "ad";
      return mediaResponse(fixture.fragments[index]);
    },
  });
  const endpoint = await relay.start(source);
  assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/live\.mp4$/);
  let emittedInitializations = 0;
  let connections = 0;
  relay.server.on("request", (_request, response) => {
    connections++;
    const write = response.write;
    response.write = function (bytes, ...args) {
      if (Buffer.from(bytes).equals(fixture.init)) emittedInitializations++;
      return write.call(this, bytes, ...args);
    };
  });
  const pipe = `\\\\.\\pipe\\roundhouse-fmp4-${process.pid}-${lowLatency ? "low" : "normal"}-${Date.now()}`;
  const child = spawn(
    mpvPath,
    [
      "--no-config",
      "--no-terminal",
      "--input-terminal=no",
      "--force-window=no",
      "--idle=yes",
      `--vo=${timed ? "null" : "image"}`,
      "--vo-image-format=png",
      `--vo-image-outdir=${framesDirectory}`,
      "--ao=null",
      ...(!timed ? ["--aid=no"] : []),
      "--hwdec=no",
      "--framedrop=no",
      "--network-timeout=15",
      `--input-ipc-server=${pipe}`,
      ...latencyOptions(lowLatency),
      `--log-file=${path.join(framesDirectory, "mpv.log")}`,
    ],
    { cwd: root, windowsHide: true, stdio: "ignore" },
  );
  const ipc = new MpvIPC();
  const events = [];
  ipc.onEvent = (event) => events.push(event);
  const frameCount = () => fs.readdirSync(framesDirectory).filter((name) => name.endsWith(".png")).length;
  try {
    await ipc.connect(pipe);
    await ipc.command(["loadfile", endpoint]);
    await until(() => ads.some((entry) => entry.value), "advertisement is filtered from the live connection");
    const before = timed
      ? await until(async () => {
          const position = await ipc.command(["get_property", "time-pos"]).catch(() => 0);
          return position >= 0.2 && position;
        }, "real-time pre-ad decoded video")
      : await until(() => frameCount() >= 10 && frameCount(), "actual pre-ad decoded PNG frames");
    const parameters = await ipc.command(["get_property", "video-params"]);
    assert.equal(parameters.w, 160);
    assert.equal(parameters.h, 90);
    assert.equal(await ipc.command(["get_property", "video-codec"]), "H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10");
    const tracks = await ipc.command(["get_property", "track-list"]);
    assert.ok(tracks.some((track) => track.type === "audio" && track.codec === "aac"));
    if (timed) {
      const audio = await ipc.command(["get_property", "audio-params"]);
      assert.equal(audio.samplerate, 48000);
      assert.equal(await ipc.command(["get_property", "audio-codec-name"]), "aac");
      await ipc.command(["screenshot-to-file", path.join(framesDirectory, "before.png"), "video"]);
      await delay(4500);
    } else await delay(1500);
    const resume = Date.now();
    phase = "after";
    await until(() => ads.some((entry) => !entry.value), "live bytes resume after the advertisement");
    if (timed) {
      await until(
        async () => {
          const position = await ipc.command(["get_property", "time-pos"]).catch(() => 0);
          return position >= Math.floor(before / 2) * 2 + 4.2;
        },
        "real-time playback resumes after a 60-second media timestamp gap",
        6000,
      );
      await ipc.command(["screenshot-to-file", path.join(framesDirectory, "after.png"), "video"]);
      const first = fs.readFileSync(path.join(framesDirectory, "before.png"));
      const second = fs.readFileSync(path.join(framesDirectory, "after.png"));
      assert.equal(first.toString("hex", 0, 8), "89504e470d0a1a0a");
      assert.equal(second.toString("hex", 0, 8), "89504e470d0a1a0a");
      assert.ok(!first.equals(second), "resumed content is decoded into a different actual video frame");
    }
    await until(
      () => events.some((event) => event.event === "end-file"),
      "same MPV connection finishes decoding resumed fragments",
      15000,
    );
    const end = events.find((event) => event.event === "end-file");
    assert.equal(end.reason, "eof", JSON.stringify(end));
    assert.equal(child.exitCode, null, "the same MPV process survives the ad break");
    assert.equal(events.filter((event) => event.event === "start-file").length, 1, "one load, no player restart");
    assert.equal(connections, 1, "MPV keeps its original loopback media connection");
    assert.deepEqual(failures, []);
    assert.deepEqual(
      ads.map((entry) => entry.value),
      [true, false],
    );
    assert.equal(requested.filter((name) => name === "init-before.mp4").length, 1);
    assert.equal(requested.filter((name) => name === "init-after.mp4").length, timed ? 0 : 1);
    assert.equal(emittedInitializations, 2, "content initialization is re-emitted after the advertisement");
    assert.deepEqual(
      requested.filter((name) => name.endsWith(".m4s")),
      ["0.m4s", "1.m4s", "2.m4s", "3.m4s"],
    );
    const count = frameCount();
    if (!timed) assert.ok(count >= 230, `all content GOPs decoded across the gap: ${count} frames; before ${before}`);
    assert.ok(Date.now() - resume < 14000, "nonzero live timestamps must not cause a minute-long playback stall");
    console.log(
      `Twitch fMP4 ${lowLatency ? "low latency" : "normal"}${timed ? " timed" : ""}: ${timed ? "H.264/AAC playback resumed and screenshots decoded" : `${count} decoded frames`}, one MPV process, ad excluded`,
    );
  } catch (error) {
    const position = await ipc.command(["get_property", "time-pos"]).catch(() => null);
    error.message += `; ${JSON.stringify({ lowLatency, timed, phase, position, frames: frameCount(), failures, emittedInitializations })}; MPV log: ${path.join(framesDirectory, "mpv.log")}`;
    throw error;
  } finally {
    relay.close();
    await ipc.command(["quit"]).catch(() => {});
    ipc.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.race([once(child, "close"), delay(1000)]);
  }
}

async function decodeLiveEdge({ directory, fixture, prefetch, TwitchLiveStream, MpvIPC, latencyOptions }) {
  const name = prefetch ? "prefetch-startup" : "complete-startup";
  const framesDirectory = path.join(directory, name);
  fs.mkdirSync(framesDirectory);
  const expectedSegment = prefetch ? 2 : 1;
  const requested = [];
  const failures = [];
  let releaseBody;
  let bodyComplete = false;
  let firstBytesAt;
  const bodyReleased = new Promise((resolve) => (releaseBody = resolve));
  const playlist =
    '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-MAP:URI="init.mp4"\n' +
    "#EXT-X-PROGRAM-DATE-TIME:2026-01-01T00:00:00Z\n#EXTINF:2,\n0.m4s\n#EXTINF:2,\n1.m4s\n" +
    (prefetch ? "#EXT-X-TWITCH-PREFETCH:2.m4s\n#EXT-X-TWITCH-PREFETCH:3.m4s\n" : "");
  const relay = new TwitchLiveStream({
    lowLatency: true,
    onFailure: (value) => failures.push(value),
    fetchMedia: async (url, options) => {
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "manual");
      const resource = new URL(url).pathname.slice(1);
      requested.push(resource);
      if (resource === "live.m3u8") return new Response(playlist);
      if (resource === "init.mp4") return mediaResponse(fixture.init);
      const index = Number(/^([0-3])\.m4s$/.exec(resource)?.[1]);
      assert.ok(Number.isInteger(index), `known startup fixture request: ${resource}`);
      if (index !== expectedSegment) return mediaResponse(fixture.fragments[index]);
      const bytes = fixture.fragments[index];
      return new Response(
        new ReadableStream({
          async start(controller) {
            firstBytesAt = performance.now();
            // Leave the growing live response open. Playback must begin from
            // available H.264/AAC packets without waiting for its final bytes.
            controller.enqueue(bytes.subarray(0, bytes.length - 256));
            await bodyReleased;
            bodyComplete = true;
            controller.enqueue(bytes.subarray(bytes.length - 256));
            controller.close();
          },
        }),
      );
    },
  });
  const endpoint = await relay.start("https://video-weaver.fixture.ttvnw.net/live.m3u8");
  const pipe = `\\\\.\\pipe\\roundhouse-${name}-${process.pid}-${Date.now()}`;
  const child = spawn(
    mpvPath,
    [
      "--no-config",
      "--no-terminal",
      "--input-terminal=no",
      "--force-window=no",
      "--idle=yes",
      "--vo=null",
      "--ao=null",
      "--hwdec=no",
      "--framedrop=no",
      `--input-ipc-server=${pipe}`,
      ...latencyOptions(true),
      `--log-file=${path.join(framesDirectory, "mpv.log")}`,
    ],
    { cwd: root, windowsHide: true, stdio: "ignore" },
  );
  const ipc = new MpvIPC();
  try {
    await ipc.connect(pipe);
    await ipc.command(["loadfile", endpoint]);
    await until(() => requested.some((resource) => resource.endsWith(".m4s")), "live-edge media requested");
    assert.equal(
      requested.find((resource) => resource.endsWith(".m4s")),
      `${expectedSegment}.m4s`,
      prefetch ? "start at the first safe growing prefetch" : "start at the newest complete segment",
    );
    await until(
      async () => {
        const position = await ipc.command(["get_property", "time-pos"]).catch(() => 0);
        return position >= 0.1;
      },
      "actual H.264/AAC startup before the live fragment finishes",
      4000,
    );
    const startupMs = performance.now() - firstBytesAt;
    assert.equal(bodyComplete, false, "the first frame does not depend on a completed live fragment");
    assert.ok(startupMs < 1500, `first decoded live video starts without a segment of local delay: ${startupMs}ms`);
    assert.equal(await ipc.command(["get_property", "audio-codec-name"]), "aac");
    const video = await ipc.command(["get_property", "video-params"]);
    assert.equal(video.w, 160);
    assert.equal(video.h, 90);
    const screenshot = path.join(framesDirectory, "first.png");
    await ipc.command(["screenshot-to-file", screenshot, "video"]);
    assert.equal(fs.readFileSync(screenshot).toString("hex", 0, 8), "89504e470d0a1a0a");
    assert.deepEqual(failures, []);
    console.log(
      `Twitch fMP4 ${name}: first decoded H.264/AAC frame in ${Math.round(startupMs)}ms with live response open`,
    );
  } catch (error) {
    error.message += `; ${JSON.stringify({ prefetch, requested, failures, bodyComplete })}; MPV log: ${path.join(framesDirectory, "mpv.log")}`;
    throw error;
  } finally {
    releaseBody();
    relay.close();
    await ipc.command(["quit"]).catch(() => {});
    ipc.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.race([once(child, "close"), delay(1000)]);
  }
}

async function decodeKnownPrefetch({ directory, TwitchLiveStream, MpvIPC, latencyOptions }) {
  const framesDirectory = path.join(directory, "known-prefetch-timed");
  fs.mkdirSync(framesDirectory);
  const fixture = await encodeFixture(framesDirectory, { gopFrames: 15, timestampGap: 0, timestampOffset: 0 });
  const requested = [];
  const failures = [];
  let playlistRequests = 0;
  let releaseReload;
  const blockedReload = new Promise((resolve) => (releaseReload = resolve));
  let firstBytesAt;
  let firstFinishedAt;
  let nextRequestedAt;
  const playlist =
    '#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:100\n#EXT-X-MAP:URI="init.mp4"\n' +
    "#EXT-X-PROGRAM-DATE-TIME:2026-01-01T00:00:00Z\n#EXTINF:0.5,\n0.m4s\n" +
    "#EXT-X-TWITCH-PREFETCH:1.m4s\n#EXT-X-TWITCH-PREFETCH:2.m4s\n#EXT-X-TWITCH-PREFETCH:3.m4s\n";
  const relay = new TwitchLiveStream({
    lowLatency: true,
    onFailure: (value) => failures.push(value),
    fetchMedia: async (url, options) => {
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "manual");
      const resource = new URL(url).pathname.slice(1);
      requested.push(resource);
      if (resource === "live.m3u8") {
        if (++playlistRequests > 1) {
          await blockedReload;
          options.signal.throwIfAborted();
        }
        return new Response(playlist);
      }
      if (resource === "init.mp4") return mediaResponse(fixture.init);
      const index = Number(/^([1-3])\.m4s$/.exec(resource)?.[1]);
      assert.ok(Number.isInteger(index), `known timed prefetch request: ${resource}`);
      if (index === 2) nextRequestedAt = performance.now();
      const bytes = fixture.fragments[index];
      let offset = 0;
      let cancelled = false;
      return new Response(
        new ReadableStream({
          async pull(controller) {
            if (offset) await delay(80);
            if (cancelled) return;
            if (offset === bytes.length) {
              if (index === 1) firstFinishedAt = performance.now();
              controller.close();
              return;
            }
            if (index === 1 && !offset) firstBytesAt = performance.now();
            // A half-second GOP arrives in five paced pieces, so startup and
            // continued playback must consume a genuinely growing response.
            const end = Math.min(bytes.length, offset + Math.ceil(bytes.length / 5));
            controller.enqueue(bytes.subarray(offset, end));
            offset = end;
          },
          cancel() {
            cancelled = true;
          },
        }),
      );
    },
  });
  const endpoint = await relay.start("https://video-weaver.fixture.ttvnw.net/live.m3u8");
  const pipe = `\\\\.\\pipe\\roundhouse-known-prefetch-${process.pid}-${Date.now()}`;
  const child = spawn(
    mpvPath,
    [
      "--no-config",
      "--no-terminal",
      "--input-terminal=no",
      "--force-window=no",
      "--idle=yes",
      "--vo=null",
      "--ao=null",
      "--hwdec=no",
      "--framedrop=no",
      `--input-ipc-server=${pipe}`,
      ...latencyOptions(true),
      `--log-file=${path.join(framesDirectory, "mpv.log")}`,
    ],
    { cwd: root, windowsHide: true, stdio: "ignore" },
  );
  const ipc = new MpvIPC();
  try {
    await ipc.connect(pipe);
    await ipc.command(["loadfile", endpoint]);
    const firstPosition = await until(
      async () => {
        const position = await ipc.command(["get_property", "time-pos"]).catch(() => 0);
        return position >= 0.6 && position;
      },
      "first paced prefetch is decoded",
      3000,
    );
    assert.ok(firstPosition < 1, `capture the first GOP before the next: ${firstPosition}`);
    const firstScreenshot = path.join(framesDirectory, "first.png");
    await ipc.command(["screenshot-to-file", firstScreenshot, "video"]);
    const nextPosition = await until(
      async () => {
        const position = await ipc.command(["get_property", "time-pos"]).catch(() => 0);
        return position >= 1.2 && position;
      },
      "MPV decodes beyond the first prefetch despite blocked playlist reloads",
      2000,
    );
    const advancedAt = performance.now();
    assert.ok(nextPosition > firstPosition + 0.4, "decoded video advances across the prefetch boundary");
    assert.ok(nextRequestedAt >= firstFinishedAt, "next prefetch follows the growing response in order");
    const handoffMs = nextRequestedAt - firstFinishedAt;
    assert.ok(handoffMs < 250, `known prefetch starts without a playlist round trip: ${handoffMs}ms`);
    assert.ok(advancedAt - firstBytesAt < 2000, "paced H.264/AAC reaches the next GOP within two seconds");
    assert.equal(playlistRequests, 1, "next prefetch is requested before any blocked playlist reload");
    assert.equal(await ipc.command(["get_property", "audio-codec-name"]), "aac");
    const audio = await ipc.command(["get_property", "audio-params"]);
    assert.equal(audio.samplerate, 48000);
    const video = await ipc.command(["get_property", "video-params"]);
    assert.equal(video.w, 160);
    assert.equal(video.h, 90);
    const nextScreenshot = path.join(framesDirectory, "next.png");
    await ipc.command(["screenshot-to-file", nextScreenshot, "video"]);
    const firstImage = fs.readFileSync(firstScreenshot);
    const nextImage = fs.readFileSync(nextScreenshot);
    assert.equal(firstImage.toString("hex", 0, 8), "89504e470d0a1a0a");
    assert.equal(nextImage.toString("hex", 0, 8), "89504e470d0a1a0a");
    assert.ok(!firstImage.equals(nextImage), "actual decoded video changes across the prefetch boundary");
    assert.deepEqual(failures, []);
    console.log(
      `Twitch fMP4 known prefetch: ${Math.round(handoffMs)}ms request handoff, decoded ${nextPosition.toFixed(2)}s in ${Math.round(advancedAt - firstBytesAt)}ms with one playlist; paced 0.5s H.264/AAC GOPs and distinct PNG frames`,
    );
  } catch (error) {
    const position = await ipc.command(["get_property", "time-pos"]).catch(() => null);
    error.message += `; ${JSON.stringify({ requested, playlistRequests, position, failures })}; MPV log: ${path.join(framesDirectory, "mpv.log")}`;
    throw error;
  } finally {
    relay.close();
    releaseReload();
    await ipc.command(["quit"]).catch(() => {});
    ipc.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.race([once(child, "close"), delay(1000)]);
  }
}

async function run() {
  assert.ok(fs.existsSync(mpvPath), "pinned bundled MPV is installed");
  const directory = path.join(root, ".cache", `twitch-fmp4-mpv-${Date.now()}-${process.pid}`);
  fs.mkdirSync(directory, { recursive: true });
  const [{ TwitchLiveStream }, { MpvIPC }, { latencyOptions }] = await Promise.all([
    import(pathToFileURL(path.join(root, "standalone", "main", "player", "twitch-live.mjs"))),
    import(pathToFileURL(path.join(root, "standalone", "main", "player", "mpv-ipc.mjs"))),
    import(pathToFileURL(path.join(root, "standalone", "main", "player", "playback-options.mjs"))),
  ]);
  const fixture = await encodeFixture(directory);
  for (const prefetch of [false, true])
    await decodeLiveEdge({ directory, fixture, prefetch, TwitchLiveStream, MpvIPC, latencyOptions });
  await decodeKnownPrefetch({ directory, TwitchLiveStream, MpvIPC, latencyOptions });
  for (const lowLatency of [false, true])
    await decodeRelay({ directory, fixture, lowLatency, TwitchLiveStream, MpvIPC, latencyOptions });
  for (const lowLatency of [false, true])
    await decodeRelay({ directory, fixture, lowLatency, timed: true, TwitchLiveStream, MpvIPC, latencyOptions });
}

module.exports = run;
module.exports.generateFixture = async (directory) => {
  directory ||= path.join(root, ".cache", `twitch-fmp4-fixture-${Date.now()}-${process.pid}`);
  fs.mkdirSync(directory, { recursive: true });
  return encodeFixture(directory);
};
if (require.main === module)
  run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
