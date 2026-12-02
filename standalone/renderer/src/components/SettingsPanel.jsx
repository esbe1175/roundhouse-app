import { useEffect, useRef, useState } from "react";
import NativeSelect from "./NativeSelect";
import Icon from "./Icon";
import PlatformIcon from "./PlatformIcon";
import { GLOW_DEFAULTS, GLOW_DETAIL, GLOW_RESPONSE } from "../../../shared/glow-settings.mjs";
import { ACCENT_DEFAULT, ACCENT_PRESETS, accentForeground, isAccentColor } from "../../../shared/accent.mjs";
import { CHAT_DEFAULTS } from "../../../shared/preferences.mjs";
import { normalizeChatPlatformPriority } from "../../../shared/chat-destination.mjs";
import { PLATFORM_REGISTRY, normalizePlaybackPlatformPriority } from "../../../shared/platforms.mjs";
import "./settings-panel.css";

const tabs = ["Appearance", "Playback", "Chat", "Notifications"];
const chatControls = [
  ["emotes", "Emotes"],
  ["sevenTVEmotes", "7TV emotes"],
  ["timestamps", "Message times"],
  ["alternatingRows", "Alternating chat rows"],
  ["roleBadges", "Role badges"],
  ["platformIcons", "Platform icons"],
  ["usernameColors", "Username colors"],
  ["chatLinks", "Clickable links"],
  ["sendButton", "Send button"],
];
const attentionControls = [
  ["highlightMentions", "Highlight mentions"],
  ["highlightReplies", "Highlight replies"],
  ["mentionSound", "Mention sound"],
  ["replySound", "Reply sound"],
];

function GlowRange({ label, value, onChange }) {
  const [draft, setDraft] = useState(null);
  const revision = useRef(0);
  useEffect(() => {
    if (draft?.confirmed && draft.value === value) setDraft(null);
  }, [draft, value]);
  useEffect(
    () => () => {
      revision.current++;
    },
    [],
  );
  const displayed = draft?.value ?? value;
  return (
    <div className="rh-glow-range">
      <input
        type="range"
        min="0"
        max="100"
        value={displayed}
        aria-label={label}
        onChange={(event) => {
          const next = Number(event.target.value);
          const token = ++revision.current;
          // Keep rapid keyboard steps and pointer drags independent of the
          // main-process echo. An older acknowledgement cannot reset the thumb.
          setDraft({ value: next, confirmed: false });
          Promise.resolve(onChange(next)).then(
            (result) => {
              if (revision.current !== token) return;
              if (result === undefined) setDraft(null);
              else setDraft((pending) => pending && { ...pending, confirmed: true });
            },
            () => {
              if (revision.current === token) setDraft(null);
            },
          );
        }}
      />
      <output>{displayed}%</output>
    </div>
  );
}

