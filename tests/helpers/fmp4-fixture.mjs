export const u32 = (value) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};
export const u64 = (value) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(BigInt(value));
  return bytes;
};
export const box = (type, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(body.length + 8), Buffer.from(type, "latin1"), body]);
};
export const full = (type, version, flags, ...parts) => box(type, u32(version * 0x1000000 + flags), ...parts);
export function initialization(tag = 9, tracks = [{ id: 1, scale: 1000, kind: "vide", duration: 2000 }]) {
  return Buffer.concat([
    box("ftyp", Buffer.from("iso6"), u32(0), Buffer.from("iso6mp41")),
    box(
      "moov",
      full("mvhd", 0, 0, Buffer.alloc(96)),
      ...tracks.map((track) =>
        box(
          "trak",
          full("tkhd", 0, 3, u32(0), u32(0), u32(track.id), Buffer.alloc(68)),
          box(
            "mdia",
            full("mdhd", 0, 0, u32(0), u32(0), u32(track.scale), Buffer.alloc(8)),
            full("hdlr", 0, 0, u32(0), Buffer.from(track.kind || "vide"), Buffer.alloc(12)),
          ),
        ),
      ),
      box(
        "mvex",
        ...tracks.map((track) => full("trex", 0, 0, u32(track.id), u32(1), u32(track.duration ?? 0), u32(1), u32(0))),
      ),
    ),
    box("free", Buffer.from([tag])),
  ]);
}
export function fragment(payload = 1, { tracks = [{ id: 1, time: 0n }], sidx = false, version = 1, middle } = {}) {
  const indexes = sidx
    ? tracks.map((track) =>
        full(
          "sidx",
          version,
          0,
          u32(track.id),
          u32(track.scale ?? 1000),
          version ? u64(track.time) : u32(Number(track.time)),
          version ? u64(0) : u32(0),
          Buffer.from([0, 0, 0, 1]),
          u32(1),
          u32(2000),
          u32(0),
        ),
      )
    : [];
  const moof = box(
    "moof",
    full("mfhd", 0, 0, u32(1)),
    ...tracks.map((track) => {
      const durations = track.durations;
      const count = durations?.length ?? track.count ?? 1;
      const flags = 0x20000 | (track.defaultDuration === undefined ? 0 : 8) | (track.absolute === undefined ? 0 : 1);
      return box(
        "traf",
        full(
          "tfhd",
          0,
          flags,
          u32(track.id),
          ...(track.absolute === undefined ? [] : [u64(track.absolute)]),
          ...(track.defaultDuration === undefined ? [] : [u32(track.defaultDuration)]),
        ),
        full("tfdt", version, 0, version ? u64(track.time) : u32(Number(track.time))),
        full(
          "trun",
          0,
          1 | 0x200 | (durations ? 0x100 : 0),
          u32(count),
          u32(0),
          ...Array.from({ length: count }, (_, index) =>
            Buffer.concat([...(durations ? [u32(durations[index])] : []), u32(1)]),
          ),
        ),
      );
    }),
  );
  return Buffer.concat([
    ...indexes,
    moof,
    ...(middle ? [middle] : []),
    box("mdat", Buffer.from(Array.isArray(payload) ? payload : [payload])),
  ]);
}
export function clocks(bytes) {
  const result = { tfdt: [], sidx: [], prft: [], types: [] };
  const visit = (start, end) => {
    for (let offset = start; offset < end;) {
      const length = bytes.readUInt32BE(offset),
        type = bytes.toString("latin1", offset + 4, offset + 8),
        data = offset + 8;
      result.types.push(type);
      if (type === "moof" || type === "traf") visit(data, offset + length);
      if (["tfdt", "sidx", "prft"].includes(type)) {
        const version = bytes[data],
          field = data + (type === "tfdt" ? 4 : type === "sidx" ? 12 : 16);
        result[type].push(version ? bytes.readBigUInt64BE(field) : BigInt(bytes.readUInt32BE(field)));
      }
      offset += length;
    }
  };
  visit(0, bytes.length);
  return result;
}
export async function* chunks(bytes, length = bytes.length) {
  for (let offset = 0; offset < bytes.length; offset += length) yield bytes.subarray(offset, offset + length);
}
export async function collect(parts) {
  const data = [];
  for await (const part of parts) data.push(Buffer.from(part));
  return Buffer.concat(data);
}
