/** Show silence at zero or when muted, otherwise select the slider's volume third. */
export function soundIcon({ volume = 80, mute = false } = {}) {
  if (mute) return "sound-off";
  const level = typeof volume === "number" && Number.isFinite(volume) ? Math.max(0, Math.min(100, volume)) : 80;
  if (level === 0) return "sound-off";
  if (level < 100 / 3) return "sound-min";
  if (level < 200 / 3) return "sound-low";
  return "sound-high";
}
