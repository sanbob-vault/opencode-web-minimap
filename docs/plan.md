# План доработки OpenCode Web Minimap

Статус: P0 реализован (rev. 3) · База: `opencode-web-minimap.user.js` (1623 строки) · Проверено на: OpenCode 2.2.6 (веб-бандл + API) · Цель: починить работу с актуальным API, упростить навигацию и снизить нагрузку на DOM/CPU.

---

## Что исправлено в rev. 2

- **P0-3, блокер:** `cursor` больше не комбинируется с `order` — иначе API возвращает `400 InvalidCursorError`. `limit` остаётся 200 (это максимум).
- **P0-3:** директория v2 передаётся как `location[directory]`, а не `directory` / `x-opencode-directory`.
- **P0-3:** добавлены timeout и cooldown, чтобы неудачная гидратация не повторялась на каждом `renderRail`.
- **P0-2:** добавлены `assistantCompleted` и очередь «ассистент без родителя» — корректно работают и `asc`, и многостраничный `desc`.
- **P0-4/P0-5/P2-2:** DOM-превью может обновляться во время стриминга, но финальный API-текст имеет приоритет.
- **P0-5:** `apiIndex` больше не превращается в `seq`; старый кэш не ломает порядок при смешивании с новым API.
- **P1-1:** fallback через `HashChangeEvent` заменён на `PopStateEvent`; отдельно описан повторный клик по тому же hash. Удаление `scrollToTurn` вынесено во второй коммит.
- **P1-3:** поповер обновляется по `hoveredTurnId`, а рейл восстанавливает позицию по первому видимому ходу, а не по «сырому» `scrollTop`.
- **P2-1:** `scheduleScan` теперь перестраивает рейл, если изменился набор id.
- **P2-2:** observer слушает только timeline-контейнер, чтобы не зациклиться на собственном поповере.
- **P2-3:** лимит 1000 ходов заменён на лимит по байтам/коротким превью; 30×1000 не помещается в localStorage.
- **P3-1:** учтён переход фокуса с тика на кнопку закладки.
- Номера строк обновлены под версию на момент rev. 2 (1247 строк).

---

## Что сделано в rev. 3 (P0)

P0-1…P0-5 реализованы и проверены на OpenCode 2.2.6.

| ID | Коммит | Статус |
| --- | --- | --- |
| P0-1 | `77a4de0` | готово |
| P0-2 | `397039d`, `c812d57` | готово |
| P0-3 | `ef2316d` | готово |
| P0-4 | `7bc31f1` | готово |
| P0-5 | `4184c8c` | готово |

Фактические отклонения от rev. 2:

- **P0-5:** вместо смешанного компаратора используется детерминированный порядок: ходы с `seq` — по времени, ходы без `seq` — по `rowIndex/top/id`. Смешанный компаратор был нетранзитивным; старый кэш без `seq` до гидратации оказывается после seq-ходов.
- **P0-2:** `resolvePendingAssistants` вызывается только в конце payload, а не после каждого user. Иначе на desc-странице ассистент привязывался к более старому user до загрузки правильного. Перед гидратацией pending для сессии очищается.
- **P0-3:** для v1-массива используется `getApiList(data)`; существующий `hydratedSessions` переиспользован без дублирующего объявления; `onDataUpdated` батчится на время гидратации; для v1 добавлен `x-opencode-directory`.
- **P0-4/P0-5:** финальность превью определяется `assistantCompleted`; DOM может обновлять текст только пока API не сообщил `completed`.

---

## Как пользоваться этим планом

- Задачи идут отдельными коммитами. Не обязательно делать всё за один проход.
- В каждой задаче указаны только те диапазоны строк, которые нужно открыть. Не перечитывай файл целиком.
- Номера строк в P1+ даны от версии до P0 (1247 строк). После P0 ориентируйся на имена функций — они в плане указаны.
- После каждой задачи проверяй `git diff --check` и делай быстрый smoke-test (открыть сессию, полистать, навести на тики).
- Если контекст заканчивается — заверши текущую задачу, закоммить, начни следующую с её раздела.
- Все спорные решения и результаты проверок записывай в конец этого файла, а не держи в чате.

### Индекс задач

| ID | Задача | Зависит от | Объём | Статус |
| --- | --- | --- | --- | --- |
| P0-1 | Тёмная тема поповера | — | маленький | готово |
| P0-2 | Адаптер API v2 | — | средний | готово |
| P0-3 | Гидратация истории | P0-2 | средний | готово |
| P0-4 | Классификация строк | — | маленький | готово |
| P0-5 | Стабильный порядок | P0-2 | средний | готово |
| P1-1 | Hash-навигация + удаление seek (2 коммита) | P0-4, P0-5 | большой | — |
| P1-2 | Сохранение сессий | — | маленький | — |
| P1-3 | Hover/scroll при перестройке | P1-1 | маленький | — |
| P1-4 | Горячие клавиши | — | маленький | — |
| P2-1 | Производительность скролла | P1-3 | средний | — |
| P2-2 | Превью при стриминге | P2-1 | маленький | — |
| P2-3 | Лимит localStorage | P0-5 | средний | — |
| P3-1 | Доступность и UX | P1-1 | средний | — |

Читать только раздел нужной задачи; не открывай весь файл плана целиком.

---

## 1. Проверенные факты

### 1.1. API OpenCode 2.2.6

Список сообщений:

```http
GET /api/session/<sessionID>/message?limit=200&order=asc
```

Ответ:

```json
{
  "data": [
    {
      "id": "msg_...",
      "type": "user",
      "text": "текст промпта",
      "time": { "created": 1796029769204 }
    },
    {
      "id": "msg_...",
      "type": "assistant",
      "content": [
        { "type": "reasoning", "text": "..." },
        { "type": "tool", "name": "shell", "state": { "status": "completed" } },
        { "type": "text", "text": "финальный ответ" }
      ],
      "time": { "created": 1796029769216, "completed": 1796029772523 }
    },
    {
      "id": "msg_...",
      "type": "synthetic",
      "text": "<system-reminder>...</system-reminder>",
      "time": { "created": 1796029769203 }
    }
  ],
  "cursor": {
    "previous": "opaque-token",
    "next": "opaque-token"
  }
}
```

Практические ограничения API (важно для гидратации):

- `limit` — максимум **200**; `limit=1000` возвращает `400 InvalidRequestError`.
- `order=asc` задаёт порядок только для **первой** страницы.
- `cursor` **нельзя комбинировать с `order`**: `cursor + order` даёт `400 InvalidCursorError: Cursor cannot be combined with order`. Курсор уже несёт порядок внутри.
- `limit` с `cursor` комбинировать можно.
- В v2 директория передаётся как `location[directory]` (deepObject), а не `directory` и не заголовком `x-opencode-directory`.
- `cursor.next` может быть не-null даже на последней странице; надёжный признак конца — пустой `data`.

Важные отличия от старого v1:

- вместо `role` — `type`;
- вместо `parts` — `content`;
- у пользовательских сообщений текст лежит в `text`;
- у assistant финальный текст — элементы `content[]` с `type: "text"`;
- `synthetic`, `idle`, `model-switched`, `agent-switched`, `location-switched`, `compaction` не являются ходами пользователя;
- assistant не имеет `parentID`, поэтому привязка к пользовательскому ходу — по порядку `time.created`;
- у assistant `time.completed` может отсутствовать, пока ответ стримится;
- пагинация через `cursor.next`, а не через отдельный offset.


Старый v1-формат, который тоже стоит поддерживать:

```json
[
  {
    "info": { "id": "msg_u", "role": "user", "sessionID": "ses_x" },
    "parts": [{ "type": "text", "text": "привет" }]
  },
  {
    "info": {
      "id": "msg_a",
      "role": "assistant",
      "parentID": "msg_u",
      "time": { "created": 123 }
    },
    "parts": [{ "type": "text", "text": "ответ" }]
  }
]
```

### 1.2. DOM OpenCode 2.2.6

Viewport:

```css
[data-slot="session-timeline-scroll"] > .scroll-view__viewport[data-scrollable]
```

Виртуальный список:

```html
<div data-timeline-virtual-content>
  <div data-timeline-key="user-message:msg_..." style="top: ...; height: ...">
    <div data-index="12">
      <div data-message-id="msg_..." data-timeline-row="UserMessage">...</div>
    </div>
  </div>
</div>
```

Факты:

