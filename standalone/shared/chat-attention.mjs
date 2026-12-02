import { PLATFORM_REGISTRY } from "./platforms.mjs";

const platforms = new Set(PLATFORM_REGISTRY.map(({ id }) => id));
const identities = new WeakMap();
const none = Object.freeze({ mention: false, reply: false });
const wordCharacters = "\\p{L}\\p{N}\\p{M}\\p{Pc}\\p{Cf}\\-";
const id = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= 120
    ? value
    : Number.isSafeInteger(value)
      ? String(value)
      : null;
const name = (value) =>
  typeof value === "string" &&
  value.length <= 100 &&
  !Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
    ? value.trim().toLowerCase()
    : "";
const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function identity(user) {
  const signature = [user.id, user.login, user.username, user.name, user.displayName];
  const cached = identities.get(user);
  if (cached && signature.every((value, index) => value === cached.signature[index])) return cached;
  const logins = new Set([user.login, user.username].map(name).filter(Boolean));
  const names = new Set([...logins, ...[user.name, user.displayName].map(name).filter(Boolean)]);
  const aliases = [...names].sort((a, b) => b.length - a.length).map(escape);
  const result = {
    signature,
    id: id(user.id),
    logins,
    names,
    mentions: aliases.length
      ? new RegExp(
          `(?:^|[^${wordCharacters}@])@(?:${aliases.join("|")})(?=$|[^${wordCharacters}])(?!\\.[${wordCharacters}])`,
          "u",
        )
      : null,
  };
  identities.set(user, result);
  return result;
}

function matchesUser(userId, login, displayName, account) {
  const targetId = id(userId);
  // IDs are authoritative. A different user's display name cannot override
  // the parent/sender identity returned by a platform.
  if (targetId !== null) return account.id !== null && targetId === account.id;
  const targetLogin = name(login);
  if (targetLogin) return account.logins.has(targetLogin);
  return account.names.has(name(displayName));
}

// Consume the normalized message model and public account summary only. Thread
// roots are deliberately excluded: a reply to somebody else in your thread is
// not a direct reply to you. Historical/live notification policy belongs to
// the subscriber, rather than changing classification when a row rerenders.
export function classifyChatAttention(message, accountSummary) {
  if (
    !message ||
    !accountSummary ||
    accountSummary.connected !== true ||
    !platforms.has(message.platform) ||
    message.platform !== accountSummary.platform ||
    !accountSummary.user ||
    typeof accountSummary.user !== "object" ||
    Array.isArray(accountSummary.user)
  )
    return none;
  const account = identity(accountSummary.user);
  if (matchesUser(message.userId, message.login, message.name, account)) return none;
  // An @username inside a URL is a path/domain, not a mention. Exact Unicode
  // token boundaries also reject similar names, combining/invisible tails and
  // embedded e-mail addresses without compatibility or accent folding.
  const text =
    typeof message.text === "string"
      ? message.text
          .slice(0, 10000)
          .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "")
          .toLowerCase()
      : "";
  const mention = !!account.mentions?.test(text);
  const parent = message.replyTo;
  const reply = !!(
    parent &&
    typeof parent === "object" &&
    !Array.isArray(parent) &&
    matchesUser(parent.userId, parent.login, parent.name, account)
  );
  return mention || reply ? { mention, reply } : none;
}
