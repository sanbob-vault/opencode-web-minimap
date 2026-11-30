# План доработки OpenCode Web Minimap

Статус: draft  
База: `opencode-web-minimap.user.js` (1246 строк)  
Проверено на: OpenCode 2.2.6 (веб-бандл + API)  
Цель: починить работу с актуальным API, упростить навигацию и снизить нагрузку на DOM/CPU.

---

## Как пользоваться этим планом

- Задачи идут отдельными коммитами. Не обязательно делать всё за один проход.
- В каждой задаче указаны только те диапазоны строк, которые нужно открыть. Не перечитывай файл целиком.
- Номера строк даны от исходной версии. После правок ориентируйся на имена функций — они в плане указаны.
- После каждой задачи проверяй `git diff --check` и делай быстрый smoke-test (открыть сессию, полистать, навести на тики).
- Если контекст заканчивается — заверши текущую задачу, закоммить, начни следующую с её раздела.
- Все спорные решения и результаты проверок записывай в конец этого файла, а не держи в чате.

### Индекс задач

| ID | Задача | Зависит от | Объём |
| --- | --- | --- | --- |
| P0-1 | Тёмная тема поповера | — | маленький |
| P0-2 | Адаптер API v2 | — | средний |
| P0-3 | Гидратация истории | P0-2 | средний |
| P0-4 | Классификация строк | — | маленький |
| P0-5 | Стабильный порядок | P0-2 | средний |
| P1-1 | Hash-навигация | P0-4, P0-5 | большой (удаление seek) |
| P1-2 | Сохранение сессий | — | маленький |
| P1-3 | Hover/scroll при перестройке | P1-1 | маленький |
| P1-4 | Горячие клавиши | — | маленький |
| P2-1 | Производительность скролла | P1-3 | средний |
| P2-2 | Превью при стриминге | P2-1 | маленький |
| P2-3 | Лимит localStorage | P0-5 | средний |
| P3-1 | Доступность и UX | P1-1 | средний |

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

Важные отличия от старого v1:

- вместо `role` — `type`;
- вместо `parts` — `content`;
- у пользовательских сообщений текст лежит в `text`;
- у assistant финальный текст — элементы `content[]` с `type: "text"`;
- `synthetic` не является ходом пользователя;
- assistant не имеет `parentID`, поэтому привязка к пользовательскому ходу — по порядку `time.created`;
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
- `data-timeline-row` принимает значения: `UserMessage`, `AssistantPart`, `Thinking`, `Error`, `Retry`, `TurnDivider`, `Shell`, `Notice`, `TurnGap`, `TurnDiff`, `Activity`, `CompactionQueued`.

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

Это заменяет ручной seek из `scrollToTurn()`.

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

- сохранять `Authorization` из перехваченного `fetch`;
- отправлять `credentials: "include"`;
- не отмечать сессию как hydrated, пока запрос не удался успешно.

---

## 2. Целевая модель данных

Один ход = одно пользовательское сообщение.

```ts
type Turn = {
  id: string;              // ID user message
  seq: number | null;      // time.created из API, фолбэк — старый apiIndex
  assistantSeq: number | null; // time.created assistant-сообщения, к которому относится превью
  rowIndex: number | null; // индекс строки в virtual list, только для fallback
  top: number | null;      // позиция строки, только для fallback
  userText: string;        // превью промпта
  assistantText: string;   // превью последнего/финального ответа
  fromApi: boolean;        // userText получен из API
};
```

Инварианты:

- `id` — всегда ID `UserMessage`.
- `seq` — единственный основной ключ сортировки.
- `top`/`rowIndex` не участвуют в сортировке, если есть `seq`.
- Только `UserMessage` может менять `top`/`rowIndex`.
- Только `AssistantPart` может обновлять `assistantText` из DOM.
- `orderedTurns` должен обновляться после каждого скана, который изменил map.

---

## 3. Задачи

### P0-1. Починить цвета поповера в тёмной теме

**Читать:** `opencode-web-minimap.user.js:318-356`.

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

