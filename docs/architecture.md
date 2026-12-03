# Architecture

`opencode-web-minimap.user.js` is a single-file userscript with no build step. It reads the local OpenCode API through a passive fetch-tap, scans the virtual timeline in the DOM, and renders a rail with message ticks. `@version` must match `SCRIPT_VERSION`; CI enforces this.

## Data flow

```
window.fetch (tap)
  → parseApiItem / getApiList
  → ingestApiMessages / applySessionMeta
  → sessionStore (Map) + sessionReverts
  → schedulePersist → localStorage (oc-qnav-turns-v2)

DOM scan (bound timeline → rows)
  → extractUserTextFromRow / extractAssistantTextFromRow
  → upsertTurn (DOM version; API text takes priority)
  → renderRail → ticks / popover / bookmarks
  → click → location.hash = #message-<userMessageID>
```

## Fetch-tap and API base

- The tap is installed only on `localhost`/`127.0.0.1` per `@match`.
- The script sends no data to third parties: all requests go only to the current local server, for hydration.
- The tap is installed at `document-start`. Until OpenCode is confirmed, on a likely session route only in-memory buffering is allowed; writing to `localStorage` happens only after `scriptEnabled = true`.
- OpenCode is confirmed only by strong markers: `#oc-theme-preload-script`, `[data-opencode-mounted]`, `data-theme^="oc-"`. Route and title alone do not confirm.
- If a strong marker appears later, boot retries up to 12 times every 250 ms. On failure the tap is disabled, in-memory state is cleared, and `window.fetch` is restored only when our wrapper is still on top.
- `resolveApiBase(sessionId)` tries: the observed base of the current session → `apiMetaByBase` for the decoded base and the decoded base + `/api` → the same-origin base of the page/proxy → a fallback on the same server without auth.
- A candidate counts as working only if the response is `ok`, the `content-type` contains JSON, and `getApiList()` returned an array. If a base answered with valid JSON, the others are not tried.
- `baseUrl` is stored in full (scheme + host + port + path prefix), without query/hash or a trailing `/`. `new URL(...).origin` is not sufficient as the sole identifier — it strips the path prefix.
- `Authorization` is sent only to the resolved/observed base of the current `serverScope`; fallback candidates go without auth, with `credentials: 'include'`.
- `applySessionMeta` stores `revert.messageID` and `data.location.directory` keyed by the base of the current server's response.

## DOM contract

Selectors are collected in `SELECTORS`:

| Name | Selector |
|---|---|
| viewport | `[data-slot="session-timeline-scroll"] > .scroll-view__viewport[data-scrollable]` |
| viewportFallback | `[data-slot="session-timeline-scroll"] > .scroll-view__viewport`, then `> [data-scrollable]` |
| timeline | `[data-timeline-virtual-content]` |
| rowWrapper | `[data-timeline-key]` |
| message | `[data-message-id]` |
| index | `[data-index]` |
| userText | `[data-slot="user-message-text"]`, `[data-slot="user-message-content"]`, `[data-slot="text-part-body"]` |
| assistantText | `[data-slot="text-part-body"]` |
| sessionTitle | `[data-session-title]` |
| composer | `[data-component="session-composer-dock"]` |
| bottomSpacer | `[data-timeline-row="bottom-spacer"]` |

The viewport is validated via `getClientRects()` and dimensions, not `offsetParent`, so fixed/transformed containers are not lost. The fallback only matches a direct child of the required slot, so tool output with `data-scrollable` is not picked up.

Open sessions in OpenCode live in the DOM as separate timeline nodes. When switching tabs, the app may insert a new `[data-timeline-virtual-content]` before the URL updates, or vice versa. Therefore each timeline node is bound to `${serverScope}|${sessionId}` via a `WeakMap`, and a new unknown node is accepted only after `timelineBindMs` of stability. Rows are scanned, positioned, and highlighted only for the bound timeline; on a mismatch the rail is hidden.

