// Runs only inside Kick's isolated sign-in window. Never reads credentials or submits forms.
export async function revealKickLogin({ timeout = 15000, interval = 200 } = {}) {
  const visible = (element) => {
    if (!element || !element.getClientRects().length) return false;
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
  };
  const expires = Date.now() + timeout;
  let clickedAt = 0;
  while (Date.now() < expires) {
    if (Array.from(document.querySelectorAll('input[type="password"]')).some(visible)) return true;
    const button = Array.from(document.querySelectorAll('button, a, [role="button"]')).find((element) =>
      visible(element) && /^(log\s?in|sign\s?in)$/i.test(element.textContent.trim()) &&
      !element.matches('[type="submit"]') && !element.closest("form")?.querySelector('input[type="password"]'));
    if (button && Date.now() - clickedAt >= 1500) {
      button.click();
      clickedAt = Date.now();
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  return Array.from(document.querySelectorAll('input[type="password"]')).some(visible);
}
