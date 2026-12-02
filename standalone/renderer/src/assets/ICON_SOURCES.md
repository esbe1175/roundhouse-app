# Interface icons

Interface icons come from the pinned `iconoir-react` **7.12.1** npm package, generated from [Iconoir v7.12.1](https://github.com/iconoir-icons/iconoir/tree/v7.12.1). The upstream icons and React package are MIT licensed; both copyright and permission notices accompany the app. The original icon license is stored at `standalone/licenses/Iconoir-MIT.txt`, and the React package license is included by `npm run notices`.

`components/Icon.jsx` is the authoritative mapping between application meanings and named upstream components. It imports these components directly; the application does not fetch icon data or use an icon CDN. `data-icon` on rendered SVGs records the exact upstream kebab-case name.

Native select controls retain the operating system's option menus and keyboard behavior, with their closed-control arrow replaced by Iconoir `nav-arrow-down`.

Following uses `community`; saved multiview groups use `view-grid`. Moderator badges use `tower`, and broadcaster badges use `user-crown`. Positive volume thirds use `sound-min`, `sound-low`, and `sound-high`; muting or a zero slider value uses `sound-off`. Low-latency on/off uses `flash` and `flash-off`.

The emote button starts with `emoji` and chooses a different face on each pointer entry. The permitted upstream names are listed in `chat/chat-icons.mjs`.

The existing minimize (`minus`), maximize-window (`square`), and close (`close`) drawings are retained Roundhouse SVGs at the user's request. The CSS loading spinner and multiview placement diagrams are also retained. Platform marks and the application logo are documented separately in `PLATFORM_SOURCES.md` and the project's branding generation script.
