import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Virtuoso } from "react-virtuoso";
import { CHAT_WINDOW, ChatDisplayOrder, ChatRowTones } from "../../../shared/chat.mjs";
import { applyMentionCompletion, mentionCompletion, mentionRange } from "../../../shared/chat-mentions.mjs";
import {
  applyEmoteCompletion,
  draftEmoteParts,
  emoteCompletion,
  emoteDisplayWidth,
  emoteSendToken,
  isWritingEmote,
  normalizeEmoteAliases,
} from "../../../shared/emotes.mjs";
import { PLATFORM_REGISTRY } from "../../../shared/platforms.mjs";
import {
  chatAccountCanSend,
  normalizeChatPlatformPriority,
  preferredChatDestination,
} from "../../../shared/chat-destination.mjs";
import useChatRooms from "../chat/useChatRooms";
import useChatAttention from "../chat/useChatAttention";
import { classifyChatAttention } from "../../../shared/chat-attention.mjs";
import Icon from "./Icon";
import { chatRoleKind, nextEmoteButtonIcon } from "../chat/chat-icons.mjs";
import PlatformIcon from "./PlatformIcon";
import PlatformSelector from "./PlatformSelector";
import MessageContent, { Emote } from "./MessageContent";
import PinNotice from "./PinNotice";
import { getVideoOverlayWindow } from "./VideoOverlay";
import "../chat/chat.css";

const LABELS = Object.fromEntries(PLATFORM_REGISTRY.map((platform) => [platform.id, platform.label]));
const CHAT_PLATFORMS = new Set(PLATFORM_REGISTRY.filter((platform) => platform.chat).map((platform) => platform.id));
const savedDrafts = new Map();
const sentDrafts = new Map();
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const catalogCache = new WeakMap();
const EMPTY_EMOTES = [];
const EMPTY_THIRD_PARTY = Object.freeze({});
function moderationLabel(moderation) {
  const label =
    {
      deleted: "Deleted by moderator",
      timeout: "Removed after timeout",
      ban: "Removed after ban",
      clear: "Chat cleared",
    }[moderation.kind] || "Message deleted";
  const duration = moderation.duration ? ` (${moderation.duration}s)` : "";
  return `${label}${duration}${moderation.reason ? ` · ${moderation.reason}` : ""}`;
}
function emoteCatalog(room, platform, sevenTV = true) {
  if (!room) return EMPTY_EMOTES;
  const thirdParty = sevenTV ? room.thirdParty : EMPTY_THIRD_PARTY;
  const existing = catalogCache.get(room.nativeEmotes);
  if (existing?.thirdParty === thirdParty) return existing.catalog;
  const entries = [
    ...Object.values(thirdParty).map((emote) => ({ ...emote, platform: "7tv" })),
    ...room.nativeEmotes.map((emote) => ({ ...emote, platform })),
  ];
  const catalog = [...new Map(entries.map((emote) => [emote.name, emote])).values()];
  catalogCache.set(room.nativeEmotes, { thirdParty, catalog });
  return catalog;
}

const ChatRow = memo(function ChatRow({
  message,
  emotes,
  nativeEmotes,
  onReply,
  showEmotes,
  showLinks,
  showPlatform,
  showRoles,
  usernameColors,
  timestamps,
  attention,
  rowTone,
  moderatedMessages,
  api,
}) {
  const [copied, setCopied] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const moderated = !!message.moderation;
  const showBody = !moderated || moderatedMessages === "visible" || revealed;
  const receivedAt = message.receivedAt ?? message.timestamp;
  const deletionLabel = moderated ? moderationLabel(message.moderation) : "";
  const text = message.text.replace(/\[emote:\d+:([^\]]+)\]/g, "$1");
  const replyName = message.replyTo?.name || message.replyTo?.login || "message";
  const replyText = message.replyTo?.content?.replace(/\[emote:\d+:([^\]]+)\]/g, "$1") || "";
  const roleKind = chatRoleKind(message);
  const role = {
    staff: { label: "Staff", title: `${LABELS[message.platform]} staff` },
    broadcaster: { title: "Broadcaster", icon: "streamer" },
    moderator: { title: "Moderator", icon: "moderator" },
  }[roleKind];
  return (
    <article
      className={`stream-chat-message${timestamps ? " is-timestamped" : ""}${showBody && message.replyTo ? " is-reply" : ""}${moderated ? " is-moderated" : attention ? " is-attention" : ""}`}
      data-attention={moderated ? undefined : attention || undefined}
      data-moderation={message.moderation?.kind}
      data-platform={message.platform}
      data-message-id={message.id}
      data-row-tone={rowTone}
    >
      {showBody && message.replyTo && (
        <span className="stream-chat-message-reply" title={`Reply to ${replyName}${replyText ? `: ${replyText}` : ""}`}>
          <Icon kind="reply" size={12} />
          <span className="stream-chat-reply-preview">
            <strong>{message.replyTo.name || message.replyTo.login || "Reply"}</strong>
            {replyText && <>: {replyText.replace(/\s+/g, " ").trim()}</>}
          </span>
        </span>
      )}
      {timestamps && (
        <span className="stream-chat-timestamp-gutter">
          <time dateTime={new Date(receivedAt).toISOString()}>{timeFormat.format(receivedAt)}</time>
          <span className="stream-chat-continuation-guide" aria-hidden="true" />
        </span>
      )}
      <div className="stream-chat-line">
        {showPlatform && <PlatformIcon platform={message.platform} className="stream-chat-platform" monochrome />}
        {showRoles && role && (
          <span className={`stream-chat-role ${roleKind}`} title={role.title} aria-label={role.title}>
            {role.icon ? <Icon kind={role.icon} size={16} /> : role.label}
          </span>
        )}
        <strong
          className="stream-chat-name"
          title={message.name}
          style={usernameColors && message.color ? { color: message.color } : undefined}
        >
          {message.name}
        </strong>
        <span className="stream-chat-colon" aria-hidden="true">
          :
        </span>{" "}
        {moderated &&
          (moderatedMessages === "visible" ? (
            <span className="stream-chat-deletion-notice" title={deletionLabel}>
              {deletionLabel}
            </span>
          ) : (
            <button
              type="button"
              className="stream-chat-deletion-toggle"
              aria-expanded={revealed}
              aria-label={`${revealed ? "Hide" : "Show"} deleted message from ${message.name}`}
              title={deletionLabel}
              onClick={() => setRevealed((value) => !value)}
            >
              {deletionLabel}
            </button>
          ))}
        {showBody && (
          <>
            {moderated && " "}
            <MessageContent
              message={message}
              emotes={emotes}
              nativeEmotes={nativeEmotes}
              showEmotes={showEmotes}
              showLinks={showLinks}
              hideReplyMention
              api={api}
              className="stream-chat-text"
              title={text}
            />
          </>
        )}
      </div>
      {showBody && (
        <div className="stream-chat-row-actions">
          {!moderated && (
            <button
              type="button"
              aria-label={`Reply to ${message.name}`}
              title="Reply"
              onClick={() => onReply(message)}
            >
              <Icon kind="reply" size={13} />
            </button>
          )}
          <button
            type="button"
            aria-label={`Copy message from ${message.name}`}
            title={copied ? "Copied" : "Copy full message"}
            onClick={() => {
              void navigator.clipboard
                .writeText(text)
                .then(() => setCopied(true))
                .catch(() => {});
            }}
          >
            <Icon kind="copy" size={13} />
          </button>
        </div>
      )}
    </article>
  );
});

