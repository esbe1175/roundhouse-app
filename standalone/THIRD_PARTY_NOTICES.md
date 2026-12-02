# Roundhouse component notices

The independent Roundhouse application in this directory is MIT licensed. Its dependencies, platform content and separately distributed player retain their own terms.

- **Electron and Chromium:** Electron's MIT license and Chromium's component notices are supplied beside the executable as `LICENSE.electron.txt` and `LICENSES.chromium.html`. Electron source: [electron/electron](https://github.com/electron/electron).
- **React and React DOM:** MIT licensed, by Meta and the React contributors. Source: [facebook/react](https://github.com/facebook/react).
- **React Virtuoso:** MIT licensed, by Petyo Ivanov and contributors. Source: [petyosi/react-virtuoso](https://github.com/petyosi/react-virtuoso).
- **Iconoir:** Icons from [iconoir-icons/iconoir v7.12.1](https://github.com/iconoir-icons/iconoir/tree/v7.12.1), MIT licensed, Copyright (c) 2021 Luca Burgio. React components use the pinned `iconoir-react` 7.12.1 package, MIT licensed, Copyright (c) 2021 Daniel Martin. The upstream icon license is packaged in `licenses/components/Iconoir-MIT.txt`; the React package license is included in the generated npm notices. Icon mappings and preserved Roundhouse drawings are documented in the packaged `licenses/components/Iconoir-SOURCES.md`.
- **daisyUI:** MIT licensed, Copyright (c) 2020 Pouya Saadeghi. Source: [saadeghi/daisyui](https://github.com/saadeghi/daisyui). Complete license is packaged in `licenses/components/daisyUI-MIT.txt`.
- **Tailwind CSS:** MIT licensed, Copyright (c) Tailwind Labs, Inc. Source: [tailwindlabs/tailwindcss](https://github.com/tailwindlabs/tailwindcss). Complete license is packaged in `licenses/components/Tailwind-CSS-MIT.txt`.
- **Other npm components:** `npm run notices` generates the runtime dependency inventory and complete license texts from the installed lockfile in `licenses/generated/NPM_NOTICES.md`.

The Windows player is a separate MPV executable from [shinchiro/mpv-winbuild-cmake](https://github.com/shinchiro/mpv-winbuild-cmake), pinned with archive SHA-256 and exact source/build provenance in the workspace's `resources/mpv-manifest.json`. It contains GPL-enabled MPV, FFmpeg and other separately licensed components. MPV source: [mpv-player/mpv](https://github.com/mpv-player/mpv); FFmpeg source: [FFmpeg/FFmpeg](https://github.com/FFmpeg/FFmpeg). Applicable MPV/FFmpeg copyright and GPL/LGPL texts accompany the app under `licenses/components/`. These bundled notices do not inventory every statically linked dependency; distribution must also provide the applicable corresponding source and notices for the exact pinned binary. Roundhouse does not relicense the player.

Kick, Twitch, YouTube and 7TV own their services, trademarks and platform content. Emotes, channel badge images, thumbnails, profile images and streams remain their respective creators' work. Roundhouse is independent and is not endorsed by these services.

The [Streamlink Twitch GUI project](https://github.com/streamlink/streamlink-twitch-gui) informed research into Twitch browser and account workflows. Its code, binaries and OAuth application credentials are not included or required. All platform application registrations belong to Roundhouse's developer.
