import { test } from "node:test";
import assert from "node:assert/strict";
import { revealKickLogin } from "../standalone/main/services/kick-login.mjs";

function fixture(context, { hydrated = true, password = false } = {}) {
  const originalDocument = globalThis.document, originalStyle = globalThis.getComputedStyle;
  const state = { hydrated, password, clicks: 0 };
  const passwordInput = { getClientRects: () => [{}], style: {} };
  const loginButton = { textContent: "Log In", getClientRects: () => [{}], style: {}, matches: () => false,
    closest: () => null, click: () => { state.clicks++; state.password = true; } };
  const submit = { ...loginButton, textContent: "Log In", matches: () => true, click: () => { throw new Error("Login helper submitted a form."); } };
  const hidden = { ...loginButton, style: { visibility: "hidden" }, click: () => { throw new Error("Login helper clicked a hidden control."); } };
  globalThis.document = { querySelectorAll: (selector) => selector.includes("password") ? state.password ? [passwordInput] : [] :
    state.hydrated ? [submit, hidden, loginButton] : [] };
  globalThis.getComputedStyle = (element) => ({ display: "block", visibility: "visible", opacity: "1", ...element.style });
  context.after(() => { globalThis.document = originalDocument; globalThis.getComputedStyle = originalStyle; });
  return state;
}

test("own Kick login helper waits for hydration and opens only the visible navigation login button", async (context) => {
  const state = fixture(context, { hydrated: false });
  setTimeout(() => { state.hydrated = true; }, 5);
  assert.equal(await revealKickLogin({ timeout: 100, interval: 2 }), true);
  assert.equal(state.clicks, 1);
});

test("own Kick login helper stops at an existing password form without touching its submit button", async (context) => {
  const state = fixture(context, { password: true });
  assert.equal(await revealKickLogin({ timeout: 100, interval: 2 }), true);
  assert.equal(state.clicks, 0);
});

test("own Kick login helper expires when a browser challenge never exposes login controls", async (context) => {
  const state = fixture(context, { hydrated: false });
  assert.equal(await revealKickLogin({ timeout: 10, interval: 2 }), false);
  assert.equal(state.clicks, 0);
});