- `data-message-id` у `UserMessage`, `AssistantPart`, `Thinking`, `Error`, `Retry`, `TurnDivider` содержит **ID пользовательского сообщения**.
- `AssistantPart` — это строка с ответом ассистента; у неё тот же `data-message-id`, что у пользовательского хода.
- `data-index` — индекс строки в виртуальном списке.
- `wrapper.style.top` — позиция строки внутри виртуального контента.
- `data-timeline-row` принимает значения: `UserMessage`, `AssistantPart`, `Thinking`, `Error`, `Retry`, `TurnDivider`, `Shell`, `Notice`, `TurnGap`, `TurnDiff`, `Activity`, `CompactionQueued`, а также служебный `bottom-spacer`.
- Ключи (`data-timeline-key`) имеют вид `user-message:<userMessageID>`, `assistant-part:<groupType>:<groupKey>`, `thinking:<userMessageID>`, `error:<userMessageID>`, `retry:<userMessageID>`, `turn-divider:<userMessageID>`.

Текущая проблема: скрипт считает пользовательскими все строки, кроме `AssistantPart` и явно перечисленных ignored. Поэтому `Shell`, `Error`, `Thinking` и т.п. могут:

- затирать `top`/`rowIndex` реального пользовательского хода;
- создавать фальшивые ходы, если внутри есть `[data-slot="text-part-body"]`.

Правильная классификация:

- `UserMessage` — только он создаёт/обновляет ход и его геометрию;
- `AssistantPart` — только он обновляет превью ответа из DOM;
- `Thinking`, `Error`, `Retry`, `TurnDivider` — участвуют только в подсветке видимости;
- всё остальное (`Shell`, `Notice`, `TurnGap`, `TurnDiff`, `Activity`, `CompactionQueued`) — не ход.

### 1.3. Навигация через hash

Приложение уже умеет переходить к сообщению:

```text
/server/<serverKey>/session/<sessionID>#message-<userMessageID>
```

В бандле:

- hash парсится как `^message-(.+)$`;
- далее вызывается `setRevealMessage`;
- для `UserMessage` выполняется `scrollToIndex(index, { align: "start" })`;
- история догружается самим приложением;
- учитывается sticky-header (`data-session-title`).

Роутер OpenCode слушает **`popstate`**, а не `hashchange`. В Chromium установка `location.hash = "#message-..."` вызывает `popstate`, поэтому основной путь должен работать. Это нужно проверить в целевом браузере.

Важные нюансы:

- `history.replaceState()` сам по себе **не обновляет** сигнал роутера. Если убрать hash через `replaceState`, приложение может не заметить изменение.
- Для fallback нужен `PopStateEvent`, а не `HashChangeEvent`.
- Повторный клик по тому же тику требует реального изменения hash: сначала очистить hash (с событием), затем выставить целевой. Иначе роутер может дедуплицировать сигнал.
- Нативный переход по hash сам скроллит к элементу `id="message-<id>"`; приложение затем делает `scrollToIndex` и учитывает sticky-header.

Это заменяет ручной seek из `scrollToTurn()`, но удалять seek стоит только после проверки повторного клика и загрузки истории.

### 1.4. Тема

Приложение выставляет:

```js
document.documentElement.dataset.colorScheme // 'light' | 'dark'
document.documentElement.dataset.theme        // 'oc-2' и т.п.
```

Текущий баг: переменные `--qnav-*` объявлены только на `.oc-qnav-root`. Поповер — отдельный элемент в `body`, поэтому в тёмной теме у него нет `--qnav-card-bg`, `--qnav-title`, `--qnav-body` и т.д.

### 1.5. Авторизация

Сервер может требовать:

- cookie, установленную через pairing;
- либо `Authorization: Basic ...` (пароль из server config).

Скрипт сейчас гидратацию делает без всего этого. Нужно:

- сохранять `Authorization` из перехваченного `fetch` (веб-клиент OpenCode использует `Authorization: Basic ...`);
- смотреть заголовки и в `init.headers`, и в `input.headers` (если передан `Request`);
- отправлять `credentials: "include"`;
- передавать `location[directory]` для v2;
- не отмечать сессию как hydrated, пока запрос не завершился успешно;
- после серии неудач ставить cooldown, чтобы не повторять запрос на каждом рендере.

---

## 2. Целевая модель данных

Один ход = одно пользовательское сообщение.

```ts
type Turn = {
  id: string;                   // ID user message
  seq: number | null;           // time.created user-сообщения из API
  assistantSeq: number | null;  // time.created assistant-сообщения, к которому относится превью
  assistantCompleted: number | null; // time.completed assistant; null = финал ещё не известен
  rowIndex: number | null;      // индекс строки в virtual list, только для fallback
  top: number | null;           // позиция строки, только для fallback
  userText: string;             // превью промпта
  assistantText: string;        // превью последнего/финального ответа
  fromApi: boolean;             // userText получен из API
  assistantFromApi: boolean;    // assistantText получен из API
};
```

Инварианты:

- `id` — всегда ID `UserMessage`.
- `seq` берётся только из API `time.created`; `apiIndex` старого кэша в `seq` не превращается.
- `assistantCompleted` выставляется только API. Пока он `null`, DOM может обновлять `assistantText` (стриминг).
- Как только API сообщил `assistantCompleted`, финальный API-текст имеет приоритет и DOM его не затирает.
- `top`/`rowIndex` не участвуют в сортировке, если у обоих ходов есть `seq`.
- Только `UserMessage` может менять `top`/`rowIndex`.
- Только `AssistantPart` может обновлять `assistantText` из DOM.
- `orderedTurns` должен обновляться после каждого скана, который изменил map.
- `hoveredTurnId` — UI-состояние, не часть Turn; используется для сохранения hover при перестройке.

---

## 3. Задачи

### P0-1. Починить цвета поповера в тёмной теме

**Статус:** готово, коммит `77a4de0`.

**Читать:** `opencode-web-minimap.user.js:323-358`.

**Проблема:** базовые переменные определены только в `.oc-qnav-root`; `.oc-qnav-popover` — соседний элемент.

**Что сделать:**

1. Вынести определения `--qnav-*` в общий селектор:

```css
.oc-qnav-root,
.oc-qnav-popover {
  --qnav-tick: rgba(255, 255, 255, 0.22);
  --qnav-tick-active: rgba(255, 255, 255, 0.78);
  --qnav-tick-hover: #ffffff;
  --qnav-tick-bookmark: #60a5fa;
  --qnav-card-bg: rgba(24, 27, 35, 0.93);
  --qnav-card-border: rgba(255, 255, 255, 0.1);
  --qnav-card-shadow: 0 12px 32px rgba(0, 0, 0, 0.5), 0 2px 6px rgba(0, 0, 0, 0.28);
  --qnav-title: rgba(244, 246, 250, 0.96);
  --qnav-body: rgba(168, 177, 194, 0.84);
  --qnav-icon: rgba(168, 177, 194, 0.72);
  --qnav-icon-hover: #ffffff;
}
```

2. Оставить в `.oc-qnav-root` только позиционирование:

```css
.oc-qnav-root {
  position: fixed;
  top: 50%;
  transform: translateY(-50%);
  z-index: 9999;
  pointer-events: none;
  user-select: none;
  font-family: var(--font-family-text, ...);
}
```

3. Светлые overrides уже есть для обоих селекторов — не трогать.

**Проверка:**

- тёмная тема: у поповера есть фон, рамка, тень, читаемый заголовок и текст;
- светлая тема: без изменений;
- переключение темы при открытом поповере обновляет цвета.

**Коммит:** `fix: restore popover colors in dark theme`

---

### P0-2. Добавить адаптер API v2 (с fallback на v1)

**Статус:** готово, коммиты `397039d`, `c812d57`. Фактически pending резолвится в конце payload; см. rev. 3.

**Читать:** `opencode-web-minimap.user.js:191-252`, `129-188`.

**Зависимости:** нет, но удобно делать вместе с P0-5.

**Что сделать:**

1. Оставить `extractPartsText` для v1.
2. Добавить `extractContentText` для v2:

```js
const extractContentText = (content) => {
  if (!Array.isArray(content)) return '';
  const chunks = [];
  for (const part of content) {
    if (part?.type === 'text' && typeof part.text === 'string') {
      const text = part.text.trim();
      if (text) chunks.push(text);
    }
  }
  return chunks.join(' ');
};
```

3. Добавить `parseApiItem`:

