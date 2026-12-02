import { validateChannelLogin, validateChatReplyTarget } from "../../shared/platforms.mjs";

export function validateKickChat({ platform, channel, content, replyTo } = {}) {
  if (platform !== undefined && platform !== "kick") throw new Error("Invalid Kick destination.");
  channel = validateChannelLogin("kick", channel);
  if (typeof content !== "string" || !content.trim() || Array.from(content).length > 500)
    throw new Error("Messages must contain between 1 and 500 characters.");
  if (
    Array.from(content).some((letter) => {
      const code = letter.codePointAt(0);
      return (code < 32 && ![9, 10, 13].includes(code)) || code === 127;
    })
  )
    throw new Error("Invalid chat characters.");
  const target = validateChatReplyTarget("kick", channel, replyTo);
  if (target && typeof target.content !== "string") throw new Error("Invalid reply target.");
  return { channel, content: content.trim(), replyTo: target };
}

export function kickChatBody({ content, replyTo }) {
  return {
    content,
    type: replyTo ? "reply" : "message",
    ...(replyTo ? { metadata: { original_message: { id: replyTo.id, content: replyTo.content } } } : {}),
  };
}
