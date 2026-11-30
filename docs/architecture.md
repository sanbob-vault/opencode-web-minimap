# Architecture

`opencode-web-minimap.user.js` — single-file userscript без сборки. Он читает локальный OpenCode API через пассивный fetch-tap, дополнительно сканирует виртуальный timeline в DOM и рисует rail с тиками сообщений.

Текущая версия в `@version`: 2.1.0 (release bump не делался). `SCRIPT_VERSION` в скрипте должен совпадать с `@version`; CI проверяет это.

## Поток данных

```
window.fetch (tap)
  → parseApiItem / getApiList
  → ingestApiMessages / applySessionMeta
  → sessionStore (Map) + sessionReverts
  → schedulePersist → localStorage (oc-qnav-turns-v2)

DOM scan (viewport → timeline → rows)
  → extractUserTextFromRow / extractAssistantTextFromRow
  → upsertTurn (DOM-версия; API-текст имеет приоритет)
  → renderRail → ticks / popover / bookmarks
  → click / Alt+↑↓ → location.hash = #message-<userMessageID>
```

### Fetch-tap

- Устанавливается на `document-start`; `@run-at document-start` обязателен.
- `nativeFetch` — безопасно полученный bind исходного `window.fetch`; `tappedFetch` — наша обёртка; `tapInstalled` — обёртка реально установлена; `tapEnabled` — tap разрешён; `scriptEnabled` — OpenCode подтверждён.
- `shouldTap() = tapEnabled && (scriptEnabled || isLikelyOpenCodeRoute())`.
- На likely session-route до подтверждения разрешена только memory-буферизация. Запись в `localStorage` возможна только после `scriptEnabled = true`.
- `isOpenCodePage()` использует только сильные маркеры: `#oc-theme-preload-script`, `[data-opencode-mounted]`, `documentElement.dataset.theme` с префиксом `oc-`. Title и `data-color-scheme` не подтверждают OpenCode; route сам по себе тоже не подтверждает.
- Если strong marker появляется на session-route позже, boot делает до 12 попыток по 250 мс. После неудачи tap выключается, memory-состояние очищается, `window.fetch` восстанавливается только если там всё ещё наша обёртка. Чужая обёртка поверх нашей остаётся, а наш tap становится инертным.
- Если `window.fetch` перезаписать нельзя, UI всё равно стартует: DOM-скан и гидратация идут через `nativeFetch`.
- Ответы читаются только при `tapEnabled && shouldTap()`, в том числе повторно в `promise.then`, чтобы не читать данные после отключения.

### API base и метаданные

`serverScope` — raw `serverKey` из `/server/<key>/...` или `location.origin`, если ключа нет.

| Структура | Ключ | Значение |
|---|---|---|
| `apiMetaByBase` | `${serverScope}|${baseUrl}` | `{baseUrl, origin, apiPrefix, directory, auth, updatedAt}` |
| `sessionApiBase` | `${serverScope}|${sessionId}` | фактический `baseUrl` текущей сессии |
| `sessionMetaByKey` | `${serverScope}|${baseUrl}|${sessionId}` | `{directory, updatedAt}` из `session.get` |

`baseUrl` хранится целиком: scheme + host + port + path-префикс, без query/hash и без завершающего `/`. `origin` — только группировка. `new URL(value).origin` не используется как единственный идентификатор, потому что отрезает path-префикс.

`isBaseForCurrentServer(baseUrl, decodedServerUrl, pageOrigin)`:

- origin должен совпадать с `pageOrigin` (same-origin proxy) или с decoded server URL;
- path сверяется по границе сегмента с decoded path (`/opencode` не пропускает `/opencodeX`);
- same-origin page proxy допускает path-префикс.

`resolveApiBase(sessionId)` возвращает `{baseUrl, auth, directory, candidates}` и пробует кандидаты в порядке:

1. observed base текущей сессии из `sessionApiBase` (высший приоритет);
2. `apiMetaByBase` для decoded base и decoded base + `/api`;
3. same-origin base страницы/прокси: `location.origin + '/api'`, затем `location.origin`;
4. fallback-кандидаты того же сервера без auth: decoded base + `/api`, decoded base, page origin + `/api`, page origin.

Кандидат считается рабочим только если ответ `ok`, `content-type` содержит JSON и `getApiList()` вернул массив. Если base ответил валидным JSON, другие base не пробуются; при неполной пагинации срабатывает retry/cooldown.

