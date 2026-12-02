// Independently authored ISO BMFF clock handling for Roundhouse's live stream.
// Keep initialization and fragment headers bounded; media payloads pass through.
const HEADER_LIMIT = 4 * 1024 * 1024;
const TRACK_LIMIT = 16;
const SAMPLE_LIMIT = 100000;

const invalid = (stage = "segment-body") =>
  Object.assign(
    new Error(
      stage === "initialization"
        ? "Twitch stream initialization data is invalid."
        : "Twitch media data is incomplete or invalid.",
    ),
    { code: "FORMAT", stage },
  );
function requireBytes(buffer, offset, length, end = buffer.length, stage) {
  if (!Number.isSafeInteger(offset) || offset < 0 || length < 0 || offset + length > end) throw invalid(stage);
}
function boxes(buffer, start = 0, end = buffer.length, stage) {
  const result = [];
  for (let offset = start; offset < end;) {
    requireBytes(buffer, offset, 8, end, stage);
    let size = buffer.readUInt32BE(offset),
      header = 8;
    if (size === 1) {
      requireBytes(buffer, offset, 16, end, stage);
      const extended = buffer.readBigUInt64BE(offset + 8);
      if (extended > BigInt(HEADER_LIMIT)) throw invalid(stage);
      size = Number(extended);
      header = 16;
    } else if (size === 0) size = end - offset;
    if (size < header || size > HEADER_LIMIT || offset + size > end) throw invalid(stage);
    result.push({
      type: buffer.toString("latin1", offset + 4, offset + 8),
      offset,
      data: offset + header,
      end: offset + size,
    });
    offset += size;
  }
  return result;
}
function one(list, type, stage) {
  const matching = list.filter((box) => box.type === type);
  if (matching.length !== 1) throw invalid(stage);
  return matching[0];
}
function full(buffer, box, versions, stage) {
  requireBytes(buffer, box.data, 4, box.end, stage);
  const version = buffer[box.data],
    flags = buffer.readUInt32BE(box.data) & 0xffffff;
  if (!versions.includes(version)) throw invalid(stage);
  return { version, flags, start: box.data + 4 };
}
function gcd(first, second) {
  first = first < 0n ? -first : first;
  while (second) [first, second] = [second, first % second];
  return first || 1n;
}
function difference(raw, scale, expected) {
  const numerator = raw * expected.scale - expected.time * scale;
  const denominator = scale * expected.scale;
  const divisor = gcd(numerator, denominator);
  return { numerator: numerator / divisor, denominator: denominator / divisor };
}
function scaled(shift, scale) {
  const number = shift.numerator * scale;
  const half = shift.denominator / 2n;
  return number < 0n ? -((-number + half) / shift.denominator) : (number + half) / shift.denominator;
}
function clock(buffer, offset, version, end) {
  requireBytes(buffer, offset, version === 1 ? 8 : 4, end);
  return version === 1 ? buffer.readBigUInt64BE(offset) : BigInt(buffer.readUInt32BE(offset));
}
function writeClock(buffer, offset, version, value) {
  const limit = version === 1 ? 0xffffffffffffffffn : 0xffffffffn;
  if (value < 0n || value > limit) throw invalid();
  if (version === 1) buffer.writeBigUInt64BE(value, offset);
  else buffer.writeUInt32BE(Number(value), offset);
}

function initialization(buffer) {
  const stage = "initialization";
  if (!buffer.length || buffer.length > HEADER_LIMIT) throw invalid(stage);
  const root = boxes(buffer, 0, buffer.length, stage);
  const moov = one(root, "moov", stage);
  const children = boxes(buffer, moov.data, moov.end, stage);
  const tracks = new Map();
  for (const trak of children.filter((box) => box.type === "trak")) {
    const entries = boxes(buffer, trak.data, trak.end, stage);
    const tkhd = one(entries, "tkhd", stage),
      tkhdFull = full(buffer, tkhd, [0, 1], stage);
    const idOffset = tkhdFull.start + (tkhdFull.version ? 16 : 8);
    requireBytes(buffer, idOffset, 4, tkhd.end, stage);
    const id = buffer.readUInt32BE(idOffset);
    const mdia = one(entries, "mdia", stage),
      media = boxes(buffer, mdia.data, mdia.end, stage);
    const mdhd = one(media, "mdhd", stage),
      mdhdFull = full(buffer, mdhd, [0, 1], stage);
    const scaleOffset = mdhdFull.start + (mdhdFull.version ? 16 : 8);
    requireBytes(buffer, scaleOffset, 4, mdhd.end, stage);
    const scale = buffer.readUInt32BE(scaleOffset);
    const hdlr = one(media, "hdlr", stage),
      handler = full(buffer, hdlr, [0], stage);
    requireBytes(buffer, handler.start, 8, hdlr.end, stage);
    const kind = buffer.toString("latin1", handler.start + 4, handler.start + 8);
    if (!id || !scale || tracks.has(id) || tracks.size >= TRACK_LIMIT) throw invalid(stage);
    tracks.set(id, { id, scale: BigInt(scale), kind, defaultDuration: 0 });
  }
  const mvex = one(children, "mvex", stage);
  for (const trex of boxes(buffer, mvex.data, mvex.end, stage).filter((box) => box.type === "trex")) {
    const header = full(buffer, trex, [0], stage);
    requireBytes(buffer, header.start, 20, trex.end, stage);
    const track = tracks.get(buffer.readUInt32BE(header.start));
    if (!track || track.hasDefaults) throw invalid(stage);
    track.defaultDuration = buffer.readUInt32BE(header.start + 8);
    track.hasDefaults = true;
  }
  if (!tracks.size || [...tracks.values()].some((track) => !track.hasDefaults)) throw invalid(stage);
  return tracks;
}

