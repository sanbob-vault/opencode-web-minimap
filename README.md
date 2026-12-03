# OpenCode Web Minimap

A userscript for navigating messages in the local OpenCode web UI. It draws a compact rail on the left of the chat: one tick per user turn, prompt and response previews, bookmarks, and navigation via the `#message-<id>` hash.

History is loaded from the local API, so the rail works with long sessions regardless of which messages are currently mounted on screen.

## Requirements

- OpenCode 2.2.6+ with a local server.
- A Chromium-based browser.
- Tampermonkey or Violentmonkey.

## Installation

1. Install Tampermonkey or Violentmonkey.
2. Open the latest release file in a browser with a userscript manager:

   ```
   https://github.com/sanbob-vault/opencode-web-minimap/releases/latest/download/opencode-web-minimap.user.js
   ```

3. Confirm the installation.
4. Open local OpenCode, e.g. `http://localhost:4096` or `http://127.0.0.1:4096`.

## Features

- Rail with one tick per user message; synthetic/idle/model-switched/compaction entries don't count as turns.
- OpenCode session tabs are isolated: prompts from neighboring tabs don't leak into the current rail.
- Hover/focus on a tick opens a popover with the prompt and a response preview.
- Click writes `#message-<userMessageID>` via `history.replaceState` and dispatches `popstate`, so the app performs the scroll; the highlight appears once the message is actually visible. Clicking again re-highlights it and restores the position if it was scrolled away.
- Bookmarks are per session and stored in `localStorage`.
- Revert is live: staging, cancelling (`Redo`) and committing (`Undo` / sending a prompt) are picked up from the server event stream without a reload. Committed turns are removed from the cache, their bookmarks and pending replies are dropped.
- Fork is live too: the child session gets its own tick history and does not inherit the parent's revert or bookmarks; the prompt it was forked from stays a composer draft until sent.
- Deleting a session removes its rail cache and bookmarks; cancelling a queued prompt removes its tick.
- After a reconnect, cached sessions are marked stale and reconciled from the API when opened again; terminal tombstones stop deleted turns from coming back.
- Light/dark theme, `prefers-reduced-motion`, and `focus-visible` support.
- On `pointer: coarse` the rail is hidden: 8–13 px ticks don't work for touch.

## Configuration

Settings live in `CONFIG` at the top of the userscript: rail side, offset, minimum message count, preview and cache limits.

Edits to the installed script are overwritten by updates from the manager. If you need persistent changes, fork it or keep a local copy and disable auto-updates.

## Privacy

- Works only on `localhost`/`127.0.0.1`.
- Sends no data anywhere: requests go only to the current local OpenCode server, using the same auth as the page.
- Stores previews and bookmarks in `localStorage` under `oc-qnav-turns-v3` and `oc-qnav-bookmarks-v2`.

Details: [docs/architecture.md](docs/architecture.md).

## Troubleshooting

- **The rail didn't appear.** Open the DevTools console. The probe writes a single `[OpenCode Minimap] probe:` warning with the version, URL, title, and the list of missing selectors. This means OpenCode changed its DOM.
- **401 / HTML instead of JSON.** Make sure you're actually on OpenCode and the server expects the same auth.
- **Old turns are missing or stale.** Check whether a revert was committed and whether the 150-turns-per-session limit was hit. To reset stored data, delete `oc-qnav-turns-v3` and `oc-qnav-bookmarks-v2` from this origin's localStorage.
- **The rail stops updating after a revert.** Check the console for the fetch-tap warning. The script needs the `/api/event` stream; when it cannot tap the app's stream it opens its own. A reconnect triggers a full reconcile of the current session.
- **After an OpenCode update nothing works.** OpenCode may have changed its DOM or startup markers; the script safely refuses to start until they are updated. Check the console warning.

## Limitations

- Desktop-first; at 150 turns the pitch is 8 px, so a 24×24 target size is not guaranteed.
- Stored history is limited to 150 turns per session and 30 sessions.
- Touch/coarse pointer: the rail is hidden; there is no simplified list yet.
- Navigation uses `history.replaceState`: Back/Forward do not step through messages. If the app rejects the target (for example, after a revert), it clears the hash; the script neither retries nor scrolls manually.
- Russian UI.
- Firefox is not supported: its `@match` patterns do not allow ports.

## Documentation

- [docs/architecture.md](docs/architecture.md) — data flow, API/DOM contracts, invariants, storage, development.

## License

MIT. See [LICENSE](LICENSE). Copyright (c) 2026 sanbobsan.