```js
const parseApiItem = (item) => {
  if (!item || typeof item !== 'object') return null;

  const info = item.info && typeof item.info === 'object' ? item.info : item;
  if (typeof info.id !== 'string') return null;

  const created = Number.isFinite(info.time?.created) ? info.time.created : null;
  const completed = Number.isFinite(info.time?.completed) ? info.time.completed : null;

  // v1
  if (info.role === 'user' || info.role === 'assistant') {
    return {
      kind: info.role,
      id: info.id,
      parentID: info.parentID || info.parentId || null,
      sessionID: info.sessionID || info.sessionId || null,
      text: extractPartsText(item.parts || info.parts),
      created,
      completed
    };
  }

  // v2
  if (info.type === 'user') {
    return {
      kind: 'user',
      id: info.id,
      sessionID: info.sessionID || null,
      text: typeof info.text === 'string' ? info.text.trim() : '',
      created,
      completed: null
    };
  }

  if (info.type === 'assistant') {
    return {
      kind: 'assistant',
      id: info.id,
      parentID: info.parentID || null,
      sessionID: info.sessionID || null,
      text: extractContentText(info.content),
      created,
      completed
    };
  }

  // synthetic, idle, model-switched, agent-switched, compaction и прочее — не ходы
  return null;
};
```

4. Добавить поиск пользователя и очередь непривязанных assistant:

```js
const findPrecedingUserId = (sessionId, created) => {
  if (!Number.isFinite(created)) return null;
  let best = null;
  for (const turn of getSessionMap(sessionId).values()) {
    if (!Number.isFinite(turn.seq) || turn.seq > created) continue;
    if (!best || turn.seq > best.seq) best = turn;
  }
  return best?.id ?? null;
};

// assistant мог прийти раньше user (многостраничный desc, live fetch).
// Держим его до появления подходящего user.
const pendingAssistants = new Map(); // sessionId -> Map<assistantId, { text, seq, completed }>

const rememberPendingAssistant = (sessionId, message) => {
  if (!Number.isFinite(message.created)) return false;
  let pending = pendingAssistants.get(sessionId);
  if (!pending) {
    pending = new Map();
    pendingAssistants.set(sessionId, pending);
  }
  if (pending.has(message.id)) return false;
  pending.set(message.id, {
    text: message.text,
    seq: message.created,
    completed: message.completed
  });
  return true;
};

const resolvePendingAssistants = (sessionId) => {
  const pending = pendingAssistants.get(sessionId);
  if (!pending || pending.size === 0) return false;

  let changed = false;

  for (const [assistantId, item] of pending) {
    const parentId = findPrecedingUserId(sessionId, item.seq);
    if (!parentId) continue;

    if (upsertTurn(sessionId, parentId, {
      assistantText: item.text,
      assistantSeq: item.seq,
      assistantCompleted: item.completed,
      fromApi: true
    })) {
      changed = true;
    }

    pending.delete(assistantId);
  }

  if (pending.size === 0) pendingAssistants.delete(sessionId);
  return changed;
};
```

5. Переписать `ingestApiMessages`:

```js
const ingestApiMessages = (fallbackSessionId, payload) => {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.messages)
        ? payload.messages
        : payload?.data && typeof payload.data === 'object'
          ? [payload.data]
          : null;

  if (!list || list.length === 0) return false;

  const parsed = list
    .map(parseApiItem)
    .filter(Boolean)
    .sort((a, b) => (a.created ?? Infinity) - (b.created ?? Infinity));

  let anyChange = false;
  let lastUserId = null;
  const touchedSessions = new Set();

  for (const message of parsed) {
    const sid = message.sessionID || fallbackSessionId;
    touchedSessions.add(sid);

    if (message.kind === 'user') {
      lastUserId = message.id;
      if (upsertTurn(sid, message.id, {
        seq: message.created,
        userText: message.text || '(без текста)',
        fromApi: true
      })) {
        anyChange = true;
      }

      // Этот user мог закрыть assistant, который пришёл на предыдущей странице
      if (resolvePendingAssistants(sid)) anyChange = true;
      continue;
    }

    if (message.kind !== 'assistant' || !message.text) continue;

    const parentId = message.parentID
      || lastUserId
      || findPrecedingUserId(sid, message.created);

    if (!parentId) {
      rememberPendingAssistant(sid, message);
      continue;
    }

    if (upsertTurn(sid, parentId, {
      assistantText: message.text,
      assistantSeq: message.created,
      assistantCompleted: message.completed,
      fromApi: true
    })) {
      anyChange = true;
    }
  }

  for (const sid of touchedSessions) {
    if (resolvePendingAssistants(sid)) anyChange = true;
  }

  if (anyChange && typeof onDataUpdated === 'function') {
    onDataUpdated();
  }

  return anyChange;
};
```

6. Убрать старый `userCounter`/`apiIndex` из этого цикла. `apiIndex` не использовать как `seq`; старый кэш мигрируется в P0-5.

Примечание: `assistantCompleted` начнёт учитываться только после P0-5. До этого адаптер всё равно работает, но финальность ответа определяется эвристикой. Порядок P0-2 → P0-5 сохраняется.

**Проверка:**

- v2-ответ с `type: "user"` / `"assistant"` / `"synthetic"` / `"idle"` даёт один ход и превью ответа;
- `synthetic`, `idle`, `model-switched` не попадают в шкалу;
- v1-ответ по-прежнему работает;
- ассистент без `parentID` привязывается к ближайшему предыдущему пользователю;
- ассистент, пришедший раньше пользователя на `desc`-странице, не теряется: попадает в pending и привязывается после загрузки user;
- многостраничный `desc` после сортировки даёт тот же результат, что `asc`;
- повторный ingest той же страницы не создаёт дубликатов.

**Коммит:** `feat: parse OpenCode v2 message payloads`

---

### P0-3. Починить гидратацию истории

**Статус:** готово, коммит `ef2316d`. v1-массив поддержан через `getApiList`; см. rev. 3.

**Читать:** `opencode-web-minimap.user.js:41`, `258-301`, `695-712`.

**Зависимости:** P0-2.

**Что сделать:**

1. Расширить `lastApiMeta`:

```js
let lastApiMeta = {
  origin: null,
  directory: null,
  apiPrefix: null, // '/api' для v2, '' для v1
  auth: null       // Authorization из перехваченного fetch
};
```

2. В `installFetchTap` при разборе URL сохранять префикс и директорию:

```js
const pathMatch = parsed.pathname.match(/^(.*)\/session\/[^/]+\/message(?:\/|$)/);
if (pathMatch) lastApiMeta.apiPrefix = pathMatch[1] || '';

// v2: location[directory]; v1: directory
const dirParam =
  parsed.searchParams.get('location[directory]') ||
  parsed.searchParams.get('directory');
if (dirParam) lastApiMeta.directory = dirParam;
```

3. Там же сохранять заголовки:

```js
const rawHeaders = init?.headers || (input instanceof Request ? input.headers : null);
if (rawHeaders) {
  try {
    const headers = rawHeaders instanceof Headers ? rawHeaders : new Headers(rawHeaders);
    const auth = headers.get('authorization');
    if (auth) lastApiMeta.auth = auth;

    // legacy v1; для v2 директория приходит в query
    const hDir = headers.get('x-opencode-directory');
    if (hDir) lastApiMeta.directory = hDir;
  } catch { /* ignore */ }
}
```

Если хочется надёжнее, объединить `init.headers` и `input.headers` через `new Headers(...)` и сохранять оба.

4. Переписать `tryHydrateFromApi`:

