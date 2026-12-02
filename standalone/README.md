# Roundhouse

A Windows desktop app for streams and chat. The main process, account adapters, preload bridge, interface and chat implementation live inside `standalone/`.

## Run

Use Node.js 24 x64 and install the workspace's locked dependencies. From the repository root:

```powershell
npm ci
npm run setup:mpv
npm run build:native
npm run dev
```

Native setup requires Python 3.10+, Visual Studio 2022 C++ build tools and a Windows SDK. `npm run build` compiles the independent app; `npm run start` opens that build. `npm run build:win` builds the installer and never publishes it. MPV and native build output remain ignored by Git.

## Accounts

Open **Accounts** and connect a platform. Kick uses an isolated login window. Twitch and YouTube use browser authorization; no one pastes user API keys or access tokens into the app.

Twitch and YouTube require the developer to register Roundhouse's own applications. The root `.env.example` lists build configuration:

For Twitch, choose **Public**. If the registration form requires an OAuth Redirect URL, use `https://localhost:3000`. Roundhouse uses device authorization, so this URI is only a registration placeholder; no local HTTPS listener or certificate is needed. Only the public Client ID is required by the build.

| Setting                            | Developer registration                                                 |
| ---------------------------------- | ---------------------------------------------------------------------- |
| `ROUNDHOUSE_TWITCH_CLIENT_ID`      | Twitch Public client using device authorization. No client secret.     |
| `ROUNDHOUSE_YOUTUBE_CLIENT_ID`     | Google Desktop app OAuth client.                                       |
| `ROUNDHOUSE_YOUTUBE_CLIENT_SECRET` | Google Desktop app client secret when provided with that registration. |

Use values issued for a public Twitch client and a Google Desktop app. The build embeds these registration values in the Electron main bundle, where anyone who opens the package can read them. Account access and refresh tokens stay in main-process storage protected with Electron safeStorage, and the renderer receives account summaries. Without developer configuration, the account panel shows that sign-in is unavailable for that build.