**Читать:** `opencode-web-minimap.user.js:188-250`, `127-186`.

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

  // v1
  if (info.role === 'user' || info.role === 'assistant') {
    return {
      kind: info.role,
      id: info.id,
      parentID: info.parentID || info.parentId || null,
      sessionID: info.sessionID || info.sessionId || null,
      text: extractPartsText(item.parts || info.parts),
      created
    };
  }

  // v2
  if (info.type === 'user') {
    return {
      kind: 'user',
      id: info.id,
      sessionID: info.sessionID || null,
      text: typeof info.text === 'string' ? info.text.trim() : '',
      created
    };
  }

  if (info.type === 'assistant') {
    return {
      kind: 'assistant',
      id: info.id,
      parentID: info.parentID || null,
      sessionID: info.sessionID || null,
      text: extractContentText(info.content),
      created
    };
  }

  // synthetic, compaction, model-switched и прочее — не ходы
  return null;
};
```

4. Добавить поиск пользователя для assistant без `parentID`:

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

  for (const message of parsed) {
    const sid = message.sessionID || fallbackSessionId;

    if (message.kind === 'user') {
      lastUserId = message.id;
      if (upsertTurn(sid, message.id, {
        seq: message.created,
        userText: message.text || '(без текста)',
        fromApi: true
      })) {
        anyChange = true;
      }
      continue;
    }

    if (message.kind !== 'assistant' || !message.text) continue;

    const parentId = message.parentID
      || lastUserId
      || findPrecedingUserId(sid, message.created);

    if (!parentId) continue;

    if (upsertTurn(sid, parentId, {
      assistantText: message.text,
      assistantSeq: message.created,
      fromApi: true
    })) {
      anyChange = true;
    }
  }

  if (anyChange && typeof onDataUpdated === 'function') {
    onDataUpdated();
  }

  return anyChange;
};
```

6. Убрать старый `userCounter`/`apiIndex` из этого цикла. `apiIndex` остаётся только как поле миграции старого кэша.

Примечание: `assistantSeq` начнёт учитываться только после P0-5. До этого адаптер всё равно работает, просто использует старую эвристику «длиннее — значит лучше».

**Проверка:**

- v2-ответ с `type: "user"` / `"assistant"` / `"synthetic"` даёт один ход и превью ответа;
- `synthetic` не попадает в шкалу;
- v1-ответ по-прежнему работает;
- ассистент без `parentID` привязывается к ближайшему предыдущему пользователю;
- ответ в порядке `desc` после сортировки даёт тот же результат, что `asc`.

**Коммит:** `feat: parse OpenCode v2 message payloads`

---

### P0-3. Починить гидратацию истории

**Читать:** `opencode-web-minimap.user.js:33-63`, `252-301`, `692-710`.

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

2. В `installFetchTap` при разборе URL сохранять префикс:

```js
const pathMatch = parsed.pathname.match(/^(.*)\/session\/[^/]+\/message(?:\/|$)/);
if (pathMatch) lastApiMeta.apiPrefix = pathMatch[1] || '';
```

3. Там же сохранять заголовки:

```js
const rawHeaders = init?.headers || (input instanceof Request ? input.headers : null);
if (rawHeaders) {
  try {
    const headers = rawHeaders instanceof Headers ? rawHeaders : new Headers(rawHeaders);
    const auth = headers.get('authorization');
    if (auth) lastApiMeta.auth = auth;
    const dir = headers.get('x-opencode-directory');
    if (dir) lastApiMeta.directory = dir;
  } catch { /* ignore */ }
}
```

4. Переписать `tryHydrateFromApi`:

