import { APP_THEME } from "./theme.mjs";

export const ACCENT_DEFAULT = APP_THEME["--text-accent"];
export const ACCENT_PRESETS = Object.freeze([
  Object.freeze({ name: "Green", color: ACCENT_DEFAULT }),
  Object.freeze({ name: "Blue", color: "#7caff0" }),
  Object.freeze({ name: "Purple", color: "#aa97e8" }),
  Object.freeze({ name: "Amber", color: "#dfb675" }),
  Object.freeze({ name: "Coral", color: "#e59686" }),
  Object.freeze({ name: "White", color: APP_THEME["--text-primary"] }),
]);

export function isAccentColor(value) {
  return typeof value === "string" && /^#[\da-f]{6}$/i.test(value);
}

// Choose the higher-contrast black/white foreground using linear sRGB,
// including saturated colors whose perceived brightness differs from their RGB average.
export function accentForeground(color) {
  const value = isAccentColor(color) ? color : ACCENT_DEFAULT;
  const channels = [1, 3, 5].map((offset) => {
    const channel = Number.parseInt(value.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  return (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05) ? APP_THEME["--black"] : APP_THEME["--white"];
}