// The editable DOM displays atomic images, while these helpers keep drafts and
// selections in the plain syntax consumed by the platform send adapters.
function draftNodeText(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent || "";
  if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) return Array.from(node.childNodes, draftNodeText).join("");
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  if (node.hasAttribute("data-draft-ignore")) return "";
  if (node.hasAttribute("data-draft-token")) return node.dataset.draftToken;
  if (
    node.classList.contains("stream-chat-editable") &&
    Array.from(node.childNodes).every(
      (child) => child.tagName === "BR" || (child.nodeType === Node.TEXT_NODE && !child.textContent),
    )
  )
    return "";
  // Chromium inserts a trailing BR after deleting the last character next to
  // an image. It is a caret placeholder, not a newline in the draft.
  if (node.tagName === "BR") return node.nextSibling ? "\n" : "";
  return Array.from(node.childNodes, draftNodeText).join("");
}

function draftSelection(root) {
  const selection = window.getSelection();
  if (!root || !selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const offset = (container, position) => {
    const prefix = document.createRange();
    prefix.selectNodeContents(root);
    prefix.setEnd(container, position);
    return draftNodeText(prefix.cloneContents()).length;
  };
  return {
    start: offset(range.startContainer, range.startOffset),
    end: offset(range.endContainer, range.endOffset),
    backward: offset(selection.anchorNode, selection.anchorOffset) > offset(selection.focusNode, selection.focusOffset),
  };
}

function tabCaretBounds(root) {
  const { ownerDocument } = root;
  const selection = ownerDocument.getSelection();
  const editor = root.getBoundingClientRect();
  const input = root.parentElement.getBoundingClientRect();
  const style = ownerDocument.defaultView.getComputedStyle(root);
  const lineHeight = parseFloat(style.lineHeight);
  const height = Math.round(parseFloat(style.fontSize) * 1.25);
  let x = editor.left + parseFloat(style.paddingLeft);
  let y = editor.top + parseFloat(style.paddingTop) + (lineHeight - height) / 2;

  if (selection?.focusNode && root.contains(selection.focusNode)) {
    const node = selection.focusNode;
    const offset = selection.focusOffset;
    const range = ownerDocument.createRange();
    range.setStart(node, offset);
    range.collapse(true);
    let rect = range.getBoundingClientRect();
    let after = false;
    if (!rect.height) {
      // The caret can sit at a DOM boundary beside an emote or line break.
      const neighbor = node.childNodes[offset] || node.childNodes[offset - 1];
      if (neighbor) {
        after = neighbor === node.childNodes[offset - 1];
        range.selectNode(neighbor);
        const rows = range.getClientRects();
        rect = rows[after ? rows.length - 1 : 0] || rect;
      }
    }
    if (rect.height) {
      x = after ? rect.right : rect.left;
      y = rect.top + (rect.height - height) / 2;
    }
  }

  return {
    left: Math.max(editor.left, Math.min(x, editor.left + root.clientWidth - 5)) - input.left,
    top: Math.max(editor.top, Math.min(y, editor.bottom - height)) - input.top,
    height,
  };
}

function selectDraft(root, start, end = start, backward = false) {
  if (!root) return;
  const boundary = (requested) => {
    let remaining = Math.max(0, Math.min(draftNodeText(root).length, requested));
    const find = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        if (remaining <= node.textContent.length) return { node, offset: remaining };
        remaining -= node.textContent.length;
        return null;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return null;
      if (node.hasAttribute("data-draft-ignore")) return null;
      if (node.hasAttribute("data-draft-token") || node.tagName === "BR") {
        const length = draftNodeText(node).length;
        if (remaining <= length) {
          const index = Array.prototype.indexOf.call(node.parentNode.childNodes, node);
          return { node: node.parentNode, offset: index + (remaining > length / 2 ? 1 : 0) };
        }
        remaining -= length;
        return null;
      }
      for (const child of node.childNodes) {
        const found = find(child);
        if (found) return found;
      }
      return null;
    };
    return find(root) || { node: root, offset: root.childNodes.length };
  };
  const from = boundary(start);
  const to = boundary(end);
  const selection = window.getSelection();
  if (selection.setBaseAndExtent) {
    const anchor = backward ? to : from;
    const focus = backward ? from : to;
    selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
    return;
  }
  const range = document.createRange();
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  selection.removeAllRanges();
  selection.addRange(range);
  if (backward && selection.extend) {
    selection.collapse(to.node, to.offset);
    selection.extend(from.node, from.offset);
  }
}

const composerTokenIndexes = new WeakMap();
function composerParts(text, catalog, platform) {
  let indexes = composerTokenIndexes.get(catalog);
  if (!indexes) {
    indexes = new Map();
    composerTokenIndexes.set(catalog, indexes);
  }
  if (!indexes.has(platform))
    indexes.set(
      platform,
      new Map(
        catalog.filter((emote) => emote.allowed !== false).map((emote) => [emoteSendToken(platform, emote), emote]),
      ),
    );
  const tokens = indexes.get(platform);
  const parts = draftEmoteParts(text, catalog).flatMap((part) => {
    if (part.emote || part.invalid) return [part];
    return Array.from(part.text.matchAll(/\[emote:\d+:[^\]]+\]|\S+|\s+/g), ([token]) => ({
      text: token,
      emote: tokens.get(token),
    }));
  });
  const compact = [];
  for (const part of parts) {
    const previous = compact.at(-1);
    if (!part.emote && !part.invalid && previous && !previous.emote && !previous.invalid) previous.text += part.text;
    else compact.push(part);
  }
  for (let index = 0; index < compact.length; index++) {
    const part = compact[index];
    if (!part.emote?.overlay) continue;
    let previous = index - 1;
    while (
      previous >= 0 &&
      !compact[previous].emote &&
      !compact[previous].invalid &&
      /^\s*$/.test(compact[previous].text)
    )
      previous--;
    if (previous < 0 || !compact[previous].emote) continue;
    part.stacked = true;
    for (let gap = previous + 1; gap < index; gap++) compact[gap].stackingGap = true;
  }
  return compact;
}