```js
const hydrateInFlight = new Set();
const hydratedSessions = new Set();
const hydrationAttempts = new Map();

const tryHydrateFromApi = async (sessionId, attempt = 0) => {
  if (!sessionId?.startsWith('ses_')) return;
  if (hydratedSessions.has(sessionId) || hydrateInFlight.has(sessionId)) return;

  hydrateInFlight.add(sessionId);
  let success = false;

  try {
    const origin = lastApiMeta.origin || decodeServerOrigin();
    const observedPrefix = lastApiMeta.apiPrefix;
    const prefixes = observedPrefix != null
      ? [...new Set([observedPrefix, observedPrefix ? '' : '/api'])]
      : ['/api', ''];

    for (const prefix of prefixes) {
      const url = new URL(
        `${prefix}/session/${encodeURIComponent(sessionId)}/message`,
        origin
      );
      url.searchParams.set('limit', '200');
      url.searchParams.set('order', 'asc');
      if (lastApiMeta.directory) {
        url.searchParams.set('directory', lastApiMeta.directory);
      }

      const headers = {};
      if (lastApiMeta.auth) headers.Authorization = lastApiMeta.auth;
      if (lastApiMeta.directory) {
        headers['x-opencode-directory'] = lastApiMeta.directory;
      }

      let cursor = null;
      let page = 0;
      let usable = true;

      do {
        if (cursor) url.searchParams.set('cursor', cursor);

        const res = await nativeFetch(url.href, {
          credentials: 'include',
          headers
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
        ingestApiMessages(sessionId, data);

        cursor = data?.cursor?.next ?? null;
        page += 1;
      } while (cursor && page < 20);

      if (usable) {
        success = true;
        break;
      }
    }
  } catch {
    /* allow retry */
  } finally {
    hydrateInFlight.delete(sessionId);

    if (success) {
      hydratedSessions.add(sessionId);
    } else {
      const nextAttempt = attempt + 1;
      hydrationAttempts.set(sessionId, nextAttempt);
      if (nextAttempt <= 3) {
        setTimeout(
          () => tryHydrateFromApi(sessionId, nextAttempt),
          1500 * nextAttempt
        );
      }
    }
  }
};
```

5. Убедиться, что `ingestApiMessages` сам вызывает `onDataUpdated`; в гидратации второй вызов не нужен.

**Проверка:**

- на 2.2.6 сессия с историей загружает все страницы, а не только первый экран;
- `/session/...` (SPA HTML) не считается успехом;
- при 401/404 сессия не помечается hydrated и повторяется;
- при защищённом сервере используется `Authorization` из перехваченного запроса или cookie;
- повторный вызов не дублирует запросы.

**Коммит:** `fix: hydrate full message history from v2 API`

---

### P0-4. Исправить классификацию строк

**Читать:** `opencode-web-minimap.user.js:583-629`, `663-690`, `766-798`.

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

2. В `scanMountedDom` оставить только:

```js
if (row.isUser) {
  // userText, rowIndex, top
} else if (row.isAssistant) {
  // assistantText, но не затирать API-превью
}
```

Для assistant добавить условие, чтобы DOM не затирал API:

```js
const existing = getSessionMap(currentSessionId).get(row.msgId);
if (existing && existing.assistantSeq == null && assistantText) {
  if (upsertTurn(currentSessionId, row.msgId, { assistantText })) {
    changed = true;
  }
}
```

3. В `updateActiveTicks` продолжать использовать `isIgnored`, но теперь в `visibleIds` попадут только реальные части хода.

**Проверка:**

- `Shell`, `Error`, `Thinking` не создают новых ходов;
- количество тиков совпадает с количеством `UserMessage` из API;
- подсветка остаётся активной, когда виден только ответ ассистента;
- `top`/`rowIndex` пользовательского хода не меняются от assistant-строк.

**Коммит:** `fix: classify virtual timeline rows correctly`

---

### P0-5. Стабильный порядок ходов

**Читать:** `opencode-web-minimap.user.js:80-125`, `127-186`, `712-723`.

**Зависимости:** P0-2.

**Что сделать:**

1. В `getSessionMap` при загрузке нормализовать старые поля:

```js
map.set(item.id, {
  ...item,
  seq: Number.isFinite(item.seq)
    ? item.seq
    : Number.isFinite(item.apiIndex)
      ? item.apiIndex
      : null,
  assistantSeq: Number.isFinite(item.assistantSeq) ? item.assistantSeq : null
});
```

2. В `upsertTurn` добавить в объект `prev` поля `seq: null` и `assistantSeq: null`, затем обработку `seq` и `assistantSeq`:

```js
if (patch.seq != null && next.seq !== patch.seq) {
  next.seq = patch.seq;
  changed = true;
}
```

Для assistant заменить существующий блок обновления `assistantText` (строки ~171-179) на:

