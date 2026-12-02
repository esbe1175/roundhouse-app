import { useState } from "react";
import { PLATFORM_REGISTRY } from "../../../shared/platforms.mjs";
import Icon from "./Icon";
import PlatformIcon from "./PlatformIcon";
import MessageContent from "./MessageContent";
import "./pin-notice.css";

const platformNames = Object.fromEntries(PLATFORM_REGISTRY.map(({ id, label }) => [id, label]));

export default function PinNotice({
  announcement,
  emotes = {},
  nativeEmotes = [],
  showEmotes = true,
  showLinks = true,
  muted = false,
  onMutedChange,
  api = window.roundhouse,
}) {
  const [expanded, setExpanded] = useState(false);
  if (!announcement) return null;
  const source = platformNames[announcement.platform] || "Chat";
  const message = {
    ...announcement,
    text: announcement.text || announcement.content || "",
  };
  return (
    <section
      className={`rh-pin-notice ${expanded ? "is-expanded" : ""}`}
      data-platform={announcement.platform}
      data-muted={muted}
      aria-label={`${source} pin`}
    >
      <div className="rh-pin-heading">
        <span className="rh-pin-source">
          <PlatformIcon platform={announcement.platform} monochrome decorative />
          <strong>{source}</strong>
          <Icon kind="pin" size={14} />
        </span>
        {!muted && announcement.name && <span className="rh-pin-author">{announcement.name}</span>}
        <div className="rh-pin-actions">
          {muted ? (
            <button
              type="button"
              className="rh-pin-unmute"
              aria-label={`Unmute ${source} pins in this chat`}
              onClick={() => onMutedChange?.(false)}
            >
              Unmute
            </button>
          ) : (
            <>
              <button
                type="button"
                aria-label={`Mute ${source} pins in this chat`}
                title={`Mute ${source} pins in this chat`}
                onClick={() => onMutedChange?.(true)}
              >
                <Icon kind="bell-off" size={14} />
              </button>
              <button
                type="button"
                className="rh-pin-expand"
                aria-label={`${expanded ? "Collapse" : "Expand"} ${source} pin`}
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                <Icon kind="chevron-down" size={14} />
              </button>
            </>
          )}
        </div>
      </div>
      {!muted && (
        <div className="rh-pin-body">
          <MessageContent
            message={message}
            emotes={emotes}
            nativeEmotes={nativeEmotes}
            showEmotes={showEmotes}
            showLinks={showLinks}
            api={api}
            className="rh-pin-content"
          />
        </div>
      )}
    </section>
  );
}
