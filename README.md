# Roundhouse

Roundhouse is a Windows desktop app for watching Kick and Twitch. Link a streamer's channels to read both chats together, watch multiple streams in one window, and follow or hide categories across platforms.

![Roundhouse showing a livestream and chat side by side](docs/roundhouse-preview.png)

## Build on Windows

On Windows 10 or 11 (x64), install Git, Node.js 24 LTS (x64), Python 3.10+, and Visual Studio 2022 Build Tools with **Desktop development with C++** and a Windows SDK.

Build and launch Roundhouse from PowerShell in the repository root.

```powershell
npm run setup -- --run
```

Add `--installer` to also create a Windows installer in `dist/`.

<details>
<summary>Maintainer and agent notes</summary>

- [Project instructions](AGENTS.md) cover repository boundaries and validation. The [standalone developer guide](standalone/README.md) covers development, account configuration, and packaging.
- Roundhouse lives in `standalone/` under the [MIT license](LICENSE). Its [third-party notices](standalone/THIRD_PARTY_NOTICES.md) cover bundled components, including the player.

</details>