```js
if (patch.assistantText) {
  const cleaned = cleanText(patch.assistantText, CONFIG.assistantPreviewLimit);
  const nextSeq = Number.isFinite(patch.assistantSeq)
    ? patch.assistantSeq
    : null;
  const prevSeq = Number.isFinite(next.assistantSeq)
    ? next.assistantSeq
    : null;

  const isFirst = !next.assistantText;
  const isNewer = nextSeq != null && (prevSeq == null || nextSeq >= prevSeq);
  const isLonger = nextSeq == null && cleaned.length > (next.assistantText || '').length;

  if (cleaned && (isFirst || isNewer || isLonger)) {
    next.assistantText = cleaned;
    if (nextSeq != null) next.assistantSeq = nextSeq;
    changed = true;
  }
}
```

3. В `schedulePersist` сохранять `seq` и `assistantSeq`:

```js
items: [...map.values()].map((t) => ({
  id: t.id,
  seq: t.seq ?? null,
  assistantSeq: t.assistantSeq ?? null,
  rowIndex: t.rowIndex ?? null,
  top: t.top ?? null,
  userText: t.userText || '',
  assistantText: t.assistantText || '',
  fromApi: Boolean(t.fromApi)
}))
```

`apiIndex` больше не записывать.

4. Переписать `getOrderedTurns`:

```js
const getOrderedTurns = () => {
  const map = getSessionMap(currentSessionId);
  const list = [...map.values()]
    .filter((t) => t.userText || t.fromApi || t.assistantText);

  const hasSeq = list.some((t) => Number.isFinite(t.seq));

  list.sort((a, b) => {
    if (hasSeq) {
      const as = Number.isFinite(a.seq) ? a.seq : Infinity;
      const bs = Number.isFinite(b.seq) ? b.seq : Infinity;
      if (as !== bs) return as - bs;
    } else {
      const ar = Number.isFinite(a.rowIndex) ? a.rowIndex : Infinity;
      const br = Number.isFinite(b.rowIndex) ? b.rowIndex : Infinity;
      if (ar !== br) return ar - br;
    }
    return a.id.localeCompare(b.id);
  });

  return list;
};
```

**Проверка:**

- в сессии с ответом `order=desc` порядок после ingest такой же, как `asc`;
- после перезагрузки порядок не «прыгает»;
- старый кэш с `apiIndex` продолжает сортироваться;
- новый ответ ассистента заменяет превью, даже если он короче предыдущего.

**Коммит:** `fix: order turns by message timestamp`

---

### P1-1. Перейти на нативную hash-навигацию

**Читать:** `opencode-web-minimap.user.js:543-555`, `744-764`, `800-805`, `807-859`, `878-1081`, `1100-1211`.

**Зависимости:** P0-4, P0-5.

**Цель:** удалить ручной seek и использовать `#message-<userMessageID>`.

**Что сделать:**

1. Добавить функции:

```js
const findTurnRow = (id) =>
  document.querySelector(
    `[data-timeline-virtual-content] [data-message-id="${CSS.escape(id)}"]`
  );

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

const navigateToTurn = (turnOrIndex) => {
  const turn = typeof turnOrIndex === 'number'
    ? orderedTurns[turnOrIndex]
    : turnOrIndex;

  if (!turn?.id) return;

  const hash = `#message-${turn.id}`;

  if (location.hash === hash) {
    // Чтобы приложение снова обработало тот же hash
    history.replaceState(history.state, '', location.pathname + location.search);
    requestAnimationFrame(() => {
      location.hash = hash;
    });
  } else {
    location.hash = hash;
  }

  flashWhenMounted(turn.id);
};
```

Если на практике `location.hash` в приложении 2.2.6 не сработает, проверить вариант:

```js
history.replaceState(
  history.state,
  '',
  location.pathname + location.search + `#message-${turn.id}`
);
window.dispatchEvent(new HashChangeEvent('hashchange'));
```

2. Заменить все вызовы `scrollToTurn(i)` на `navigateToTurn(i)`:

- click по тику;
- click по поповеру;
- Alt+Arrow hotkeys.

3. Удалить:

- `seekingId`, `seekAbort`;
- `cancelActiveSeek`;
- `waitForVirtualRender`;
- `scrollToTurn` целиком;
- `CONFIG.maxSeekSteps` и `CONFIG.scrollTopMargin`, если больше не используются;
- CSS `@keyframes oc-qnav-seek-pulse` и `.oc-qnav-item.is-seeking`;
- `is-seeking` в `updateWave`;
- вызовы `cancelActiveSeek()` в `renderRail` и при смене сессии.

4. Оставить `flashElement` — он используется после hash-перехода.

**Проверка:**

- клик по старому сообщению меняет URL на `#message-...`;
- приложение само прокручивает к пользовательскому сообщению;
- sticky-header не закрывает сообщение;
- повторный клик по тому же тику снова прокручивает;
- переход к сообщению, которого нет в DOM, работает;
- при ручной прокрутке во время перехода ничего не «борется» со скроллом;
- в коде не осталось `setTimeout`-циклов seek.

