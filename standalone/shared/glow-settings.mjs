// One source for first-run values and the user-facing reset action.
export const GLOW_DEFAULTS = Object.freeze({
  ambientGlow: true,
  ambientIntensity: 30,
  ambientFalloff: 45,
  ambientDetail: 0,
  ambientResponse: 0,
});

export const GLOW_DETAIL = Object.freeze([
  Object.freeze({ label: "Soft", columns: 6, rows: 4 }),
  Object.freeze({ label: "Detailed", columns: 8, rows: 6 }),
  Object.freeze({ label: "Rich", columns: 10, rows: 6 }),
]);

export const GLOW_RESPONSE = Object.freeze([
  Object.freeze({ label: "Balanced", morphMs: 1800 }),
  Object.freeze({ label: "Quick", morphMs: 1000 }),
  Object.freeze({ label: "Live", morphMs: 600 }),
]);
