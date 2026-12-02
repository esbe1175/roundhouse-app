import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

let overlayWindow = null;
let opening = null;
let regionFrame = null;
let lastRegions = "";
let modalOpen = false;
let parentFocus = null;
const READY = "roundhouse:overlay-ready";

export const getVideoOverlayWindow = () => (overlayWindow && !overlayWindow.closed ? overlayWindow : null);

const syncRegions = () => {
  cancelAnimationFrame(regionFrame);
  regionFrame = requestAnimationFrame(() => {
    const child = getVideoOverlayWindow();
    if (!child) return;
    const modal = !!child.document.querySelector("dialog:modal");
    const nodes = [
      ...child.document.querySelectorAll('[data-video-overlay-active="true"] > *'),
      ...child.document.querySelectorAll("dialog[open]"),
    ];
    const regions = modal
      ? [{ x: 0, y: 0, width: child.innerWidth, height: child.innerHeight }]
      : nodes
          .map((node) => node.getBoundingClientRect())
          .filter((rect) => rect.width > 0 && rect.height > 0)
          .slice(0, 16)
          .map(({ x, y, width, height }) => ({ x: Math.max(0, x), y: Math.max(0, y), width, height }));
    if (modal !== modalOpen) {
      if (modal) parentFocus = document.activeElement;
      else if (parentFocus?.isConnected) parentFocus.focus();
      modalOpen = modal;
    }
    const serialized = JSON.stringify({ regions, modal });
    if (serialized === lastRegions) return;
    lastRegions = serialized;
    void window.roundhouse.videoOverlayRegions(regions, modal).catch(() => {
      lastRegions = "";
    });
  });
};

const openOverlay = () => {
  if (opening) return opening;
  opening = (async () => {
    const child = window.open("about:blank", "RoundhouseVideoOverlay", "width=1380,height=860");
    if (!child) throw new Error("Video controls could not open.");
    const doc = child.document;
    doc.title = "Roundhouse video controls";
    doc.documentElement.style.background = "transparent";
    doc.body.className = "rh-app rh-root";
    doc.body.style.cssText = "background:transparent;margin:0;overflow:hidden";
    // about:blank cannot load local file stylesheets reliably. Reuse the parsed
    // application rules; this also makes the rails ready before showing them.
    for (const sheet of document.styleSheets) {
      const copy = doc.createElement("style");
      copy.textContent = [...sheet.cssRules].map((rule) => rule.cssText).join("\n");
      doc.head.append(copy);
    }
    const style = doc.createElement("style");
    style.textContent =
      "html,body{background:transparent!important}.rh-video-overlay-anchor{position:fixed!important;background:transparent!important;overflow:visible!important;pointer-events:none}.rh-video-overlay-anchor > *{pointer-events:auto}dialog::backdrop{backdrop-filter:none!important}";
    doc.head.append(style);
    const theme = () =>
      doc.documentElement.setAttribute(
        "style",
        `${document.documentElement.getAttribute("style") || ""};background:transparent`,
      );
    theme();
    const themeChanges = new MutationObserver(theme);
    themeChanges.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    const mutations = new MutationObserver(syncRegions);
    mutations.observe(doc.body, { subtree: true, attributes: true, childList: true });
    const activity = (event) => {
      window.dispatchEvent(
        new CustomEvent("roundhouse:overlay-activity", {
          detail: {
            type: event.type,
            clientX: event.clientX,
            clientY: event.clientY,
            target: event.target,
          },
        }),
      );
      if (event.type === "keydown") window.dispatchEvent(new CustomEvent("roundhouse:overlay-key", { detail: event }));
    };
    for (const type of ["pointermove", "pointerdown", "pointerup", "pointercancel", "focusin", "keydown"])
      // Acquire press protection before React handlers can change the layout
      // or stop propagation. Keyboard forwarding retains its normal ordering.
      child.addEventListener(type, activity, { capture: type.startsWith("pointer") });
    child.addEventListener("resize", syncRegions);
    child.addEventListener("scroll", syncRegions, true);
    child.addEventListener("beforeunload", () => {
      themeChanges.disconnect();
      mutations.disconnect();
      overlayWindow = null;
      opening = null;
      lastRegions = "";
      modalOpen = false;
      parentFocus = null;
      window.dispatchEvent(new Event(READY));
    });
    overlayWindow = child;
    window.dispatchEvent(new Event(READY));
    return child;
  })().catch(() => {
    opening = null;
    return null;
  });
  return opening;
};

export function useVideoOverlay() {
  const [child, setChild] = useState(getVideoOverlayWindow);
  useEffect(() => {
    const ready = () => setChild(getVideoOverlayWindow());
    window.addEventListener(READY, ready);
    void openOverlay().then(ready);
    return () => window.removeEventListener(READY, ready);
  }, []);
  return child;
}

// Render dialogs in the same alpha-composited window as the video rails. Delay
// their initial mount until that document is ready: moving an already-open
// dialog across documents would replace its node and lose showModal state.
export function ModalOverlay({ children }) {
  const child = useVideoOverlay();
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    let mounted = true;
    void openOverlay().then(() => {
      if (mounted) setSettled(true);
    });
    return () => {
      mounted = false;
    };
  }, []);
  if (child) return createPortal(children, child.document.body);
  return settled ? children : null;
}

export default function VideoOverlay({ anchorRef, visible, className = "rh-main-tile", streamId, children }) {
  const child = useVideoOverlay();
  const [rect, setRect] = useState(null);
  const update = useRef(null);
  useLayoutEffect(() => {
    let observed = null,
      initialFrame;
    const sync = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      if (observed !== anchor) {
        if (observed) observer.unobserve(observed);
        observer.observe(anchor);
        observed = anchor;
      }
      const box = anchor.getBoundingClientRect();
      const next = { left: box.left, top: box.top, width: box.width, height: box.height };
      setRect((prior) => (prior && Object.keys(next).every((key) => prior[key] === next[key]) ? prior : next));
      syncRegions();
    };
    update.current = sync;
    const observer = new ResizeObserver(sync);
    window.addEventListener("resize", sync);
    sync();
    // Ancestor host refs can attach after this child's layout effect. A newly
    // promoted tile must acquire its portal/observer without another render.
    if (!anchorRef.current) initialFrame = requestAnimationFrame(sync);
    return () => {
      cancelAnimationFrame(initialFrame);
      observer.disconnect();
      if (update.current === sync) update.current = null;
      window.removeEventListener("resize", sync);
    };
  }, [anchorRef, child]);
  useLayoutEffect(() => {
    update.current?.();
    syncRegions();
  });
  useEffect(() => () => syncRegions(), []);
  if (!child || !rect) return children;
  return createPortal(
    <div
      className={`${className} rh-video-overlay-anchor`}
      data-stream-id={streamId}
      data-video-overlay-active={!!visible}
      style={{ ...rect, visibility: visible ? "visible" : "hidden" }}
    >
      {children}
    </div>,
    child.document.body,
  );
}
