export function parseQualities(manifest, baseURL) {
  if (typeof manifest !== "string" || manifest.length > 512 * 1024) return [];
  const lines = manifest.split(/\r?\n/);
  const results = [];
  for (let index = 0; index < lines.length; index++) {
    if (!lines[index].startsWith("#EXT-X-STREAM-INF:")) continue;
    const target = lines.slice(index + 1).find((line) => line.trim() && !line.startsWith("#"));
    if (!target) continue;
    let url;
    try {
      url = new URL(target.trim(), baseURL);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || url.username || url.password) continue;
    const dimensions = /RESOLUTION=(\d+)x(\d+)/.exec(lines[index]);
    const fps = /FRAME-RATE=([\d.]+)/.exec(lines[index]);
    const height = Number(dimensions?.[2]) || 0;
    results.push({
      id: String(results.length),
      label: height ? `${height}p${Number(fps?.[1]) > 50 ? "60" : ""}` : "Audio",
      width: Number(dimensions?.[1]) || 0,
      height,
      url: url.href,
    });
  }
  return results.sort((left, right) => right.height - left.height);
}
