// Icon names from Iconoir's emoji family. The emote button keeps its selected
// face between renders and changes only when the pointer enters the button.
export const EMOTE_BUTTON_ICONS = Object.freeze([
  "emoji",
  "emoji-ball",
  "emoji-blink-left",
  "emoji-blink-right",
  "emoji-look-down",
  "emoji-look-left",
  "emoji-look-right",
  "emoji-look-up",
  "emoji-puzzled",
  "emoji-quite",
  "emoji-really",
  "emoji-sad",
  "emoji-satisfied",
  "emoji-sing-left",
  "emoji-sing-left-note",
  "emoji-sing-right",
  "emoji-sing-right-note",
  "emoji-surprise",
  "emoji-surprise-alt",
  "emoji-talking-angry",
  "emoji-talking-happy",
  "emoji-think-left",
  "emoji-think-right",
]);

export function nextEmoteButtonIcon(current, random = Math.random) {
  const candidates = EMOTE_BUTTON_ICONS.filter((kind) => kind !== current);
  return candidates[Math.floor(random() * candidates.length)];
}

export function chatRoleKind(message) {
  const badges = message.badges || [];
  if (badges.includes("staff")) return "staff";
  // Some platform packets omit the owner badge. Match the sender's platform
  // login to the room login, never the display name or a linked account's name.
  if (
    badges.includes("broadcaster") ||
    (message.login && message.channel && message.login.toLowerCase() === message.channel.toLowerCase())
  )
    return "broadcaster";
  return badges.includes("moderator") ? "moderator" : null;
}
