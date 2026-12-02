import Store from "electron-store";
import { PREFERENCE_DEFAULTS, validatePreferencesPatch } from "../shared/preferences.mjs";

const store = new Store({
  name: "roundhouse-preferences",
  defaults: PREFERENCE_DEFAULTS,
});

// Retire saved filter choices along with the removed video enhancement feature.
for (const key of [
  "videoEnhancementEnabled",
  "videoEnhancementScaler",
  "videoEnhancementDeband",
  "videoEnhancementActivation",
  "videoEnhancementMainOnly",
  "videoEnhancementProtect",
])
  if (store.has(key)) store.delete(key);

export default store;
export function saveSettings(patch) {
  store.set(validatePreferencesPatch(patch));
  return store.store;
}
