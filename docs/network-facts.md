# Network facts

Дата: 2026-11-30. Окружение: OpenCode 2.2.6, сервер `http://127.0.0.1:49374`, Chromium 156 headless, Basic auth.

## Наблюдения

Снимались через CDP `Network.requestWillBeSent` при открытии `/server/<serverKey>/session/ses_...`.

| Вопрос | Факт |
|---|---|
| Куда идут API-запросы? | На `location.origin`, path начинается с `/api/`: `/api/session/:id/message`, `/api/session/:id`, `/api/location` и т.д. |
| Совпадает ли decoded origin с фактическим? | В этом окружении да: `serverKey` декодировался в `http://127.0.0.1:49374`. |
| Есть ли path-префикс? | В локальном сценарии нет. Прокси/path-префикс не воспроизводился — `unverified`. |
| Как передаётся directory? | Query `location[directory]=...` (URL-encoded). Заголовок `x-opencode-directory` в запросах не появлялся. |
| Где `Authorization`? | Во всех API-запросах: `Authorization: Basic ...`. Fetch-tap видит его в `init.headers`/`Request.headers`. |
| Где directory в ответе? | `GET /api/session/:id` → `data.location.directory`. `data.revert.messageID` тоже присутствует. |

Пример формы запроса (без секретов):

```
GET http://127.0.0.1:49374/api/session/ses_.../message?limit=40&order=desc
Authorization: Basic <redacted>
```

```
GET http://127.0.0.1:49374/api/session/ses_.../message?limit=20&cursor=...&order=desc
Authorization: Basic <redacted>
```

```
GET http://127.0.0.1:49374/api/config?location%5Bdirectory%5D=%2Fhome%2Fjew%2Fcode%2F...
Authorization: Basic <redacted>
```

## Следствия для P0-2

- Приоритет должен быть у base, реально увиденного fetch-tap; decoded origin — fallback.
- `baseUrl` нужно хранить целиком, включая path-префикс; `new URL(value).origin` отрезает path и не подходит как единственный идентификатор.
- `Authorization` можно запоминать только для текущего `serverScope`/base и отправлять только на observed/resolved base текущего сервера, не на fallback-кандидаты.
- Directory из `session.get` нужно сохранять по ключу с base ответа, иначе при смене base/сервера можно подставить чужую directory. В P0-2 это реализовано; в 2.1.0 `applySessionMeta` сохранял только `revert`.

## Не проверено

- Реальный сервер под path-префиксом или reverse proxy.
- Два одновременно настроенных сервера с разными паролями/directory.
- Поведение при proxy, где `location.origin` отличается от decoded origin.
