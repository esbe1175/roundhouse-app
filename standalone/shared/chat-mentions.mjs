const USERNAME = /^[a-z0-9_-]{1,100}$/i;

export function mentionRange(text, caret) {
  if (!Number.isInteger(caret) || caret < 0 || caret > text.length) return null;
  const match = /(?:^|[\s([{'"!,;:?])(@[a-z0-9_-]{0,100})$/i.exec(text.slice(0, caret));
  if (!match) return null;
  const tail = /^[a-z0-9_-]*/i.exec(text.slice(caret))[0];
  return { start: caret - match[1].length, end: caret + tail.length, query: match[1].slice(1) };
}

export function mentionCompletion(range, channelLogin, room) {
  if (!range) return null;
  const query = range.query.toLowerCase();
  const matches = new Map();
  const add = (login, name = login) => {
    if (!USERNAME.test(login || "")) return;
    login = login.toLowerCase();
    if (matches.has(login) || (!login.startsWith(query) && !name.toLowerCase().startsWith(query))) return;
    matches.set(login, { login, name });
  };
  const messages = room?.messages || [];
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (!message.moderation) add(message.login, message.name);
  }
  add(channelLogin);
  for (const participant of room?.participants || []) add(participant.login, participant.name);
  const exact = matches.get(query);
  if (exact) matches.delete(query);
  const candidates = [...(exact ? [exact] : []), ...matches.values()].slice(0, 8);
  return candidates.length ? { ...range, candidates, kind: "mention" } : null;
}

export function applyMentionCompletion(text, range, user) {
  const suffix = text.slice(range.end);
  const separator = !suffix || !/^[\s.,!?;:)\]}]/.test(suffix) ? " " : "";
  const insertion = `@${user.login}${separator}`;
  return { text: text.slice(0, range.start) + insertion + suffix, caret: range.start + insertion.length };
}
