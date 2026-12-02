const EMOTE_ID = /^[a-zA-Z0-9_-]{1,100}$/;
const dimensions = (value) => (Number.isFinite(value) && value > 0 && value <= 16384 ? value : undefined);

export function emoteImage(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  if (Array.from(value).some((character) => character.codePointAt(0) < 32 || character.codePointAt(0) === 127))
    return null;
  try {
    const image = new URL(value.startsWith("//") ? `https:${value}` : value);
    return image.protocol === "https:" && !image.username && !image.password ? image.href : null;
  } catch {
    return null;
  }
}

// Use the provider's file metadata rather than guessing a static filename.
// Set aliases and zero-width overrides belong to the active set entry.
export function normalizeSevenTV(body) {
  const result = Object.create(null);
  for (const item of (Array.isArray(body?.emotes) ? body.emotes : []).slice(0, 5000)) {
    if (!EMOTE_ID.test(item?.id || "") || typeof item.name !== "string" || !item.name || item.name.length > 100)
      continue;
    const files = Array.isArray(item.data?.host?.files) ? item.data.host.files : [];
    const file =
      files.find((value) => value?.name === "2x.webp") ||
      files.find((value) => value?.name === "2x.avif") ||
      files.find((value) => /^\d+x\.(webp|avif)$/.test(value?.name || ""));
    if (!file) continue;
    const host = emoteImage(item.data?.host?.url || `https://cdn.7tv.app/emote/${item.id}`);
    if (!host) continue;
    const image = emoteImage(`${host.replace(/\/$/, "")}/${file.name}`);
    if (!image) continue;
    result[item.name] = {
      id: item.id,
      name: item.name,
      platform: "7tv",
      image,
      width: dimensions(file.width),
      height: dimensions(file.height),
      animated: !!item.data?.animated || Number(file.frame_count) > 1,
      overlay: !!(Number(item.flags) & 1 || Number(item.data?.flags) & 256),
    };
  }
  return result;
}

export function emoteDisplayWidth(emote, naturalWidth = 0, naturalHeight = 0, height = 22) {
  const width = dimensions(emote.width) || dimensions(naturalWidth);
  const sourceHeight = dimensions(emote.height) || dimensions(naturalHeight);
  return width && sourceHeight ? Math.max(1, Math.min(150, (height * width) / sourceHeight)) : height;
}

const aliasName = (name) => typeof name === "string" && name.length > 0 && name.length <= 100 && !/[\s:]/.test(name);
const aliasBoundary = (text, index) => {
  if (/^https?:\/\//i.test(text.slice(0, index).match(/\S+$/)?.[0] || "")) return false;
  return index === 0 || !/[\p{L}\p{N}_/]/u.test(text[index - 1]);
};
const indexes = new WeakMap();
const findEmote = (catalog, name) => {
  if (!indexes.has(catalog)) {
    const native = new Map(),
      nativeFolded = new Map(),
      exact = new Map(),
      folded = new Map();
    for (const item of catalog) {
      exact.set(item.name, item);
      if (!folded.has(item.name.toLowerCase())) folded.set(item.name.toLowerCase(), item);
      if (item.platform !== "7tv") {
        native.set(item.name, item);
        if (!nativeFolded.has(item.name.toLowerCase())) nativeFolded.set(item.name.toLowerCase(), item);
      }
    }
    indexes.set(catalog, { native, nativeFolded, exact, folded });
  }
  const index = indexes.get(catalog);
  return (
    index.native.get(name) ||
    index.nativeFolded.get(name.toLowerCase()) ||
    index.exact.get(name) ||
    index.folded.get(name.toLowerCase())
  );
};

export function draftEmoteParts(text, catalog) {
  const parts = [];
  let cursor = 0;
  for (const alias of text.matchAll(/:([^:\s]{1,100}):/g)) {
    if (!aliasBoundary(text, alias.index)) continue;
    if (alias.index > cursor) parts.push({ text: text.slice(cursor, alias.index) });
    const emote = findEmote(catalog, alias[1]);
    parts.push({
      text: alias[0],
      emote: emote?.allowed !== false ? emote : undefined,
      invalid: !emote || emote.allowed === false,
    });
    cursor = alias.index + alias[0].length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor) });
  return parts;
}

export function emoteSendToken(platform, emote) {
  if (platform === "kick" && emote.platform !== "7tv") return `[emote:${emote.id}:${emote.name}]`;
  return emote.sendToken || emote.name;
}

export function normalizeEmoteAliases(text, catalog, platform) {
  const parts = draftEmoteParts(text, catalog);
  let output = "";
  parts.forEach((part, index) => {
    if (!part.emote) {
      output += part.text;
      return;
    }
    if (output && !/\s$/.test(output)) output += " ";
    output += emoteSendToken(platform, part.emote);
    if (parts[index + 1]?.text && !/^\s/.test(parts[index + 1].text)) output += " ";
  });
  return output;
}

export function isWritingEmote(text, caret) {
  if (!Number.isInteger(caret) || caret < 0 || caret > text.length) return false;
  const match = text.slice(0, caret).match(/:[^:\s]{0,100}$/);
  return !!match && aliasBoundary(text, match.index);
}

export function emoteCompletion(text, caret, catalog, { plain = false } = {}) {
  if (!Number.isInteger(caret) || caret < 0 || caret > text.length) return null;
  const prefix = text.slice(0, caret);
  let match = prefix.match(/:[^:\s]{0,100}$/);
  const colon = !!match;
  if (match && !aliasBoundary(text, match.index)) return null;
  if (!match && plain) match = prefix.match(/[^:\s]+$/);
  if (!match || (!colon && !match[0])) return null;
  const query = match[0].slice(colon ? 1 : 0);
  const candidates = [];
  for (const item of catalog) {
    if (
      item.allowed !== false &&
      aliasName(item.name) &&
      item.name.toLowerCase().startsWith(query.toLowerCase()) &&
      findEmote(catalog, item.name)?.allowed !== false
    )
      candidates.push(item);
    if (candidates.length === 8) break;
  }
  if (!candidates.length) return null;
  const tail = text.slice(caret).match(colon ? /^[^:\s]*:?/ : /^[^:\s]*/)[0];
  return { start: match.index, end: caret + tail.length, query, colon, candidates };
}

export function applyEmoteCompletion(text, completion, emote, platform) {
  if (!completion || emote?.allowed === false) return null;
  const token = completion.colon ? `:${emote.name}:` : emoteSendToken(platform, emote);
  const suffix = text.slice(completion.end);
  const separator = !suffix || !/^\s/.test(suffix) ? " " : "";
  const insertion = token + separator;
  return {
    text: text.slice(0, completion.start) + insertion + suffix,
    caret: completion.start + insertion.length,
  };
}

export function messageLinkParts(text) {
  const parts = [];
  let cursor = 0;
  for (const found of text.matchAll(/https:\/\/[^\s<>"]+/g)) {
    let candidate = found[0].replace(/[.,;:!?]+$/, "");
    while (candidate.endsWith(")") && (candidate.match(/\)/g)?.length || 0) > (candidate.match(/\(/g)?.length || 0))
      candidate = candidate.slice(0, -1);
    const url = emoteImage(candidate);
    if (!url) continue;
    if (found.index > cursor) parts.push({ text: text.slice(cursor, found.index) });
    parts.push({ text: candidate, url });
    cursor = found.index + candidate.length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor) });
  return parts;
}
