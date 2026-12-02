# Roundhouse development

- Use PowerShell syntax for shell commands. Do not use `&&` or `rg`.
- The MIT-licensed Roundhouse app lives in `standalone/`. Keep its implementation and imports there, except npm libraries and Roundhouse native and player resources.
- Keep credentials, cookies, account caches, downloaded MPV binaries, and generated native builds out of Git.
- Authenticated platform requests, OAuth flows, tokens, refresh and chat sends belong in Electron's main process, behind named, validated IPC operations. Keep credentials out of renderer state and logs.
- Maintain Roundhouse's React/SCSS and DaisyUI-derived interface and bounded, virtualized chat. Support platform emotes and keep sends behind an explicit destination selector.
- Model follows and streams by platform identities grouped under a streamer. Never merge accounts solely because their names match. Prefer Kick thumbnails when available. Add platforms through adapters and capability descriptors instead of platform checks scattered through UI.
- Ordinary users link accounts through browser login and consent; developer-owned OAuth app registration is build configuration, not a request for users to paste access tokens. Show unavailable features and missing app configuration honestly.
- Do not publish releases or push to a remote unless the user requests it.
- Run `npm run lint`, `npm test`, and `npm run build` for relevant changes.
- For session/UI changes run `npm run test:desktop` with fixture data in its isolated profile.
- For native/player changes run `npm run build:native` and `npm run test:native`.
- Do not send chat messages, vote, or perform moderation while testing without an explicit user action.
