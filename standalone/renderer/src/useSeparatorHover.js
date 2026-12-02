import { useCallback, useEffect, useRef, useState } from "react";

// Chromium does not receive pointerleave when the cursor enters MPV's native
// window. Track the actual pointer position instead of its latched :hover.
export default function useSeparatorHover(enabled = true, margin = 0) {
  const ref = useRef(null);
  const captured = useRef(null);
  const pointerEpoch = useRef(0);
  const enabledRef = useRef(enabled);
  const hoveredRef = useRef(false);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  enabledRef.current = enabled;
  const changeHover = useCallback((next) => {
    if (hoveredRef.current === next) return;
    hoveredRef.current = next;
    setHovered(next);
  }, []);
  const move = useCallback(
    (event) => {
      pointerEpoch.current++;
      const { clientX, clientY } = event || {};
      if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return changeHover(false);
      const box = ref.current?.getBoundingClientRect();
      changeHover(
        !!enabledRef.current &&
          !!box &&
          box.width > 0 &&
          box.height > 0 &&
          clientX >= box.left - margin &&
          clientX < box.right + margin &&
          clientY >= box.top - margin &&
          clientY < box.bottom + margin,
      );
    },
    [changeHover, margin],
  );
  const endDrag = useCallback(() => {
    captured.current = null;
    setDragging(false);
    changeHover(false);
  }, [changeHover]);
  const reset = useCallback(() => {
    pointerEpoch.current++;
    changeHover(false);
    setDragging(false);
    const id = captured.current;
    captured.current = null;
    if (id !== null && ref.current?.hasPointerCapture(id)) ref.current.releasePointerCapture(id);
  }, [changeHover]);
  useEffect(() => {
    if (!enabled) {
      reset();
      return;
    }
    const nativeMove = (event) => move(event.detail);
    const leave = () => changeHover(false);
    const overlayMove = (event) => {
      if (event.detail?.type === "pointermove") move(event.detail);
      if (event.detail?.type === "pointercancel") reset();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("roundhouse:native-pointermove", nativeMove);
    window.addEventListener("roundhouse:overlay-activity", overlayMove);
    window.addEventListener("blur", reset);
    document.addEventListener("mouseleave", leave);
    window.addEventListener("pointercancel", reset);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("roundhouse:native-pointermove", nativeMove);
      window.removeEventListener("roundhouse:overlay-activity", overlayMove);
      window.removeEventListener("blur", reset);
      document.removeEventListener("mouseleave", leave);
      window.removeEventListener("pointercancel", reset);
    };
  }, [enabled, move, reset, changeHover]);
  useEffect(() => {
    if (!enabled || !hovered || typeof window.roundhouse?.videoPointer !== "function") return;
    let stopped = false,
      pending = false;
    const sample = async () => {
      if (stopped || pending) return;
      pending = true;
      const epoch = pointerEpoch.current;
      try {
        const point = await window.roundhouse.videoPointer();
        // A newer DOM/native event already knows where the pointer moved.
        if (!stopped && hoveredRef.current && epoch === pointerEpoch.current) move(point);
      } catch {
        // Existing DOM/native events still work if the application is closing.
      } finally {
        pending = false;
      }
    };
    // Fast enter/leave can happen between the native player's samples, even
    // returning to exactly its previous point. Poll only the hovered divider.
    const timer = setInterval(() => void sample(), 100);
    void sample();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [enabled, hovered, move]);
  return {
    ref,
    hovered,
    dragging,
    move,
    reset,
    beginDrag: (event) => {
      captured.current = event.pointerId;
      move(event);
      setDragging(true);
    },
    endDrag,
  };
}
