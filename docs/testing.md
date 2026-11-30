# Testing

Статус: baseline 2.1.0 снят автоматизированно в Chromium через CDP. Tampermonkey/Violentmonkey и Firefox не проверялись.

## Окружение baseline

| Параметр | Значение |
|---|---|
| Дата | 2026-11-30 |
| ОС | Linux, Debian 13 (headless Chromium) |
| OpenCode | 2.2.6 (`opencode --version`) |
| Сервер | `http://127.0.0.1:49374`, Basic auth включена |
| Userscript | 2.1.0, commit `fc126f0` |
| Node | v24.22.2 |
| Браузер | Chromium 156.0.8078.73, headless, запуск через DevTools Protocol |
| Менеджер userscript | не установлен: Tampermonkey и Violentmonkey — `not run` |
| Firefox | `not run` |

Скрипт внедрялся через `Page.addScriptToEvaluateOnNewDocument`, то есть в момент `document-start`, как при `@run-at document-start`. Это проверяет код скрипта, но не установку, обновление и поведение конкретного менеджера userscript.

## Как снимался baseline

- Реальный OpenCode: сессия `ses_dd30c598affeUqZY2xaKGs52G4` и сессия с revert `ses_dd4489a44ffew3rLg5EDJvc0FR`.
- Mock OpenCode: локальная страница с сильными маркерами (`#oc-theme-preload-script`, `[data-opencode-mounted]`, `data-theme="oc-mock"`), viewport/timeline/composer и 5 ходами; API отвечал JSON.
- Mock «чужой localhost»: страница без маркеров OpenCode, title `Foreign App`, route `/session/ses_test1234567890`, своя fetch-обёртка и запрос `/session/ses_test1234567890/message` с `Authorization` и `X-OpenCode-Directory`.
- Перед сценариями очищался `localStorage` соответствующего origin; в foreign-сценарий предварительно записывался sentinel `oc-qnav-turns-v2`, чтобы отличить новую запись от старой.

## Baseline 2.1.0: результаты

