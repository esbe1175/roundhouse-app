export const GLOW_MORPH_MS = 1800;
export const GLOW_PIXEL_BUDGET = 3840 * 2160;

export function glowRasterSize(width, height, ratio, maxSize) {
  const requestedWidth = Math.max(1, Math.round(width * ratio));
  const requestedHeight = Math.max(1, Math.round(height * ratio));
  const scale = Math.min(
    1,
    Math.sqrt(GLOW_PIXEL_BUDGET / (requestedWidth * requestedHeight)),
    maxSize / requestedWidth,
    maxSize / requestedHeight,
  );
  return {
    width: Math.max(1, Math.round(requestedWidth * scale)),
    height: Math.max(1, Math.round(requestedHeight * scale)),
  };
}

// Keep frame readback and cleanup to a small fraction of wall time, and back
// off on systems where screenshot-raw is expensive.
export function ambientSampleInterval(sampleMs, response = 0) {
  if (!Number.isFinite(sampleMs) || sampleMs < 0) return 3000;
  if (response === 0) {
    if (sampleMs <= 35) return 2000;
    if (sampleMs <= 60) return 3000;
    return 5000;
  }
  const minimum = response === 1 ? 1250 : 750;
  const budget = response === 1 ? 35 : 25;
  return Math.min(5000, Math.ceil(Math.max(minimum, sampleMs * budget) / 250) * 250);
}

// Distances are fractions of the picture's shorter side, never screen pixels.
// A Gaussian tail has no finite cutoff and rounds naturally around corners.
export function glowOpacity(x, y, frame, aspect, falloff) {
  if (!falloff || !frame) return 1;
  const unit = Math.min((frame.right - frame.left) * aspect, frame.bottom - frame.top);
  if (unit <= 0) return 1;
  const dx = (Math.max(frame.left - x, 0, x - frame.right) * aspect) / unit;
  const dy = Math.max(frame.top - y, 0, y - frame.bottom) / unit;
  const spread = 0.025 + 0.8 * (1 - falloff / 100) ** 2;
  return Math.exp(-(dx * dx + dy * dy) / (2 * spread * spread));
}
