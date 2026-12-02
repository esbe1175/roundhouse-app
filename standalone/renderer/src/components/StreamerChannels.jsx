import { useEffect, useRef, useState } from "react";
import { channelKey, PLATFORM_REGISTRY } from "../../../shared/platforms.mjs";
import { isVerifiedChannel } from "../../../shared/creator-identities.mjs";
import PlatformIcon from "./PlatformIcon";
import RoundhouseIcon from "./Icon";
import ChannelSearch from "./ChannelSearch";
import "./streamer-channels.css";

const api = window.roundhouse;
const platformLabel = (id) => PLATFORM_REGISTRY.find((entry) => entry.id === id)?.label || id;

export default function StreamerChannels({
  streamer,
  streamers,
  initialPlatform,
  onClose,
  onChanged,
  onSelectIdentity,
  onWatch,
  onAccounts,
}) {
  const dialog = useRef(null);
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [addingPlatform, setAddingPlatform] = useState(
    initialPlatform ||
      PLATFORM_REGISTRY.find((platform) => !streamer?.channels.some((channel) => channel.platform === platform.id))
        ?.id ||
      "kick",
  );
  useEffect(() => {
    if (streamer) dialog.current?.showModal();
    else dialog.current?.close();
  }, [streamer]);
  useEffect(() => {
    setAdding(Boolean(initialPlatform));
    setAddingPlatform(
      initialPlatform ||
        PLATFORM_REGISTRY.find((platform) => !streamer?.channels.some((channel) => channel.platform === platform.id))
          ?.id ||
        "kick",
    );
    setError("");
  }, [streamer?.id, initialPlatform]);
  const act = async (callback) => {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      await callback();
    } catch (err) {
      setError(err.message);
    } finally {
      // A failed multi-step change can still have changed the library.
      try {
        await onChanged();
      } catch (err) {
        setError((current) => current || err.message);
      }
      lock.current = false;
      setPending(false);
    }
  };
  const close = () => {
    if (!lock.current) onClose();
  };
  const channels = streamer?.channels || [];
  const missingPlatforms = PLATFORM_REGISTRY;
  const addPlatform = missingPlatforms.find((entry) => entry.id === addingPlatform) || missingPlatforms[0];
  const creator = channels.find(isVerifiedChannel)?.identityId;
  const compatible = (candidate) =>
    !creator || !candidate.channels.some((channel) => isVerifiedChannel(channel) && channel.identityId !== creator);
  const candidates = streamers.filter(
    (candidate) =>
      candidate.id !== streamer?.id &&
      compatible(candidate) &&
      candidate.channels.some((channel) => channel.platform === addPlatform?.id),
  );
  const link = (candidate) =>
    act(async () => {
      await api.linkStreamers([...channels.map(channelKey), ...candidate.channels.map(channelKey)]);
    });
  const separate = async (channel) => {
    if (isVerifiedChannel(channel)) throw new Error("7TV links cannot be separated.");
    const remaining = channels.filter((item) => channelKey(item) !== channelKey(channel));
    await api.unlinkStreamer(streamer.id);
    if (remaining.length > 1) await api.linkStreamers(remaining.map(channelKey));
    return remaining;
  };
  const remove = (channel) =>
    act(async () => {
      const remaining = channels.length > 1 ? await separate(channel) : [];
      await api.unfollowChannel(channel.platform, channel.id);
      if (remaining.length) onSelectIdentity(channelKey(remaining[0]));
      else onClose();
    });
  const add = (channel) =>
    act(async () => {
      const existing = streamers.find((candidate) =>
        candidate.channels.some((item) => channelKey(item) === channelKey(channel)),
      );
      if (existing && !compatible(existing)) throw new Error("This channel belongs to a different 7TV creator.");
      const library = await api.followChannel(channel.platform, channel.login);
      const found = library.streamers
        .flatMap((candidate) => candidate.channels)
        .find((item) => item.platform === channel.platform && item.login.toLowerCase() === channel.login.toLowerCase());
      if (!found) throw new Error("The channel could not be added.");
      const ids = [...new Set([...channels.map(channelKey), channelKey(found)])];
      if (ids.length > 1) await api.linkStreamers(ids);
    });
  return (
    <dialog
      ref={dialog}
      className="rh-library-dialog rh-streamer-channels-dialog"
      aria-label={`Channels for ${streamer?.name || "streamer"}`}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClose={close}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          const rect = event.currentTarget.getBoundingClientRect();
          if (
            event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom
          )
            close();
        }
      }}
    >
      <div className="rh-dialog-heading">
        <div>
          <h2>{streamer?.name}</h2>
          <p className="rh-channel-panel-label">Linked channels</p>
        </div>
        <button
          className="rhui-btn rhui-btn-ghost rhui-btn-square"
          aria-label="Close streamer dialog"
          disabled={pending}
          onClick={close}
        >
          <RoundhouseIcon kind="close" />
        </button>
      </div>
      <div className="rh-linked-channels">
        {channels.map((channel) => (
          <article key={channelKey(channel)}>
            <PlatformIcon platform={channel.platform} />
            <div className="rh-linked-channel-identity">
              <strong>{channel.name || channel.login}</strong>
              <small>@{channel.login}</small>
              {isVerifiedChannel(channel) && (
                <span className="rh-channel-verified" title="Linked by 7TV. This connection cannot be removed.">
                  <RoundhouseIcon kind="lock" size={12} />
                  7TV
                </span>
              )}
              {channel.identitySource === "profile" && (
                <span
                  className="rh-channel-verified"
                  title="Matched from public creator profiles. This connection can be changed."
                >
                  <RoundhouseIcon kind="link" size={12} />
                  Profile match
                </span>
              )}
            </div>
            <div className="rh-linked-channel-actions">
              <button
                className="rhui-btn rhui-btn-sm rhui-btn-ghost rhui-btn-square"
                aria-label={`Watch ${channel.name || channel.login} on ${platformLabel(channel.platform)}`}
                disabled={pending}
                onClick={() => {
                  onClose();
                  onWatch(streamer, channel);
                }}
                title="Watch"
              >
                <RoundhouseIcon kind="play" size={16} />
              </button>
              {channels.length > 1 && !isVerifiedChannel(channel) && (
                <button
                  className="rhui-btn rhui-btn-sm rhui-btn-ghost"
                  aria-label={`Separate ${platformLabel(channel.platform)} channel`}
                  disabled={pending}
                  onClick={() => void act(() => separate(channel))}
                >
                  Separate
                </button>
              )}
              {!isVerifiedChannel(channel) && (
                <button
                  className="rhui-btn rhui-btn-sm rhui-btn-ghost"
                  aria-label={`Remove ${platformLabel(channel.platform)} channel from library`}
                  disabled={pending}
                  onClick={() => void remove(channel)}
                >
                  Remove
                </button>
              )}
            </div>
          </article>
        ))}
      </div>
      {channels.some(isVerifiedChannel) && (
        <button
          className="rhui-btn rhui-btn-sm rhui-btn-ghost rh-channel-remove-streamer"
          disabled={pending}
          onClick={() =>
            void act(async () => {
              await api.unfollowStreamer(streamer.id);
              onClose();
            })
          }
        >
          Remove from Following
        </button>
      )}
      {missingPlatforms.length > 0 && (
        <>
          <button
            className="rhui-btn rhui-btn-sm rhui-btn-ghost rh-channel-add-toggle"
            aria-expanded={adding}
            disabled={pending}
            onClick={() => setAdding((current) => !current)}
          >
            <RoundhouseIcon kind="plus" size={16} /> Add channel
          </button>
          {adding && (
            <div className="rh-channel-add-section">
              <div className="rh-channel-add-platforms" role="group" aria-label="Add channel platform">
                {missingPlatforms.map((entry) => (
                  <button
                    key={entry.id}
                    className="rhui-btn rhui-btn-sm rhui-btn-ghost"
                    aria-pressed={addPlatform?.id === entry.id}
                    onClick={() => setAddingPlatform(entry.id)}
                    disabled={pending}
                  >
                    <PlatformIcon platform={entry.id} monochrome decorative /> {entry.label}
                  </button>
                ))}
              </div>
              {addPlatform?.follows ? (
                <ChannelSearch
                  key={addPlatform.id}
                  platforms={[addPlatform]}
                  initialPlatform={addPlatform.id}
                  showPlatform={false}
                  disabled={pending}
                  onSelect={add}
                  action="Link channel"
                  followedAction="Link"
                  followedChannels={candidates.flatMap((candidate) =>
                    candidate.channels
                      .filter((channel) => channel.platform === addPlatform.id)
                      .map((channel) => ({ ...channel, streamerName: candidate.name })),
                  )}
                  contextNames={[streamer?.name, ...channels.flatMap((channel) => [channel.name, channel.login])]}
                  onSelectFollowed={(channel) => {
                    const candidate = candidates.find((entry) =>
                      entry.channels.some((item) => channelKey(item) === channelKey(channel)),
                    );
                    if (candidate) void link(candidate);
                  }}
                />
              ) : (
                <div className="rh-channel-unavailable">
                  <p>{addPlatform?.label} channels are not available yet.</p>
                  {onAccounts && (
                    <button
                      className="rhui-btn rhui-btn-sm rhui-btn-ghost"
                      onClick={() => {
                        close();
                        onAccounts();
                      }}
                    >
                      Accounts
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}
      {error && (
        <p className="rh-account-error" role="alert">
          {error}
        </p>
      )}
    </dialog>
  );
}
