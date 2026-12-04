<div align="center">

# OpenCode Web Minimap

**A message minimap for the local OpenCode web UI — one tick per user turn on a slim rail beside the chat.**

Hover a tick to preview the prompt and the reply, click to jump to the message, bookmark to keep it at hand.

*Unofficial community project, not affiliated with OpenCode.*

[![Version](https://img.shields.io/badge/userscript-v2.4.4-4c8ddc)](https://github.com/sanbob-vault/opencode-web-minimap/releases)
[![License](https://img.shields.io/badge/license-MIT-3fb950)](LICENSE)
[![OpenCode](https://img.shields.io/badge/OpenCode-2.2.6%2B-c7a4f5)](https://opencode.ai)
[![Browsers](https://img.shields.io/badge/browsers-Chromium%20%C2%B7%20Firefox-f5a623)](#requirements)
[![Manager](https://img.shields.io/badge/Tampermonkey%20%7C%20Violentmonkey-required-e05d44)](#installation)

<img src="docs/demo.gif" width="960" alt="OpenCode web UI with the minimap rail on the left: the cursor hovers a tick, a popover previews the prompt and the reply, and a click jumps the chat to that message" />

*The rail sits in the left gutter of the chat — one tick per user turn. Hovering a tick previews the prompt and the reply; clicking jumps to the message.*

</div>

## How it works

A userscript for navigating messages in the local OpenCode web UI. It draws a compact rail on the side of the chat: one tick per user turn, prompt and response previews, bookmarks, and navigation via the `#message-<id>` hash.

History is loaded from the local API, so the rail works with long sessions regardless of which messages are currently mounted on screen.

> OpenCode can already move between messages on its own: **Jump to message** (`Ctrl+Alt+G`, `⌘⌥G`) opens a searchable list of sent prompts, and **Previous message** / **Next message** (`Ctrl+Alt+[` / `Ctrl+Alt+]`, `⌘⌥[` / `⌘⌥]` on macOS) step through user turns. The command palette (`Ctrl+K`, `⌘K`) lists these alongside Undo, Redo and Fork, and every shortcut is remappable in Settings → Shortcuts. The minimap adds the visual rail, previews and bookmarks on top — it does not replace any of this.

## Features

**Navigation**

- Rail with one tick per user message; synthetic, idle, model-switched and compaction entries don't count as turns.
- Hovering or focusing a tick opens a popover with the prompt and a response preview.
- Clicking a tick writes `#message-<userMessageID>` via `history.replaceState` and dispatches `popstate`, so the app performs the scroll; the highlight appears once the message is actually visible. Clicking again re-highlights the turn and restores the position if it was scrolled away.
- Bookmarks are per session and stored in `localStorage`.

**Session awareness**

- OpenCode session tabs are isolated: prompts from neighboring tabs don't leak into the current rail.
- Revert is live: staging, cancelling (`Redo`) and committing (`Undo` / sending a prompt) are picked up from the server event stream without a reload. Committed turns are removed from the cache, their bookmarks and pending replies are dropped.
- Fork is live too: the child session gets its own tick history and does not inherit the parent's revert or bookmarks; the prompt it was forked from stays a composer draft until sent.
- Deleting a session removes its rail cache and bookmarks; cancelling a queued prompt removes its tick.

**Robustness**

- After a reconnect, cached sessions are marked stale and reconciled from the API when opened again; terminal tombstones stop deleted turns from coming back.
- If OpenCode changes its DOM, the script safely refuses to start and reports what is missing (see [Troubleshooting](#troubleshooting)).

**Interface**

- Light/dark theme, `prefers-reduced-motion`, and `focus-visible` support.
- On `pointer: coarse` the rail is hidden: 8–13 px ticks don't work for touch.

## Requirements

- OpenCode 2.2.6+ with a local server.
- A Chromium-based browser or Firefox. Tampermonkey and Violentmonkey do their own pattern matching, so `localhost` URLs with ports work in both.
- Tampermonkey or Violentmonkey.

## Installation

1. Install Tampermonkey or Violentmonkey.
2. Open the latest release file in a browser with a userscript manager:

   ```
   https://github.com/sanbob-vault/opencode-web-minimap/releases/latest/download/opencode-web-minimap.user.js
   ```

3. Confirm the installation.
4. Open local OpenCode, e.g. `http://localhost:4096` or `http://127.0.0.1:4096`.

## Configuration

Settings live in `CONFIG` at the top of the userscript:

| Key | Default | Purpose |
| --- | --- | --- |
| `side` | `'left'` | Rail side relative to the chat area: `'left'` or `'right'`. |
| `offsetX` | `4` | Gap from the chat edge, px. |
| `minMessages` | `1` | Minimum number of messages for the rail to show. |
| `verifyPollMs` | `200` | Polling step when verifying visibility after a hash jump. |
| `verifyTimeoutMs` | `6000` | Maximum time to wait for history and scrolling after a hash jump. |
| `timelineBindMs` | `180` | Stabilization delay before binding a new timeline to a session. |
| `maxCachedSessions` | `30` | Maximum number of sessions kept in `localStorage`. |
| `userPreviewLimit` | `220` | Characters kept from a prompt for the preview. |
| `assistantPreviewLimit` | `280` | Characters kept from a reply for the preview. |

Edits to the installed script are overwritten by updates from the manager. If you need persistent changes, fork it or keep a local copy and disable auto-updates.

## Privacy

- Works only on `localhost`/`127.0.0.1`.
- Sends no data anywhere: requests go only to the current local OpenCode server, using the same auth as the page.
- Stores previews and bookmarks in `localStorage` under `oc-qnav-turns-v3` and `oc-qnav-bookmarks-v2`.

## Troubleshooting

<details>
<summary><strong>The rail didn't appear.</strong></summary>

Open the DevTools console. The probe writes a single `[OpenCode Minimap] probe:` warning with the version, URL, title, and the list of missing selectors. This means OpenCode changed its DOM.
</details>

<details>
<summary><strong>401 / HTML instead of JSON.</strong></summary>

Make sure you're actually on OpenCode and the server expects the same auth.
</details>

<details>
<summary><strong>Old turns are missing or stale.</strong></summary>

Check whether a revert was committed and whether the 150-turns-per-session limit was hit. To reset stored data, delete `oc-qnav-turns-v3` and `oc-qnav-bookmarks-v2` from this origin's localStorage.
</details>

<details>
<summary><strong>The rail stops updating after a revert.</strong></summary>

Check the console for the fetch-tap warning. The script needs the `/api/event` stream; when it cannot tap the app's stream it opens its own. A reconnect triggers a full reconcile of the current session.
</details>

<details>
<summary><strong>After an OpenCode update nothing works.</strong></summary>

OpenCode may have changed its DOM or startup markers; the script safely refuses to start until they are updated. Check the console warning.
</details>

## Limitations

- Desktop-first; at 150 turns the pitch is 8 px, so a 24×24 target size is not guaranteed.
- Stored history is limited to 150 turns per session and 30 sessions.
- Touch/coarse pointer: the rail is hidden; there is no simplified list yet.
- Navigation uses `history.replaceState`: Back/Forward do not step through messages. If the app rejects the target (for example, after a revert), it clears the hash; the script neither retries nor scrolls manually.

## Documentation

- [docs/architecture.md](docs/architecture.md) — data flow, API/DOM contracts, invariants, storage, development.

## License

MIT. See [LICENSE](LICENSE). Copyright (c) 2026 sanbobsan.