**Коммит:** `feat: use native message hash navigation`

---

### P1-2. Починить сохранение нескольких сессий

**Читать:** `opencode-web-minimap.user.js:96-125`.

**Проблема:** один `persistTimer` на все сессии; при переключении сессий можно потерять изменения предыдущей.

**Что сделать:**

```js
const dirtySessions = new Set();
let persistTimer = 0;

const flushPersist = () => {
  persistTimer = 0;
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
        rowIndex: t.rowIndex ?? null,
        top: t.top ?? null,
        userText: t.userText || '',
        assistantText: t.assistantText || '',
        fromApi: Boolean(t.fromApi)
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
- LRU по-прежнему ограничивает число сессий.

**Коммит:** `fix: persist all dirty sessions`

---

### P1-3. Сохранять hover и scroll при перестройке рейла

**Читать:** `opencode-web-minimap.user.js:543-555`, `807-859`, `1100-1167`.

**Проблема:** `rail.innerHTML = ""` сбрасывает `scrollTop`; `hoveredIndex` после перестройки может указывать на другой ход.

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

3. В `scheduleHide()` очищать оба:

```js
hoveredIndex = -1;
hoveredTurnId = null;
```

4. В `renderRail` перед перестройкой сохранить:

```js
const previousScrollTop = rail.scrollTop;
const previousHoveredId = hoveredTurnId;
```

5. После перестройки:

```js
rail.scrollTop = previousScrollTop;
hoveredIndex = previousHoveredId
  ? orderedTurns.findIndex((t) => t.id === previousHoveredId)
  : -1;
hoveredTurnId = hoveredIndex >= 0 ? previousHoveredId : null;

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

7. Если поповер открыт, обновлять его содержимое после `scanMountedDom`:

```js
const refreshPopover = () => {
  if (hoveredIndex < 0) return;
  const turn = orderedTurns[hoveredIndex];
  if (!turn) return;
  popTitle.textContent = turn.userText || `Сообщение #${hoveredIndex + 1}`;
  // ... обновить body и bookmark, без изменения позиции
};
```

Можно разделить `showPopover` на `renderPopoverContent(index)` + `positionPopover(button)`.

**Проверка:**

- при появлении нового сообщения рейл не прыгает в начало;
- hover и открытый поповер не теряются;
- bookmark и переход срабатывают по тому же ходу, на который наведён курсор;
- при изменении только текста кнопки не пересоздаются.

**Коммит:** `fix: preserve rail hover and scroll on rerender`

---

### P1-4. Не перехватывать горячие клавиши в редакторе

**Читать:** `opencode-web-minimap.user.js:1196-1211`.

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

**Читать:** `opencode-web-minimap.user.js:744-805`, `1169-1238`.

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

3. Добавить отдельный debounced scan:

```js
let scanTimer = 0;

