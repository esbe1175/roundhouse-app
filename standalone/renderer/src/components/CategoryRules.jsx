import { useEffect, useMemo, useRef, useState } from "react";
import { categoryKey, categoryName } from "../../../shared/library-visibility.mjs";
import RoundhouseIcon from "./Icon";

export default function CategoryRules({ open, initialName, streamers, rules, onChange, onClose }) {
  const dialog = useRef(null);
  const request = useRef(false);
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    setName(initialName);
    setError("");
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open, initialName]);
  const available = useMemo(() => {
    const categories = new Map();
    for (const { channels } of streamers)
      for (const channel of channels) {
        const label = categoryName(channel.category);
        if (label) categories.set(categoryKey(label), label);
      }
    return [...categories.values()].sort((a, b) => a.localeCompare(b));
  }, [streamers]);
  const selected = categoryKey(name);
  const suggestions = available.filter(
    (label) => categoryKey(label) !== selected && categoryKey(label).includes(selected),
  );
  const selectedMode = rules.find((entry) => categoryKey(entry.name) === selected)?.mode;
  const change = async (label, mode) => {
    if (request.current) return;
    request.current = true;
    setBusy(true);
    setError("");
    try {
      await onChange(label, mode);
    } catch (failure) {
      setError(failure.message);
    } finally {
      request.current = false;
      setBusy(false);
    }
  };
  return (
    <dialog
      ref={dialog}
      className="rh-library-dialog rh-category-dialog"
      aria-label="Categories"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="rh-dialog-heading">
        <h2>Categories</h2>
        <button
          type="button"
          className="rhui-btn rhui-btn-ghost rhui-btn-square"
          aria-label="Close categories"
          onClick={onClose}
        >
          <RoundhouseIcon kind="close" />
        </button>
      </div>
      <p className="rh-dialog-intro">
        Follow a category to move its streams to the top of Following, or hide it across platforms.
      </p>
      <label className="rh-category-search">
        <RoundhouseIcon kind="search" size={17} />
        <input
          aria-label="Category name"
          placeholder="Enter a category name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={150}
        />
      </label>
      {suggestions.length > 0 && (
        <div className="rh-category-suggestions" aria-label="Categories in your library">
          {suggestions.slice(0, 8).map((label) => (
            <button
              type="button"
              className="rhui-btn rhui-btn-xs rhui-btn-ghost"
              key={categoryKey(label)}
              onClick={() => setName(label)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="rh-category-actions">
        <button
          type="button"
          className="rhui-btn rhui-btn-sm rhui-btn-neutral"
          disabled={!selected || busy || selectedMode === "follow"}
          onClick={() => void change(name, "follow")}
        >
          {selectedMode === "follow" ? "Following category" : "Follow category"}
        </button>
        <button
          type="button"
          className="rhui-btn rhui-btn-sm rhui-btn-ghost"
          disabled={!selected || busy || selectedMode === "hide"}
          onClick={() => void change(name, "hide")}
        >
          <RoundhouseIcon kind="hidden" size={16} /> {selectedMode === "hide" ? "Category hidden" : "Hide category"}
        </button>
      </div>
      {[
        ["follow", "Followed"],
        ["hide", "Hidden"],
      ].map(([mode, label]) => {
        const entries = rules.filter((entry) => entry.mode === mode);
        return (
          entries.length > 0 && (
            <section className="rh-category-rules" key={mode} aria-label={`${label} categories`}>
              <h3>{label}</h3>
              <ul>
                {entries.map((entry) => (
                  <li key={categoryKey(entry.name)}>
                    <button type="button" className="rh-category-rule-name" onClick={() => setName(entry.name)}>
                      {entry.name}
                    </button>
                    <button
                      type="button"
                      className="rhui-btn rhui-btn-xs rhui-btn-ghost rhui-btn-square"
                      disabled={busy}
                      aria-label={`Remove rule for ${entry.name}`}
                      onClick={() => void change(entry.name, "clear")}
                    >
                      <RoundhouseIcon kind="close" size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )
        );
      })}
      {error && (
        <p className="rh-account-error" role="alert">
          {error}
        </p>
      )}
    </dialog>
  );
}