```js
const hydratedSessions = new Set();
const hydrateInFlight = new Set();
const hydrationFailures = new Map(); // sessionId -> { attempts, retryAt }

const HYDRATION_MAX_ATTEMPTS = 3;
const HYDRATION_RETRY_MS = 1500;
const HYDRATION_COOLDOWN_MS = 30000;

const tryHydrateFromApi = async (sessionId, attempt = 0) => {
  if (!sessionId?.startsWith('ses_')) return;
  if (hydratedSessions.has(sessionId) || hydrateInFlight.has(sessionId)) return;

  const failure = hydrationFailures.get(sessionId);
  if (failure?.retryAt > Date.now()) return;

  hydrateInFlight.add(sessionId);
  let success = false;

  try {
    const origin = lastApiMeta.origin || decodeServerOrigin();
    const observedPrefix = lastApiMeta.apiPrefix;
    const prefixes = observedPrefix != null
      ? [...new Set([observedPrefix, observedPrefix ? '' : '/api'])]
      : ['/api', ''];

    const headers = {};
    if (lastApiMeta.auth) headers.Authorization = lastApiMeta.auth;

    for (const prefix of prefixes) {
      const base = new URL(
        `${prefix}/session/${encodeURIComponent(sessionId)}/message`,
        origin
      );
      base.searchParams.set('limit', '200');
      base.searchParams.set('order', 'asc');

      if (lastApiMeta.directory) {
        base.searchParams.set('location[directory]', lastApiMeta.directory);
      }

      let cursor = null;
      let page = 0;
      let usable = true;

      do {
        const url = new URL(base.href);

        // ВАЖНО: cursor нельзя комбинировать с order.
        if (cursor) {
          url.searchParams.delete('order');
          url.searchParams.set('cursor', cursor);
        }

        const res = await nativeFetch(url.href, {
          credentials: 'include',
          headers,
          signal: AbortSignal.timeout(15000)
        });

        if (!res.ok) {
          usable = false;
          break;
        }

        const contentType = res.headers?.get('content-type') || '';
        if (!contentType.includes('json')) {
          usable = false;
          break;
        }

        const data = await res.json();
        const pageItems = Array.isArray(data?.data) ? data.data : [];
        if (pageItems.length > 0) ingestApiMessages(sessionId, data);

        cursor = data?.cursor?.next ?? null;
        page += 1;

        // cursor.next может быть не-null на последней странице
        if (pageItems.length === 0) break;
      } while (cursor && page < 20);

      if (usable) {
        success = true;
        break;
      }
    }
  } catch {
    /* ниже сработает retry/cooldown */
  } finally {
    hydrateInFlight.delete(sessionId);

    if (success) {
      hydratedSessions.add(sessionId);
      hydrationFailures.delete(sessionId);
    } else {
      const previousAttempts = hydrationFailures.get(sessionId)?.attempts ?? attempt;
      const attempts = previousAttempts + 1;
      const delay = attempts <= HYDRATION_MAX_ATTEMPTS
        ? HYDRATION_RETRY_MS * attempts
        : HYDRATION_COOLDOWN_MS;

      hydrationFailures.set(sessionId, {
        attempts,
        retryAt: Date.now() + delay
      });

      if (attempts <= HYDRATION_MAX_ATTEMPTS) {
        setTimeout(() => tryHydrateFromApi(sessionId, attempts), delay);
      }
    }
  }
};
```

5. Убедиться, что `ingestApiMessages` сам вызывает `onDataUpdated`; в гидратации второй вызов не нужен. Если страниц много, можно временно подавить `onDataUpdated` и вызвать один раз в конце, чтобы рейл не перестраивался на каждой странице.

6. Для v1-fallback можно дополнительно отправлять `x-opencode-directory`; в v2 использовать только `location[directory]`.

**Проверка:**

- на 2.2.6 сессия с историей загружает все страницы, а не только первую;
- вторая страница идёт **без** `order` в URL и не получает `400 InvalidCursorError`;
- `/session/...` (SPA HTML) не считается успехом;
- при 401/404 сессия не помечается hydrated, но и не долбит API на каждом `renderRail`;
- после `HYDRATION_MAX_ATTEMPTS` включается cooldown;
- при защищённом сервере используется `Authorization` из перехваченного запроса или cookie;
- при `location[directory]` гидратация не зависит от дефолтной директории сервера;
- повторный вызов не дублирует запросы.

**Коммит:** `fix: hydrate full message history from v2 API`

---

### P0-4. Исправить классификацию строк

**Статус:** готово, коммит `7bc31f1`.

**Читать:** `opencode-web-minimap.user.js:585-631`, `665-692`, `768-800`.

**Что сделать:**

1. В `getVirtualRows` заменить `isIgnored/isUser/isAssistant`:

```js
const isUser = rowType === 'UserMessage' || key.startsWith('user-message:');
const isAssistant = rowType === 'AssistantPart' || key.startsWith('assistant-part:');

const isTurnPart =
  isUser ||
  isAssistant ||
  rowType === 'Thinking' ||
  rowType === 'Error' ||
  rowType === 'Retry' ||
  rowType === 'TurnDivider' ||
  key.startsWith('thinking:') ||
  key.startsWith('error:') ||
  key.startsWith('retry:') ||
  key.startsWith('turn-divider:');

const isIgnored = !isTurnPart;
```

`bottom-spacer`, `Shell`, `Notice`, `TurnGap`, `TurnDiff`, `Activity`, `CompactionQueued` автоматически попадают в `isIgnored`.

2. В `scanMountedDom` оставить только user и assistant:

```js
if (row.isUser) {
  const userText = extractUserTextFromRow(row.msgEl);
  if (upsertTurn(currentSessionId, row.msgId, {
    rowIndex: row.rowIndex,
    top: row.top,
    userText: userText || undefined
  })) {
    changed = true;
  }
} else if (row.isAssistant) {
  const existing = getSessionMap(currentSessionId).get(row.msgId);
  if (!existing) continue;

  const assistantText = extractAssistantTextFromRow(row.msgEl);
  // Без assistantSeq/assistantCompleted: upsertTurn сам решит,
  // можно ли обновить превью (API-финал имеет приоритет).
  if (assistantText && upsertTurn(currentSessionId, row.msgId, { assistantText })) {
    changed = true;
  }
}
```

3. В `updateActiveTicks` продолжать использовать `isIgnored`, но теперь в `visibleIds` попадут только реальные части хода.

**Проверка:**

- `Shell`, `Error`, `Thinking`, `TurnGap` не создают новых ходов;
- количество тиков совпадает с количеством `UserMessage` из API;
- подсветка остаётся активной, когда виден только ответ ассистента;
- `top`/`rowIndex` пользовательского хода не меняются от assistant-строк;
- DOM-превью обновляется, пока ответ стримится, и не затирает финальный API-текст.

**Коммит:** `fix: classify virtual timeline rows correctly`

---

### P0-5. Стабильный порядок ходов

**Статус:** готово, коммит `4184c8c`. Использован детерминированный компаратор; см. rev. 3.

**Читать:** `opencode-web-minimap.user.js:82-96`, `129-188`, `715-725`, `99-127`.

**Зависимости:** P0-2.

**Что сделать:**

1. В `getSessionMap` при загрузке нормализовать старые поля, **не превращая `apiIndex` в `seq`**:

```js
map.set(item.id, {
  ...item,
  seq: Number.isFinite(item.seq) ? item.seq : null,
  assistantSeq: Number.isFinite(item.assistantSeq) ? item.assistantSeq : null,
  assistantCompleted: Number.isFinite(item.assistantCompleted)
    ? item.assistantCompleted
    : null,
  assistantFromApi: Boolean(item.assistantFromApi)
});
```

`apiIndex` — счётчик, который сбрасывался на каждой странице, а не время. Если у старого кэша нет `seq`, оставляем `null`; порядок до гидратации определяется `rowIndex/top`, после гидратации — `seq`. Старый `apiIndex` можно удалить из объекта или игнорировать.

2. В `upsertTurn` добавить поля `seq`, `assistantSeq`, `assistantCompleted`, `assistantFromApi` и правила обновления:

```js
const prev = map.get(id) || {
  id,
  seq: null,
  assistantSeq: null,
  assistantCompleted: null,
  rowIndex: null,
  top: null,
  userText: '',
  assistantText: '',
  fromApi: false,
  assistantFromApi: false
};

const next = { ...prev };
let changed = !map.has(id);

if (patch.seq != null && next.seq !== patch.seq) {
  next.seq = patch.seq;
  changed = true;
}

if (patch.assistantText) {
  const cleaned = cleanText(patch.assistantText, CONFIG.assistantPreviewLimit);
  const apiText = Boolean(patch.fromApi) && Number.isFinite(patch.assistantSeq);
  const nextSeq = apiText ? patch.assistantSeq : null;
  const nextCompleted = Number.isFinite(patch.assistantCompleted)
    ? patch.assistantCompleted
    : null;
  const prevSeq = Number.isFinite(next.assistantSeq) ? next.assistantSeq : null;

  const isFirst = !next.assistantText;
  const isNewer = apiText && (prevSeq == null || nextSeq >= prevSeq);
  // DOM может обновлять превью, пока API не сообщил completed.
  const domAllowed = !apiText && next.assistantCompleted == null;

  if (cleaned && (isFirst || isNewer || domAllowed)) {
    if (next.assistantText !== cleaned) changed = true;
    next.assistantText = cleaned;

    if (apiText) {
      if (next.assistantSeq !== nextSeq) changed = true;
      if (next.assistantCompleted !== nextCompleted) changed = true;
      if (!next.assistantFromApi) changed = true;

      next.assistantSeq = nextSeq;
      next.assistantCompleted = nextCompleted;
      next.assistantFromApi = true;
    }
  }
}
```

