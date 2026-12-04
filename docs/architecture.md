# Architecture

`opencode-web-minimap.user.js` is a single-file userscript with no build step. It reads the local OpenCode API through a passive fetch-tap, subscribes to the server event stream, scans the virtual timeline in the DOM, and renders a rail with message ticks. `@version` must match `SCRIPT_VERSION`; CI enforces this.

## Data flow

```
window.fetch (tap)
  → GET /api/session/:id          → applySessionMeta
  → GET /api/session/:id/message  → ingestApiMessages
  → GET /api/event (SSE clone)    → handleServerEvent
  → own SSE fallback              → handleServerEvent
  → sessionStore + sessionReverts + deletedSessions
  → schedulePersist → localStorage (oc-qnav-turns-v3)

DOM scan (bound timeline → rows)
  → extractUserTextFromRow / extractAssistantTextFromRow
  → upsertTurn (DOM version; API text takes priority)
  → renderRail → ticks / popover / bookmarks
  → click → history.replaceState(#message-<userMessageID>) + popstate
  (same-hash repeat: temporary unknown message-id resets the hash, then the target)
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
- `applySessionMeta` stores `revert.messageID` and `data.location.directory` keyed by the base of the current server's response. The request start time is passed with the response: a GET/PATCH started before a newer SSE revert event cannot roll the state back.
- Message responses capture the session generation before the request. A response that arrives after a revert commit or session delete is ignored, so it cannot resurrect removed turns.

## Event stream

- The existing `GET /api/event` response is cloned and read incrementally; the app still owns and consumes the original body. No second connection is opened while the app stream is observed.
- The SSE parser handles arbitrary chunk boundaries, CRLF, comments, multi-line `data:` fields, and several events per chunk. A trailing `\r` is held until the next chunk so a split CRLF is not treated as two line breaks.
- Records are filtered by event type before `JSON.parse`; text/tool/usage deltas never allocate a payload object. Only relevant events reach the in-memory pre-boot buffer (capped at 200).
- If no app stream has been observed, the script opens its own `/api/event` stream through the resolved API base (trying every candidate base) and aborts it as soon as an app stream is tapped. A watchdog retries with exponential backoff (1 → 30 s), reset only after a stable connection (≥5 s uptime), and logs one warning per failure streak.
- Events seen before OpenCode is confirmed are buffered in memory, then replayed after `bootUi`.
- A handler error is logged once and does not kill the stream; a closed/aborted clone is cancelled and its reader lock is released.
- `server.connected` marks every known cached session stale. The current session is reconciled immediately; a background session is reconciled the next time it is opened. Reconcile retries when a hydration is already in flight and backs off on failure. DOM scans stay paused for a stale session until reconcile succeeds or a 30 s hard deadline expires.

Events handled:

| Event | Effect |
|---|---|
| `session.revert.staged` | store `{messageID, orderKey, eventAt}`; hide turns with `id >= boundary` |
| `session.revert.cleared` | drop the staged revert; hidden turns reappear from cache |
| `session.revert.committed` | drop the revert, snapshot cached turns, delete turns at or after the boundary by order key, then reconcile the post-commit history after a short delay; metadata is refreshed after that reconcile |
| `session.inbox.cancelled` | remove the tick and add a terminal tombstone so neither a stale DOM row nor an API response can revive it |
| `session.inbox.enqueued` / `delivered` / `delivery.changed` | no synthetic tick; pending prompts appear only if the app renders a user row |
| `session.deleted` | purge the session from memory and both storage keys; tombstone blocks DOM rescan |
| `session.forked` | no cache copy: the child has new IDs and is hydrated independently |

### Session actions

| Action | OpenCode side | Rail behavior |
|---|---|---|
| Normal prompt | inbox → user message | new tick once the app/API exposes the user row |
| Queue / steer / move to queue | inbox delivery state | no synthetic tick; follows the rendered user row |
| Delete queued prompt | `session.inbox.cancelled` | tick removed, tombstone blocks a stale row |
| Revert to here / Undo | staged revert | boundary and later turns hidden; cache kept |
| Redo / cancel revert | cleared revert | hidden turns reappear |
| Send after revert / compact | committed revert | boundary and later turns purged; bookmarks and pending replies dropped |
| Fork from here / `/fork` | child session with new IDs | independent history; parent unchanged; no revert/bookmark inheritance; prompt stays a draft |
| Delete session | `session.deleted` | memory, storage, bookmarks and revert purged |
| Archive / rename | metadata events | rail unchanged |
| Move session | `session.moved` | cached directory updated; rail unchanged |
| Import / export | new session / JSON | normal hydration when opened |
| Shell / skill / synthetic / model / agent / permission | non-user messages | ignored |
| Interrupt / background / compact | execution or compaction message | no turn; compact still commits a staged revert |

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
- Staged revert follows the app: everything with `messageId >= revert.messageID` is hidden from the rail. This is deliberate: OpenCode 2.2.6–2.4.x renders its timeline through `visibleTimelineMessages()` (`packages/app/src/session/timeline/controller-projection.ts`), which filters `message.id < revertMessageID`. Forked IDs are not chronological there either; matching the app matters more than “fixing” the upstream quirk in the rail. The client store's `session.revert.committed` handler is a different path: it splices local rows with `id >= to` in `solid-DT7DNceT.js`. The rail intentionally follows the server's commit order instead, so a forked session can transiently differ until the client refetches.
- Durable projectors run inside the bus transaction before `notify()`/publish (`packages/core/src/bus.ts`, `commitDurableEvent`). A session GET that starts after an SSE revert event therefore sees the committed projection; only requests started before the event need the request-time/epoch guards.
- Commit cleanup follows the server: everything at or after the boundary is deleted. The rail uses the boundary message's `time.created` as the order key (the monotonic order exposed by the API) and compares IDs only for entries without a timestamp. When the boundary order key is unknown, it is fetched by message ID; if that fails, the ID comparison is used as a last resort.
- Commit cleanup operates on a snapshot taken when the event arrives, so a prompt sent right after commit is not purged. Turns newer than the commit event timestamp are also excluded, which covers a prompt that raced into the cache. The boundary and everything after are removed from `pendingAssistants`, and orphan bookmarks are deleted.
- Committed and cancelled IDs get terminal tombstones: neither a stale DOM row nor a later API response can revive them. IDs pruned only by a reconcile get soft tombstones, which a fresh authoritative API turn may clear.
- Forked sessions copy settled history before the boundary under new IDs. Those IDs are `${forkEventID}_${seq}` without padding, so they are **not** lexicographically chronological (`..._7` sorts after `..._585`). The rail therefore never uses ID order for commit cleanup; it uses `seq`, and only compares IDs for entries without `seq`.
- The child does not inherit `revert` or bookmarks. The selected prompt is a composer draft, not a message, so it gets no tick until sent.
- Ordering: turns with `seq` sort by time; turns without `seq` sort by `rowIndex/top/id`. The comparator never mixes tiers, which would produce a non-transitive order.
- A final assistant API text with `completed` takes priority over the DOM version; the DOM may refresh the preview during streaming.
- The rail shows only turns of the current `sessionId`; bookmarks are stored per session.
- The DOM scan only walks the timeline bound to the current session route. Rows from a neighboring OpenCode tab cannot leak into someone else's `sessionStore`.
- A message ID has one authoritative owner — the session confirmed by the API (`fromApi`/`seq`). A DOM-only copy in another session is discarded, even if an older version of the script managed to save it.
- A deleted, committed or cancelled-pending message has a terminal tombstone; terminal IDs are kept for the page lifetime. A reconciled-away message has a soft tombstone, capped at 2000 most recent IDs per session. DOM rescans cannot recreate terminal IDs, and a stale API response cannot either. A fresh authoritative API message may clear a soft tombstone only.
- `is-active` means "visible on screen", not the cursor.

## Storage

`localStorage`:

| Key | Schema |
|---|---|
| `oc-qnav-turns-v3` | `{ [sessionId]: { updatedAt, items: Turn[] } }` |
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

The turns key was bumped to `v3` because older caches can contain turns deleted by a revert commit that happened before the update. The old `oc-qnav-turns-v2` key is ignored and can be removed manually.

`sessionStore`, `sessionReverts`, and bookmarks are currently keyed by `sessionId` only; full storage scoping per server is planned.

## Known fragility

- DOM selectors are the main source of breakage on OpenCode updates; the probe only diagnoses.
- Strong markers may be renamed; then the script does not start and the probe does not fire either — a deliberate trade-off for safety.
- Hash navigation depends on the app handling `#message-*`. The script writes the hash with `history.replaceState` and dispatches a synthetic `popstate` (a Solid Router contract that must be rechecked on OpenCode updates). The same-hash repeat relies on the app clearing a temporary unknown message-id before the target is re-applied. There is no retry and no manual-scroll fallback: an app-cleared target hash is treated as a rejection.
- API base/proxy/path: the observed base wins, the decoded origin is the fallback. A real proxy/path has not been tested.
- Multi-tab localStorage: read-modify-write across tabs can lose data.
- Multi-server storage: `sessionStore`/bookmarks are not yet scoped per server; copying a session between servers can conflict.
- The event stream is volatile: a slow consumer can overflow it and events during a disconnect are missed. The `server.connected` reconcile covers changes to projected history; a commit with no reconnect and no event is not detectable.
- Forked message ID ordering is an upstream quirk. Staged revert intentionally matches the app's ID comparison, while commit cleanup matches the server's `seq` semantics; in a fork with a staged revert these can disagree.

## Development and testing

```bash
node --check opencode-web-minimap.user.js
node --test
```

`node --test` discovers `tests/parser.test.cjs`. On Node 24, `node --test tests/` does not accept a directory as an argument; use auto-discovery or `node --test tests/*.test.cjs`.

The README demo (`docs/demo.gif`) is a recording of the real script in the real web UI, produced from a scratch OpenCode server and a seeded synthetic session: `sh scripts/demo/serve.sh` → `node scripts/demo/seed.mjs <sessionId>` → `node scripts/demo/record.mjs <sessionId>` → `FRAMES=/tmp/opencode/demo-live-frames sh scripts/demo/encode.sh`. Needs Chromium at `/usr/bin/chromium`, `ffmpeg` and `gifsicle`. The page is never modified while recording: the drawn cursor (headless pointers are not captured) is the only overlay, and every interaction is a real event.

Parser tests need no build step: the parser block ends with a Node-only export that never triggers in the browser. The tests cover the parser, SSE chunk/CRLF handling, SSE prefiltering, storage cleanup, commit planning for forked IDs, cutoff preservation, DOM-scan hold gating, reconcile delay bounds, SSE backoff, and the pure function that cleans cross-session DOM duplicates.
