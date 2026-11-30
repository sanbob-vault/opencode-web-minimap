# Testing

Статус: baseline 2.1.0 и acceptance текущей ветки сняты автоматизированно в Chromium через CDP. Версия поднята до 2.2.0; тег, release asset и обновление через менеджер userscript не проверялись. Tampermonkey/Violentmonkey и Firefox не проверялись.

## Окружение

| Параметр | Значение |
|---|---|
| Дата | 2026-11-30 |
| ОС | Linux, Debian 13 (headless Chromium) |
| OpenCode | 2.2.6 (`opencode --version`) |
| Сервер | `http://127.0.0.1:49374`, Basic auth включена |
| Node | v24.22.2 |
| Браузер | Chromium 156.0.8078.73, headless, запуск через DevTools Protocol |
| Userscript baseline | 2.1.0, commit `fc126f0` |
| Менеджер userscript | не установлен: Tampermonkey и Violentmonkey — `not run` |
| Firefox | `not run` |

Скрипт внедрялся через `Page.addScriptToEvaluateOnNewDocument`, то есть в момент `document-start`, как при `@run-at document-start`. Фокус эмулировался через `Emulation.setFocusEmulationEnabled`. Это проверяет код скрипта, но не установку, обновление и поведение конкретного менеджера userscript.

## Как снимались результаты

- Реальный OpenCode: сессии `ses_dd30c598affeUqZY2xaKGs52G4`, `ses_dd3b79f02ffez6S8H9lOiHUDu8` и сессия с revert `ses_dd4489a44ffew3rLg5EDJvc0FR`.
- Mock OpenCode: локальная страница с сильными маркерами (`#oc-theme-preload-script`, `[data-opencode-mounted]`, `data-theme="oc-mock"`), viewport/timeline/composer и 5 ходами; API отвечал JSON.
- Mock «чужой localhost»: страница без маркеров OpenCode, title `Foreign App`, route `/session/ses_test1234567890`, своя fetch-обёртка и запрос `/session/ses_test1234567890/message` с `Authorization` и `X-OpenCode-Directory`.
- Mock с path-префиксом: `/opencode/server/<key>/session/...`, API base `/opencode/api`.
- Mock с двумя server scope на одном origin: тот же `sessionId`, разные `serverKey`, разные `Authorization`.
- Mock с поздним strong marker: маркеры появлялись через 1 с после `DOMContentLoaded`.
- Mock с данными до boot: `DOMContentLoaded`-listener для `boot` перехватывался и вызывался вручную после прихода API-ответа.
- Mock с поломкой селекторов: `break=viewport|timeline|message|key|rowtype|composer`.
- Перед сценариями очищался `localStorage` соответствующего origin; в foreign-сценарий предварительно записывался sentinel `oc-qnav-turns-v2`, чтобы отличить новую запись от старой.

## Baseline 2.1.0

