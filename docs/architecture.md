# Architecture

`opencode-web-minimap.user.js` — single-file userscript без сборки. Он читает локальный OpenCode API через пассивный fetch-tap, сканирует виртуальный timeline в DOM и рисует rail с тиками сообщений. `@version` должен совпадать с `SCRIPT_VERSION`; CI это проверяет.

## Поток данных

```
window.fetch (tap)
  → parseApiItem / getApiList
  → ingestApiMessages / applySessionMeta
  → sessionStore (Map) + sessionReverts
  → schedulePersist → localStorage (oc-qnav-turns-v2)

DOM scan (bound timeline → rows)
  → extractUserTextFromRow / extractAssistantTextFromRow
  → upsertTurn (DOM-версия; API-текст имеет приоритет)
  → renderRail → ticks / popover / bookmarks
  → click → location.hash = #message-<userMessageID>
```

## Fetch-tap и API base

- Tap ставится на `document-start`. До подтверждения OpenCode на likely session-route разрешена только memory-буферизация; запись в `localStorage` — только после `scriptEnabled = true`.
- OpenCode подтверждают только сильные маркеры: `#oc-theme-preload-script`, `[data-opencode-mounted]`, `data-theme^="oc-"`. Route и title сами по себе не подтверждают.
- Если strong marker появляется позже, boot делает до 12 попыток по 250 мс. При неудаче tap выключается, memory-состояние очищается, `window.fetch` восстанавливается только если сверху всё ещё наша обёртка.
- `resolveApiBase(sessionId)` пробует: observed base текущей сессии → `apiMetaByBase` для decoded base и decoded base + `/api` → same-origin base страницы/прокси → fallback того же сервера без auth.
- Кандидат считается рабочим, только если ответ `ok`, `content-type` содержит JSON и `getApiList()` вернул массив. Если base ответил валидным JSON, другие не пробуются.
- `baseUrl` хранится целиком (scheme + host + port + path-префикс), без query/hash и завершающего `/`. `new URL(...).origin` не годится как единственный идентификатор — отрезает path-префикс.
- `Authorization` отправляется только на resolved/observed base текущего `serverScope`; fallback-кандидаты идут без auth, с `credentials: 'include'`.
- `applySessionMeta` сохраняет `revert.messageID` и `data.location.directory` по ключу с base ответа текущего сервера.

## DOM-контракт

Селекторы собраны в `SELECTORS`:

| Имя | Селектор |
|---|---|
| viewport | `[data-slot="session-timeline-scroll"] > .scroll-view__viewport[data-scrollable]` |
| viewportFallback | `[data-slot="session-timeline-scroll"] > .scroll-view__viewport`, затем `> [data-scrollable]` |
| timeline | `[data-timeline-virtual-content]` |
| rowWrapper | `[data-timeline-key]` |
| message | `[data-message-id]` |
| index | `[data-index]` |
| userText | `[data-slot="user-message-text"]`, `[data-slot="user-message-content"]`, `[data-slot="text-part-body"]` |
| assistantText | `[data-slot="text-part-body"]` |
| sessionTitle | `[data-session-title]` |
| composer | `[data-component="session-composer-dock"]` |
| bottomSpacer | `[data-timeline-row="bottom-spacer"]` |

Viewport валидируется через `getClientRects()` и размеры, без `offsetParent`, чтобы не терять fixed/transformed контейнер. Fallback — только direct child нужного slot, поэтому tool output с `data-scrollable` не подхватывается.

Открытые сессии в OpenCode живут в DOM как отдельные timeline-узлы. При переключении вкладок приложение может вставить новый `[data-timeline-virtual-content]` раньше, чем обновится URL, или наоборот. Поэтому каждый timeline-узел привязывается к `${serverScope}|${sessionId}` через `WeakMap`, а новый неизвестный узел принимается только после `timelineBindMs` стабильности. Сканируются, позиционируются и подсвечиваются строки только привязанного timeline; при рассинхронизации rail скрывается.

`ROW_TYPES` делит row types на user (`UserMessage`), assistant (`AssistantPart`), highlight (`Thinking`, `Error`, `Retry`, `TurnDivider`) и ignored (`Shell`, `Notice`, `TurnGap`, `TurnDiff`, `Activity`, `CompactionQueued`, `bottom-spacer`). Если viewport или timeline отсутствуют, rail скрывается.

Probe независимо диагностирует пропавшие селекторы: один warning на page/session-route со списком missing. Он не чинит DOM и не угадывает новые селекторы.

## Инварианты

- Один turn на user message ID.
- Assistant привязывается по `parentID`; если пользователь ещё не загружен — по ближайшему предшествующему user по `created`; иначе попадает в `pendingAssistants`.
- Revert: всё, что `messageId >= revert.messageID`, скрывается из rail (ID OpenCode лексикографически упорядочены по времени).
- Порядок: ходы с `seq` идут по времени; ходы без `seq` — по `rowIndex/top/id`. Comparator не смешивает tier, чтобы не получить нетранзитивный порядок.
- Финальный API-текст ассистента с `completed` имеет приоритет над DOM-версией; DOM может обновлять превью во время стриминга.
- Rail показывает только ходы текущей `sessionId`; закладки хранятся per session.
- DOM-скан идёт только по timeline, привязанному к текущей session-route. Строки из соседней вкладки OpenCode не могут попасть в чужой `sessionStore`.
- Message ID имеет одного авторитетного владельца — сессию, подтверждённую API (`fromApi`/`seq`). DOM-only копия в другой сессии отбрасывается, даже если успела сохраниться старой версией скрипта.
- `is-active` означает «видим на экране», а не курсор.

## Storage

`localStorage`:

| Ключ | Схема |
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

Лимиты:

- 150 ходов на сессию (`maxTurnsPerSession`);
- 30 сессий (`maxCachedSessions`), LRU по `updatedAt`;
- 2 000 000 символов на сериализованный объект;
- закладки сохраняются, даже если ход вытесняется по лимиту;
- при quota error старые сессии удаляются по одной, затем warning.

Превью в storage: user 120 символов, assistant 160. В UI: user 220, assistant 280.

При старте и при загрузке сессии из storage выполняется консервативная чистка: DOM-only ход (`fromApi:false`, `seq:null`) удаляется, если тот же message ID авторитетно подтверждён за другой сессией. Записи без подтверждения в другой сессии не трогаются.

`sessionStore`, `sessionReverts` и bookmarks пока ключуются только `sessionId`; полный storage scoping по серверу — в планах.

## Известная хрупкость

- DOM-селекторы — главный источник поломок при обновлении OpenCode; probe только диагностирует.
- Strong markers могут быть переименованы; тогда скрипт не стартует, и probe тоже не сработает — осознанный компромисс в пользу безопасности.
- Hash-навигация зависит от обработки `#message-*` в приложении; fallback через ручной scroll не возвращается без проверки.
- API base/прокси/path: observed base имеет приоритет, decoded origin — fallback. Реальный proxy/path не проверялся.
- Multi-tab localStorage: read-modify-write между вкладками может терять данные.
- Multi-server storage: `sessionStore`/bookmarks пока не scoped по серверу; возможен конфликт при копировании сессии между серверами.