Правило кратко:

- API-текст с более новым `assistantSeq` заменяет предыдущий;
- DOM-текст обновляет превью, только пока `assistantCompleted == null`;
- после финального API-сообщения DOM больше не затирает текст.

3. В `schedulePersist` сохранять новые поля:

```js
items: [...map.values()].map((t) => ({
  id: t.id,
  seq: t.seq ?? null,
  assistantSeq: t.assistantSeq ?? null,
  assistantCompleted: t.assistantCompleted ?? null,
  rowIndex: t.rowIndex ?? null,
  top: t.top ?? null,
  userText: t.userText || '',
  assistantText: t.assistantText || '',
  fromApi: Boolean(t.fromApi),
  assistantFromApi: Boolean(t.assistantFromApi)
}))
```

`apiIndex` больше не записывать.

4. Переписать `getOrderedTurns` детерминированно (фактическая реализация):

```js
const getOrderedTurns = () => {
  const map = getSessionMap(currentSessionId);
  const list = [...map.values()].filter((t) => t.userText || Number.isFinite(t.seq));

  // Детерминированный порядок: API-ходы с seq идут по времени; ходы без seq
  // (старый кэш/DOM-only) — по rowIndex/top. Смешивать seq и rowIndex
  // в одном компараторе нельзя: получается нетранзитивный порядок.
  const keyed = list.map((turn) => {
    const seq = Number.isFinite(turn.seq) ? turn.seq : null;
    return {
      turn,
      tier: seq == null ? 1 : 0,
      seq: seq ?? 0,
      rowIndex: Number.isFinite(turn.rowIndex) ? turn.rowIndex : Infinity,
      top: Number.isFinite(turn.top) ? turn.top : Infinity,
      id: turn.id
    };
  });

  keyed.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.seq !== b.seq) return a.seq - b.seq;
    if (a.rowIndex !== b.rowIndex) return a.rowIndex - b.rowIndex;
    if (a.top !== b.top) return a.top - b.top;
    return a.id.localeCompare(b.id);
  });

  return keyed.map((item) => item.turn);
};
```

Смешанный компаратор из rev. 2 не используется: он нетранзитивен. Старый кэш без `seq` до гидратации оказывается после seq-ходов — это осознанный компромисс ради стабильного порядка.

**Проверка:**

- в сессии с многостраничным `order=desc` порядок после ingest такой же, как при `asc`;
- после перезагрузки порядок не «прыгает»;
- старый кэш без `seq` не ломает порядок: до гидратации он идёт после seq-ходов;
- старый кэш с `apiIndex` не ломает порядок после добавления новых API-ходов;
- новый финальный ответ ассистента заменяет превью, даже если он короче предыдущего;
- DOM-превью не затирает финальный API-текст.

**Коммит:** `fix: order turns by message timestamp`

---

### P1-1. Перейти на нативную hash-навигацию

**Читать:** `opencode-web-minimap.user.js:545-557`, `747-766`, `802-807`, `809-861`, `880-1083`, `1100-1169`.

**Зависимости:** P0-4, P0-5.

**Цель:** использовать `#message-<userMessageID>` и приложение, но не потерять рабочий fallback, пока hash-переход не проверен.

**Что сделать (коммит 1 — включить hash-навигацию):**

1. Добавить функции:

```js
const findTurnRow = (id) => {
  const byId = document.getElementById(`message-${id}`);
  if (byId) return byId;

  return document.querySelector(
    `[data-timeline-virtual-content] [data-message-id="${CSS.escape(id)}"]`
  );
};

const flashWhenMounted = (id, timeoutMs = 2500) => {
  const immediate = findTurnRow(id);
  if (immediate) {
    flashElement(immediate);
    return;
  }

  const container = document.querySelector('[data-timeline-virtual-content]');
  if (!container) return;

  const observer = new MutationObserver(() => {
    const row = findTurnRow(id);
    if (!row) return;
    observer.disconnect();
    clearTimeout(timer);
    flashElement(row);
  });

  observer.observe(container, { childList: true, subtree: true });
  const timer = setTimeout(() => observer.disconnect(), timeoutMs);
};

const setMessageHash = (hash) => {
  if (location.hash === hash) {
    // replaceState сам по себе не двигает сигнал роутера.
    // Сначала очищаем hash и уведомляем приложение через popstate.
    history.replaceState(history.state, '', location.pathname + location.search);
    window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));

    requestAnimationFrame(() => {
      location.hash = hash;
    });
    return;
  }

  location.hash = hash;
};

const navigateToTurn = (turnOrIndex) => {
  const turn = typeof turnOrIndex === 'number'
    ? orderedTurns[turnOrIndex]
    : turnOrIndex;

  if (!turn?.id) return;

  setMessageHash(`#message-${turn.id}`);
  flashWhenMounted(turn.id);
};
```

Примечание: `location.hash` в Chromium вызывает `popstate`, а роутер OpenCode слушает именно `popstate`. Если в целевом браузере это не так, fallback:

```js
history.pushState(
  history.state,
  '',
  location.pathname + location.search + `#message-${turn.id}`
);
window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
```

`HashChangeEvent` здесь не подходит: приложение его не слушает.

2. Заменить вызовы `scrollToTurn(i)` на `navigateToTurn(i)`:

- click по тику;
- click по поповеру;
- Alt+Arrow hotkeys.

3. **Не удалять** `scrollToTurn` в этом коммите. Оставить его как fallback на одну итерацию, пока не проверены:

- повторный клик по тому же тику;
- переход к сообщению, которого нет в DOM;
- загрузка истории;
- sticky-header.

Можно добавить `CONFIG.nativeHashNavigation = true`; при `false` `navigateToTurn` вызывает старый `scrollToTurn`. Это даёт реальный fallback, а не просто мёртвый код.

**Что сделать (коммит 2 — удалить legacy seek после проверки):**

Удалить:

- `seekingId`, `seekAbort`;
- `cancelActiveSeek`;
- `waitForVirtualRender`;
- `scrollToTurn` целиком;
- `CONFIG.maxSeekSteps` и `CONFIG.scrollTopMargin`, если больше не используются;
- CSS `@keyframes oc-qnav-seek-pulse` и `.oc-qnav-item.is-seeking`;
- `is-seeking` в `updateWave`;
- вызовы `cancelActiveSeek()` в `renderRail` и при смене сессии.

Оставить `flashElement` — он используется после hash-перехода.

**Проверка:**

- клик по старому сообщению меняет URL на `#message-...`;
- приложение само прокручивает к пользовательскому сообщению;
- sticky-header не закрывает сообщение;
- повторный клик по тому же тику снова прокручивает;
- переход к сообщению, которого нет в DOM, работает;
- при ручной прокрутке во время перехода ничего не «борется» со скроллом;
- после второго коммита в коде не осталось `setTimeout`-циклов seek;
- `location.hash` проверен в целевом браузере (Chromium/Firefox/Safari), а не только в теории.

**Коммиты:**

1. `feat: use native message hash navigation`
2. `refactor: remove legacy seek fallback`

---

### P1-2. Починить сохранение нескольких сессий

**Читать:** `opencode-web-minimap.user.js:98-127`.

**Проблема:** один `persistTimer` на все сессии; при переключении сессий можно потерять изменения предыдущей.

**Что сделать:**

```js
const dirtySessions = new Set();
let persistTimer = 0;

const flushPersist = () => {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = 0;
  }
  if (dirtySessions.size === 0) return;

  const all = readJsonStorage(STORAGE_TURNS_KEY, {});

  for (const sessionId of dirtySessions) {
    const map = sessionStore.get(sessionId);
    if (!map) continue;

    all[sessionId] = {
      updatedAt: Date.now(),
      items: [...map.values()].map((t) => ({
        id: t.id,
        seq: t.seq ?? null,
        assistantSeq: t.assistantSeq ?? null,
        assistantCompleted: t.assistantCompleted ?? null,
        rowIndex: t.rowIndex ?? null,
        top: t.top ?? null,
        userText: t.userText || '',
        assistantText: t.assistantText || '',
        fromApi: Boolean(t.fromApi),
        assistantFromApi: Boolean(t.assistantFromApi)
      }))
    };
  }

  dirtySessions.clear();

  const keys = Object.keys(all);
  if (keys.length > CONFIG.maxCachedSessions) {
    keys
      .sort((a, b) => (all[a].updatedAt || 0) - (all[b].updatedAt || 0))
      .slice(0, keys.length - CONFIG.maxCachedSessions)
      .forEach((key) => delete all[key]);
  }

  writeJsonStorage(STORAGE_TURNS_KEY, all);
};

const schedulePersist = (sessionId) => {
  if (sessionId) dirtySessions.add(sessionId);
  if (persistTimer) return;
  persistTimer = setTimeout(flushPersist, 450);
};
```