function fragmentTracks(buffer, tracks) {
  const moof = one(boxes(buffer), "moof");
  const result = [];
  const ids = new Set();
  for (const traf of boxes(buffer, moof.data, moof.end).filter((box) => box.type === "traf")) {
    const entries = boxes(buffer, traf.data, traf.end);
    const tfhd = one(entries, "tfhd"),
      header = full(buffer, tfhd, [0]);
    // Absolute file positions cannot survive concatenation of live fragments.
    if (header.flags & ~0x03003b || header.flags & 1) throw invalid();
    requireBytes(buffer, header.start, 4, tfhd.end);
    const track = tracks.get(buffer.readUInt32BE(header.start));
    if (!track || ids.has(track.id)) throw invalid();
    ids.add(track.id);
    let position = header.start + 4;
    if (header.flags & 1) position += 8;
    if (header.flags & 2) position += 4;
    let defaultDuration = track.defaultDuration;
    if (header.flags & 8) {
      requireBytes(buffer, position, 4, tfhd.end);
      defaultDuration = buffer.readUInt32BE(position);
      position += 4;
    }
    if (header.flags & 0x10) position += 4;
    if (header.flags & 0x20) position += 4;
    if (position !== tfhd.end) throw invalid();
    const tfdt = one(entries, "tfdt"),
      decode = full(buffer, tfdt, [0, 1]);
    if (decode.flags || decode.start + (decode.version ? 8 : 4) !== tfdt.end) throw invalid();
    const raw = clock(buffer, decode.start, decode.version, tfdt.end);
    let duration = 0n;
    for (const trun of entries.filter((box) => box.type === "trun")) {
      const run = full(buffer, trun, [0, 1]);
      if (run.flags & ~0x000f05) throw invalid();
      requireBytes(buffer, run.start, 4, trun.end);
      const count = buffer.readUInt32BE(run.start);
      if (count > SAMPLE_LIMIT) throw invalid();
      let offset = run.start + 4;
      if (run.flags & 1) offset += 4;
      if (run.flags & 4) offset += 4;
      const fields = [0x100, 0x200, 0x400, 0x800].filter((flag) => run.flags & flag).length;
      requireBytes(buffer, offset, count * fields * 4, trun.end);
      if (offset + count * fields * 4 !== trun.end || (count && !(run.flags & 0x100) && !defaultDuration))
        throw invalid();
      if (!(run.flags & 0x100)) duration += BigInt(defaultDuration) * BigInt(count);
      else
        for (let sample = 0; sample < count; sample++) {
          const value = buffer.readUInt32BE(offset + sample * fields * 4);
          if (!value) throw invalid();
          duration += BigInt(value);
        }
    }
    if (!(header.flags & 0x10000) && !duration) throw invalid();
    result.push({ ...track, raw, duration, offset: decode.start, version: decode.version });
  }
  if (!result.length) throw invalid();
  return result;
}

