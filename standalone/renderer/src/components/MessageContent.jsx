import { useMemo, useState } from "react";
import { chatMessageParts, stripChatReplyMention } from "../../../shared/chat.mjs";
import { emoteDisplayWidth, messageLinkParts } from "../../../shared/emotes.mjs";

export function Emote({ part }) {
  const [decoded, setDecoded] = useState({ source: "", width: 0, height: 0, failed: false });
  const natural = decoded.source === part.image ? decoded : { width: 0, height: 0, failed: false };
  if (natural.failed) return <span className="stream-chat-emote-fallback">{part.text}</span>;
  return (
    <img
      src={part.image}
      alt={part.text}
      title={part.text}
      width={emoteDisplayWidth(part, natural.width, natural.height)}
      height={22}
      decoding="async"
      onLoad={(event) =>
        setDecoded({
          source: part.image,
          width: event.currentTarget.naturalWidth,
          height: event.currentTarget.naturalHeight,
          failed: false,
        })
      }
      onError={() => setDecoded({ source: part.image, width: 0, height: 0, failed: true })}
    />
  );
}

const EMPTY_EMOTES = [];
const EMPTY_THIRD_PARTY = Object.freeze({});

export default function MessageContent({
  message,
  emotes = EMPTY_THIRD_PARTY,
  nativeEmotes = EMPTY_EMOTES,
  showEmotes = true,
  showLinks = true,
  hideReplyMention = false,
  api = window.roundhouse,
  className,
  title,
}) {
  const parts = useMemo(() => {
    const parsed = showEmotes
      ? chatMessageParts(message, emotes, nativeEmotes)
      : [{ text: message.text.replace(/\[emote:\d+:([^\]]+)\]/g, "$1") }];
    return hideReplyMention ? stripChatReplyMention(message, parsed) : parsed;
  }, [message, emotes, nativeEmotes, showEmotes, hideReplyMention]);
  return (
    <span className={className} title={title}>
      {parts.map((part, index) =>
        part.image ? (
          <span className="stream-chat-emote-stack" key={`${index}:${part.image}`}>
            <Emote part={part} />
            {part.overlays?.map((overlay, offset) => (
              <span className="stream-chat-emote-overlay" key={offset}>
                <Emote part={overlay} />
              </span>
            ))}
          </span>
        ) : (
          <span key={index}>
            {(showLinks ? messageLinkParts(part.text) : [{ text: part.text }]).map((piece, offset) =>
              piece.url ? (
                <a
                  href={piece.url}
                  key={offset}
                  className="stream-chat-link"
                  title={piece.url}
                  onClick={(event) => {
                    event.preventDefault();
                    void Promise.resolve(api?.openExternal?.(piece.url)).catch(() => {});
                  }}
                >
                  {piece.text}
                </a>
              ) : (
                <span key={offset}>{piece.text}</span>
              ),
            )}
          </span>
        ),
      )}
    </span>
  );
}
