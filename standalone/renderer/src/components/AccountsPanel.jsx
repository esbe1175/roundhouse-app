import { useEffect, useRef, useState } from "react";
import RoundhouseIcon from "./Icon";
import PlatformLogo from "./PlatformIcon";

const descriptions = {
  kick: "Streams and chat",
  twitch: "Streams and chat",
  youtube: "Account linking only",
};
const labels = { kick: "Kick", twitch: "Twitch", youtube: "YouTube" };

export default function AccountsPanel({ open, accounts, onClose, onChanged }) {
  const dialog = useRef(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState("");
  const [disconnecting, setDisconnecting] = useState(null);
  const api = window.roundhouse;
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else dialog.current?.close();
    window.dispatchEvent(new Event("roundhouse:overlay"));
  }, [open]);
  const change = async (platform, disconnect = false) => {
    setBusy(platform);
    setError("");
    setDisconnecting(null);
    try {
      if (disconnect) await api.accountDisconnect(platform);
      else await api.accountLogin(platform);
      await onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };
  const playbackLogin = async () => {
    setBusy("twitch");
    setError("");
    try {
      await api.accountPlaybackLogin("twitch");
      await onChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };
  return (
    <dialog
      ref={dialog}
      className="rh-account-dialog"
      aria-labelledby="rh-accounts-title"
      onCancel={onClose}
      onClose={onClose}
      onClick={(event) => {
        if (event.target !== dialog.current) return;
        const rect = dialog.current.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          onClose();
      }}
    >
      <div className="rh-dialog-heading">
        <div>
          <h2 id="rh-accounts-title">Linked accounts</h2>
        </div>
        <button
          className="rhui-btn rhui-btn-ghost rhui-btn-square"
          onClick={onClose}
          aria-label="Close linked accounts"
        >
          <RoundhouseIcon kind="close" />
        </button>
      </div>
      <div className="rh-account-cards">
        {["kick", "twitch", "youtube"].map((platform) => {
          const entry = accounts.find((item) => item.platform === platform);
          const connected = entry?.status === "connected";
          const locked = entry?.error?.includes("local sign-in storage");
          const loading = busy === platform || entry?.status === "connecting";
          const playbackConnecting = entry?.playback?.status === "connecting";
          return (
            <article className="rh-account-card rhui-card" key={platform}>
              <PlatformLogo platform={platform} />
              <div className="rh-account-detail">
                <h3>
                  {labels[platform]}{" "}
                  {platform === "youtube" && <span className="rhui-badge rhui-badge-sm">Preview</span>}
                </h3>
                <p>{connected ? `@${entry.user.username || entry.user.displayName}` : descriptions[platform]}</p>
                {entry?.status === "unconfigured" && <small>Application setup needed</small>}
                {entry?.verificationCode && (
                  <small>
                    Code: <code>{entry.verificationCode}</code>
                  </small>
                )}
                {entry?.error && <small className="rh-account-error">{entry.error}</small>}
                {platform === "twitch" && connected && (
                  <div className="rh-twitch-playback-account">
                    <small>{entry.playback?.connected ? "Playback signed in" : "Playback sign-in needed"}</small>
                    <button
                      className="rhui-btn rhui-btn-xs rhui-btn-ghost"
                      disabled={!!busy || playbackConnecting}
                      onClick={() => void playbackLogin()}
                    >
                      {playbackConnecting
                        ? "Signing in for playback…"
                        : entry.playback?.connected
                          ? "Playback sign-in"
                          : "Sign in for playback"}
                    </button>
                    {entry.playback?.error && <small className="rh-account-error">{entry.playback.error}</small>}
                    {!entry.playback?.connected && (
                      <small>Use the same Twitch account for Turbo and subscriber viewing.</small>
                    )}
                  </div>
                )}
              </div>
              <button
                className={`rhui-btn rhui-btn-sm ${connected ? "rhui-btn-ghost" : "rhui-btn-primary"}`}
                disabled={!!busy || entry?.status === "unconfigured"}
                onClick={() => (connected || locked ? setDisconnecting(platform) : void change(platform))}
              >
                {loading
                  ? "Signing in…"
                  : locked
                    ? "Reset sign-in"
                    : connected
                      ? "Disconnect"
                      : `Connect ${labels[platform]}`}
              </button>
              {loading && (
                <button className="rhui-btn rhui-btn-xs rhui-btn-ghost" onClick={() => void change(platform, true)}>
                  Cancel sign-in
                </button>
              )}
            </article>
          );
        })}
      </div>
      {disconnecting && (
        <div className="rh-disconnect-confirm">
          <span>Disconnect {labels[disconnecting]}?</span>
          <button className="rhui-btn rhui-btn-sm" onClick={() => setDisconnecting(null)}>
            Cancel
          </button>
          <button className="rhui-btn rhui-btn-sm rhui-btn-error" onClick={() => void change(disconnecting, true)}>
            Disconnect account
          </button>
        </div>
      )}
      {error && (
        <p className="rh-account-error" role="alert">
          {error}
        </p>
      )}
      <footer className="rh-account-footer">
        <RoundhouseIcon kind="check" size={16} /> Browser sign-in. Credentials stored locally.
      </footer>
      {accounts.some((entry) => entry.status === "unconfigured") && (
        <details className="rh-account-setup">
          <summary>Application setup</summary>
          <p>
            {accounts
              .filter((entry) => entry.status === "unconfigured")
              .map((entry) => labels[entry.platform])
              .join(" and ")}{" "}
            OAuth registration is missing in this build.
          </p>
          {accounts
            .filter((entry) => entry.status === "unconfigured")
            .map((entry) => (
              <button
                key={entry.platform}
                className="rhui-btn rhui-btn-sm rhui-btn-ghost"
                onClick={() =>
                  void api.openExternal(
                    entry.platform === "twitch"
                      ? "https://dev.twitch.tv/console/apps"
                      : "https://console.cloud.google.com/apis/credentials",
                  )
                }
              >
                {labels[entry.platform]} developer console <RoundhouseIcon kind="external-link" size={14} />
              </button>
            ))}
        </details>
      )}
    </dialog>
  );
}