function paintDraft(root, parts) {
  // Reuse loaded image nodes so ordinary typing does not restart animations.
  const existing = new Map();
  for (const node of root.querySelectorAll(":scope > [data-draft-token]")) {
    const key = `${node.dataset.draftToken}\n${node.dataset.draftImage}`;
    if (!existing.has(key)) existing.set(key, []);
    existing.get(key).push(node);
  }
  const fragment = document.createDocumentFragment();
  for (const part of parts) {
    if (part.emote) {
      const key = `${part.text}\n${part.emote.image}`;
      let token = existing.get(key)?.shift();
      if (!token) {
        token = document.createElement("span");
        token.className = "stream-chat-draft-emote";
        token.contentEditable = "false";
        token.dataset.draftToken = part.text;
        token.dataset.draftImage = part.emote.image;
        const image = document.createElement("img");
        image.src = part.emote.image;
        image.draggable = false;
        image.decoding = "async";
        token.append(image);
      }
      token.title = part.emote.name;
      token.classList.toggle("is-overlay", !!part.stacked && !token.classList.contains("is-failed"));
      const image = token.querySelector("img");
      if (image) {
        image.alt = part.emote.name;
        image.width = emoteDisplayWidth(part.emote, image.naturalWidth, image.naturalHeight);
        image.height = 22;
        image.onload = () => {
          image.width = emoteDisplayWidth(part.emote, image.naturalWidth, image.naturalHeight);
        };
        image.onerror = () => {
          token.classList.remove("is-overlay");
          token.classList.add("is-failed");
          token.textContent = part.emote.name;
        };
      } else token.textContent = part.emote.name;
      fragment.append(token);
    } else if (part.stackingGap) {
      const gap = document.createElement("span");
      gap.className = "stream-chat-draft-gap";
      gap.textContent = part.text;
      fragment.append(gap);
    } else if (part.invalid) {
      const invalid = document.createElement("span");
      invalid.className = "stream-chat-invalid-emote";
      invalid.textContent = part.text;
      fragment.append(invalid);
    } else fragment.append(document.createTextNode(part.text));
  }
  if (!parts.length || parts.at(-1)?.text.endsWith("\n")) {
    const caretLine = document.createElement("br");
    caretLine.dataset.draftIgnore = "true";
    fragment.append(caretLine);
  }
  root.replaceChildren(fragment);
}