Добавить в `boot`:

```js
window.addEventListener('pagehide', flushPersist);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushPersist();
});
```

**Проверка:**

- обновить данные в сессии A, переключиться на B, обновить B, перезагрузить страницу — обе сессии на месте;
- `pagehide` сохраняет последние изменения;
- LRU по-прежнему ограничивает число сессий;
- сохранение не теряет `assistantCompleted`/`assistantFromApi` (это важно для P2-2).

**Коммит:** `fix: persist all dirty sessions`

---

### P1-3. Сохранять hover и scroll при перестройке рейла

**Читать:** `opencode-web-minimap.user.js:545-557`, `809-861`, `1100-1169`.

**Проблема:** `rail.innerHTML = ""` сбрасывает `scrollTop`; `hoveredIndex` после перестройки может указывать на другой ход. При загрузке старых сообщений сверху номер хода сдвигается, поэтому индекс — плохой якорь.

**Что сделать:**

1. Добавить состояние:

```js
let hoveredTurnId = null;
```

2. В `showPopover(index)`:

```js
hoveredIndex = index;
hoveredTurnId = orderedTurns[index]?.id ?? null;
```

3. В `scheduleHide()` и при смене сессии очищать оба:

```js
hoveredIndex = -1;
hoveredTurnId = null;
```

4. В `renderRail` перед перестройкой сохранить hovered id и **первый видимый ход**, а не только `scrollTop`:

```js
const railRect = rail.getBoundingClientRect();
const previousScrollTop = rail.scrollTop;
const previousHoveredId = hoveredTurnId;

const firstVisibleIndex = itemButtons.findIndex(
  (btn) => btn.getBoundingClientRect().bottom > railRect.top
);
const previousFirstId = firstVisibleIndex >= 0
  ? orderedTurns[firstVisibleIndex]?.id ?? null
  : null;
const previousFirstOffset = firstVisibleIndex >= 0
  ? itemButtons[firstVisibleIndex].getBoundingClientRect().top - railRect.top
  : 0;
```

5. После перестройки восстановить позицию по первому видимому ходу:

```js
hoveredIndex = previousHoveredId
  ? orderedTurns.findIndex((t) => t.id === previousHoveredId)
  : -1;
hoveredTurnId = hoveredIndex >= 0 ? previousHoveredId : null;

const newFirstIndex = previousFirstId
  ? orderedTurns.findIndex((t) => t.id === previousFirstId)
  : -1;
const newFirstBtn = newFirstIndex >= 0 ? itemButtons[newFirstIndex] : null;

if (newFirstBtn) {
  const newOffset = newFirstBtn.getBoundingClientRect().top - rail.getBoundingClientRect().top;
  rail.scrollTop += newOffset - previousFirstOffset;
} else {
  rail.scrollTop = previousScrollTop;
}

if (hoveredIndex < 0) {
  popover.classList.remove('is-open');
}
```

6. Убрать из сигнатуры длину `userText`:

```js
const sig = `${currentSessionId}#${orderedTurns
  .map((t) => t.id)
  .join('|')}`;
```

Текст в поповере читается из актуального `orderedTurns`, поэтому перестройка кнопок при изменении только текста не нужна.

7. Если поповер открыт, обновлять его содержимое после `scanMountedDom` по `hoveredTurnId`, а не по индексу:

```js
const refreshPopover = () => {
  const turn = hoveredTurnId
    ? orderedTurns.find((t) => t.id === hoveredTurnId)
    : null;
  if (!turn) return;

  const index = orderedTurns.indexOf(turn);
  popTitle.textContent = turn.userText || `Сообщение #${index + 1}`;
  // ... обновить body и bookmark, без изменения позиции
};
```

Можно разделить `showPopover` на `renderPopoverContent(turn)` + `positionPopover(button)`.

**Проверка:**

- при появлении нового сообщения рейл не прыгает в начало;
- при загрузке старых сообщений сверху остаётся видимым тот же ход;
- hover и открытый поповер не теряются;
- bookmark и переход срабатывают по тому же ходу, на который наведён курсор;
- при изменении только текста кнопки не пересоздаются.

**Коммит:** `fix: preserve rail hover and scroll on rerender`

---

### P1-4. Не перехватывать горячие клавиши в редакторе

**Читать:** `opencode-web-minimap.user.js:1198-1213`.

**Проблема:** `Alt+ArrowUp/Down` срабатывает, когда фокус в composer/contenteditable; на macOS это ломает перемещение по словам.

**Что сделать:**

Добавить helper:

```js
const isEditableTarget = (target) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) ||
    Boolean(target.closest('[contenteditable="true"]')));
```

В keydown добавить проверки до `preventDefault`:

```js
if (e.defaultPrevented) return;
if (e.isComposing) return;
if (isEditableTarget(e.target)) return;

const dialog = document.querySelector('[role="dialog"]');
if (dialog && dialog.getClientRects().length > 0) return;
```

Опционально: вынести шорткат в `CONFIG` и добавить второй вариант (`Alt+J/K`), если Alt+Arrow конфликтует с ОС.

**Проверка:**

- в composer `Alt+Arrow` не двигает таймлайн;
- вне полей ввода шорткаты работают;
- при открытом диалоге/command palette таймлайн не перехватывает клавиши.

**Коммит:** `fix: ignore navigation hotkeys in editable fields`

---

### P2-1. Снизить нагрузку на скролл

**Читать:** `opencode-web-minimap.user.js:747-807`, `1171-1240`.

**Зависимости:** P1-3 (используется `refreshPopover`).

**Проблема:** `onViewportScroll` вызывает `scanMountedDom()` каждый кадр; `getBookmarks()` парсит localStorage на каждый hover.

**Что сделать:**

1. Кэш закладок:

```js
let bookmarksSessionId = null;
let bookmarksCache = new Set();

const getBookmarks = () => {
  if (bookmarksSessionId === currentSessionId) return bookmarksCache;

  const all = readJsonStorage(STORAGE_BOOKMARKS_KEY, {});
  bookmarksCache = new Set(
    Array.isArray(all[currentSessionId]) ? all[currentSessionId] : []
  );
  bookmarksSessionId = currentSessionId;
  return bookmarksCache;
};

const toggleBookmark = (msgId) => {
  const set = new Set(getBookmarks());
  if (set.has(msgId)) set.delete(msgId);
  else set.add(msgId);

  bookmarksCache = set;
  bookmarksSessionId = currentSessionId;

  const all = readJsonStorage(STORAGE_BOOKMARKS_KEY, {});
  all[currentSessionId] = [...set];
  writeJsonStorage(STORAGE_BOOKMARKS_KEY, all);

  return set.has(msgId);
};
```

Добавить `storage` listener для инвалидации кэша между вкладками (опционально).

2. Убрать скан из `onViewportScroll`:

```js
const onViewportScroll = () => {
  if (rafScroll) return;
  rafScroll = requestAnimationFrame(() => {
    rafScroll = 0;
    updateActiveTicks();
    scheduleScan(140);
  });
};
```

3. Добавить отдельный debounced scan. Если изменился набор id — обязательно перестроить рейл:

```js
let scanTimer = 0;

const scheduleScan = (delay = 160) => {
  clearTimeout(scanTimer);
  scanTimer = setTimeout(() => {
    const beforeIds = orderedTurns.map((t) => t.id).join('|');
    const changed = scanMountedDom();
    if (!changed) return;

    orderedTurns = getOrderedTurns();

    const afterIds = orderedTurns.map((t) => t.id).join('|');
    if (beforeIds !== afterIds) {
      // Новый ход найден при скролле: нужен новый тик.
      scheduleRescan(0);
      return;
    }

    refreshPopover();
    updateActiveTicks();
  }, delay);
};
```

`scheduleRescan(0)` вызовет `renderRail`; повторный `scanMountedDom` внутри него уже не изменит набор id и остановится.

4. `scheduleRescan` оставить для структурных изменений (MutationObserver, history), но не вызывать `scanMountedDom` внутри `onViewportScroll`.

5. Опционально: в `updateWave` обновлять только диапазон `hoveredIndex ± WAVE_WIDTHS.length` вместо всех кнопок.

**Проверка:**

- скролл не вызывает DOM-скан на каждый кадр;
- активные тики обновляются плавно;
- превью обновляется с задержкой не более ~200 мс;
- новый ход, найденный при скролле, получает тик без ожидания MutationObserver;
- переключение закладки не читает localStorage повторно при каждом hover;
- нет заметного лага на сессии 500+ сообщений.

**Коммит:** `perf: throttle DOM scans and cache bookmarks`

---

### P2-2. Обновлять превью во время стриминга

**Читать:** `opencode-web-minimap.user.js:1217-1220`.

**Зависимости:** P0-4, P0-5 (правило `assistantCompleted`).

**Проблема:** MutationObserver слушает только `childList`; текст ассистента часто меняется через `characterData`, поэтому превью может оставаться старым.

**Что сделать (вариант B, аккуратный):**

1. Слушать `characterData` только внутри timeline-контейнера, а не на всём `body`:

```js
let timelineObserver = null;
let timelineObserverTarget = null;