| # | Сценарий | Ожидание | Факт 2.1.0 | Статус |
|---|---|---|---|---|
| 1 | Чужой localhost с route `/session/ses_test...`, своей fetch-обёрткой и запросом `/session/ses_test.../message` | Tap выключен; чужая обёртка цела; нет новых записей `oc-qnav-*` | `localStorage` получил новую сессию `ses_test1234567890`; запись `oc-qnav-turns-v2` произошла до `DOMContentLoaded`; `window.fetch.__foreign === false` — обёртка затёрта | **FAIL** |
| 2 | Открыть сессию OpenCode | Rail появился; тиков = числу user-сообщений без synthetic/idle | Mock: 5 тиков на 5 ходов, rail видим. Реальная сессия: 1 тик на 1 user-сообщение | PASS |
| 3 | Hover/focus тика | Поповер с правильным промптом и превью ответа | Popover открылся на focus, заголовок и превью корректны; при переводе фокуса между тиками остался открыт | PASS |
| 4 | Клик по дальнему старому тику | URL получает `#message-<id>`, приложение скроллит | Клик по тику 3 выставил `#message-msg_mock_03`; mock-приложение проскроллило | PASS (mock) |
| 5 | Повторный клик по тому же тику | Скролл повторяется | Hash снят и восстановлен; `hashchange` сработал дважды | PASS (mock) |
| 6 | `Alt+↓/↑` без активного хода | Вниз → первый, вверх → последний | Первый `Alt+↓` ушёл на `#message-msg_mock_02` вместо `01` | **FAIL** |
| 7 | Клик по ходу N, затем `Alt+↓/↑` | N+1 / N−1 | После клика по 3 `Alt+↓` остался на 3, `Alt+↑` ушёл на 1 | **FAIL** |
| 8 | `Alt+↓` в composer/редакторе и при dialog | Не перехватывается | В baseline не прогонялось | not run |
| 9 | Tab до тика; новое сообщение/перестройка | Фокус остаётся на том же/ближайшем ходе | После добавления нового хода `document.activeElement === body` | **FAIL** |
| 10 | `B` на тике | Закладка переключается, `aria-pressed`, reload | В 2.1.0 горячей клавиши нет | not implemented |
| 11 | `Esc` | Поповер закрывается | В baseline не прогонялось | not run |
| 12 | Смена сессии | Только ходы текущей сессии; закладки не смешиваются | В baseline не прогонялось | not run |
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
| 23 | Deep link `#message-<id>` при незагруженной истории | Приложение догружает и скроллит | Выбранный id был самым старым и уже на верху (`scrollTop=0`); сценарий нельзя считать проверенным | not run |
| 24 | Заголовок/тема появились позже | Boot retry на session-route; route не подтверждает | Не проверялось | not run |
| 25 | Сервер с path-префиксом/прокси | Гидратация использует фактический base | Mock с `/opencode/api`: 5 тиков, данные загрузились. Реальный прокси/path не воспроизводился | partial; real — not run |
| 26 | Пустая сессия | Probe не даёт ложный warning | 0 тиков, rail скрыт, warning нет. Проверялся baseline без probe | PASS для baseline |
| 27 | Переименовать `data-message-id` при наличии строк | Probe предупреждает | Probe в 2.1.0 нет | not implemented |
| 28 | Данные пришли до подтверждения boot | Буфер в памяти, сохранение после boot; `persistTimer` не залипает | Storage-write происходил до `DOMContentLoaded` (foreign-сценарий); отдельный OpenCode pre-boot сценарий не прогонялся | **FAIL/partial** |
| 29 | Одинаковый `sessionId` на двух серверах | Нет base/auth сервера A на B | Не проверялось | not run |
| 30 | Переименовать `data-timeline-key` при наличии сообщений | Probe предупреждает | Probe в 2.1.0 нет | not implemented |
| 31 | Два сервера за одним proxy origin/base | Authorization/directory не смешиваются | Не проверялось | not run |

## Acceptance текущей ветки

Версия в `@version` — `2.2.0`. Проверки ниже сняты после P0–P1; часть browser-проверок выполнялась до bump, но код после bump не менялся, кроме `@version`/`SCRIPT_VERSION`, LICENSE и метаданных.

