import { channelKey, groupStreamers } from "../../shared/platforms.mjs";
import { classifyLibraryStreamer, indexLibraryVisibility } from "../../shared/library-visibility.mjs";

export function sectionLibraryCards(cards, query, platform, visibility) {
  const sections = { followed: [], live: [], hidden: [], offline: [] };
  const rules = indexLibraryVisibility(visibility);
  const search = query.trim().toLowerCase();
  for (const card of cards) {
    const { streamer } = card;
    const matching = streamer.channels.filter((channel) => platform === "all" || channel.platform === platform);
    if (!matching.length) continue;
    const {
      section,
      sources = matching,
      manuallyHidden,
      hiddenCategories,
    } = classifyLibraryStreamer(streamer, rules, platform);
    const terms = [streamer.name, ...matching.map(({ login }) => login), ...sources.map(({ category }) => category)];
    if (search && !terms.join(" ").toLowerCase().includes(search)) continue;
    const originalLive = streamer.channels.filter((channel) => channel.isLive ?? channel.live);
    const sameSources =
      platform === "all" &&
      (section === "offline" ||
        (sources.length === originalLive.length && sources.every((c) => originalLive.includes(c))));
    const visible = sameSources ? streamer : groupStreamers(sources, [sources.map(channelKey)])[0];
    sections[section].push({
      ...card,
      streamer: sameSources
        ? streamer
        : {
            ...streamer,
            ...visible,
            id: streamer.id,
            name: streamer.name,
            avatar: streamer.avatar,
            channels: streamer.channels,
            libraryChannels: sources,
          },
      manuallyHidden,
      hiddenReason: manuallyHidden
        ? "Hidden streamer"
        : hiddenCategories && `Hidden category · ${hiddenCategories.join(" · ")}`,
    });
  }
  return sections;
}

// A provider refresh can add or remove a verified linked account. Keep the
// existing card when its group still contains a known platform identity, and
// retain its position instead of sorting it again as viewer counts change.
export function reconcileLibraryCards(previous, streamers) {
  const available = new Set(previous);
  const keys = new Set(previous.map(({ key }) => key));
  const positions = new Map(previous.map((row, index) => [row, index]));
  const priorByIdentity = new Map(previous.flatMap((row) => row.identities.map((identity) => [identity, row])));
  const priorById = new Map(previous.map((row) => [row.streamer.id, row]));
  const rows = [...streamers]
    .sort(
      (a, b) => Number(!!(b.isLive ?? b.live)) - Number(!!(a.isLive ?? a.live)) || (b.viewers || 0) - (a.viewers || 0),
    )
    .map((streamer) => {
      const identities = new Set((streamer.channels || []).map(channelKey));
      const overlap = new Map();
      for (const identity of identities) {
        const row = priorByIdentity.get(identity);
        if (available.has(row)) overlap.set(row, (overlap.get(row) || 0) + 1);
      }
      const fallback = !identities.size && priorById.get(streamer.id);
      if (available.has(fallback)) overlap.set(fallback, 0);
      const matches = [...overlap]
        .map(([row, count]) => ({ row, count }))
        .sort((a, b) => b.count - a.count || positions.get(a.row) - positions.get(b.row));
      const prior = matches[0]?.row;
      if (prior) available.delete(prior);
      let key = prior?.key || streamer.id;
      if (!prior) for (let suffix = 1; keys.has(key); suffix++) key = `${streamer.id}:${suffix}`;
      keys.add(key);
      return { key, identities: [...identities], streamer, position: prior ? positions.get(prior) : Infinity };
    });
  return rows.sort((a, b) => a.position - b.position);
}