`rememberRequestBase` запоминает base/auth/directory только для текущей session-route. Фоновые запросы других сессий не перетирают base/auth текущей. `Authorization` отправляется только на resolved/observed base текущего `serverScope`; fallback-кандидаты идут без auth, с `credentials: 'include'`.

`applySessionMeta(sessionId, payload, responseBaseUrl)` принимает base ответа, сохраняет `revert.messageID` и `data.location.directory`, но только для base текущего сервера. Directory при гидратации берётся по ключу с конкретным base, а не от другого сервера.

`hydratedSessions`, `hydrateInFlight`, `hydrationFailures` ключуются `${serverScope}|${sessionId}`, чтобы параллельные попытки разных кандидатов не создавали несколько гидратаций одной сессии. `sessionStore`, `sessionReverts` и bookmarks пока ключуются только `sessionId`; полный storage scoping — P3.

### DOM-контракт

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

Viewport валидируется через `getClientRects()`, размеры и `scrollHeight/clientHeight`, без `offsetParent`, чтобы не терять fixed/transformed контейнер. Fallback — только direct child нужного slot, поэтому tool output с `data-scrollable` не подхватывается.

`ROW_TYPES` делит row types на user (`UserMessage`), assistant (`AssistantPart`), highlight (`Thinking`, `Error`, `Retry`, `TurnDivider`) и ignored (`Shell`, `Notice`, `TurnGap`, `TurnDiff`, `Activity`, `CompactionQueued`, `bottom-spacer`).

Если viewport или timeline отсутствуют, rail скрывается. Probe при этом независимо диагностирует поломку.

### Инварианты

- Один turn на user message ID.
- Assistant привязывается по `parentID`; если пользователь ещё не загружен — по ближайшему предшествующему user по `created`; иначе попадает в `pendingAssistants`.
- Revert: всё, что `messageId >= revert.messageID`, скрывается из rail (ID OpenCode лексикографически упорядочены по времени).
- Порядок: ходы с `seq` идут по времени; ходы без `seq` — по `rowIndex/top/id`. Comparator не смешивает tier, чтобы не получить нетранзитивный порядок.
- Финальный API-текст ассистента с `completed` имеет приоритет над DOM-версией; DOM может обновлять превью во время стриминга.
- Rail показывает только ходы текущей `sessionId`; закладки хранятся per session.
- Hotkey cursor (`cursorTurnId`) ставится кликом/focus/навигацией и сбрасывается при смене сессии. `is-active` означает «видим на экране», а не курсор.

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

## Probe

Независимый probe запускается после подтверждения OpenCode:

- из `boot` (через `resetProbe`) и при смене session-route;
- через 2.5 с grace-period или раньше (0.8 с), если rows уже появились;
- проверяет отдельно viewport, timeline, rowWrapper, message, composer, bottom-spacer;
- warning один на page/session-route, с `SCRIPT_VERSION`, `location.href`, `document.title` и списком missing;
- пустая сессия (composer + bottom-spacer, без rows) даёт максимум один `console.info`, не warning;
- отсутствие composer — `console.info`, не warning;
- probe не чинит DOM и не пытается угадать новые селекторы.

## Известная хрупкость

- DOM-селекторы — главный источник поломок при обновлении OpenCode; probe только диагностирует.
- Strong markers могут быть переименованы; тогда скрипт не стартует, и probe тоже не сработает. Это осознанный компромисс в пользу безопасности.
- Hash-навигация зависит от обработки `#message-*` в приложении; fallback через ручной scroll по виртуальному списку не возвращается без проверки.
- API base/прокси/path: observed base имеет приоритет, decoded origin — fallback. Реальный proxy/path не проверялся.
- Гидратация ограничена 20 страницами × 200 сообщений (4000); более длинные сессии обрезаются.
- Multi-tab localStorage: read-modify-write между вкладками может терять данные.
- Multi-server storage: `sessionStore`/bookmarks пока не scoped по серверу; возможен конфликт при импорте/копировании сессии между серверами.
- Desktop-first: при 150 ходах pitch 8px, target size 24×24 не обещается; на `pointer: coarse` rail скрывается.

## Тесты и история

- Parser-тесты: `tests/parser.test.cjs`, запуск `node --test` (Node-only export в конце parser-блока, без сборки).
- Browser smoke и acceptance: [testing.md](testing.md).
- Network facts: [network-facts.md](network-facts.md).
- Старый план доступен только из истории: `git show fc126f0^:docs/plan.md`; файл специально не восстановлен как актуальная документация.
