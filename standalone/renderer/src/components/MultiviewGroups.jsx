import { resolveMultiviewGroup } from "../../../shared/multiview-groups.mjs";
import PlatformIcon from "./PlatformIcon";
import Icon from "./Icon";
import "./multiview-groups.css";

export default function MultiviewGroups({
  groups,
  streamers,
  onOpen,
  onRemove,
  playbackPlatformPriority,
  busy = false,
}) {
  if (!groups.length) return null;
  return (
    <div className="rh-multiview-groups" id="rh-multiview-groups-panel" role="region" aria-label="Multiview groups">
      <div className="rh-saved-groups">
        {groups.map((group) => {
          const { entries, live, total } = resolveMultiviewGroup(group, streamers, playbackPlatformPriority);
          return (
            <article key={group.id}>
              <button
                type="button"
                className="rh-group-open"
                disabled={busy}
                onClick={() => onOpen(group)}
                aria-label={`Open multiview group ${group.name}`}
              >
                <span className="rh-group-heading">
                  <strong>{group.name}</strong>
                  <small>
                    {live}/{total} live
                  </small>
                </span>
                <span className="rh-group-channels">
                  {entries.map((entry, index) => (
                    <span key={`${group.id}:${index}`} data-live={!!(entry.isLive || entry.live)}>
                      <PlatformIcon platform={entry.platform} monochrome decorative />
                      {entry.isMain && <Icon kind="crown" size={12} />}
                      <span>{entry.name}</span>
                      {entry.playbackSelection === "auto" && <small className="rh-group-auto">Auto</small>}
                    </span>
                  ))}
                </span>
              </button>
              <button
                type="button"
                className="rh-group-remove"
                aria-label={`Delete multiview group ${group.name}`}
                title="Delete group"
                disabled={busy}
                onClick={() => onRemove(group.id)}
              >
                <Icon kind="close" size={15} />
              </button>
            </article>
          );
        })}
      </div>
    </div>
  );
}