| # | Сценарий | Ожидание | Факт 2.1.0 | Статус |
|---|---|---|---|---|
| 1 | Чужой localhost с route `/session/ses_test...`, своей fetch-обёрткой и запросом `/session/ses_test.../message` | Tap выключен; чужая обёртка цела; нет новых записей `oc-qnav-*` | `localStorage` получил новую сессию `ses_test1234567890`; запись `oc-qnav-turns-v2` произошла до `DOMContentLoaded`; `window.fetch.__foreign === false` — обёртка затёрта | **FAIL** |
| 2 | Открыть сессию OpenCode | Rail появился; тиков = числу user-сообщений без synthetic/idle | Mock: 5 тиков на 5 ходов, rail видим. Реальная сессия: 1 тик на 1 user-сообщение | PASS |
| 3 | Hover/focus тика | Поповер с правильным промптом и превью ответа | Popover открывается по focus, но при переводе фокуса между тиками `focusout` закрывает его через 150 мс. Тема и текст в открытом состоянии корректны | **FAIL (новый дефект, P1)** |
| 4 | Клик по дальнему старому тику | URL получает `#message-<id>`, приложение скроллит | Клик по тику 3 выставил `#message-msg_mock_03`; mock-приложение проскроллило | PASS (mock) |
| 5 | Повторный клик по тому же тику | Скролл повторяется | Hash снят и восстановлен; `hashchange` сработал дважды | PASS (mock) |
| 6 | `Alt+↓/↑` без активного хода | Вниз → первый, вверх → последний | Первый `Alt+↓` ушёл на `#message-msg_mock_02` вместо `01` | **FAIL** |
| 7 | Клик по ходу N, затем `Alt+↓/↑` | N+1 / N−1 | После клика по 3 `Alt+↓` остался на 3, `Alt+↑` ушёл на 1 | **FAIL** |
| 8 | `Alt+↓` в composer/редакторе и при dialog | Не перехватывается | Статически проверено в коде; в браузере не прогонялось | not run |
| 9 | Tab до тика; новое сообщение/перестройка | Фокус остаётся на том же/ближайшем ходе | После добавления нового хода `document.activeElement === body` | **FAIL** |
| 10 | `B` на тике | Закладка переключается, `aria-pressed`, reload | В 2.1.0 горячей клавиши нет | not implemented |
| 11 | `Esc` | Поповер закрывается | Из-за дефекта focusout поповер уже закрыт до проверки; отдельно не подтверждено | not run |
| 12 | Смена сессии | Только ходы текущей сессии; закладки не смешиваются | В браузере не прогонялось | not run |
| 13 | Смена сервера (два пароля/директории) | Нет чужого Authorization | Двух реальных серверов не было | not run |
| 14 | Revert + reload | Скрытые ходы не появляются; undo возвращает | Реальная сессия с revert: 4 user-сообщения, revert на 4-м; после reload rail показал 3 тика. Undo revert не проверялся | PASS для reload; undo — not run |
| 15 | Стриминг ответа | Превью обновляется, финальный API-текст не затирается | В браузере не прогонялось | not run |
| 16 | Сессия 200+ сообщений | Гидратация проходит страницы; старые ходы в rail | Mock 200 ходов: rail 200 тиков, pitch 8px, rail скроллится. Реальная сессия 500+ не проверялась | PASS (mock 200); 500+ — not run |
| 17 | Сессия 500+ ходов | Скролл/hover без заметных лагов | Не проверялось | not run |
| 18 | API 401/404/HTML/timeout | Сессия не hydrated; rail работает по DOM | Mock API 500: rail показал 5 тиков из DOM, спама warning не было | PASS (mock) |
| 19 | Переполнение localStorage | Нет падения, warning, старые сессии вытесняются | Не проверялось | not run |
| 20 | Light/dark тема | Контраст тиков/поповера; focus-visible виден | Проверялась только тёмная mock-тема | not run |
| 21 | Reduced motion + coarse pointer | Нет волны/вспышек; touch задокументирован | Не проверялось | not run |
| 22 | Переименовать `data-slot`/`data-timeline-virtual-content` при отсутствии строк | Одно предупреждение probe; rail скрыт | Rail скрыт (`display:none`, 0 тиков), но warning отсутствует | **FAIL** |
| 23 | Deep link `#message-<id>` при незагруженной истории | Приложение догружает и скроллит | Реальный target смонтирован, но выбранный id был самым старым и уже на верху (`scrollTop=0`); сценарий нельзя считать проверенным | not run |
| 24 | Заголовок/тема появились позже | Boot retry на session-route; route не подтверждает | Не проверялось | not run |
| 25 | Сервер с path-префиксом/прокси | Гидратация использует фактический base | Mock с `/opencode/api`: 5 тиков, данные загрузились. Реальный прокси/path не воспроизводился | partial; real — not run |
| 26 | Пустая сессия | Probe не даёт ложный warning | 0 тиков, rail скрыт, warning нет. Проверялся baseline без probe | PASS для baseline |
| 27 | Переименовать `data-message-id` при наличии строк | Probe предупреждает | Probe в 2.1.0 нет | not implemented |
| 28 | Данные пришли до подтверждения boot | Буфер в памяти, сохранение после boot; `persistTimer` не залипает | В baseline storage-write происходил до `DOMContentLoaded` (foreign-сценарий); отдельный OpenCode pre-boot сценарий требует повторного прогона | **FAIL/partial** |
| 29 | Одинаковый `sessionId` на двух серверах | Нет base/auth сервера A на B | Не проверялось | not run |
| 30 | Переименовать `data-timeline-key` при наличии сообщений | Probe предупреждает | Probe в 2.1.0 нет | not implemented |
| 31 | Два сервера за одним proxy origin/base | Authorization/directory не смешиваются | Не проверялось | not run |

## Network facts (реальный OpenCode 2.2.6)

Подробнее: [network-facts.md](network-facts.md).

- API-запросы шли на `location.origin`, path `/api/...`; decoded origin из `serverKey` совпал с фактическим.
- Каждый API-запрос содержал `Authorization: Basic ...`; header виден fetch-tap в `Request`/`init.headers`.
- Directory передавалась query-параметром `location[directory]`; заголовок `x-opencode-directory` не использовался.
- `GET /api/session/:id` вернул `data.location.directory`; текущий `applySessionMeta` это поле не сохраняет.
- Path-префикс/прокси на реальном сервере не воспроизводился: `unverified`.

## Новые дефекты, найденные baseline

1. **P1 (a11y):** `rail` focusout закрывает поповер при переводе фокуса между тиками, потому что `relatedTarget` внутри rail не игнорируется. Исправляется вместе с P1-1.
2. **P1 (probe):** при отсутствии viewport/timeline нет диагностического warning. Это и было целью P1-2.
3. **P0 (известно из плана):** foreign-page пишет в localStorage и затирает чужую fetch-обёртку; hotkey cursor; persist до boot.

## Что ещё нужно прогнать после реализации

- Повторить baseline-сценарии на новой версии в Tampermonkey/Violentmonkey (Chromium) и Firefox.
- Проверить два реальных сервера с разными паролями/directory, включая path-префикс/прокси.
- Проверить светлую тему, контраст, `prefers-reduced-motion`, coarse pointer.
- Проверить undo revert и глубокую ссылку на старый ход.
- Проверить установку/обновление с 2.1.0 на release-версию.