const observeTimelineText = () => {
  const timeline = document.querySelector('[data-timeline-virtual-content]');
  if (!timeline || timeline === timelineObserverTarget) return;

  timelineObserver?.disconnect();
  timelineObserverTarget = timeline;
  timelineObserver = new MutationObserver(() => scheduleScan(250));
  timelineObserver.observe(timeline, {
    characterData: true,
    childList: true,
    subtree: true
  });
};
```

Вызывать `observeTimelineText()` после `renderRail`/смены сессии, потому что контейнер может пересоздаваться.

2. `scheduleScan` уже обновляет `assistantText` через `scanMountedDom` и `refreshPopover`, если набор id не изменился. Полный `renderRail` на каждый токен не нужен.

3. Правило финальности берётся из P0-4/P0-5:

- пока `assistantCompleted == null`, DOM может обновлять `assistantText`;
- после `assistantCompleted` API-текст не затирается.

4. Не наблюдать `document.body` целиком: поповер тоже находится в `body`, и его обновление текста может вызвать observer → `scheduleScan` → `refreshPopover` → снова observer.

**Проверка:**

- во время ответа ассистента превью в поповере обновляется;
- нет перестройки рейла на каждый токен;
- CPU не растёт заметно;
- после завершения ответа API-текст остаётся финальным;
- нет цикла от собственного поповера.

**Коммит:** `perf: update popover preview during streaming`

---

### P2-3. Ограничить размер localStorage

**Читать:** `opencode-web-minimap.user.js:99-127`.

**Проблема:** 30 сессий с полными превью могут превысить квоту; `writeJsonStorage` молча глотает ошибку. Расчёт: 30 сессий × 1000 ходов × (220 + 280 + JSON) ≈ 15–18 МБ, а localStorage обычно 5–10 МБ; UTF-16 может удвоить размер. Лимит «1000 ходов» квоту не гарантирует.

**Что сделать (минимум):**

1. Ввести отдельные лимиты для хранения, не для отображения:

```js
const STORAGE_CONFIG = {
  maxTurnsPerSession: 150,
  userPreviewLimit: 120,
  assistantPreviewLimit: 160,
  maxSerializedChars: 2_000_000
};
```

2. При сохранении:

- обрезать ходы до `maxTurnsPerSession` (лучше самые новые, но не терять закладки);
- не хранить `top`/`rowIndex`, если есть `seq` (это layout-зависимые поля);
- использовать короткие превью из `STORAGE_CONFIG`;
- после сборки `JSON.stringify(all)` проверять длину и вытеснять самые старые сессии, пока не уложились в `maxSerializedChars`.

3. Сделать `writeJsonStorage` возвращающим `boolean` и обрабатывать quota error:

```js
const writeJsonStorage = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
};
```

При `false` — удалить самую старую сессию и повторить один раз; если не помогло, оставить данные только в памяти и не падать.

**Что сделать (максимум, если минимума не хватит):**

- перейти на отдельный ключ на сессию:

```text
oc-qnav-turns-v3:<sessionId>
oc-qnav-sessions-v3   // индекс с updatedAt
```

- писать только изменившуюся сессию, а не весь объект;
- мигрировать старый `oc-qnav-turns-v2` или удалить его.

**Проверка:**

- 30 сессий с длинной историей не ломают сохранение;
- квота не превышается;
- LRU продолжает работать;
- закладки не теряются при вытеснении истории;
- старый кэш можно либо мигрировать, либо удалить;
- при quota error в консоли есть понятное предупреждение, а не молчаливая потеря.

**Коммит:** `perf: cap persisted turn history`

---

### P3-1. UX и доступность (опционально)

**Читать:** `opencode-web-minimap.user.js:809-861`, `1100-1213`.

**Что сделать:**

- закрывать поповер по `Escape`;
- закрывать/перепозиционировать поповер при скролле viewport и `resize`;
- `aria-current="true"` для активного тика (если активных несколько, помечать ближайший, а не все);
- `aria-pressed` для закладки;
- фокус на тиках: открывать поповер по `focus`;
- закрывать по `blur` только если фокус ушёл **не в поповер**. Иначе клик по кнопке закладки сначала закроет поповер:

```js
rail.addEventListener('focusout', (e) => {
  if (e.relatedTarget instanceof Node && popover.contains(e.relatedTarget)) return;
  scheduleHide();
});

popover.addEventListener('focusout', (e) => {
  if (e.relatedTarget instanceof Node && popover.contains(e.relatedTarget)) return;
  if (e.relatedTarget instanceof Node && rail.contains(e.relatedTarget)) return;
  scheduleHide();
});
```

- при навигации hotkey/click прокручивать рейл так, чтобы активный тик был виден (`rail.scrollTop` + `offsetTop`, без `scrollIntoView` страницы);
- на touch-устройствах: tap = переход, long-press = превью (или скрыть рейл на очень узких экранах);
- не открывать поповер по focus, если фокус пришёл программно после клика по закладке; проверять `relatedTarget`.

**Проверка:**

- управление с клавиатуры;
- поповер не остаётся висеть после скролла;
- клик по закладке не закрывает поповер раньше времени;
- активный тик не теряется за пределами прокрутки рейла.

**Коммит:** `feat: improve minimap accessibility`

---

## 4. Тестовый план

### 4.1. Обязательные сценарии

1. Открыть сессию с 20+ сообщениями.
2. Открыть сессию с **200+ сообщениями**: гидратация должна загрузить вторую страницу без `400 InvalidCursorError`.
3. Проверить, что число тиков равно числу пользовательских сообщений из API (без `synthetic`, `idle`, `model-switched`, `agent-switched`).
4. Прокрутить в начало: все старые ходы уже есть в рейле (гидратация).
5. Навести на тик: правильный промпт + превью ответа.
6. Кликнуть далёкий старый тик: URL получает `#message-<id>`, приложение прокручивает, sticky-header не перекрывает сообщение.
7. Кликнуть тот же тик повторно: прокрутка повторяется.
8. `Alt+ArrowDown/Up` вне редактора: переход работает.
9. `Alt+Arrow` внутри composer: не перехватывается.
10. Переключить тему light/dark: поповер читаемый.
11. Поставить закладку, перезагрузить страницу: закладка на месте.
12. Отправить новое сообщение: рейл обновляется, hover/scroll не сбрасываются.
13. Переключить сессию: показываются ходы только текущей сессии, закладки не смешиваются.
14. Перезагрузить страницу во время гидратации: данные не теряются, запрос повторяется при необходимости, но не бесконечно.
15. Сервер с паролем: гидратация работает через cookie или `Authorization`.
16. Сервер отвечает 401/404/HTML: сессия не помечается hydrated, после серии попыток включается cooldown, API не долбится на каждом рендере.
17. Сессия 500+ ходов: скролл и hover без заметных лагов.
18. Во время ответа ассистента превью в поповере обновляется; после завершения финальный API-текст не затирается DOM-версией.
19. Старый кэш с `apiIndex` + новая гидратация: порядок не ломается, старые ходы не уезжают в конец.
20. Загрузка старых сообщений сверху: рейл остаётся на том же видимом ходе, hover не теряется.
21. Клик по закладке в открытом поповере не закрывает поповер раньше времени.
22. 30 сессий с длинной историей: сохранение не падает по квоте.

### 4.2. Фикстуры для адаптера

v2, одна страница:

```json
{
  "data": [
    { "id": "msg_u1", "type": "user", "text": "hello", "time": { "created": 100 } },
    { "id": "msg_a1", "type": "assistant", "content": [
      { "type": "reasoning", "text": "thinking" },
      { "type": "text", "text": "world" }
    ], "time": { "created": 101, "completed": 102 } },
    { "id": "msg_s1", "type": "synthetic", "text": "system", "time": { "created": 99 } },
    { "id": "msg_i1", "type": "idle", "outcome": "succeeded", "time": { "created": 103 } },
    { "id": "msg_m1", "type": "model-switched", "time": { "created": 98 } }
  ],
  "cursor": {}
}
```