`ROW_TYPES` groups row types into user (`UserMessage`), assistant (`AssistantPart`), highlight (`Thinking`, `Error`, `Retry`, `TurnDivider`), and ignored (`Shell`, `Notice`, `TurnGap`, `TurnDiff`, `Activity`, `CompactionQueued`, `bottom-spacer`). If the viewport or timeline is missing, the rail is hidden.

The probe independently diagnoses missing selectors: one warning per page/session route listing what's missing. It does not patch the DOM and does not guess new selectors.

## Invariants

- One turn per user message ID.
- An assistant message is attached by `parentID`; if the user message is not loaded yet — by the closest preceding user message by `created`; otherwise it lands in `pendingAssistants`.
- Revert: everything with `messageId >= revert.messageID` is hidden from the rail (OpenCode IDs sort lexicographically by time).
- Ordering: turns with `seq` sort by time; turns without `seq` sort by `rowIndex/top/id`. The comparator never mixes tiers, which would produce a non-transitive order.
- A final assistant API text with `completed` takes priority over the DOM version; the DOM may refresh the preview during streaming.
- The rail shows only turns of the current `sessionId`; bookmarks are stored per session.
- The DOM scan only walks the timeline bound to the current session route. Rows from a neighboring OpenCode tab cannot leak into someone else's `sessionStore`.
- A message ID has one authoritative owner — the session confirmed by the API (`fromApi`/`seq`). A DOM-only copy in another session is discarded, even if an older version of the script managed to save it.
- `is-active` means "visible on screen", not the cursor.

## Storage

`localStorage`:

| Key | Schema |
|---|---|
| `oc-qnav-turns-v2` | `{ [sessionId]: { updatedAt, items: Turn[] } }` |
| `oc-qnav-bookmarks-v2` | `{ [sessionId]: string[] }` |

`Turn`:

```js
{
  id, seq, assistantSeq, assistantCompleted,
  rowIndex, top,
  userText, assistantText,
  fromApi, assistantFromApi
}
```

Limits:

- 150 turns per session (`maxTurnsPerSession`);
- 30 sessions (`maxCachedSessions`), LRU by `updatedAt`;
- 2,000,000 characters for the serialized object;
- bookmarks are kept even when a turn is evicted by a limit;
- on a quota error, oldest sessions are dropped one at a time, then a warning.

Preview lengths in storage: user 120 chars, assistant 160. In the UI: user 220, assistant 280.

At startup and when loading a session from storage, a conservative cleanup runs: a DOM-only turn (`fromApi:false`, `seq:null`) is deleted if the same message ID is authoritatively confirmed for a different session. Entries without confirmation in another session are left alone.

`sessionStore`, `sessionReverts`, and bookmarks are currently keyed by `sessionId` only; full storage scoping per server is planned.

## Known fragility

- DOM selectors are the main source of breakage on OpenCode updates; the probe only diagnoses.
- Strong markers may be renamed; then the script does not start and the probe does not fire either — a deliberate trade-off for safety.
- Hash navigation depends on the app handling `#message-*`; there is no manual-scroll fallback without verification.
- API base/proxy/path: the observed base wins, the decoded origin is the fallback. A real proxy/path has not been tested.
- Multi-tab localStorage: read-modify-write across tabs can lose data.
- Multi-server storage: `sessionStore`/bookmarks are not yet scoped per server; copying a session between servers can conflict.

## Development and testing

```bash
node --check opencode-web-minimap.user.js
node --test
```

`node --test` discovers `tests/parser.test.cjs`. On Node 24, `node --test tests/` does not accept a directory as an argument; use auto-discovery or `node --test tests/*.test.cjs`.

Parser tests need no build step: the parser block ends with a Node-only export that never triggers in the browser. The tests cover the parser and storage cleanup, including the pure function that cleans cross-session DOM duplicates.
