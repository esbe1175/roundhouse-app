import { useEffect, useMemo, useRef, useState } from "react";
import NativeSelect from "./NativeSelect";
import { channelKey, PLATFORM_REGISTRY } from "../../../shared/platforms.mjs";
import { rankFollowedChannels } from "../../../shared/channel-suggestions.mjs";
import PlatformIcon from "./PlatformIcon";
import "./channel-search.css";

const api = window.roundhouse;
export const discoveryPlatforms = PLATFORM_REGISTRY.filter((entry) => entry.follows);
const empty = [];
const suggestionLimit = 30;

export default function ChannelSearch({
  platforms = discoveryPlatforms,
  onSelect,
  action = "Add to library",
  disabled = false,
  initialPlatform,
  showPlatform = true,
  followedChannels = empty,
  contextNames = empty,
  onSelectFollowed = onSelect,
  followedAction = action,
}) {
  const [platform, setPlatform] = useState(
    platforms.find((entry) => entry.id === initialPlatform)?.id || platforms[0]?.id || "kick",
  );
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [searched, setSearched] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const request = useRef(0);
  const followed = useMemo(
    () => rankFollowedChannels(followedChannels, { platform, query, contextNames }),
    [followedChannels, platform, query, contextNames],
  );
  const followedKeys = new Set(followedChannels.map(channelKey));
  const discovered = results.filter((channel) => !followedKeys.has(channelKey(channel)));
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  const reset = () => {
    request.current++;
    setResults([]);
    setSearched(false);
    setPending(false);
    setError("");
  };
  const search = async (event) => {
    event.preventDefault();
    if (!query.trim() || pending || disabled) return;
    const current = ++request.current;
    setPending(true);
    setError("");
    setResults([]);
    setSearched(false);
    try {
      const channels = await api.searchChannels(platform, query.trim());
      // A provider/query change invalidates the old response, including its errors.
      if (current === request.current) {
        setResults(channels);
        setSearched(true);
      }
    } catch (err) {
      if (current === request.current) setError(err.message);
    } finally {
      if (current === request.current) setPending(false);
    }
  };
  const resultRow = (channel, select, label, followed = false) => (
    <article key={channelKey(channel)}>
      <PlatformIcon platform={channel.platform} decorative />
      <div>
        <strong>{channel.name || channel.login}</strong>
        <small>@{channel.login}</small>
      </div>
      <button
        className="rhui-btn rhui-btn-sm"
        aria-label={followed ? `${label} ${channel.name || channel.login}` : undefined}
        disabled={disabled || pending}
        onClick={() => void select(channel)}
      >
        {label}
      </button>
    </article>
  );
  return (
    <div className="rh-channel-search">
      <form className="rh-add-form" onSubmit={(event) => void search(event)}>
        {showPlatform && (
          <div className="rh-channel-search-platform">
            <PlatformIcon platform={platform} decorative />
            <NativeSelect
              className="rhui-select"
              aria-label="Streamer platform"
              value={platform}
              disabled={disabled}
              onChange={(event) => {
                reset();
                setPlatform(event.target.value);
              }}
            >
              {platforms.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label}
                </option>
              ))}
            </NativeSelect>
          </div>
        )}
        <input
          className="rhui-input"
          aria-label="Find streamer"
          placeholder="Channel name"
          value={query}
          disabled={disabled}
          onChange={(event) => {
            reset();
            setQuery(event.target.value);
          }}
          maxLength={100}
        />
        <button className="rhui-btn rhui-btn-primary" disabled={pending || disabled || !query.trim()}>
          {pending ? "Finding…" : "Find"}
        </button>
      </form>
      {followedChannels.length > 0 && (
        <section className="rh-followed-suggestions" aria-label="Channels in following">
          <div className="rh-channel-search-section-label">
            <span>Following</span>
            {followed.length > suggestionLimit && (
              <small>
                {suggestionLimit} / {followed.length}
              </small>
            )}
          </div>
          <div className="rh-search-results" aria-live="polite">
            {followed
              .slice(0, suggestionLimit)
              .map((channel) => resultRow(channel, onSelectFollowed, followedAction, true))}
            {followed.length === 0 && <p className="rh-channel-search-empty">No matching followed channels.</p>}
          </div>
        </section>
      )}
      {(searched || pending) && (
        <section aria-label="Channel search results">
          {followedChannels.length > 0 && <div className="rh-channel-search-section-label">Search results</div>}
          <div className="rh-search-results" aria-live="polite" aria-busy={pending}>
            {discovered.map((channel) => resultRow(channel, onSelect, action))}
            {searched && discovered.length === 0 && followed.length === 0 && (
              <p className="rh-channel-search-empty">No matching channels.</p>
            )}
          </div>
        </section>
      )}
      {error && (
        <p className="rh-account-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
