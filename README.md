# OpenCode Web Minimap

A userscript for navigating messages in the local OpenCode web UI. It draws a compact rail on the left of the chat: one tick per user turn, prompt and response previews, bookmarks, and navigation via the `#message-<id>` hash.

The script works on top of OpenCode's virtual timeline, so it doesn't depend on which messages are currently mounted in the DOM: it additionally loads history through the local API.

## Requirements and tested versions

- OpenCode 2.2.6 (tested against a local server).
- Chromium 156 (headless, CDP) — tested.
- Tampermonkey/Violentmonkey — **not tested**.
- Firefox — **not tested**. The current `@match` patterns use `http://localhost:*/*` and `http://127.0.0.1:*/*`; Firefox does not support ports in match patterns, so installing it in Firefox is not guaranteed until separately verified.
- Node.js is only needed for the parser tests, not for running the script.

## Installation

1. Install Tampermonkey or Violentmonkey.
2. Open the latest release file in a browser with a userscript manager:

   ```
   https://github.com/sanbob-vault/opencode-web-minimap/releases/latest/download/opencode-web-minimap.user.js
   ```

3. Confirm the installation.
4. Open local OpenCode, e.g. `http://localhost:4096` or `http://127.0.0.1:4096`.

Updates go through the userscript manager: `@updateURL` and `@downloadURL` point to the latest release asset. The update flow has not been verified in a real Tampermonkey/Violentmonkey yet.

## Features

- Rail with one tick per user message; synthetic/idle/model-switched/compaction entries don't count as turns.
- OpenCode session tabs are isolated: prompts from neighboring tabs don't leak into the current rail.
- Hover/focus on a tick opens a popover with the prompt and a response preview.
- Click navigates to the message via `#message-<userMessageID>`; clicking again repeats the navigation.
- Bookmarks are per session and stored in `localStorage`.
- Revert is respected: turns hidden by the app are not shown.
- Light/dark theme, `prefers-reduced-motion`, `focus-visible`.
- On `pointer: coarse` the rail is hidden: 8–13 px ticks don't work for touch.

## Configuration

Settings live in `CONFIG` at the top of the userscript: rail side, offset, minimum message count, preview and cache limits.

Edits to the installed script are overwritten by updates from the manager. If you need persistent changes, fork it or keep a local copy and disable auto-updates.

## Privacy and security

- The fetch-tap only works on `localhost`/`127.0.0.1` per the current `@match`.
- On the OpenCode page the script reads responses from the local API (`/api/session/.../message`, `/api/session/:id`) and may see `Authorization` in memory, so it can hydrate history with the same auth.
- `Authorization` is only sent to the resolved/observed base of the current server and only for the current session route. It is never sent to fallback candidates or to a different server.
- On a non-OpenCode localhost page the tap is disabled after boot; before boot, on a likely session route, only in-memory buffering is allowed. Writing to `localStorage` is only possible after OpenCode is confirmed by strong DOM markers.
- If another userscript wrapped `fetch`, its wrapper is not clobbered: the script restores `fetch` only when its own wrapper is still on top.
- `localStorage` keys are `oc-qnav-turns-v2` (preview history) and `oc-qnav-bookmarks-v2` (bookmarks).
- The script sends no data anywhere; network requests go only to the current local server for hydration.

Details: [docs/architecture.md](docs/architecture.md).

## Troubleshooting

- **The rail didn't appear.** Open the DevTools console. The probe writes a single `[OpenCode Minimap] probe:` warning with the version, URL, title, and the list of missing selectors. This means OpenCode changed its DOM.
- **401 / HTML instead of JSON.** Make sure you're actually on OpenCode and the server expects the same auth. Hydration must not hit a foreign base; if the error repeats, attach the Network log and the console warning.
- **Old turns are missing.** Check whether a revert happened, and whether the 150-turns-per-session limit was hit.
- **Need to clear the cache.** Delete `oc-qnav-turns-v2` and `oc-qnav-bookmarks-v2` from this origin's localStorage.
- **After an OpenCode update nothing works.** First check the strong markers (`#oc-theme-preload-script`, `[data-opencode-mounted]`, `data-theme^="oc-"`). If they were renamed, the script safely refuses to start; a new marker is needed.

## Limitations

- Desktop-first; at 150 turns the pitch is 8 px, so a 24×24 target size is not guaranteed.
- History in storage: 150 turns per session, 30 sessions, size-capped.
- Hydration: up to 20 pages × 200 messages (4000).
- Russian UI.
- Multi-server storage scoping (`sessionStore`, bookmarks keyed by `serverKey`) is deferred; base/auth are already scoped.
- Touch/coarse pointer: the rail is hidden; there is no simplified list yet.
- Path prefix/reverse proxy has not been tested against a real server.

## Development

```bash
node --check opencode-web-minimap.user.js
node --test
```

`node --test` discovers `tests/parser.test.cjs`. On Node 24, `node --test tests/` does not accept a directory as an argument; use auto-discovery or `node --test tests/*.test.cjs`.

Parser tests need no build step: the parser block ends with a Node-only export that never triggers in the browser. The same block also tests the pure function that cleans cross-session DOM duplicates.

Automated tests cover the parser and storage cleanup. Not verified manually: Tampermonkey/Violentmonkey (install, update, focus), Firefox, a real reverse proxy/path prefix, the light theme on real backgrounds, touch/coarse pointer, undo revert, streaming, sessions with 500+ turns, `localStorage` quota.

## Documentation

- [docs/architecture.md](docs/architecture.md) — data flow, API/DOM contracts, invariants, storage.

## License

MIT. See [LICENSE](LICENSE). Copyright (c) 2026 sanbob-vault.