| # | Сценарий | Факт | Статус |
|---|---|---|---|
| 1 | Чужой localhost с route и своей fetch-обёрткой | Нет новых записей `oc-qnav-*`; sentinel не изменился; `window.fetch.__foreign === true`; 0 тиков; Authorization не остаётся после очистки (internal state очищается в `stopTapAndClear`) | PASS |
| 2 | Открыть сессию OpenCode | Mock: 5 тиков на 5 ходов. Реальная сессия: 1 тик на 1 user-сообщение | PASS |
| 3 | Hover/focus тика | Popover открылся, title `Turn 2 prompt`, body ответа; при переходе фокуса на следующий тик остался открыт | PASS |
| 4 | Клик по тику | `#message-msg_mock_03`, mock-приложение проскроллило | PASS (mock) |
| 5 | Повторный клик по тому же тику | Hash снят/восстановлен, `hashchange` дважды | PASS (mock) |
| 6 | `Alt+↓/↑` без курсора | Вниз → `#message-msg_mock_01`, вверх → `#message-msg_mock_05` | PASS (mock) |
| 7 | Клик по ходу N, затем хоткеи | Клик 3 → Down 4; клик 3 → Up 2; после ручного скролла наверх Down → 2 от ближайшего видимого | PASS (mock) |
| 8 | Хоткей в textarea и при dialog | Hash не менялся; dialog видим | PASS |
| 9 | Фокус после перестройки rail | После добавления хода фокус остался на тике 1, popover открыт; фокус на кнопке закладки восстановлен | PASS (mock) |
| 10 | `B` на тике | `aria-pressed` true/false, fill `currentColor`, закладка в localStorage, после reload `is-bookmarked` на месте; Shift+B и B в input игнорируются | PASS (mock) |
| 11 | `Esc` | Popover закрылся | PASS |
| 12 | Смена сессии | Закладка сессии A не видна в B; при возврате в A снова видна; курсор сбрасывается | PASS (mock); полный storage scoping — P3 |
| 13 | Два server scope на одном origin | Hydration B ушла без auth A; после observed B-запроса — с auth B, без auth A | PASS (mock) |
| 14 | Revert + reload | 4 user-сообщения, revert на 4-м → rail 3 тика | PASS (real); undo — not run |
| 15 | Стриминг | Не прогонялось | not run |
| 16 | 200 ходов | Rail 200 тиков, pitch 8px, rail скроллится | PASS (mock 200) |
| 18 | API 500 | Rail 5 тиков из DOM, warning-спама нет | PASS (mock) |
| 20 | Light/dark contrast | Расчётный контраст неактивного тика к rail: dark 3.55:1, light 3.97:1; focus-visible ring `box-shadow: 0 0 0 2px` | PASS (расчёт) |
| 21 | Reduced motion + coarse pointer | `matchMedia` true; ширина тиков без волны, `transition-duration: 0s`, `Element.animate` не вызывается; coarse pointer (mobile device metrics + touch emulation) скрывает rail и popover | PASS |
| 22 | Сломан viewport/timeline | Один warning с `scriptVersion`, href, title, missing; rail скрыт | PASS |
| 23 | Deep link на поздний ход | Реальная сессия: target смонтирован, `scrollTop=5258`, 4 тика | PASS (real) |
| 24 | Поздний strong marker | До 1 с: root нет, storage нет, API-ответ уже в памяти. После маркера: rail 5 тиков, storage записан | PASS (mock) |
| 25 | Path-префикс `/opencode/api` | 5 тиков; hydration ушла на `/opencode/api`; directory query сохранена | PASS (mock); real proxy — not run |
| 26 | Пустая сессия | Один `console.info`, warning нет | PASS |
| 27 | Сломан `data-message-id` | Один warning `data-message-id` | PASS |
| 28 | Данные до boot | До boot storage-write нет; после ручного boot запись появилась, 5 тиков, `persistTimer` не залип | PASS |
| 29 | Одинаковый `sessionId` на двух server scope | Auth/base не переиспользованы | PASS (mock) |
| 30 | Сломан `data-timeline-key` | Один warning `data-timeline-key` | PASS |
| 31 | Два сервера за одним base | Observed B-запрос дал auth B; A не попал в B | PASS (mock) |

## Автоматические проверки

| Проверка | Команда | Результат |
|---|---|---|
| Синтаксис | `node --check opencode-web-minimap.user.js` | OK |
| Parser-тесты | `node --test` | 11 pass, 0 fail |

`node --test tests/` в Node 24 не принимает каталог как аргумент; используются `node --test` (auto-discovery) или `node --test tests/*.test.cjs`.

## Network facts (реальный OpenCode 2.2.6)

Подробнее: [network-facts.md](network-facts.md).

- API-запросы шли на `location.origin`, path `/api/...`; decoded origin из `serverKey` совпал с фактическим.
- Каждый API-запрос содержал `Authorization: Basic ...`; header виден fetch-tap в `Request`/`init.headers`.
- Directory передавалась query-параметром `location[directory]`; заголовок `x-opencode-directory` не использовался.
- `GET /api/session/:id` вернул `data.location.directory`; P0-2 сохраняет его по ключу с base ответа.
- Path-префикс/прокси на реальном сервере не воспроизводился: `unverified`.

## Что ещё нужно прогнать

- Tampermonkey/Violentmonkey (Chromium) и Firefox: установка, обновление, `@match`, фокус, reduced motion.
- Два реальных сервера с разными паролями/directory, включая path-префикс/прокси.
- Светлая тема на реальных фонах чата (код-блоки, цитаты, вложения), а не только расчёт.
- Touch/coarse pointer на реальном устройстве.
- Undo revert, стриминг ответа, 500+ ходов, quota localStorage.
- Установка/обновление с 2.1.0 на release-версию.