const Composer = memo(function Composer({
  channel,
  connected,
  catalog,
  room,
  loadParticipants,
  reply,
  onReplyClear,
  onLinkAccount,
  api,
  options,
  onTargetChange,
  active,
  showSendButton = true,
}) {
  const draftKey = `${channel.platform}:${channel.login}`;
  const [draft, setDraft] = useState(() => savedDrafts.get(draftKey) || "");
  const [picker, setPicker] = useState(false);
  const [emoteIcon, setEmoteIcon] = useState("emoji");
  const [search, setSearch] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [caret, setCaret] = useState(() => draft.length);
  const [selectionEnd, setSelectionEnd] = useState(() => draft.length);
  const [focused, setFocused] = useState(false);
  const [composing, setComposing] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const [tabCaret, setTabCaret] = useState(null);
  const editor = useRef(null);
  const composer = useRef(null);
  const pendingSelection = useRef(null);
  const inputSelection = useRef(null);
  const compositionDraft = useRef(null);
  const undo = useRef([]);
  const redo = useRef([]);
  const mounted = useRef(true);
  const pending = useRef(false);
  const recalledDraft = useRef(null);
  const focusEpoch = useRef(0);
  const latest = useRef(null);
  latest.current = { active, connected, draft, reply };
  const keyboardHint = `chat-keyboard-${channel.platform}-${channel.login}`;
  const suggestionId = `chat-suggestions-${channel.platform}-${channel.login}`;
  const canComplete = active && focused && !picker && !composing && !dismissed && caret === selectionEnd;
  const atMention = useMemo(() => (canComplete ? mentionRange(draft, caret) : null), [canComplete, draft, caret]);
  const completion = useMemo(() => {
    if (!canComplete) return null;
    return atMention ? mentionCompletion(atMention, channel.login, room) : emoteCompletion(draft, caret, catalog);
  }, [canComplete, atMention, draft, caret, channel.login, room, catalog]);
  const wantsParticipants = !!atMention;
  useEffect(() => {
    if (wantsParticipants) void loadParticipants?.();
  }, [wantsParticipants, loadParticipants]);
  const isMention = completion?.kind === "mention";
  const suggestion = completion?.candidates[suggestionIndex % completion.candidates.length];
  let ghost = "";
  if (suggestion && caret === draft.length) {
    if (!isMention) ghost = `${suggestion.name.slice(completion.query.length)}:`;
    else if (suggestion.login.startsWith(completion.query.toLowerCase()))
      ghost = suggestion.login.slice(completion.query.length);
  }
  const highlighted = useMemo(
    () => composerParts(draft, catalog, channel.platform),
    [draft, catalog, channel.platform],
  );
  useEffect(() => setSuggestionIndex(0), [completion?.query, completion?.start, isMention]);
  useEffect(() => {
    if (!tabCaret) return;
    const timeout = setTimeout(() => setTabCaret(null), 240);
    return () => clearTimeout(timeout);
  }, [tabCaret]);
  useLayoutEffect(() => {
    if (!editor.current || composing) return;
    const selection = pendingSelection.current || draftSelection(editor.current);
    pendingSelection.current = null;
    paintDraft(editor.current, highlighted);
    if (selection && document.activeElement === editor.current)
      selectDraft(editor.current, selection.start, selection.end, selection.backward);
  }, [highlighted, composing]);
  useEffect(() => {
    if (!active) return;
    const update = () => {
      const selection = draftSelection(editor.current);
      if (!selection) return;
      setCaret(selection.start);
      setSelectionEnd(selection.end);
    };
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, [active]);
  useEffect(() => {
    mounted.current = true;
    const interaction = () => focusEpoch.current++;
    const overlayInteraction = (event) => {
      if (["pointerdown", "keydown", "focusin"].includes(event.detail?.type)) interaction();
    };
    for (const type of ["pointerdown", "keydown", "focusin"]) document.addEventListener(type, interaction, true);
    window.addEventListener("roundhouse:overlay-activity", overlayInteraction);
    return () => {
      mounted.current = false;
      for (const type of ["pointerdown", "keydown", "focusin"]) document.removeEventListener(type, interaction, true);
      window.removeEventListener("roundhouse:overlay-activity", overlayInteraction);
    };
  }, []);
  const changeDraft = (value, selection, remember = true) => {
    if (remember && value !== draft) {
      undo.current.push({
        text: draft,
        ...(inputSelection.current || draftSelection(editor.current) || { start: caret, end: selectionEnd }),
      });
      if (undo.current.length > 100) undo.current.shift();
      redo.current = [];
    }
    inputSelection.current = null;
    if (selection) {
      pendingSelection.current = selection;
      setCaret(selection.start);
      setSelectionEnd(selection.end);
    }
    setDraft(value);
    savedDrafts.set(draftKey, value);
    if (savedDrafts.size > 50) savedDrafts.delete(savedDrafts.keys().next().value);
  };
  const filtered = useMemo(
    () => catalog.filter((emote) => emote.name.toLowerCase().includes(search.toLowerCase())).slice(0, 120),
    [catalog, search],
  );
  const readInput = (remember = !composing) => {
    const selection = draftSelection(editor.current) || { start: draft.length, end: draft.length };
    recalledDraft.current = null;
    setDismissed(false);
    changeDraft(draftNodeText(editor.current), selection, remember);
  };
  const restoreHistoryDraft = (text, selection) => {
    changeDraft(text, selection);
    setDismissed(true);
    // Changed text restores its caret in the same layout effect as painting.
    // A repeated recall has no repaint; its existing DOM is ready immediately.
    // A later animation frame could move the caret after the user starts typing.
    if (text === draft) {
      pendingSelection.current = null;
      selectDraft(editor.current, selection.start, selection.end, selection.backward);
    }
  };
  const replaceSelection = (text) => {
    const selection = draftSelection(editor.current) || { start: caret, end: selectionEnd };
    const end = selection.start + text.length;
    recalledDraft.current = null;
    setDismissed(false);
    changeDraft(draft.slice(0, selection.start) + text + draft.slice(selection.end), { start: end, end });
  };
  const insert = (emote, word = false) => {
    recalledDraft.current = null;
    const selection = draftSelection(editor.current) || { start: caret, end: selectionEnd };
    const position = selection.start;
    const match = word ? draft.slice(0, position).match(/\S+$/) : null;
    const start = match ? position - match[0].length : position;
    const token = emoteSendToken(channel.platform, emote);
    const end = start + token.length + 1;
    changeDraft(`${draft.slice(0, start)}${token} ${draft.slice(selection.end)}`, { start: end, end });
    setPicker(false);
    setDismissed(true);
    requestAnimationFrame(() => {
      editor.current?.focus();
      selectDraft(editor.current, end);
    });
  };
  const complete = (candidate, range = completion) => {
    const next =
      range.kind === "mention"
        ? applyMentionCompletion(draft, range, candidate)
        : applyEmoteCompletion(draft, range, candidate, channel.platform);
    if (!next) return;
    recalledDraft.current = null;
    changeDraft(next.text, { start: next.caret, end: next.caret });
    setDismissed(true);
    requestAnimationFrame(() => {
      editor.current?.focus();
      selectDraft(editor.current, next.caret);
    });
  };
  const send = async () => {
    if (pending.current || !connected || !draft.trim()) return;
    const limit = 500;
    const content = normalizeEmoteAliases(draft, catalog, channel.platform);
    if (Array.from(content).length > limit) {
      setError(`${LABELS[channel.platform]} messages can have up to ${limit} characters.`);
      return;
    }
    pending.current = true;
    const focusedAtSend = document.activeElement;
    const restoreFocus =
      focusedAtSend === editor.current ||
      (composer.current?.contains(focusedAtSend) && focusedAtSend?.classList.contains("stream-chat-send"));
    const submittedFocusEpoch = focusEpoch.current;
    setSending(true);
    setError("");
    const submittedDraft = draft;
    try {
      await api.sendChat({
        platform: channel.platform,
        channel: channel.login,
        content,
        ...(reply
          ? { replyTo: { id: reply.id, content: reply.text, platform: reply.platform, channel: reply.channel } }
          : {}),
      });
      sentDrafts.set(draftKey, submittedDraft);
      if (sentDrafts.size > 50) sentDrafts.delete(sentDrafts.keys().next().value);
      if (savedDrafts.get(draftKey) === submittedDraft) savedDrafts.delete(draftKey);
      if (mounted.current) {
        setDraft((current) => (current === submittedDraft ? "" : current));
        if (latest.current.draft === submittedDraft) {
          setDismissed(true);
          recalledDraft.current = null;
        }
        if (latest.current.reply?.id === reply?.id) onReplyClear();
      }
    } catch (failure) {
      if (mounted.current) setError(failure.message || "Message could not be sent. Your draft is saved.");
    } finally {
      pending.current = false;
      if (mounted.current) setSending(false);
      if (restoreFocus)
        requestAnimationFrame(() => {
          if (
            !mounted.current ||
            !latest.current.active ||
            !latest.current.connected ||
            focusEpoch.current !== submittedFocusEpoch ||
            document.querySelector("dialog:modal") ||
            getVideoOverlayWindow()?.document.querySelector("dialog:modal")
          )
            return;
          const currentFocus = document.activeElement;
          if (currentFocus === document.body || currentFocus === focusedAtSend || currentFocus === editor.current)
            editor.current?.focus();
        });
    }
  };
  return (
    <div className="stream-chat-composer" ref={composer}>
      {reply && (
        <div className="stream-chat-reply">
          <Icon kind="reply" size={12} />
          <span>
            <b>{reply.name}</b> {reply.text}
          </span>
          <button
            aria-label="Cancel reply"
            onClick={() => {
              onReplyClear();
              editor.current?.focus();
            }}
          >
            <Icon kind="close" size={12} />
          </button>
        </div>
      )}
      {picker && (
        <div
          className="stream-chat-picker"
          role="dialog"
          aria-label={`${LABELS[channel.platform]} emotes`}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setPicker(false);
              setDismissed(true);
              requestAnimationFrame(() => editor.current?.focus());
            }
          }}
        >
          <div className="stream-chat-picker-head">
            <input
              className="rhui-input rhui-input-sm"
              autoFocus
              aria-label={`Search ${LABELS[channel.platform]} emotes`}
              placeholder="Find an emote"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <button
              type="button"
              aria-label="Close emotes"
              onClick={() => {
                setPicker(false);
                requestAnimationFrame(() => editor.current?.focus());
              }}
            >
              <Icon kind="close" size={16} />
            </button>
          </div>
          <div className="stream-chat-picker-grid">
            {filtered.map((emote) => (
              <button
                type="button"
                key={`${emote.id}:${emote.name}`}
                title={emote.name}
                aria-label={`Insert ${emote.name}`}
                disabled={emote.allowed === false}
                onClick={() => insert(emote)}
              >
                <img src={emote.image} alt="" width="28" height="28" loading="lazy" decoding="async" />
              </button>
            ))}
          </div>
          {!filtered.length && <span className="stream-chat-empty-emotes">No emotes available</span>}
        </div>
      )}
      {completion && (
        <div
          className="stream-chat-suggestions"
          role="listbox"
          id={suggestionId}
          aria-label={isMention ? "Username suggestions" : "Emote suggestions"}
        >
          {completion.candidates.map((candidate, index) => (
            <button
              type="button"
              role="option"
              aria-label={isMention ? `@${candidate.login}` : candidate.name}
              id={`${suggestionId}-${index}`}
              aria-selected={index === suggestionIndex % completion.candidates.length}
              tabIndex={-1}
              key={isMention ? candidate.login : `${candidate.id}:${candidate.name}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => complete(candidate)}
            >
              {isMention ? (
                <>
                  <span className="stream-chat-suggestion-image stream-chat-suggestion-mention" aria-hidden="true">
                    @
                  </span>
                  <span>
                    {candidate.login}
                    {candidate.name.toLowerCase() !== candidate.login && (
                      <small className="stream-chat-suggestion-name">{candidate.name}</small>
                    )}
                  </span>
                </>
              ) : (
                <>
                  <span className="stream-chat-suggestion-image">
                    <Emote part={{ ...candidate, text: candidate.name }} />
                  </span>
                  <span>{candidate.name}</span>
                </>
              )}
              {index === suggestionIndex % completion.candidates.length && <kbd>Tab</kbd>}
            </button>
          ))}
        </div>
      )}
      <div className="stream-chat-editor">
        <PlatformSelector
          value={channel.platform}
          options={options}
          onChange={onTargetChange}
          ariaLabel="Send chat to"
          size="xs"
          iconOnly
          className="stream-chat-target"
        />
        <div className="stream-chat-input">
          <div
            ref={editor}
            className="stream-chat-editable"
            role="textbox"
            contentEditable={connected}
            suppressContentEditableWarning
            spellCheck={false}
            tabIndex={connected ? 0 : -1}
            aria-label={`${LABELS[channel.platform]} chat message`}
            aria-multiline="true"
            aria-disabled={!connected}
            aria-describedby={keyboardHint}
            aria-autocomplete="list"
            aria-controls={completion ? suggestionId : undefined}
            aria-activedescendant={
              completion ? `${suggestionId}-${suggestionIndex % completion.candidates.length}` : undefined
            }
            aria-expanded={!!completion}
            data-placeholder={connected ? `Message #${channel.login}` : "Link an account to chat"}
            data-empty={!draft}
            data-draft={draft}
            data-ghost={ghost || undefined}
            aria-busy={sending}
            onInput={() => {
              setTabCaret(null);
              readInput();
            }}
            onBeforeInput={() => {
              inputSelection.current = draftSelection(editor.current);
            }}
            onPaste={(event) => {
              event.preventDefault();
              replaceSelection(event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n"));
            }}
            onCopy={(event) => {
              const selection = draftSelection(editor.current);
              if (!selection || selection.start === selection.end) return;
              event.preventDefault();
              event.clipboardData.setData("text/plain", draft.slice(selection.start, selection.end));
            }}
            onCut={(event) => {
              const selection = draftSelection(editor.current);
              if (!selection || selection.start === selection.end) return;
              event.preventDefault();
              event.clipboardData.setData("text/plain", draft.slice(selection.start, selection.end));
              replaceSelection("");
            }}
            onDrop={(event) => event.preventDefault()}
            onPointerDown={() => setTabCaret(null)}
            onScroll={() => setTabCaret(null)}
            onFocus={() => setFocused(true)}
            onBlur={() => {
              setFocused(false);
              setTabCaret(null);
            }}
            onCompositionStart={() => {
              compositionDraft.current = {
                text: draft,
                ...(draftSelection(editor.current) || { start: caret, end: selectionEnd }),
              };
              setComposing(true);
            }}
            onCompositionEnd={() => {
              const before = compositionDraft.current;
              if (before && before.text !== draftNodeText(editor.current)) {
                undo.current.push(before);
                if (undo.current.length > 100) undo.current.shift();
                redo.current = [];
              }
              compositionDraft.current = null;
              readInput(false);
              setComposing(false);
            }}
            onKeyDown={(event) => {
              if (tabCaret) setTabCaret(null);
              const selection = draftSelection(editor.current) || { start: caret, end: selectionEnd };
              if (
                (event.ctrlKey || event.metaKey) &&
                !event.altKey &&
                ["z", "y"].includes(event.key.toLowerCase()) &&
                !composing
              ) {
                event.preventDefault();
                const forward = event.shiftKey || event.key.toLowerCase() === "y";
                const source = forward ? redo.current : undo.current;
                const target = forward ? undo.current : redo.current;
                const previous = source.pop();
                if (previous) {
                  target.push({ text: draft, ...selection });
                  changeDraft(
                    previous.text,
                    { start: previous.start, end: previous.end, backward: previous.backward },
                    false,
                  );
                  setDismissed(true);
                }
                return;
              }
              if (event.nativeEvent.isComposing || composing || event.ctrlKey || event.altKey || event.metaKey) return;
              if (event.key === "Enter" && event.shiftKey) {
                event.preventDefault();
                replaceSelection("\n");
                return;
              }
              if (completion && ["ArrowDown", "ArrowUp"].includes(event.key)) {
                event.preventDefault();
                setSuggestionIndex(
                  (index) =>
                    (index + (event.key === "ArrowDown" ? 1 : -1) + completion.candidates.length) %
                    completion.candidates.length,
                );
                return;
              }
              if (
                ["ArrowUp", "ArrowDown"].includes(event.key) &&
                !isWritingEmote(draft, selection.start) &&
                !mentionRange(draft, selection.start)
              ) {
                const previous = sentDrafts.get(draftKey);
                const recalled = recalledDraft.current;
                if (event.key === "ArrowUp" && previous) {
                  event.preventDefault();
                  if (!recalled)
                    recalledDraft.current = {
                      text: draft,
                      caret: selection.start,
                      end: selection.end,
                      backward: selection.backward,
                    };
                  restoreHistoryDraft(previous, { start: previous.length, end: previous.length });
                  return;
                }
                if (event.key === "ArrowDown" && recalled) {
                  event.preventDefault();
                  recalledDraft.current = null;
                  restoreHistoryDraft(recalled.text, {
                    start: recalled.caret,
                    end: recalled.end,
                    backward: recalled.backward,
                  });
                  return;
                }
              }
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setPicker(false);
                setDismissed(true);
                onReplyClear();
              }
              if (event.key === "Tab" && !event.shiftKey && active && connected) {
                event.preventDefault();
                const range =
                  !dismissed &&
                  (completion ||
                    (selection.start === selection.end && !mentionRange(draft, selection.start)
                      ? emoteCompletion(draft, selection.start, catalog, { plain: true })
                      : null));
                if (range) complete(completion ? suggestion : range.candidates[0], range);
                else {
                  const bounds = tabCaretBounds(event.currentTarget);
                  setTabCaret({ bounds, revision: (tabCaret?.revision || 0) + 1 });
                }
                return;
              }
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (completion) complete(suggestion);
                else void send();
              }
            }}
          />
          {tabCaret && (
            <span
              key={tabCaret.revision}
              className="stream-chat-tab-caret"
              data-chat-tab-caret=""
              aria-hidden="true"
              style={tabCaret.bounds}
            />
          )}
        </div>
        <button
          type="button"
          title="Emotes"
          aria-label={`Choose ${LABELS[channel.platform]} emote`}
          aria-expanded={picker}
          disabled={!connected}
          onPointerEnter={() => setEmoteIcon((current) => nextEmoteButtonIcon(current))}
          onClick={() => setPicker(!picker)}
        >
          <Icon kind={emoteIcon} size={18} />
        </button>
        {showSendButton && (
          <button
            type="button"
            className="stream-chat-send"
            title="Send"
            aria-label={`Send ${LABELS[channel.platform]} message`}
            disabled={!connected || sending || !draft.trim()}
            onClick={() => void send()}
          >
            <Icon kind="send" size={18} />
          </button>
        )}
      </div>
      <span id={keyboardHint} className="stream-chat-keyboard-hint">
        Type a colon for emotes or an at sign for usernames. Use the arrow keys to select and Tab or Enter to complete.
        Shift+Tab leaves the message field. Up recalls the last sent message and Down restores your draft when you are
        outside a completion token.
      </span>
      {!connected && (
        <button type="button" className="stream-chat-connect" onClick={() => onLinkAccount?.(channel.platform)}>
          Link {LABELS[channel.platform]} to chat
        </button>
      )}
      {error && (
        <p className="stream-chat-error" role="alert">
          {error}
        </p>
      )}
      {Array.from(draft).length > 400 && <span className="stream-chat-count">{Array.from(draft).length}/500</span>}
    </div>
  );
});

export default function StreamChat({
  channels: suppliedChannels,
  streamer,
  accounts = [],
  onLinkAccount,
  onAddPlatform,
  settings = {},
  api = window.roundhouse,
}) {
  const channels = useMemo(
    () =>
      (suppliedChannels || streamer?.channels || [])
        .filter((channel) => CHAT_PLATFORMS.has(channel.platform))
        .map((channel) => ({ ...channel, login: channel.login || channel.slug })),
    [suppliedChannels, streamer?.channels],
  );
  const { rooms, readers, identity } = useChatRooms(api, channels);
  useChatAttention(readers, accounts, settings);
  const accountByPlatform = useMemo(() => new Map(accounts.map((account) => [account.platform, account])), [accounts]);
  const priorityKey = normalizeChatPlatformPriority(settings.chatPlatformPriority).join("|");
  const automaticTarget = preferredChatDestination(channels, accounts, settings.chatPlatformPriority, {
    preferLive: settings.preferLiveChat,
  });
  const [view, setView] = useState("all"),
    [target, setTarget] = useState(automaticTarget),
    [reply, setReply] = useState(null),
    [paused, setPaused] = useState(false),
    [pinOverrides, setPinOverrides] = useState(() => new Map());
  const destination =
    channels.find((channel) => channel.platform === target) ||
    channels.find((channel) => channel.platform === automaticTarget);
  const destinationOptions = useMemo(
    () =>
      PLATFORM_REGISTRY.map((platform) => {
        const channel = channels.some((entry) => entry.platform === platform.id);
        return {
          value: platform.id,
          label: platform.label,
          inactive: !platform.chat || !channel,
          title: !platform.chat
            ? `${platform.label} chat is unavailable`
            : !channel
              ? `No ${platform.label} channel for this streamer`
              : undefined,
        };
      }),
    [channels],
  );
  const composers = useRef(null);
  const chatIdentity = useRef(null);
  const priorityIdentity = useRef(priorityKey);
  const manualDestination = useRef(false);
  const changeTarget = useCallback((platform) => {
    manualDestination.current = true;
    setTarget(platform);
    setReply(null);
    requestAnimationFrame(() => {
      const container = composers.current?.querySelector(`[data-compose-platform="${platform}"]`);
      (
        container?.querySelector('.stream-chat-editable[contenteditable="true"]') ||
        container?.querySelector('[role="combobox"]')
      )?.focus();
    });
  }, []);
  const selectTarget = useCallback(
    (platform) => {
      if (channels.some((channel) => channel.platform === platform)) changeTarget(platform);
      else onAddPlatform?.(platform);
    },
    [channels, changeTarget, onAddPlatform],
  );
  const tones = useRef(null);
  if (!tones.current) tones.current = new ChatRowTones();
  const displayOrder = useRef(null);
  const displayRooms = useRef([]);
  const roomKeys = channels.map((channel) => `${channel.platform}:${channel.login}`);
  if (!displayOrder.current || !displayRooms.current.some((room) => roomKeys.includes(room)))
    displayOrder.current = new ChatDisplayOrder(CHAT_WINDOW * 2);
  displayRooms.current = roomKeys;
  const allMessages = useMemo(
    () => displayOrder.current.retain(rooms.flatMap((room) => room.messages)),
    [rooms, identity],
  );
  const feedMessages = useMemo(
    () => allMessages.filter((message) => view === "all" || message.platform === view).slice(-CHAT_WINDOW),
    [allMessages, view],
  );
  const frozen = useRef([]),
    frozenIdentity = useRef(null),
    following = useRef(true),
    list = useRef(null),
    scroller = useRef(null),
    animation = useRef(null);
  const [viewport, setViewport] = useState(null);
  // Keep a paused conversation still when another linked source is added.
  // A different streamer or an explicit platform view starts a new snapshot.
  if (!paused || frozenIdentity.current?.order !== displayOrder.current || frozenIdentity.current?.view !== view) {
    frozen.current = feedMessages;
    frozenIdentity.current = { order: displayOrder.current, view };
  } else {
    const retained = frozen.current.flatMap((message) => {
      const reader = readers.find(
        (reader) => reader.channel.platform === message.platform && reader.channel.login === message.channel,
      );
      return reader ? [reader.reconcile(message)] : [];
    });
    if (
      retained.length !== frozen.current.length ||
      retained.some((message, index) => message !== frozen.current[index])
    )
      frozen.current = retained;
  }
  tones.current.retain(allMessages, frozen.current);
  const displayedMessages =
    settings.moderatedMessages === "hidden" ? frozen.current.filter((message) => !message.moderation) : frozen.current;
  const visibleKeys = new Set(frozen.current.map((message) => message.key));
  const unread = paused
    ? feedMessages.filter(
        (message) => !visibleKeys.has(message.key) && (settings.moderatedMessages !== "hidden" || !message.moderation),
      ).length
    : 0;
  const pin = useCallback(() => {
    cancelAnimationFrame(animation.current);
    if (!following.current || !scroller.current) return;
    animation.current = requestAnimationFrame(() => {
      if (following.current) list.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "auto" });
    });
  }, []);
  const resume = useCallback(() => {
    following.current = true;
    setPaused(false);
    pin();
  }, [pin]);
  useEffect(() => {
    // Adding a linked source keeps the existing room, destination and draft.
    // A different streamer has no room identity in common and starts cleanly.
    const roomKeys = channels.map((channel) => `${channel.platform}:${channel.login}`);
    const previous = chatIdentity.current;
    chatIdentity.current = roomKeys;
    const sameStreamer = previous?.some((room) => roomKeys.includes(room));
    const priorityChanged = priorityIdentity.current !== priorityKey;
    priorityIdentity.current = priorityKey;
    if (!sameStreamer || priorityChanged || !channels.some((channel) => channel.platform === target))
      manualDestination.current = false;
    if (!manualDestination.current) {
      setTarget(automaticTarget);
      if (automaticTarget !== target) setReply(null);
    }
    if (!sameStreamer) {
      setReply(null);
      setView("all");
      resume();
    }
  }, [identity, channels, priorityKey, automaticTarget, target, resume]);
  useEffect(resume, [view, resume]);
  useEffect(() => {
    if (
      reply &&
      !channels.some(
        (channel) =>
          channel.platform === reply.platform && channel.login.toLowerCase() === reply.channel?.toLowerCase(),
      )
    )
      setReply(null);
  }, [reply, channels]);
  useLayoutEffect(pin, [feedMessages, pin]);
  useEffect(() => {
    if (!viewport) return;
    let userScrolling = false,
      towardsBottom = false,
      dragging = false,
      touchY;
    const pause = () => {
      following.current = false;
      setPaused(true);
    };
    const wheel = (event) => {
      userScrolling = true;
      towardsBottom = event.deltaY > 0;
      if (event.deltaY < 0) pause();
    };
    const scroll = () => {
      if (
        userScrolling &&
        towardsBottom &&
        !dragging &&
        viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 8
      ) {
        userScrolling = false;
        resume();
      }
    };
    const keys = (event) => {
      if (["ArrowUp", "PageUp", "Home"].includes(event.key)) pause();
      if (event.key === "End") resume();
    };
    const touchStart = (event) => {
      touchY = event.touches[0]?.clientY;
    };
    const touch = (event) => {
      const position = event.touches[0]?.clientY;
      if (touchY !== undefined && position > touchY) pause();
      towardsBottom = position < touchY;
      touchY = position;
      userScrolling = true;
    };
    const pointer = (event) => {
      const box = viewport.getBoundingClientRect();
      if (event.clientX >= box.left + viewport.clientWidth) {
        pause();
        userScrolling = true;
        dragging = true;
      }
    };
    const release = () => {
      if (!dragging) return;
      dragging = false;
      if (viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 8) resume();
    };
    viewport.addEventListener("wheel", wheel, { passive: true });
    viewport.addEventListener("scroll", scroll, { passive: true });
    viewport.addEventListener("keydown", keys);
    viewport.addEventListener("touchmove", touch, { passive: true });
    viewport.addEventListener("touchstart", touchStart, { passive: true });
    viewport.addEventListener("pointerdown", pointer);
    window.addEventListener("pointerup", release);
    const observer = new ResizeObserver(pin);
    observer.observe(viewport);
    return () => {
      observer.disconnect();
      viewport.removeEventListener("wheel", wheel);
      viewport.removeEventListener("scroll", scroll);
      viewport.removeEventListener("keydown", keys);
      viewport.removeEventListener("touchmove", touch);
      viewport.removeEventListener("touchstart", touchStart);
      viewport.removeEventListener("pointerdown", pointer);
      window.removeEventListener("pointerup", release);
      cancelAnimationFrame(animation.current);
    };
  }, [viewport, pin, resume]);
  const selectReply = useCallback((message) => {
    manualDestination.current = true;
    setTarget(message.platform);
    setReply(message);
    requestAnimationFrame(() =>
      composers.current
        ?.querySelector(`[data-compose-platform="${message.platform}"] .stream-chat-editable[contenteditable="true"]`)
        ?.focus(),
    );
  }, []);
  const clearReply = useCallback(() => setReply(null), []);
  const row = useCallback(
    (_index, message) => {
      const match = classifyChatAttention(message, accountByPlatform.get(message.platform));
      const attention = [
        match.mention && settings.highlightMentions !== false ? "mention" : "",
        match.reply && settings.highlightReplies !== false ? "reply" : "",
      ]
        .filter(Boolean)
        .join(" ");
      return (
        <ChatRow
          message={message}
          emotes={
            settings.sevenTVEmotes !== false
              ? rooms[readers.findIndex((reader) => reader.channel.platform === message.platform)]?.thirdParty
              : EMPTY_THIRD_PARTY
          }
          nativeEmotes={
            rooms[readers.findIndex((reader) => reader.channel.platform === message.platform)]?.nativeEmotes
          }
          onReply={selectReply}
          showEmotes={settings.emotes !== false}
          showLinks={settings.chatLinks !== false}
          showPlatform={settings.platformIcons !== false}
          showRoles={settings.roleBadges !== false}
          usernameColors={settings.usernameColors !== false}
          timestamps={!!settings.timestamps}
          attention={attention}
          rowTone={tones.current.tone(message.key)}
          moderatedMessages={settings.moderatedMessages || "collapsed"}
          api={api}
        />
      );
    },
    [
      rooms,
      readers,
      selectReply,
      settings.emotes,
      settings.sevenTVEmotes,
      settings.chatLinks,
      settings.platformIcons,
      settings.roleBadges,
      settings.usernameColors,
      settings.timestamps,
      settings.highlightMentions,
      settings.highlightReplies,
      settings.moderatedMessages,
      accountByPlatform,
      api,
    ],
  );
  const chatErrors = rooms.flatMap((room, index) =>
    ["Live", "Connecting", "Reconnecting"].includes(room.status)
      ? []
      : [`${LABELS[readers[index].channel.platform]}: ${room.status}`],
  );
  const connectionStatus = readers
    .map((reader, index) => `${LABELS[reader.channel.platform]}: ${rooms[index]?.status || "Connecting"}`)
    .join(" · ");
  const sourceLive = (platform) =>
    rooms.some(
      (room, index) => room.status === "Live" && (platform === "all" || readers[index].channel.platform === platform),
    );
  if (!destination) return <div className="stream-chat-empty">Chat is coming to this platform.</div>;
  return (
    <section className={`stream-chat ${settings.alternatingRows ? "is-striped" : ""}`} aria-label="Stream chat">
      <div className="stream-chat-toolbar">
        <strong>Chat</strong>
        <div className="stream-chat-mode-group" role="group" aria-label="Chat view">
          {["all", ...PLATFORM_REGISTRY.map((platform) => platform.id)].map((platform) => (
            <button
              type="button"
              className={`rhui-btn rhui-btn-xs ${view === platform ? "rhui-btn-active" : "rhui-btn-ghost"}`}
              key={platform}
              aria-pressed={view === platform}
              data-inactive={!sourceLive(platform)}
              title={
                platform === "all"
                  ? connectionStatus
                  : readers
                      .flatMap((reader, index) =>
                        reader.channel.platform === platform ? [rooms[index]?.status || "Connecting"] : [],
                      )
                      .join(" · ")
              }
              onClick={() => {
                if (platform === "all" || channels.some((channel) => channel.platform === platform)) setView(platform);
                else onAddPlatform?.(platform);
              }}
            >
              {platform !== "all" && <PlatformIcon platform={platform} monochrome decorative />}
              {platform === "all" ? "All" : LABELS[platform]}
            </button>
          ))}
        </div>
        <span className="stream-chat-status" role="status" aria-live="polite" aria-atomic="true">
          {connectionStatus}
        </span>
      </div>
      {chatErrors.length > 0 && (
        <div className="stream-chat-read-error" role="alert">
          {chatErrors.join(" · ")}
        </div>
      )}
      {settings.pins !== false &&
        rooms.map((room, index) => {
          if (!room.announcement || (view !== "all" && readers[index].channel.platform !== view)) return null;
          const platform = readers[index].channel.platform;
          const pinKey = `${platform}:${readers[index].channel.login}`;
          return (
            <PinNotice
              key={pinKey}
              announcement={room.announcement}
              emotes={settings.sevenTVEmotes !== false ? room.thirdParty : EMPTY_THIRD_PARTY}
              nativeEmotes={room.nativeEmotes}
              showEmotes={settings.emotes !== false}
              showLinks={settings.chatLinks !== false}
              muted={pinOverrides.get(pinKey) ?? !!settings.mutedPinPlatforms?.includes(platform)}
              onMutedChange={(muted) =>
                setPinOverrides((previous) => {
                  const next = new Map(previous);
                  next.set(pinKey, muted);
                  if (next.size > 50) next.delete(next.keys().next().value);
                  return next;
                })
              }
              api={api}
            />
          );
        })}
      <div className="stream-chat-timeline">
        <Virtuoso
          ref={list}
          data={displayedMessages}
          itemContent={row}
          computeItemKey={(index, message) => message.key}
          initialTopMostItemIndex={{ index: Math.max(0, displayedMessages.length - 1), align: "end" }}
          followOutput={() => (following.current ? "auto" : false)}
          scrollerRef={(element) => {
            scroller.current = element;
            setViewport(element);
          }}
          totalListHeightChanged={pin}
          overscan={80}
          increaseViewportBy={160}
          atBottomThreshold={8}
        />
        {!displayedMessages.length && (!chatErrors.length || rooms.some((room) => room.status === "Live")) && (
          <div className="stream-chat-waiting">
            {rooms.some((room) => room.status === "Live") ? "No messages" : "Connecting to chat…"}
          </div>
        )}
        {paused && (
          <button className="stream-chat-resume rhui-btn rhui-btn-sm" type="button" onClick={resume}>
            {unread ? `${unread} new` : "Back to live"}
            <Icon kind="chevron-down" size={14} />
          </button>
        )}
      </div>
      <div className="stream-chat-compose">
        <div className="stream-chat-composers" ref={composers}>
          {channels.map((channel, index) => {
            const active = destination.platform === channel.platform;
            const connected = chatAccountCanSend(channel.platform, accounts);
            const unique = emoteCatalog(rooms[index], channel.platform, settings.sevenTVEmotes !== false);
            return (
              <div
                hidden={!active}
                data-compose-platform={channel.platform}
                key={`${channel.platform}:${channel.login}`}
              >
                <Composer
                  channel={channel}
                  connected={connected}
                  catalog={unique}
                  room={active ? rooms[index] : undefined}
                  loadParticipants={readers[index]?.loadParticipants}
                  reply={
                    reply?.platform === channel.platform && reply.channel?.toLowerCase() === channel.login.toLowerCase()
                      ? reply
                      : null
                  }
                  onReplyClear={clearReply}
                  onLinkAccount={onLinkAccount}
                  api={api}
                  options={destinationOptions}
                  onTargetChange={selectTarget}
                  active={active}
                  showSendButton={settings.sendButton !== false}
                />
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