const scheduleScan = (delay = 160) => {
  clearTimeout(scanTimer);
  scanTimer = setTimeout(() => {
    const changed = scanMountedDom();
    if (!changed) return;
    orderedTurns = getOrderedTurns();
    refreshPopover();
    updateActiveTicks();
  }, delay);
};
```

4. `scheduleRescan` оставить для структурных изменений (MutationObserver, history), но не вызывать `scanMountedDom` внутри `onViewportScroll`.

5. Опционально: в `updateWave` обновлять только диапазон `hoveredIndex ± WAVE_WIDTHS.length` вместо всех кнопок.

**Проверка:**

- скролл не вызывает DOM-скан на каждый кадр;
- активные тики обновляются плавно;
- превью обновляется с задержкой не более ~200 мс;
- переключение закладки не читает localStorage повторно при каждом hover;
- нет заметного лага на сессии 500+ сообщений.

**Коммит:** `perf: throttle DOM scans and cache bookmarks`

---

### P2-2. Обновлять превью во время стриминга (опционально)

**Читать:** `opencode-web-minimap.user.js:1213-1218`.

**Проблема:** MutationObserver слушает только `childList`; текст ассистента часто меняется через `characterData`, поэтому превью может оставаться старым.

**Вариант A (простой):**

Добавить второй observer с debounce только для скана:

```js
new MutationObserver(() => scheduleScan(300)).observe(appRoot, {
  characterData: true,
  subtree: true
});
```

**Вариант B (аккуратнее):**

Слушать `characterData` только внутри `[data-timeline-virtual-content]`, обновлять только `assistantText` у смонтированных ходов и не вызывать полный `renderRail`.

**Проверка:**

- во время ответа ассистента превью в поповере обновляется;
- нет перестройки рейла на каждый токен;
- CPU не растёт заметно.

**Коммит:** `perf: update popover preview during streaming`

---

### P2-3. Ограничить размер localStorage (опционально)

**Читать:** `opencode-web-minimap.user.js:96-125`.

**Проблема:** 30 сессий с полными превью могут превысить квоту; `writeJsonStorage` молча глотает ошибку.

**Что сделать (минимум):**

- ограничить число ходов на сессию (например, 1000);
- не хранить `top`/`rowIndex`, если `seq` уже есть (это layout-зависимые поля);
- уменьшить `assistantPreviewLimit` для хранения (например, 200 символов).

**Что сделать (максимум):**

- перейти на отдельный ключ на сессию:

```text
oc-qnav-turns-v3:<sessionId>
oc-qnav-sessions-v3   // индекс с updatedAt
```

- писать только изменившуюся сессию, а не весь объект.

**Проверка:**

- 30 сессий с длинной историей не ломают сохранение;
- квота не превышается;
- LRU продолжает работать;
- старый кэш можно либо мигрировать, либо удалить.

**Коммит:** `perf: cap persisted turn history`

---

### P3-1. UX и доступность (опционально)

**Читать:** `opencode-web-minimap.user.js:807-859`, `1100-1211`.

**Что сделать:**

- закрывать поповер по `Escape`;
- закрывать/перепозиционировать поповер при скролле viewport и `resize`;
- `aria-current="true"` для активного тика;
- `aria-pressed` для закладки;
- фокус на тиках: открывать поповер по `focus`, закрывать по `blur`;
- при навигации hotkey/click прокручивать рейл так, чтобы активный тик был виден (`rail.scrollTop` + `offsetTop`, без `scrollIntoView` страницы);
- на touch-устройствах: tap = переход, long-press = превью (или скрыть рейл на очень узких экранах).

**Проверка:**

- управление с клавиатуры;
- поповер не остаётся висеть после скролла;
- активный тик не теряется за пределами прокрутки рейла.

**Коммит:** `feat: improve minimap accessibility`

---

## 4. Тестовый план

### 4.1. Обязательные сценарии

1. Открыть сессию с 20+ сообщениями.
2. Проверить, что число тиков равно числу пользовательских сообщений из API (без `synthetic`).
3. Прокрутить в начало: все старые ходы уже есть в рейле (гидратация).
4. Навести на тик: правильный промпт + превью ответа.
5. Кликнуть далёкий старый тик: URL получает `#message-<id>`, приложение прокручивает, sticky-header не перекрывает сообщение.
6. Кликнуть тот же тик повторно: прокрутка повторяется.
7. `Alt+ArrowDown/Up` вне редактора: переход работает.
8. `Alt+Arrow` внутри composer: не перехватывается.
9. Переключить тему light/dark: поповер читаемый.
10. Поставить закладку, перезагрузить страницу: закладка на месте.
11. Отправить новое сообщение: рейл обновляется, hover/scroll не сбрасываются.
12. Переключить сессию: показываются ходы только текущей сессии, закладки не смешиваются.
13. Перезагрузить страницу во время гидратации: данные не теряются, запрос повторяется при необходимости.
14. Сервер с паролем: гидратация работает через cookie или `Authorization`.
15. Сессия 500+ ходов: скролл и hover без заметных лагов.