export class Fmp4Timeline {
  constructor() {
    this.shift = { numerator: 0n, denominator: 1n };
    this.ends = new Map();
    this.pending = false;
  }
  initialize(bytes) {
    if (this.initialization === bytes) return;
    const tracks = initialization(bytes);
    if (this.tracks) this.pending = true;
    this.tracks = tracks;
    this.initialization = bytes;
    for (const id of this.ends.keys()) if (!tracks.has(id)) this.ends.delete(id);
    this.primaryId = [...tracks.values()].find((track) => track.kind === "vide")?.id ?? tracks.keys().next().value;
  }
  discontinuity() {
    this.pending = true;
  }
  moof(bytes) {
    if (!this.tracks) throw invalid("initialization");
    const entries = fragmentTracks(bytes, this.tracks);
    const primary =
      entries.find((track) => track.id === this.primaryId) ??
      entries.find((track) => this.ends.has(track.id)) ??
      entries[0];
    if (this.pending) {
      const expected = this.ends.get(primary.id) ?? this.primaryEnd;
      if (expected) this.shift = difference(primary.raw, primary.scale, expected);
      this.pending = false;
    }
    const patched = Buffer.from(bytes);
    for (const track of entries) {
      const value = track.raw - scaled(this.shift, track.scale);
      writeClock(patched, track.offset, track.version, value);
      const end = { time: value + track.duration, scale: track.scale };
      if (end.time > 0xffffffffffffffffn) throw invalid();
      this.ends.set(track.id, end);
      if (track.id === this.primaryId) this.primaryEnd = end;
    }
    return patched;
  }
  metadata(bytes) {
    const box = one(boxes(bytes), bytes.toString("latin1", 4, 8));
    if (box.type !== "sidx" && box.type !== "prft") return bytes;
    const header = full(bytes, box, [0, 1]);
    let offset, scale;
    if (box.type === "sidx") {
      requireBytes(bytes, header.start, 8, box.end);
      scale = BigInt(bytes.readUInt32BE(header.start + 4));
      offset = header.start + 8;
      const tail = offset + (header.version ? 16 : 8);
      requireBytes(bytes, tail, 4, box.end);
      const count = bytes.readUInt16BE(tail + 2);
      if (tail + 4 + count * 12 !== box.end) throw invalid();
    } else {
      requireBytes(bytes, header.start, 12, box.end);
      scale = this.tracks?.get(bytes.readUInt32BE(header.start))?.scale;
      offset = header.start + 12;
      if (offset + (header.version ? 8 : 4) !== box.end) throw invalid();
    }
    if (!scale) throw invalid();
    const patched = Buffer.from(bytes);
    writeClock(
      patched,
      offset,
      header.version,
      clock(bytes, offset, header.version, box.end) - scaled(this.shift, scale),
    );
    return patched;
  }
  async *rewrite(chunks) {
    let header = Buffer.alloc(16),
      headerBytes = 0,
      headerNeeded = 8;
    let body = null,
      bodyBytes = 0,
      remaining = 0,
      streaming = false,
      seenMoof = false;
    let pending = [],
      pendingBytes = 0;
    const reset = () => {
      headerBytes = 0;
      headerNeeded = 8;
      body = null;
      bodyBytes = 0;
      remaining = 0;
      streaming = false;
    };
    for await (const value of chunks) {
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      let offset = 0;
      while (offset < chunk.length) {
        if (streaming) {
          const size = Math.min(remaining, chunk.length - offset);
          yield chunk.subarray(offset, offset + size);
          offset += size;
          remaining -= size;
          if (remaining === 0) reset();
          continue;
        }
        if (!body) {
          const size = Math.min(headerNeeded - headerBytes, chunk.length - offset);
          chunk.copy(header, headerBytes, offset, offset + size);
          headerBytes += size;
          offset += size;
          if (headerBytes < headerNeeded) continue;
          const short = header.readUInt32BE(0);
          if (short === 1 && headerNeeded === 8) {
            headerNeeded = 16;
            continue;
          }
          const type = header.toString("latin1", 4, 8);
          const length = short === 1 ? header.readBigUInt64BE(8) : BigInt(short);
          if (length && (length < BigInt(headerNeeded) || length > BigInt(Number.MAX_SAFE_INTEGER))) throw invalid();
          if (type === "mdat") {
            if (!seenMoof) throw invalid();
            for (const metadata of pending) yield this.metadata(metadata);
            pending = [];
            pendingBytes = 0;
            yield header.subarray(0, headerNeeded);
            header = Buffer.alloc(16);
            remaining = short === 0 ? Infinity : Number(length) - headerNeeded;
            streaming = true;
            if (!remaining) reset();
            continue;
          }
          if (!length || length > BigInt(HEADER_LIMIT)) throw invalid();
          body = Buffer.alloc(Number(length));
          header.copy(body, 0, 0, headerNeeded);
          bodyBytes = headerNeeded;
        }
        const size = Math.min(body.length - bodyBytes, chunk.length - offset);
        chunk.copy(body, bodyBytes, offset, offset + size);
        bodyBytes += size;
        offset += size;
        if (bodyBytes !== body.length) continue;
        const type = body.toString("latin1", 4, 8);
        if (type === "moof") {
          const moof = this.moof(body);
          for (const metadata of pending) yield this.metadata(metadata);
          pending = [];
          pendingBytes = 0;
          yield moof;
          seenMoof = true;
        } else {
          pendingBytes += body.length;
          if (pendingBytes > HEADER_LIMIT) throw invalid();
          pending.push(body);
        }
        reset();
      }
    }
    if (body || headerBytes || (streaming && remaining !== Infinity)) throw invalid();
    if (!seenMoof) throw invalid();
    for (const metadata of pending) yield this.metadata(metadata);
  }
}