export default function SettingsPanel({ open, onClose, settings = {}, onChange, onPlayer, player = {} }) {
  const dialog = useRef(null);
  const tabList = useRef(null);
  const [tab, setTab] = useState("Appearance");
  const [glowReset, setGlowReset] = useState(0);
  const glow = (key) => player[key] ?? settings[key] ?? GLOW_DEFAULTS[key];
  const accent = isAccentColor(settings.accentColor) ? settings.accentColor : ACCENT_DEFAULT;
  const chat = (key) => settings[key] ?? CHAT_DEFAULTS[key];
  const chatPriority = normalizeChatPlatformPriority(settings.chatPlatformPriority);
  const playbackPriority = normalizePlaybackPlatformPriority(settings.playbackPlatformPriority);
  const moveChatPlatform = (index, direction) => {
    const next = [...chatPriority];
    [next[index], next[index + direction]] = [next[index + direction], next[index]];
    return onChange({ chatPlatformPriority: next });
  };
  const movePlaybackPlatform = (index, direction) => {
    const next = [...playbackPriority];
    [next[index], next[index + direction]] = [next[index + direction], next[index]];
    return onChange({ playbackPlatformPriority: next });
  };
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
  }, [open]);
  return (
    <dialog
      ref={dialog}
      className="rh-settings-dialog"
      aria-labelledby="settings-heading"
      onClose={onClose}
      onCancel={onClose}
    >
      <div className="rh-dialog-heading">
        <h2 id="settings-heading">Settings</h2>
        <button className="rhui-btn rhui-btn-ghost rhui-btn-square" aria-label="Close settings" onClick={onClose}>
          <Icon kind="close" />
        </button>
      </div>
      <div
        className="rh-settings-tabs"
        ref={tabList}
        role="tablist"
        aria-label="Settings sections"
        onKeyDown={(event) => {
          const index = tabs.indexOf(tab);
          const next =
            event.key === "ArrowRight"
              ? (index + 1) % tabs.length
              : event.key === "ArrowLeft"
                ? (index + tabs.length - 1) % tabs.length
                : event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? tabs.length - 1
                    : -1;
          if (next < 0 || event.ctrlKey || event.altKey || event.metaKey) return;
          event.preventDefault();
          setTab(tabs[next]);
          tabList.current?.querySelectorAll('[role="tab"]')[next]?.focus();
        }}
      >
        {tabs.map((label) => (
          <button
            key={label}
            type="button"
            role="tab"
            id={`settings-tab-${label.toLowerCase()}`}
            aria-controls={`settings-panel-${label.toLowerCase()}`}
            aria-selected={tab === label}
            tabIndex={tab === label ? 0 : -1}
            onClick={() => setTab(label)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="rh-preferences">
        <div
          role="tabpanel"
          id="settings-panel-appearance"
          aria-labelledby="settings-tab-appearance"
          hidden={tab !== "Appearance"}
          tabIndex={0}
        >
          <section className="rh-appearance-settings" aria-labelledby="appearance-heading">
            <h3 id="appearance-heading">Appearance</h3>
            <span className="rh-accent-label">Accent</span>
            <div className="rh-accent-controls">
              <div className="rh-accent-presets" role="group" aria-label="Accent presets">
                {ACCENT_PRESETS.map(({ name, color }) => {
                  const selected = accent.toLowerCase() === color.toLowerCase();
                  return (
                    <button
                      type="button"
                      key={name}
                      className="rh-accent-swatch"
                      aria-label={`${name} accent`}
                      aria-pressed={selected}
                      title={name}
                      style={{ "--accent-swatch-color": color, color: accentForeground(color) }}
                      onClick={() => onChange({ accentColor: color })}
                    >
                      {selected && <Icon kind="check" size={17} />}
                    </button>
                  );
                })}
              </div>
              <label className="rh-accent-custom">
                <span>Custom</span>
                <input
                  type="color"
                  aria-label="Custom accent color"
                  title={accent}
                  value={accent}
                  onChange={(event) => onChange({ accentColor: event.target.value })}
                />
              </label>
              <button
                type="button"
                className="rhui-btn rhui-btn-ghost rhui-btn-sm rh-accent-reset"
                disabled={accent.toLowerCase() === ACCENT_DEFAULT.toLowerCase()}
                onClick={() => onChange({ accentColor: ACCENT_DEFAULT })}
              >
                Reset accent
              </button>
            </div>
          </section>
        </div>
        <div
          role="tabpanel"
          id="settings-panel-playback"
          aria-labelledby="settings-tab-playback"
          hidden={tab !== "Playback"}
          tabIndex={0}
        >
          <section className="rh-chat-settings rh-playback-source-settings" aria-labelledby="playback-source-heading">
            <h3 id="playback-source-heading">Auto platform priority</h3>
            <p>Auto picks the first live linked platform in this order when you open a multiview group.</p>
            <ol className="rh-chat-priority" aria-label="Playback platform priority">
              {playbackPriority.map((id, index) => {
                const platform = PLATFORM_REGISTRY.find((entry) => entry.id === id);
                return (
                  <li key={id}>
                    <span className="rh-chat-priority-rank" aria-hidden="true">
                      {index + 1}
                    </span>
                    <span className="rh-pin-platform-label">
                      <PlatformIcon platform={id} monochrome decorative />
                      <strong>{platform.label}</strong>
                    </span>
                    <div className="rh-chat-priority-actions">
                      <button
                        type="button"
                        className="rhui-btn rhui-btn-ghost rhui-btn-square rhui-btn-xs"
                        aria-label={`Move ${platform.label} up in playback priority`}
                        disabled={index === 0}
                        onClick={() => movePlaybackPlatform(index, -1)}
                      >
                        <Icon kind="chevron-up" size={15} />
                      </button>
                      <button
                        type="button"
                        className="rhui-btn rhui-btn-ghost rhui-btn-square rhui-btn-xs"
                        aria-label={`Move ${platform.label} down in playback priority`}
                        disabled={index === playbackPriority.length - 1}
                        onClick={() => movePlaybackPlatform(index, 1)}
                      >
                        <Icon kind="chevron-down" size={15} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
            <label>
              <span>
                <strong>Automatically switch Auto streams</strong>
                <small>While watching, switch to a higher-priority linked platform when it goes live.</small>
              </span>
              <input
                type="checkbox"
                checked={settings.autoSwitchPlatform ?? false}
                onChange={(event) => onChange({ autoSwitchPlatform: event.target.checked })}
              />
            </label>
          </section>
          <section className="rh-glow-settings" aria-labelledby="ambient-glow-heading">
            <label className="rh-glow-section-heading">
              <strong id="ambient-glow-heading">Ambient glow</strong>
              <input
                type="checkbox"
                checked={glow("ambientGlow")}
                onChange={(event) => onPlayer("ambientGlow", event.target.checked)}
              />
            </label>
            <fieldset disabled={!glow("ambientGlow")}>
              <label>
                <span>
                  <strong>Intensity</strong>
                </span>
                <GlowRange
                  key={`intensity-${glowReset}`}
                  label="Glow intensity"
                  value={glow("ambientIntensity")}
                  onChange={(value) => onPlayer("ambientIntensity", value)}
                />
              </label>
              <label>
                <span>
                  <strong>Falloff</strong>
                </span>
                <GlowRange
                  key={`falloff-${glowReset}`}
                  label="Glow falloff"
                  value={glow("ambientFalloff")}
                  onChange={(value) => onPlayer("ambientFalloff", value)}
                />
              </label>
              <label>
                <span>
                  <strong>Detail</strong>
                </span>
                <NativeSelect
                  wrapperClassName="rh-native-select-glow"
                  aria-label="Glow detail"
                  value={glow("ambientDetail")}
                  onChange={(event) => onPlayer("ambientDetail", Number(event.target.value))}
                >
                  {GLOW_DETAIL.map(({ label }, index) => (
                    <option key={index} value={index}>
                      {label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
              <label>
                <span>
                  <strong>Response</strong>
                </span>
                <NativeSelect
                  wrapperClassName="rh-native-select-glow"
                  aria-label="Glow response"
                  value={glow("ambientResponse")}
                  onChange={(event) => onPlayer("ambientResponse", Number(event.target.value))}
                >
                  {GLOW_RESPONSE.map(({ label }, index) => (
                    <option key={index} value={index}>
                      {label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
            </fieldset>
            <button
              className="rhui-btn rhui-btn-ghost rhui-btn-sm rh-glow-reset"
              onClick={() => {
                setGlowReset((value) => value + 1);
                return onPlayer("resetGlow");
              }}
            >
              Reset glow
            </button>
          </section>
        </div>
        <div
          role="tabpanel"
          id="settings-panel-chat"
          aria-labelledby="settings-tab-chat"
          hidden={tab !== "Chat"}
          tabIndex={0}
        >
          <section className="rh-chat-settings rh-chat-destination-settings" aria-labelledby="chat-destination-heading">
            <h3 id="chat-destination-heading">Default destination</h3>
            <ol className="rh-chat-priority" aria-label="Chat destination priority">
              {chatPriority.map((id, index) => {
                const platform = PLATFORM_REGISTRY.find((entry) => entry.id === id);
                return (
                  <li key={id}>
                    <span className="rh-chat-priority-rank" aria-hidden="true">
                      {index + 1}
                    </span>
                    <span className="rh-pin-platform-label" data-unavailable={!platform.chat}>
                      <PlatformIcon platform={id} monochrome decorative />
                      <strong>{platform.label}</strong>
                    </span>
                    {!platform.chat && <small>Unavailable</small>}
                    <div className="rh-chat-priority-actions">
                      <button
                        type="button"
                        className="rhui-btn rhui-btn-ghost rhui-btn-square rhui-btn-xs"
                        aria-label={`Move ${platform.label} up`}
                        disabled={index === 0}
                        onClick={() => moveChatPlatform(index, -1)}
                      >
                        <Icon kind="chevron-up" size={15} />
                      </button>
                      <button
                        type="button"
                        className="rhui-btn rhui-btn-ghost rhui-btn-square rhui-btn-xs"
                        aria-label={`Move ${platform.label} down`}
                        disabled={index === chatPriority.length - 1}
                        onClick={() => moveChatPlatform(index, 1)}
                      >
                        <Icon kind="chevron-down" size={15} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
            <label>
              <span>
                <strong>Prefer live channel chat</strong>
                <small>Use a live channel’s chat ahead of offline channels in the priority list.</small>
              </span>
              <input
                type="checkbox"
                checked={chat("preferLiveChat")}
                onChange={(event) => onChange({ preferLiveChat: event.target.checked })}
              />
            </label>
          </section>
          <section className="rh-chat-settings" aria-labelledby="chat-visibility-heading">
            <h3 id="chat-visibility-heading">Messages</h3>
            {chatControls.map(([key, label]) => (
              <label key={key}>
                <strong>{label}</strong>
                <input
                  type="checkbox"
                  checked={chat(key)}
                  disabled={key === "sevenTVEmotes" && !chat("emotes")}
                  onChange={(event) => onChange({ [key]: event.target.checked })}
                />
              </label>
            ))}
            <label>
              <strong>Deleted messages</strong>
              <NativeSelect
                className="rhui-select rhui-select-sm"
                aria-label="Deleted messages"
                value={chat("moderatedMessages")}
                onChange={(event) => onChange({ moderatedMessages: event.target.value })}
              >
                <option value="collapsed">Click to reveal</option>
                <option value="visible">Show faded</option>
                <option value="hidden">Hide</option>
              </NativeSelect>
            </label>
          </section>
          <section className="rh-chat-settings" aria-labelledby="chat-attention-heading">
            <h3 id="chat-attention-heading">Mentions &amp; replies</h3>
            {attentionControls.map(([key, label]) => (
              <label key={key}>
                <strong>{label}</strong>
                <input
                  type="checkbox"
                  checked={chat(key)}
                  onChange={(event) => onChange({ [key]: event.target.checked })}
                />
              </label>
            ))}
          </section>
          <section className="rh-chat-settings" aria-labelledby="chat-pins-heading">
            <h3 id="chat-pins-heading">Pins &amp; announcements</h3>
            <label>
              <strong>Show pins by default</strong>
              <input
                type="checkbox"
                checked={chat("pins")}
                onChange={(event) => onChange({ pins: event.target.checked })}
              />
            </label>
            <fieldset disabled={!chat("pins")}>
              {PLATFORM_REGISTRY.map(({ id, label }) => (
                <label key={id}>
                  <span className="rh-pin-platform-label">
                    <PlatformIcon platform={id} monochrome decorative />
                    <strong>{label} pins</strong>
                  </span>
                  <input
                    type="checkbox"
                    checked={!chat("mutedPinPlatforms").includes(id)}
                    onChange={(event) =>
                      onChange({
                        mutedPinPlatforms: event.target.checked
                          ? chat("mutedPinPlatforms").filter((platform) => platform !== id)
                          : [...new Set([...chat("mutedPinPlatforms"), id])],
                      })
                    }
                  />
                </label>
              ))}
            </fieldset>
          </section>
        </div>
        <div
          role="tabpanel"
          id="settings-panel-notifications"
          aria-labelledby="settings-tab-notifications"
          hidden={tab !== "Notifications"}
          tabIndex={0}
        >
          <section className="rh-chat-settings rh-notification-settings" aria-labelledby="notifications-heading">
            <h3 id="notifications-heading">Notifications</h3>
            <label>
              <span>
                <strong>Go-live notifications</strong>
                <small>
                  Windows alerts with the stream title while Roundhouse is running. Twitch uses live events with a
                  5-second fallback; Kick checks about every 10 seconds. YouTube alerts are not available yet.
                </small>
              </span>
              <input
                type="checkbox"
                checked={settings.goLiveNotifications ?? true}
                onChange={(event) => onChange({ goLiveNotifications: event.target.checked })}
              />
            </label>
          </section>
          <section className="rh-chat-settings rh-notification-settings" aria-labelledby="background-heading">
            <h3 id="background-heading">Background</h3>
            <label>
              <span>
                <strong>Keep running in the tray when closed</strong>
                <small>
                  Closing the window stops playback and releases the app windows. Go-live alerts keep running; open
                  Roundhouse from the tray.
                </small>
              </span>
              <input
                type="checkbox"
                checked={settings.closeToTray ?? true}
                onChange={(event) => onChange({ closeToTray: event.target.checked })}
              />
            </label>
            <label>
              <span>
                <strong>Start with Windows</strong>
                <small>
                  {settings.background?.startWithWindowsAvailable === false
                    ? "Available in the installed Windows app."
                    : "Starts quietly in the tray, with playback off."}
                </small>
              </span>
              <input
                type="checkbox"
                disabled={settings.background?.startWithWindowsAvailable === false}
                aria-label="Start with Windows"
                checked={settings.startWithWindows ?? false}
                onChange={(event) => onChange({ startWithWindows: event.target.checked })}
              />
            </label>
          </section>
        </div>
      </div>
    </dialog>
  );
}
