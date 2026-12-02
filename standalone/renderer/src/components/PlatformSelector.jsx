import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import PlatformIcon from "./PlatformIcon";
import Icon from "./Icon";
import "./platform-selector.css";

export default function PlatformSelector({
  value,
  options = [],
  onChange,
  ariaLabel = "Platform",
  size = "sm",
  iconOnly = false,
  showIcon = true,
  className = "",
  menuClassName = "",
  disabled = false,
}) {
  const id = useId();
  const root = useRef(null);
  const trigger = useRef(null);
  const menu = useRef(null);
  const typed = useRef({ text: "", at: 0 });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const [ownerDocument, setOwnerDocument] = useState(document);
  const selected = options.find((option) => option.value === value) || options[0];
  const enabled = options.map((option, index) => !option.disabled && index).filter((index) => index !== false);
  const close = useCallback((restore = false) => {
    setOpen(false);
    if (restore) trigger.current?.focus();
  }, []);
  const show = () => {
    if (disabled || !enabled.length) return;
    setActive(
      Math.max(
        0,
        enabled.includes(options.findIndex((option) => option.value === value))
          ? options.findIndex((option) => option.value === value)
          : enabled[0],
      ),
    );
    setOpen(true);
  };
  const choose = (index) => {
    if (!options[index] || options[index].disabled) return;
    close(true);
    onChange?.(options[index].value);
  };
  useLayoutEffect(() => {
    const next = trigger.current?.ownerDocument || document;
    if (next !== ownerDocument) setOwnerDocument(next);
  });
  const positionMenu = useCallback(() => {
    if (!trigger.current || !menu.current) return;
    const view = ownerDocument.defaultView || window;
    const box = trigger.current.getBoundingClientRect();
    const width = menu.current.offsetWidth;
    const height = menu.current.offsetHeight;
    const next = {
      left: Math.max(8, Math.min(box.left, view.innerWidth - width - 8)),
      top: box.bottom + height + 8 <= view.innerHeight ? box.bottom + 4 : Math.max(8, box.top - height - 4),
    };
    setPosition((previous) => (previous.left === next.left && previous.top === next.top ? previous : next));
  }, [ownerDocument]);
  useLayoutEffect(() => {
    if (open) positionMenu();
  }, [open, options.length, positionMenu]);
  useEffect(() => {
    if (!open) return;
    // Native video and the owned Chromium overlay can move focus without a
    // relatedTarget. Dismiss only for a deliberate pointer/keyboard action.
    const outside = (event) => {
      if (!root.current?.contains(event.target) && !menu.current?.contains(event.target)) close();
    };
    const overlayOutside = (event) => {
      if (event.detail?.type === "pointerdown") outside(event.detail);
    };
    const dismissKey = (event) => {
      if (event.key === "Tab") close();
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(root.current?.contains(event.target) || menu.current?.contains(event.target));
      }
    };
    const overlayKey = (event) => dismissKey(event.detail);
    const nativeOutside = () => close();
    const view = ownerDocument.defaultView || window;
    let frame;
    const reposition = () => {
      // Virtualized chat scrolls as messages arrive. Keep the selected option
      // and focus intact, updating only geometry when the anchor actually moves.
      view.cancelAnimationFrame(frame);
      frame = view.requestAnimationFrame(positionMenu);
    };
    const documents = [...new Set([document, ownerDocument])];
    const views = [...new Set([window, ownerDocument.defaultView].filter(Boolean))];
    window.addEventListener("roundhouse:video-pointerdown", nativeOutside);
    window.addEventListener("roundhouse:overlay-activity", overlayOutside);
    window.addEventListener("roundhouse:overlay-key", overlayKey);
    for (const doc of documents) {
      doc.addEventListener("pointerdown", outside, true);
      doc.addEventListener("keydown", dismissKey, true);
    }
    for (const view of views) {
      view.addEventListener("resize", reposition);
      view.addEventListener("scroll", reposition, true);
    }
    return () => {
      view.cancelAnimationFrame(frame);
      window.removeEventListener("roundhouse:video-pointerdown", nativeOutside);
      window.removeEventListener("roundhouse:overlay-activity", overlayOutside);
      window.removeEventListener("roundhouse:overlay-key", overlayKey);
      for (const doc of documents) {
        doc.removeEventListener("pointerdown", outside, true);
        doc.removeEventListener("keydown", dismissKey, true);
      }
      for (const view of views) {
        view.removeEventListener("resize", reposition);
        view.removeEventListener("scroll", reposition, true);
      }
    };
  }, [open, ownerDocument, positionMenu, close]);
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);
  const keys = (event) => {
    if (event.key === "Tab") return close();
    if (event.key === "Escape") {
      if (open) {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
      return;
    }
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      if (!open) return show();
      const current = enabled.indexOf(active);
      setActive(
        event.key === "Home"
          ? enabled[0]
          : event.key === "End"
            ? enabled.at(-1)
            : enabled[(current + (event.key === "ArrowDown" ? 1 : -1) + enabled.length) % enabled.length],
      );
      return;
    }
    if (["Enter", " "].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      if (open) choose(active);
      else show();
      return;
    }
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = Date.now();
      typed.current = {
        text: (now - typed.current.at < 700 ? typed.current.text : "") + event.key.toLowerCase(),
        at: now,
      };
      const index = options.findIndex(
        (option) => !option.disabled && option.label.toLowerCase().startsWith(typed.current.text),
      );
      if (index >= 0) {
        event.preventDefault();
        if (!open) setOpen(true);
        setActive(index);
      }
    }
  };
  return (
    <div
      className={`rh-platform-selector rh-platform-selector-${size} ${iconOnly ? "is-icon-only" : ""} ${className}`}
      ref={root}
    >
      <button
        ref={trigger}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={`${id}-options`}
        aria-activedescendant={open ? `${id}-option-${active}` : undefined}
        data-value={value}
        title={`${ariaLabel}: ${selected?.label || ""}`}
        disabled={disabled || !enabled.length}
        onClick={() => (open ? close() : show())}
        onKeyDown={keys}
      >
        {showIcon && selected && (
          <PlatformIcon platform={selected.iconPlatform || selected.value} monochrome decorative />
        )}
        {!iconOnly && <span>{selected?.label}</span>}
        <Icon kind="chevron-down" className="rh-platform-selector-chevron" size={12} />
      </button>
      {createPortal(
        <dialog
          ref={menu}
          open={open}
          id={`${id}-options`}
          role="listbox"
          aria-label={ariaLabel}
          className={`rh-platform-selector-menu ${menuClassName}`}
          style={position}
          onCancel={() => close(true)}
          onKeyDown={keys}
        >
          {options.map((option, index) => (
            <button
              key={option.value}
              id={`${id}-option-${index}`}
              type="button"
              role="option"
              aria-selected={option.value === value}
              aria-disabled={option.disabled || undefined}
              aria-description={option.title}
              data-inactive={option.inactive || undefined}
              title={option.title}
              data-index={index}
              className={active === index ? "is-active" : ""}
              disabled={option.disabled}
              tabIndex={-1}
              onPointerDown={(event) => event.preventDefault()}
              onPointerMove={() => {
                if (!option.disabled) setActive(index);
              }}
              onClick={() => choose(index)}
            >
              {showIcon && <PlatformIcon platform={option.iconPlatform || option.value} monochrome decorative />}
              <span>{option.label}</span>
              {option.value === value && (
                <span className="rh-platform-selector-check" aria-hidden="true">
                  <Icon kind="check" size={14} />
                </span>
              )}
            </button>
          ))}
        </dialog>,
        ownerDocument.body,
      )}
    </div>
  );
}