Ожидание: один ход `msg_u1`, `userText: "hello"`, `assistantText: "world"`, `seq: 100`, `assistantSeq: 101`, `assistantCompleted: 102`.

v2, assistant пришёл раньше user (граница `desc`-страниц):

```json
{
  "data": [
    { "id": "msg_a2", "type": "assistant", "content": [
      { "type": "text", "text": "older answer" }
    ], "time": { "created": 201, "completed": 202 } }
  ],
  "cursor": { "next": "next-page" }
}
```

Следующая страница:

```json
{
  "data": [
    { "id": "msg_u2", "type": "user", "text": "older prompt", "time": { "created": 200 } }
  ],
  "cursor": {}
}
```

Ожидание: после второй страницы `msg_a2` привязывается к `msg_u2`, а не теряется.

v1:

```json
[
  { "info": { "id": "msg_u1", "role": "user", "sessionID": "ses_x" },
    "parts": [{ "type": "text", "text": "hello" }] },
  { "info": { "id": "msg_a1", "role": "assistant", "parentID": "msg_u1", "time": { "created": 101 } },
    "parts": [{ "type": "text", "text": "world" }] }
]
```

Ожидание: один ход `msg_u1`, `userText: "hello"`, `assistantText: "world"`.

Пагинация:

- первый запрос: `?limit=200&order=asc`;
- второй запрос: `?limit=200&cursor=<next>` **без** `order`;
- если `cursor + order` → это ошибка, тест должен её ловить.

### 4.3. Быстрый smoke-test после каждой задачи

```bash
git diff --check
node --check opencode-web-minimap.user.js
```

Затем в браузере:

- открыть сессию;
- полистать вверх/вниз;
- навести на 2-3 тика;
- кликнуть один старый тик;
- проверить консоль на ошибки.

---

## 5. Порядок коммитов

### P0 — выполнено

1. `77a4de0` `fix: restore popover colors in dark theme`
2. `397039d` `feat: parse OpenCode v2 message payloads`
3. `4184c8c` `fix: order turns by message timestamp`
4. `7bc31f1` `fix: classify virtual timeline rows correctly`
5. `ef2316d` `fix: hydrate full message history from v2 API`
6. `c812d57` `fix: drop stale pending previews before hydration`

### P1+ — план

1. `feat: use native message hash navigation` — только включить hash-навигацию, `scrollToTurn` пока оставить
2. `refactor: remove legacy seek fallback` — после ручной проверки hash-перехода
3. `fix: persist all dirty sessions`
4. `fix: preserve rail hover and scroll on rerender`
5. `fix: ignore navigation hotkeys in editable fields`
6. `perf: throttle DOM scans and cache bookmarks`
7. `perf: update popover preview during streaming`
8. `perf: cap persisted turn history`
9. `feat: improve minimap accessibility` (опционально)

P0 можно проверять на 2.2.6 уже сейчас. P1-1 делать с оглядкой на живой тест: первый `location.hash` из bottom-follow режима может сбрасываться приложением; повторный клик по тому же hash требует отдельной проверки.

---

## 6. Риски и запасные варианты

### 6.1. Hash-навигация не сработает

В Chromium `location.hash` вызывает `popstate`, а роутер OpenCode слушает `popstate`; основной путь должен работать. Если в целевом браузере переход не происходит:

- проверить, что hash имеет вид `#message-<userMessageID>`;
- использовать fallback:

```js
history.pushState(
  history.state,
  '',
  location.pathname + location.search + `#message-${turn.id}`
);
window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
```

- **не** использовать `HashChangeEvent`: приложение его не слушает;
- для повторного клика по тому же hash сначала очистить hash и уведомить роутер через `popstate`, затем выставить целевой;
- проверить, не сбрасывает ли приложение hash при скролле;
- как запасной вариант оставить текущий `scrollToTurn`, но:

  - классифицировать строки по P0-4;
  - убрать `compareOrder` по ID, использовать `rowIndex`;
  - добавить offset на высоту sticky-header (`data-session-title`);
  - не использовать `turn.top` от assistant-строк.

### 6.2. API требует авторизацию, которую не удалось перехватить

- использовать cookie (`credentials: "include"`);
- сохранять `Authorization` из `fetch` (Basic-заголовок);
- попробовать Basic из `serverKey`/`server.password`, если он доступен в URL;
- передавать `location[directory]` для v2;
- не помечать сессию hydrated при 401;
- после серии неудач включать cooldown, а не повторять запрос на каждом рендере;
- дать пользователю fallback: мини-карта работает по DOM-строкам без полной истории.

### 6.3. DOM-селекторы изменятся

Все селекторы собрать в одном месте (константы в начале файла или helper-функции). При обновлении OpenCode проверить:

- `[data-slot="session-timeline-scroll"]`;
- `.scroll-view__viewport[data-scrollable]`;
- `[data-timeline-virtual-content]`;
- `[data-timeline-key]`;
- `[data-message-id]`;
- `[data-timeline-row]` (включая `bottom-spacer`);
- `[data-index]`;
- `[data-slot="user-message-text"]`;
- `[data-slot="text-part-body"]`;
- `data-session-title` (sticky-header);
- hash `#message-<id>` и `id="message-<id>"`.

### 6.4. localStorage quota

Если после P2-3 всё ещё встречается quota error:

- перейти на IndexedDB;
- хранить только `id`, `seq`, `userText` и короткий `assistantText`;
- удалять самые старые сессии агрессивнее;
- не хранить `top`/`rowIndex` при наличии `seq`.

---

## 7. Что не входит в этот план

- Переписывание визуального дизайна рейла.
- Поддержка не-localhost страниц.
- Полноценный парсинг SSE/WebSocket-событий OpenCode.
- Синхронизация между вкладками в реальном времени.
- Экспорт/импорт закладок.

---

## 8. Журнал решений и проверок

Заполнять по мере работы.

- [x] P0-1 проверено в dark/light — commit `77a4de0`.
- [x] P0-2 фикстуры v1/v2, synthetic/idle и многостраничный desc проходят — commits `397039d`, `c812d57`.
- [x] P0-3 гидратация 2.2.6 проходит, вторая страница без `order` и без 400 — commit `ef2316d`.
- [x] P0-3 401/HTML не помечает hydrated, cooldown работает.
- [x] P0-3 `location[directory]` передаётся (API принимает; отдельный сервер с не-default directory не гонял).
- [x] P0-4 нет фальшивых ходов — commit `7bc31f1`.
- [x] P0-5 порядок стабилен, смешанный старый кэш не ломает сортировку — commit `4184c8c`; seq-less до гидратации идёт после seq-ходов.
- [ ] P1-1 hash-навигация проверена, повторный клик работает.
- [ ] P1-1b legacy seek удалён после проверки.
- [ ] P1-2 сохранение двух сессий проверено.
- [ ] P1-3 hover/scroll сохраняются, старые сообщения не сдвигают вид.
- [ ] P1-4 composer не перехватывается.
- [ ] P2-1 скролл без лагов, новый ход получает тик.
- [ ] P2-2 превью во время стриминга, финальный API-текст не затирается.
- [ ] P2-3 квота не превышается.
- [ ] P3-1 клавиатура/фокус, закладка не закрывает поповер.

Примечания:

```text
2026-11-30, OpenCode 2.2.6:
- P0-1…P0-5 реализованы и проверены; коммиты 77a4de0, 397039d, 4184c8c,
  7bc31f1, ef2316d, c812d57.
- Живая сессия: 94 сообщения, 4 пользовательских хода, 4 тика без фантомов.
- Гидратация: limit=200&order=asc, затем cursor без order; v1-массив
  (фикстура) и v1-preview работают.
- 401: 4 попытки × 2 префикса за 10 с, затем cooldown 30 с.
- Dark popover: фон/заголовок/текст читаемые; light не изменился.
- Прокрутка через Error/Notice/TurnGap не создаёт тиков.
- Reload: порядок стабилен; assistantCompleted защищает финальный API-текст.
- Отклонения: детерминированный компаратор (seq → rowIndex → top → id);
  pending резолвится в конце payload и очищается перед гидратацией;
  P0-3 использует getApiList для v1-массива и батчит onDataUpdated.
- @version остался 2.0.0 — поднять перед публикацией.
```
