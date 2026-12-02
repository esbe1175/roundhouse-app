import { useCallback, useEffect, useRef, useState } from "react";
import { getVideoOverlayWindow } from "./components/VideoOverlay";

const IDLE_MS = 2000;
const FOCUS_SETTLE_MS = 32;
const containsPoint = (rect, point) =>
  !!rect &&
  Number.isFinite(point?.clientX) &&
  Number.isFinite(point?.clientY) &&
  point.clientX >= rect.left &&
  point.clientX < rect.right &&
  point.clientY >= rect.top &&
  point.clientY < rect.bottom;

// MPV's child window receives video pointer events. Its main-process activity
// counter joins ordinary DOM activity here so both rails have one idle clock.
export default function useViewerActivity(stage, players, enabled) {
  const [visible, setVisible] = useState(true);
  const timeout = useRef(null),
    overlayPointerDown = useRef(false),
    pointer = useRef(null),
    cancelBoundaryCheck = useRef(() => {}),
    counters = useRef(new Map()),
    videoClicks = useRef(new Map()),
    pointerPositions = useRef(new Map());
  const overControl = useCallback(
    (point) => {
      const node = stage.current;
      const overlayDocument = getVideoOverlayWindow()?.document;
      const rails = [
        ...(overlayDocument?.querySelectorAll('[data-video-overlay-active="true"] > *') || []),
        ...(node?.querySelectorAll(
          ".rh-watch-heading.is-visible,.rh-video-controls.is-visible,.rh-other-heading.is-visible",
        ) || []),
      ];
      return rails.some((rail) => containsPoint(rail.getBoundingClientRect(), point));
    },
    [stage],
  );
  const protectedControl = useCallback(() => {
    const node = stage.current;
    const overlayDocument = getVideoOverlayWindow()?.document;
    const overlayActive = overlayDocument?.activeElement;
    return (
      overlayPointerDown.current ||
      overControl(pointer.current) ||
      (node?.contains(document.activeElement) && document.activeElement.matches(":focus-visible")) ||
      !!node?.querySelector('[aria-expanded="true"]') ||
      !!(
        overlayDocument?.hasFocus() &&
        overlayActive?.matches(":focus-visible") &&
        overlayActive?.matches('button,input,select,[contenteditable],[role="combobox"]')
      ) ||
      !!overlayDocument?.querySelector('dialog[open],[aria-expanded="true"]')
    );
  }, [stage, overControl]);
  const hide = useCallback(() => {
    if (protectedControl()) return;
    clearTimeout(timeout.current);
    setVisible(false);
  }, [protectedControl]);
  const wake = useCallback(() => {
    if (!enabled) return;
    cancelBoundaryCheck.current();
    setVisible(true);
    clearTimeout(timeout.current);
    const expire = () => {
      if (protectedControl()) timeout.current = setTimeout(expire, IDLE_MS);
      else setVisible(false);
    };
    timeout.current = setTimeout(expire, IDLE_MS);
  }, [enabled, protectedControl]);
  const activity = players
    .map(
      (player) =>
        `${player.id}:${player.pointerActivity || 0}:${player.videoClick || 0}:${!!player.hoverInside}:${player.pointerX}:${player.pointerY}`,
    )
    .join("|");
  useEffect(() => {
    let nativePointerDown = false;
    const changedPoints = [];
    const activeIds = new Set(players.map((player) => player.id));
    for (const player of players) {
      const clicks = player.videoClick || 0;
      const previous = videoClicks.current.get(player.id);
      videoClicks.current.set(player.id, clicks);
      if (enabled && previous !== undefined && clicks > previous) nativePointerDown = true;
      const point = `${player.pointerX}:${player.pointerY}`;
      if (pointerPositions.current.get(player.id) !== point) {
        pointerPositions.current.set(player.id, point);
        changedPoints.push({ clientX: player.pointerX, clientY: player.pointerY });
      }
    }
    for (const counter of [counters.current, videoClicks.current, pointerPositions.current]) {
      for (const id of counter.keys()) if (!activeIds.has(id)) counter.delete(id);
    }
    if (!enabled) return hide();
    // Native video never bubbles a DOM pointer event. Notify menus without
    // replaying clicks accumulated while a modal or the library was active.
    if (nativePointerDown) window.dispatchEvent(new Event("roundhouse:video-pointerdown"));
    for (const player of players) {
      const previous = counters.current.get(player.id);
      counters.current.set(player.id, player.pointerActivity || 0);
      if (player.hoverInside && previous !== (player.pointerActivity || 0)) wake();
    }
    // Counter activity invalidates old checks first. The accompanying position
    // may itself require fresh exit confirmation, which must survive that wake.
    for (const point of changedPoints)
      window.dispatchEvent(new CustomEvent("roundhouse:native-pointermove", { detail: point }));
  }, [activity, enabled, wake, hide]);
  useEffect(() => {
    if (!enabled) {
      overlayPointerDown.current = false;
      return;
    }
    let boundaryTimer,
      epoch = 0,
      applicationBlur = false,
      stopped = false;
    const hasAppFocus = () => document.hasFocus() || !!getVideoOverlayWindow()?.document.hasFocus();
    const checkBoundary = (kind) => {
      clearTimeout(boundaryTimer);
      const requestEpoch = ++epoch;
      boundaryTimer = setTimeout(
        async () => {
          let point;
          const hasPointerApi = typeof window.roundhouse?.videoPointer === "function";
          try {
            point = hasPointerApi ? await window.roundhouse.videoPointer() : pointer.current;
          } catch {
            return;
          }
          // Crossing a native/owned window can finish after its new pointer event.
          if (stopped || requestEpoch !== epoch) return;
          if (kind === "blur") {
            const focused =
              hasPointerApi && point === null
                ? false
                : typeof point?.appFocused === "boolean"
                  ? point.appFocused
                  : hasAppFocus();
            applicationBlur = false;
            if (focused) return;
            // An actual app switch can swallow pointerup. Only confirmed focus
            // loss ends that press; parent blur alone never releases a control.
            overlayPointerDown.current = false;
            pointer.current = null;
            clearTimeout(timeout.current);
            setVisible(false);
          } else if (containsPoint(stage.current?.getBoundingClientRect(), point)) {
            pointer.current = point;
            wake();
          } else {
            pointer.current = point;
            hide();
          }
        },
        kind === "blur" ? FOCUS_SETTLE_MS : 0,
      );
    };
    const activityStarted = () => {
      epoch++;
      clearTimeout(boundaryTimer);
      // A fresh event supersedes a speculative leave, but an unresolved app
      // blur still needs one focus check after that event has settled.
      if (applicationBlur) checkBoundary("blur");
    };
    cancelBoundaryCheck.current = activityStarted;
    const move = (event) => {
      if (!Number.isFinite(event?.clientX) || !Number.isFinite(event?.clientY)) return;
      pointer.current = { clientX: event.clientX, clientY: event.clientY };
      if (containsPoint(stage.current?.getBoundingClientRect(), pointer.current)) wake();
      else {
        activityStarted();
        hide();
      }
    };
    const keys = (event) => {
      if (stage.current?.contains(event.target)) wake();
    };
    const overlayActivity = (event) => {
      const details = event.detail || {};
      if (details.type === "pointerdown") overlayPointerDown.current = true;
      if (["pointerup", "pointercancel"].includes(details.type)) overlayPointerDown.current = false;
      if (Number.isFinite(details.clientX) && Number.isFinite(details.clientY)) move(details);
      else wake();
    };
    const release = (event) => {
      overlayPointerDown.current = false;
      if (Number.isFinite(event?.clientX) && Number.isFinite(event?.clientY)) move(event);
      else checkBoundary(applicationBlur ? "blur" : "leave");
    };
    const nativeMove = (event) => {
      const point = event.detail;
      if (!Number.isFinite(point?.clientX) || !Number.isFinite(point?.clientY)) return;
      // Player snapshots arrive after DOM hover. Confirm samples that would
      // leave a rail or the stage before they can undo more recent activity.
      if (
        !containsPoint(stage.current?.getBoundingClientRect(), point) ||
        (overControl(pointer.current) && !overControl(point))
      )
        checkBoundary(applicationBlur ? "blur" : "leave");
      else move(point);
    };
    const blur = () => {
      applicationBlur = true;
      checkBoundary("blur");
    };
    const focus = () => {
      applicationBlur = false;
      activityStarted();
    };
    const leave = () => {
      // showInactive rails and MPV do not focus the child DOM when hovered.
      // Screen cursor coordinates distinguish that crossing from leaving app.
      checkBoundary(applicationBlur ? "blur" : "leave");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerdown", move);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    window.addEventListener("keydown", keys);
    window.addEventListener("roundhouse:overlay-activity", overlayActivity);
    window.addEventListener("roundhouse:native-pointermove", nativeMove);
    window.addEventListener("blur", blur);
    window.addEventListener("focus", focus);
    document.addEventListener("mouseleave", leave);
    wake();
    return () => {
      clearTimeout(timeout.current);
      stopped = true;
      epoch++;
      clearTimeout(boundaryTimer);
      cancelBoundaryCheck.current = () => {};
      overlayPointerDown.current = false;
      pointer.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerdown", move);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      window.removeEventListener("keydown", keys);
      window.removeEventListener("roundhouse:overlay-activity", overlayActivity);
      window.removeEventListener("roundhouse:native-pointermove", nativeMove);
      window.removeEventListener("blur", blur);
      window.removeEventListener("focus", focus);
      document.removeEventListener("mouseleave", leave);
    };
  }, [enabled, stage, wake, hide, overControl]);
  return { visible: enabled && visible, wake };
}