Follow the [Twitch device authorization documentation](https://dev.twitch.tv/docs/authentication/getting-tokens-oauth/#device-code-grant-flow) and [Google Desktop OAuth documentation](https://developers.google.com/identity/protocols/oauth2/native-app). Enable YouTube Data API v3 and configure the Google consent screen/test users for development. YouTube currently supports account linking; streams and chat need a future adapter. Twitch playback uses an undocumented endpoint and can require adapter changes.

Twitch native playback also needs a Twitch website session. Use **Sign in for playback** in Accounts, or open a Twitch stream to launch the isolated website sign-in. Its account must match the linked Twitch account. The website session remains in its own persistent Electron partition; its credential never enters the renderer, player arguments or logs. Roundhouse's scoped OAuth token still handles follows, chat and emotes. Twitch determines Turbo and channel subscription benefits; some subscriptions do not include ad-free viewing. Playback authentication and browser checks can change as Twitch updates its service.

Twitch media passes through a main-process local relay that supports MPEG-TS and fragmented MP4, including MP4 initialization data and continuous audio/video timing across skipped advertisements. During a marked preroll or midroll the player shows **Ad break** and waits, then resumes the stream. It does not retrieve the live content missing during the break or remove promotions embedded by the creator. The filter applies in both latency modes and to multiview and mini players; unsupported media formats fail rather than bypassing filtering. See [Streamlink's Twitch authentication and ad behavior documentation](https://streamlink.github.io/cli/plugins/twitch.html) for the protocol limitations.

Successful website sign-in commits its cookies before closing, and application shutdown waits for pending cookie writes. Hourly validation checks freshness separately from the provider's token expiry. A temporary verification failure offers Retry without deleting the saved session; Twitch can still expire or revoke it. The sign-in window appears with a dark background after content is ready. A navigation timeout or sign-in renderer failure closes only that window and leaves existing streams available.

## Library and chat

Following retains existing card positions as viewer counts change. A thumbnail stays visible until its replacement has loaded and decoded; failed previews keep the last good image. Saved follows and profile links preserve identities, while current platform checks determine live status.

**Settings → Notifications** controls go-live alerts and background operation. Alerts run in the main process on every page, during playback, while minimized, and while closed to the tray. Windows notifications use “xQc just went live on Twitch” as the heading and the broadcast title as the description; clicking one opens its stream in Roundhouse. Already-live streams at startup do not generate a notification burst.

Twitch uses [EventSub WebSockets](https://dev.twitch.tv/docs/eventsub/handling-websocket-events/) with batched stream checks about every 5 seconds for recovery and subscription limits. Accepted subscriptions stay connected if Twitch declines additional subscriptions; polling covers the rest. Kick checks follows about every 10 seconds and confirms newly live channels before alerting. Requests back off during outages or rate limiting; platform delivery and metadata delays mean alerts cannot guarantee same-second arrival. YouTube live alerts are not available yet.

**Keep running in the tray when closed** is enabled by default. Closing stops playback and releases renderer windows, chat connections, glow and player timers while retaining the live monitor. Use the tray to open Roundhouse, toggle alerts or quit completely. **Start with Windows** is opt-in in installed Windows builds and starts directly in the tray without opening playback. Development builds display this startup option as unavailable. Closing with tray mode disabled exits the app.

Add streamers or import account follows. Following refreshes whenever it is opened or brought back into focus. Click a card's name or platform to open its linked channels. The thumbnail opens playback. Roundhouse discovers Kick and Twitch connections through 7TV's public creator records, matching exact platform account IDs. These connections group automatically and show a **7TV** lock; they cannot be removed or separated individually. Manual additions remain editable, and **Remove from Following** removes the whole streamer. Matching names alone never merge identities, and manual links cannot combine different 7TV creators. Discovery runs in the background with a saved public metadata cache; temporary lookup failures retain verified connections. Only refreshed 7TV records can change those connections.

Search sits between **Following** and **Refresh**. The platform filters, live count and **Multiview groups** share the row beneath it, with **Updated** and **Add streamer** on the right. Expanding groups opens a separate drawer above the stream tiles and pushes them down; collapsing it restores the tile area. Streams are ordered by viewer count.

When 7TV does not list another platform, discovery also checks links published in the creator's profile. A same-name alternative requires both accounts to be verified by their platforms and publish the same creator-specific business contact; a shared agency contact is insufficient. These inferred connections show **Profile match**, remain editable and cannot override 7TV connections. Separating or removing a profile match prevents discovery from adding that relationship again. Public descriptions and contact details are compared in the main process and never sent to the renderer or saved in the discovery cache. Live channels are checked first.

Live Kick snapshots are preferred for the combined thumbnail, with other live sources and offline artwork as fallbacks. The wider overview cards keep the previous thumbnail visible until a replacement has loaded and decoded. Compact platform buttons beside the name open linked channels. Kick refresh publishes the complete paginated following snapshot first, then updates optional previews and saved channels in bounded background requests; a lagging offline preview cannot erase a fresh live following result.

Choose a playback platform beside the video. The selector inside the composer controls the sending platform; Tab cycles destinations, with emote completion taking priority. Escape then Tab moves keyboard focus out of the composer. Each destination retains its draft. **Settings → Chat → Destination priority** controls the initial sending platform; Kick is first by default. A manual destination choice stays selected for that streamer. When linking another platform, the search suggests matching channels already in Following and ranks likely matches first; manual linking remains explicit.

Chat rows use an inline IRC format: optional timestamp, platform icon, role, username and message. Full usernames and messages wrap; timestamped continuation lines align beneath user information. The virtualized timeline measures each row. Native platform and 7TV emotes retain their aspect ratios and overlay alignment. Type `:` for suggestions, use the arrow keys to select and Tab or Enter to complete. Completed emotes appear as images in the composer; sending converts the local syntax to the destination's native format. Unknown closed emote aliases turn red. Sending keeps the composer focused; Up recalls the last sent message outside emote completion. All platform choices remain visible; a missing source opens the linked-channel panel.

New messages append at the bottom in arrival order, including recovered messages from a reconnect. Displayed timestamps show when Roundhouse received each message; platform timestamps are used internally for moderation. Existing rows keep their position and background when another source publishes a delayed message.

**Settings → Chat** controls timestamps, native/7TV emotes, alternating backgrounds, role badges, platform icons, username colors, clickable links and pins. Pins identify their source and render links and emotes; mute a source directly or configure default mutes here. YouTube is prepared in the shared emote engine, with Kick/Twitch as the active chat adapters.

Reply controls select the message's original Kick or Twitch chat and focus the composer. Incoming replies identify their parent sender; a redundant leading mention of that sender is hidden in the displayed body. The original message, other mentions and native emote positions are preserved. Mentions of your linked account and direct replies to you are highlighted by default; **Settings → Chat → Mentions & replies** controls each highlight and optional sound independently. Sounds are off by default and apply only to new live messages, with one tone per burst. History and reconnect reconciliation remain silent. **Send button** can be hidden; it is shown by default, and Enter sends with either setting.

The chat uses bounded message buffers and a virtualized timeline. Account tokens and authenticated requests stay behind validated, named main-process operations. The renderer never receives a generic fetch, filesystem or cookie API.

Kick live chat follows the transport assigned by Kick for that channel, including its newer Centrifugo service and legacy Pusher channels. Anonymous connection tokens, renewal and WebSockets stay in the main process; only sanitized chat events cross to the renderer. Subscriptions reconnect with bounded backoff and merge recent history without duplicating messages. Loading recent history alone does not establish a live chat connection.

**Settings → Chat → Deleted messages** offers **Click to reveal** (default), **Show faded**, or **Hide**. Moderation keeps the original message in the local buffer, including its emotes and links. Notices distinguish message deletion, timeout, ban and chat clear; a reason appears only when supplied by the platform. Moderated messages do not trigger mention sounds. The rolling buffer holds up to 600 messages per room and 600 in the combined view; this setting does not retain messages beyond those limits or retrieve messages the app never received.

## Multiview

Open **Multiview** while watching. Add up to six other streamers, mute, make a stream main or remove it. Up to four streams use the main's left/right/top/bottom placement. Larger combinations put the main in the center: **Sides** splits companions across left and right; **Rows** puts them above and below, with up to three on each side. Promotion moves the existing playback session without reopening its media. Drag the dividers in the viewing area to resize streams; the setup modal has no resize controls. Audio belongs to one stream at a time.

Each Watching row has a playback source choice: **Auto** or an explicit linked platform. Use **Save group** to save those choices, designated main, alignment and divider position. Expand **Multiview groups** in Following to launch a saved combination or delete it. Each group shows how many entries are live. Auto resolves the streamer's linked identities when opening the group using **Settings → Playback → Auto platform priority**; Kick is first by default. Explicit platform choices stay fixed, including older saved groups.

**Settings → Playback → Automatically switch Auto streams** is off by default. Enable it to check live status every 15 seconds while watching and upgrade an Auto stream when a higher-priority linked source goes live. A fresh main-process playback check confirms the target before switching; stale metadata, paused or failed playback and lower-priority sources do not trigger a change. The stream keeps its tile, Main role, volume and mute state. Selecting a platform explicitly prevents automatic changes to that stream. Auto is also available beside the main video.

Returning to **Following** retains all multiview sessions. The square mini player keeps the selected media quality and has no ambient glow; clicking its content restores the layout. Close the mini player to stop all streams. The Multiview button uses a pencil when other streams are already open.

Multiview hides confirmed offline streams and promotes an existing live stream when Main goes offline, without restarting the other players. Offline selections remain in the setup modal and saved roster. Roundhouse checks for their return every 15 seconds; playback is confirmed in the main process and returning companions join muted without replacing Main. If everyone is offline, the layout shows a waiting screen and resumes automatically. Playback errors and stale library metadata do not count as confirmed offline status.

The window title and title bar show the group name, live/selected count and member names, for example **Brick Boys: 2/4, Omie, Buddha, …**. Unsaved combinations use **Multiview** as their name.

## Viewing

The video heading and playback rail appear on pointer or keyboard activity and hide after two seconds of inactivity. A transparent native overlay composites the controls above MPV, preserving the video beneath them and passing clicks through outside the controls. **Cinema** fills the display with video and chat; **Fullscreen** shows video alone. Both use the same overlay controls without resizing the video. Chat history stays mounted while browsing or changing viewing modes.

**Low latency** is in the bottom playback rail. Space does not pause or resume playback; use the explicit controls. **Settings → Playback → Ambient glow** contains intensity, falloff, detail, response and reset. The GPU renderer uses Roundhouse's original WebGL2 palette interpolation, falloff and blue-noise dithering, with a fallback when WebGL is unavailable. Its sampler follows the main stream after promotion. Window and renderer colors share `shared/theme.mjs`.

**Settings → Appearance** selects the app accent with presets or a custom color. The choice is saved locally; button text uses the higher-contrast black or white foreground. **Reset accent** restores the default.

## Check

```powershell
npm run lint
npm test
npm run build
npm run test:desktop
npm run build:native
npm run test:native
```

Desktop tests use fresh profiles and intercepted platform fixtures. MPV plays synthetic video. Chat tests send only to test fixtures; no live account writes, votes or moderation are performed. Test screenshots and profiles go to ignored `artifacts/` and `.cache/` folders.

Source license: [MIT](LICENSE). Dependency/player notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
