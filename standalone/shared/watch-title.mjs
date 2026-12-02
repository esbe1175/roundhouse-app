const streamName = (stream) =>
  [stream.name, stream.streamer?.name, stream.slug, stream.login]
    .find((value) => typeof value === "string" && value.trim())
    ?.trim() || "Unnamed stream";

export function watchTitle({ watching = false, streams = [], mainId, groupName = "", liveCount } = {}) {
  if (!watching || !streams.length) return "Roundhouse";
  const mainIndex = streams.findIndex((stream) => stream.id === mainId);
  const ordered =
    mainIndex > 0 ? [streams[mainIndex], ...streams.slice(0, mainIndex), ...streams.slice(mainIndex + 1)] : streams;
  const names = ordered.map(streamName);
  const group = groupName.trim();
  if (streams.length === 1 && !group) return `${names[0]} — Roundhouse`;
  const count = Number.isFinite(liveCount)
    ? Math.max(0, Math.min(streams.length, Math.trunc(liveCount)))
    : streams.filter((stream) => !stream.waiting).length;
  return `${group || "Multiview"}: ${count}/${streams.length}, ${names.join(", ")} — Roundhouse`;
}