### 4.2. Фикстуры для адаптера

v2:

```json
{
  "data": [
    { "id": "msg_u1", "type": "user", "text": "hello", "time": { "created": 100 } },
    { "id": "msg_a1", "type": "assistant", "content": [
      { "type": "reasoning", "text": "thinking" },
      { "type": "text", "text": "world" }
    ], "time": { "created": 101 } },
    { "id": "msg_s1", "type": "synthetic", "text": "system", "time": { "created": 99 } }
  ],
  "cursor": {}
}
```

Ожидание: один ход `msg_u1`, `userText: "hello"`, `assistantText: "world"`, `seq: 100`.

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

1. `fix: restore popover colors in dark theme`
2. `fix: classify virtual timeline rows correctly`
3. `feat: parse OpenCode v2 message payloads`
4. `fix: order turns by message timestamp`
5. `fix: hydrate full message history from v2 API`
6. `feat: use native message hash navigation`
7. `fix: persist all dirty sessions`
8. `fix: preserve rail hover and scroll on rerender`
9. `fix: ignore navigation hotkeys in editable fields`
10. `perf: throttle DOM scans and cache bookmarks`
11. `perf: update popover preview during streaming`
12. `perf: cap persisted turn history`

После 5-го пункта уже можно проверить основной сценарий на 2.2.6, не дожидаясь рефакторинга навигации. После 6-го — удалить старый seek и уменьшить файл.

---

## 6. Риски и запасные варианты

### 6.1. Hash-навигация не сработает

Если `location.hash` в 2.2.6 не вызывает нужный переход:

- проверить `history.replaceState` + `HashChangeEvent("hashchange")`;
- проверить, не сбрасывает ли приложение hash при скролле;
- как запасной вариант оставить текущий `scrollToTurn`, но:

  - классифицировать строки по P0-4;
  - убрать `compareOrder` по ID, использовать `rowIndex`;
  - добавить offset на высоту sticky-header (`data-session-title`);
  - не использовать `turn.top` от assistant-строк.

### 6.2. API требует авторизацию, которую не удалось перехватить

- использовать cookie (`credentials: "include"`);
- попробовать Basic из `serverKey`/`server.password`, если он доступен в URL;
- не помечать сессию hydrated при 401;
- дать пользователю fallback: мини-карта работает по DOM-строкам без полной истории.

### 6.3. DOM-селекторы изменятся

Все селекторы собрать в одном месте (константы в начале файла или helper-функции). При обновлении OpenCode проверить:

- `[data-slot="session-timeline-scroll"]`;
- `.scroll-view__viewport[data-scrollable]`;
- `[data-timeline-virtual-content]`;
- `[data-timeline-key]`;
- `[data-message-id]`;
- `[data-timeline-row]`;
- `[data-index]`;
- `[data-slot="user-message-text"]`;
- `[data-slot="text-part-body"]`.

### 6.4. localStorage quota

Если после P2-3 всё ещё встречается quota error:

- перейти на IndexedDB;
- хранить только `id`, `seq`, `userText` и короткий `assistantText`;
- удалять самые старые сессии агрессивнее.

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

- [ ] P0-1 проверено в dark/light.
- [ ] P0-2 фикстуры v1/v2 проходят.
- [ ] P0-3 гидратация 2.2.6 проходит.
- [ ] P0-4 нет фальшивых ходов.
- [ ] P0-5 порядок стабилен.
- [ ] P1-1 hash-навигация проверена.
- [ ] P1-2 сохранение двух сессий проверено.
- [ ] P1-3 hover/scroll сохраняются.
- [ ] P1-4 composer не перехватывается.
- [ ] P2-1 скролл без лагов.
- [ ] P2-2 превью во время стриминга.
- [ ] P2-3 квота не превышается.

Примечания:

```text
(дата, версия OpenCode, что проверено, какие отклонения)
```
