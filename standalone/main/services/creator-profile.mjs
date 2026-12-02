import { validateChannelLogin } from "../../shared/platforms.mjs";
import { platformIdentityId } from "../../shared/creator-identities.mjs";

const hosts = { "kick.com": "kick", "www.kick.com": "kick", "twitch.tv": "twitch", "www.twitch.tv": "twitch" };
const reserved = new Set([
  "directory",
  "categories",
  "videos",
  "clips",
  "settings",
  "downloads",
  "subscriptions",
  "signup",
  "login",
  "search",
  "jobs",
  "about",
  "privacy",
  "terms",
  "moderator",
  "wallet",
]);

export function creatorProfileLink(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    const platform = hosts[url.hostname];
    const match = /^\/([a-zA-Z0-9_-]{1,100})\/?$/.exec(url.pathname);
    if (!platform || !["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port || !match)
      return null;
    const login = validateChannelLogin(platform, match[1]);
    return reserved.has(login) ? null : { platform, login };
  } catch {
    return null;
  }
}

const ownedDescriptionLinks = (description) => {
  const links = [];
  let friendSection = false;
  for (const line of description.split(/\r?\n/)) {
    if (/^\s*(?:friends?|shoutouts?|raids?)\s*:/i.test(line)) friendSection = true;
    else if (/^\s*(?:my|official)\s+(?:channels?|streams?|accounts?|profiles?)\s*:/i.test(line)) friendSection = false;
    for (const match of line.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
      const before = line.slice(0, match.index).trim();
      if (
        friendSection ||
        /\b(?:friends?|raid|shoutout|check out|follow (?:him|her|them)|watch (?:him|her|them))\b/i.test(line)
      )
        continue;
      const owned =
        /\b(?:my|official|watch me|(?:also )?stream(?:ing)? (?:on|at)|live (?:on|at)|kick|twitch)\s*(?:channel|stream|account|profile)?\s*[:-]?\s*$/i.test(
          before,
        );
      const standalone =
        !before && line.trim() === match[0] && !/\b(?:friends?|shoutouts?|raids?)\s*:/i.test(description);
      if (!owned && !standalone) continue;
      const link = creatorProfileLink(match[0].replace(/[.,;!?)]*$/, ""));
      if (link) links.push(link);
    }
  }
  return links;
};

export function normalizeCreatorProfile({ platform, id, login, name, verified, description = "", socialLinks = [] }) {
  const externalId = platformIdentityId(platform, id);
  if (!externalId) throw new Error("The creator profile has no valid account identity.");
  login = validateChannelLogin(platform, login);
  description = String(description).slice(0, 8000);
  const links = [
    ...socialLinks.slice(0, 32).map(creatorProfileLink).filter(Boolean),
    ...ownedDescriptionLinks(description),
  ];
  return {
    platform,
    id: externalId,
    login,
    name: String(name || login).slice(0, 150),
    verified: verified === true,
    description,
    links: [...new Map(links.map((link) => [`${link.platform}:${link.login}`, link])).values()].slice(0, 16),
  };
}

export function kickCreatorProfile(raw) {
  const row = raw?.data || raw;
  const socialLinks = [
    row?.twitch,
    row?.user?.twitch,
    ...Object.values(row?.social_links || {}),
    ...Object.values(row?.user?.social_links || {}),
  ].flatMap((value) => (typeof value === "string" ? [value] : value?.url ? [value.url] : []));
  return normalizeCreatorProfile({
    platform: "kick",
    id: row?.user?.id || row?.user_id,
    login: row?.slug,
    name: row?.user?.username,
    verified: row?.verified === true || row?.is_verified === true,
    description: row?.user?.bio || row?.bio || "",
    socialLinks,
  });
}

export function twitchCreatorProfile(user) {
  return normalizeCreatorProfile({
    platform: "twitch",
    id: user.id,
    login: user.login,
    name: user.display_name,
    verified: user.broadcaster_type === "partner",
    description: user.description || "",
  });
}

const token = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
export function creatorSpecificContacts(profile) {
  const aliases = [token(profile.login)].filter((value) => value.length >= 5);
  const result = new Set();
  for (const match of profile.description.matchAll(
    /(?<![a-z0-9._%+@-])([a-z0-9][a-z0-9._%+-]{0,63})@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)/gi,
  )) {
    const local = token(match[1]);
    if (
      [
        "business",
        "official",
        "contact",
        "bookings",
        "management",
        "team",
        "press",
        "partnerships",
        "collabs",
        "info",
        "hello",
        "enquiries",
        "inquiries",
        "admin",
        "support",
      ].includes(local)
    )
      continue;
    if (aliases.some((alias) => local.includes(alias))) result.add(`${match[1]}@${match[2]}`.toLowerCase());
  }
  return result;
}

export function profilesShareCreatorContact(origin, target) {
  if (!origin.verified || !target.verified || origin.login !== target.login) return false;
  const targetContacts = creatorSpecificContacts(target);
  return [...creatorSpecificContacts(origin)].some((contact) => targetContacts.has(contact));
}
