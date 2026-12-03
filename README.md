# OpenCode Web Minimap

Userscript для навигации по сообщениям в локальном веб-интерфейсе OpenCode. Рисует компактную шкалу-rail слева от чата: тик на каждый ход пользователя, превью промпта и ответа, закладки и переход по hash `#message-<id>`.

Скрипт работает поверх виртуального timeline OpenCode, поэтому не зависит от того, какие сообщения сейчас смонтированы в DOM: историю он дополнительно догружает через локальный API.

## Требования и проверенные версии

- OpenCode 2.2.6 (проверено на локальном сервере).
- Chromium 156 (headless, CDP) — проверено.
- Tampermonkey/Violentmonkey — **не проверялись**.
- Firefox — **не проверялся**. Текущие `@match` используют `http://localhost:*/*` и `http://127.0.0.1:*/*`; Firefox не поддерживает порты в match patterns, поэтому установка в Firefox до отдельной проверки не гарантируется.
- Node.js нужен только для тестов парсера, не для работы скрипта.

## Установка

1. Установите Tampermonkey или Violentmonkey.
2. Откройте raw-файл в браузере с менеджером userscript:

   ```
   https://raw.githubusercontent.com/sanbob-vault/opencode-web-minimap/main/opencode-web-minimap.user.js
   ```

3. Подтвердите установку.
4. Откройте локальный OpenCode, например `http://localhost:4096` или `http://127.0.0.1:4096`.

Обновление — через менеджер userscript. Release asset и `@updateURL` на GitHub Releases пока не подключены: сначала нужно проверить обновление в реальном менеджере.

## Возможности

- Rail с тиками по user-сообщениям; synthetic/idle/model-switched/compaction не считаются ходами.
- Hover/focus тика — поповер с промптом и превью ответа.
- Клик — переход к сообщению через `#message-<userMessageID>`; повторный клик повторяет переход.
- Закладки per session, сохраняются в `localStorage`.
- Revert учитывается: скрытые приложением ходы не показываются.
- Light/dark тема, `prefers-reduced-motion`, `focus-visible`.
- На `pointer: coarse` rail скрывается: 8–13 px тики не подходят для touch.

## Горячие клавиши

| Клавиши | Действие |
|---|---|
| `Alt+↑` / `Alt+↓` | Предыдущий / следующий ход. Без курсора: `↓` → первый, `↑` → последний. После клика/фокуса продолжает от выбранного хода. |
| `B` | Переключить закладку на тике, который в фокусе. Shift/Ctrl/Alt/Meta и поля ввода игнорируются. |
| `Enter` / `Space` | Активировать тик в фокусе (стандартная кнопка). |
| `Esc` | Закрыть поповер. |

## Настройки

Настройки находятся в `CONFIG` в начале userscript: сторона rail, отступ, минимальное число сообщений, горячие клавиши, лимиты превью и кэша.

Правки установленного скрипта затираются обновлением из менеджера. Если нужны постоянные изменения — сделайте форк или локальную копию и отключите автообновление.

## Приватность и безопасность

- Fetch-tap работает только на `localhost`/`127.0.0.1` по текущим `@match`.
- На странице OpenCode скрипт читает ответы локального API (`/api/session/.../message`, `/api/session/:id`) и может видеть `Authorization` в памяти, чтобы догрузить историю с тем же auth.
- `Authorization` отправляется только на resolved/observed base текущего сервера и только для текущей session-route. На fallback-кандидаты и на другой сервер он не отправляется.
- На не-OpenCode localhost tap выключается после boot; до boot на likely session-route допускается только memory-буферизация. Запись в `localStorage` возможна только после подтверждения OpenCode сильными DOM-маркерами.
- Если другой userscript обернул `fetch`, его обёртка не затирается: скрипт восстанавливает fetch только если сверху всё ещё его собственная обёртка.
- В `localStorage` используются ключи `oc-qnav-turns-v2` (история превью) и `oc-qnav-bookmarks-v2` (закладки).
- Скрипт не отправляет данные наружу; сетевые запросы — только к текущему локальному серверу для гидратации.

Подробности: [docs/architecture.md](docs/architecture.md).

## Troubleshooting

- **Rail не появился.** Откройте DevTools console. Probe пишет один warning `[OpenCode Minimap] probe:` с версией, URL, title и списком отсутствующих селекторов. Это значит, что OpenCode обновил DOM.
- **401 / HTML вместо JSON.** Проверьте, что открыт именно OpenCode и что сервер требует тот же auth. Гидратация не должна идти на чужой base; если ошибка повторяется, приложите Network и console warning.
- **Нет старых ходов.** Проверьте, не сработал ли revert, и не превышен ли лимит 150 ходов на сессию.
- **Нужно очистить кэш.** Удалите `oc-qnav-turns-v2` и `oc-qnav-bookmarks-v2` в localStorage этого origin.
- **После обновления OpenCode ничего не работает.** Сначала проверьте strong markers (`#oc-theme-preload-script`, `[data-opencode-mounted]`, `data-theme^="oc-"`). Если их переименовали, скрипт безопасно не запускается; нужен новый маркер.

## Ограничения

- Desktop-first; при 150 ходах pitch 8 px, target size 24×24 не обещается.
- История в storage: 150 ходов на сессию, 30 сессий, ограничение по размеру.
- Гидратация: до 20 страниц × 200 сообщений (4000).
- Русский UI.
- Multi-server storage scoping (`sessionStore`, bookmarks по `serverKey`) отложен; base/auth уже scoped.
- Touch/coarse pointer: rail скрывается, упрощённого списка пока нет.
- Path-префикс/reverse proxy не проверялся на реальном сервере.

## Разработка

```bash
node --check opencode-web-minimap.user.js
node --test
```

`node --test` находит `tests/parser.test.cjs`. В Node 24 вариант `node --test tests/` не принимает каталог как аргумент; используйте auto-discovery или `node --test tests/*.test.cjs`.

Parser-тесты не требуют сборки: в конце parser-блока есть Node-only export, который не срабатывает в браузере.

Автотесты покрывают только parser. Вручную не проверялись: Tampermonkey/Violentmonkey (установка, обновление, фокус), Firefox, реальный reverse proxy/path-префикс, light-тема на реальных фонах, touch/coarse pointer, undo revert, стриминг, сессии 500+ ходов, quota `localStorage`.

## Документация

- [docs/architecture.md](docs/architecture.md) — поток данных, API/DOM-контракты, инварианты, storage.

## Лицензия

MIT. См. [LICENSE](LICENSE). Copyright (c) 2026 sanbob-vault.
