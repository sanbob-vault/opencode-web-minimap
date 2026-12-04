// ==UserScript==
// @name         OpenCode Web Minimap
// @namespace    http://tampermonkey.net/
// @version      2.4.4
// @description  Elegant message navigation for the local OpenCode web UI, built for virtual scrolling
// @author       sanbob-vault
// @license      MIT
// @homepageURL  https://github.com/sanbob-vault/opencode-web-minimap
// @supportURL   https://github.com/sanbob-vault/opencode-web-minimap/issues
// @downloadURL  https://github.com/sanbob-vault/opencode-web-minimap/releases/latest/download/opencode-web-minimap.user.js
// @updateURL    https://github.com/sanbob-vault/opencode-web-minimap/releases/latest/download/opencode-web-minimap.user.js
// @match        http://localhost:*/*
// @match        http://127.0.0.1:*/*
// @grant        none
// @run-at       document-start
// ==/UserScript==

(() => {
  'use strict';

  // --- Конфигурация ---
  const CONFIG = {
    side: 'left',            // 'left' или 'right' относительно области чата
    offsetX: 4,              // отступ от края чата (4px аккуратно ложится в левый gutter)
    minMessages: 1,          // минимум сообщений для показа шкалы
    verifyPollMs: 200,       // шаг проверки видимости после hash-перехода
    verifyTimeoutMs: 6000,   // максимум ожидания истории и прокрутки
    timelineBindMs: 180,     // стабилизация нового timeline перед привязкой к сессии
    maxCachedSessions: 30,   // максимум сессий в localStorage
    userPreviewLimit: 220,
    assistantPreviewLimit: 280
  };

  // Служебный hash, которого нет в истории сообщений. Нужен, чтобы
  // заставить приложение сбросить уже активный hash и принять цель заново.
  // 'z' больше 'm' в msg_*-id, поэтому приложение не пытается догружать
  // историю, а сразу очищает hash.
  const REPEAT_HASH_ID = 'zzzz-qnav-repeat';
  const REPEAT_RESET_TIMEOUT_MS = 1000;

  const WAVE_WIDTHS = [28, 21, 15, 11];
  const WAVE_BASE = 8;
  const REST_WIDTH = 12;
  const BOOKMARK_REST_WIDTH = 16;

  const STORAGE_CONFIG = {
    maxTurnsPerSession: 150,
    userPreviewLimit: 120,
    assistantPreviewLimit: 160,
    maxSerializedChars: 2_000_000
  };

  const SCRIPT_VERSION = '2.4.4';

  const SELECTORS = {
    viewport: '[data-slot="session-timeline-scroll"] > .scroll-view__viewport[data-scrollable]',
    viewportFallback: [
      '[data-slot="session-timeline-scroll"] > .scroll-view__viewport',
      '[data-slot="session-timeline-scroll"] > [data-scrollable]'
    ],
    timeline: '[data-timeline-virtual-content]',
    rowWrapper: '[data-timeline-key]',
    message: '[data-message-id]',
    index: '[data-index]',
    userText: [
      '[data-slot="user-message-text"]',
      '[data-slot="user-message-content"]',
      '[data-slot="text-part-body"]'
    ],
    assistantText: '[data-slot="text-part-body"]',
    userMessageContainer: '[data-component="user-message"]',
    sessionTurnMessage: '[data-slot="session-turn-message-container"]',
    sessionTitle: '[data-session-title]',
    composer: '[data-component="session-composer-dock"]',
    bottomSpacer: '[data-timeline-row="bottom-spacer"]'
  };

  const ROW_TYPES = {
    user: new Set(['UserMessage']),
    assistant: new Set(['AssistantPart']),
    highlight: new Set(['Thinking', 'Error', 'Retry', 'TurnDivider']),
    ignored: new Set(['Shell', 'Notice', 'TurnGap', 'TurnDiff', 'Activity', 'CompactionQueued', 'bottom-spacer'])
  };

  const isKnownRowType = (rowType) =>
    ROW_TYPES.user.has(rowType) ||
    ROW_TYPES.assistant.has(rowType) ||
    ROW_TYPES.highlight.has(rowType) ||
    ROW_TYPES.ignored.has(rowType);

  // --- Хранилище (в памяти + localStorage) ---
  const STORAGE_TURNS_KEY = 'oc-qnav-turns-v3';
  const STORAGE_BOOKMARKS_KEY = 'oc-qnav-bookmarks-v2';

  /** @type {Map<string, Map<string, any>>} sessionId -> Map<msgId, turnObj> */
  const sessionStore = new Map();
  /** @type {Map<string, string>} message ID -> sessionId, подтверждённый API */
  const turnOwners = new Map();
  /**
   * @type {Map<string, {messageID: string, orderKey: number|null, eventAt: number}>}
   * sessionId -> staged revert boundary. `orderKey` is the boundary message's
   * `time.created`; it is needed for commit cleanup because forked message IDs
   * do not sort lexicographically (e.g. `..._7` > `..._585`).
   */
  const sessionReverts = new Map();
  /** @type {Map<string, number>} sessionId -> monotonically growing generation */
  const sessionEpochs = new Map();
  let nextSessionEpoch = 1;
  const SESSION_EPOCH_LIMIT = 500;
  /** @type {Set<string>} sessions removed by `session.deleted` until page reload */
  const deletedSessions = new Set();
  /** @type {Map<string, Set<string>>} sessionId -> IDs removed by commit/cancel; terminal, never revived by API */
  const terminalTurnIds = new Map();
  /** @type {Map<string, Set<string>>} sessionId -> IDs pruned by reconcile; a fresh authoritative API message may restore them */
  const prunedTurnIds = new Map();
  /** @type {Set<string>} sessions that need a full reconcile before their cache can be trusted */
  const staleSessionIds = new Set();
  /** @type {Map<string, number>} sessionId -> hard deadline while DOM scanning must wait for reconcile */
  const sessionScanHold = new Map();
  const SCAN_HOLD_MS = 30000;
  const SOFT_TOMBSTONE_LIMIT = 2000;
  /** @type {Map<string, {baseUrl: string, origin: string, apiPrefix: string, directory: string|null, auth: string|null, updatedAt: number}>} `${serverScope}|${baseUrl}` */
  const apiMetaByBase = new Map();
  /** @type {Map<string, string>} `${serverScope}|${sessionId}` -> baseUrl */
  const sessionApiBase = new Map();
  /** @type {Map<string, {directory: string, updatedAt: number}>} `${serverScope}|${baseUrl}|${sessionId}` */
  const sessionMetaByKey = new Map();

  let scriptEnabled = false;
  let tapEnabled = false;
  let tapInstalled = false;
  let tappedFetch = null;
  let onDataUpdated = null;
  let onBookmarksUpdated = null;
  let onServerConnected = null;
  let onSessionCommit = null;
  let onSessionPurged = null;
  let onSseTapStart = null;
  let dataUpdateSuppression = 0;
  let dataUpdatePending = false;
  let tappedSseStreams = 0;
  let serverConnectedAt = 0;
  /** @type {any[]} events seen before the script is confirmed as OpenCode */
  const bufferedServerEvents = [];

  const notifyDataUpdated = () => {
    if (typeof onDataUpdated !== 'function') return;
    if (dataUpdateSuppression > 0) {
      dataUpdatePending = true;
      return;
    }
    onDataUpdated();
  };

  const finishDataUpdateBatch = () => {
    dataUpdateSuppression = Math.max(0, dataUpdateSuppression - 1);
    if (dataUpdateSuppression === 0 && dataUpdatePending) {
      dataUpdatePending = false;
      if (typeof onDataUpdated === 'function') onDataUpdated();
    }
  };

  const getSessionEpoch = (sessionId) => sessionEpochs.get(sessionId) || 0;

  const bumpSessionEpoch = (sessionId) => {
    const next = nextSessionEpoch++;
    sessionEpochs.set(sessionId, next);

    while (sessionEpochs.size > SESSION_EPOCH_LIMIT) {
      const oldest = sessionEpochs.keys().next().value;
      if (oldest === undefined) break;
      sessionEpochs.delete(oldest);
    }

    return next;
  };

  const getRevertOrderKey = (sessionId, messageID) => {
    const turn = getSessionMap(sessionId).get(messageID);
    return Number.isFinite(turn?.seq) ? turn.seq : null;
  };

  const setSessionRevert = (sessionId, messageID, options = {}) => {
    if (!sessionId || !messageID) return false;

    const previous = sessionReverts.get(sessionId) || null;
    const orderKey = Number.isFinite(options.orderKey)
      ? options.orderKey
      : getRevertOrderKey(sessionId, messageID);
    const eventAt = Number.isFinite(options.eventAt) ? options.eventAt : Date.now();

    if (previous && previous.messageID === messageID) {
      let changed = false;
      if (!Number.isFinite(previous.orderKey) && Number.isFinite(orderKey)) {
        previous.orderKey = orderKey;
        changed = true;
      }
      if (eventAt > previous.eventAt) {
        previous.eventAt = eventAt;
        changed = true;
      }
      if (!Number.isFinite(previous.orderKey)) warmRevertOrderKey(sessionId, messageID);
      return changed;
    }

    sessionReverts.set(sessionId, { messageID, orderKey, eventAt });
    if (!Number.isFinite(orderKey)) warmRevertOrderKey(sessionId, messageID);
    return true;
  };

  const clearSessionRevert = (sessionId) => sessionReverts.delete(sessionId);

  const applySessionMeta = (sessionId, payload, responseBaseUrl, requestedAt = Date.now()) => {
    if (!sessionId?.startsWith('ses_')) return false;
    if (deletedSessions.has(sessionId)) return false;

    const meta = payload?.data && typeof payload.data === 'object'
      ? payload.data
      : payload?.info && typeof payload.info === 'object'
        ? payload.info
        : payload;
    if (!meta || typeof meta !== 'object') return false;

    const metaId = meta.id || meta.sessionID || meta.sessionId;
    if (metaId && metaId !== sessionId) return false;

    const baseUrl = normalizeBaseUrl(responseBaseUrl);
    const scope = getServerScope();
    if (baseUrl && isBaseForCurrentServer(baseUrl, decodeServerOrigin(), location.origin)) {
      const directory = meta.location?.directory || meta.directory || null;
      if (typeof directory === 'string' && directory) {
        sessionMetaByKey.set(`${scope}|${baseUrl}|${sessionId}`, {
          directory,
          updatedAt: Date.now()
        });
      }
    }

    const revertId = meta.revert?.messageID || meta.revert?.messageId || null;
    const previous = sessionReverts.get(sessionId) || null;

    // A GET/PATCH started before a newer SSE event must not roll revert back.
    if (previous && previous.eventAt > requestedAt) {
      if ((previous.messageID || null) !== revertId) return false;
    }

    if (!revertId) {
      if (!previous) return false;
      clearSessionRevert(sessionId);
      return true;
    }

    return setSessionRevert(sessionId, revertId, { eventAt: requestedAt });
  };

  const isRevertedTurn = (sessionId, messageId) => {
    const revert = sessionReverts.get(sessionId);
    // Stage semantics match the app: it compares message IDs (`id < boundary`).
    // Commit cleanup must not use this comparison — see collectCommittedTurnIds.
    return Boolean(revert?.messageID && messageId >= revert.messageID);
  };

  const cleanText = (str, limit = 0) => {
    const s = (str || '').replace(/\s+/g, ' ').trim();
    if (!limit || s.length <= limit) return s;
    return s.slice(0, limit).trimEnd() + '…';
  };

  // Incremental SSE parser for the `/api/event` stream. It accepts arbitrary
  // chunk boundaries and returns `{ type, data }` records as soon as a blank
  // line terminates an event.
  const createSseParser = () => {
    let buffer = '';
    let eventType = '';
    let dataLines = [];
    let pendingCR = false;

    return (chunk) => {
      if (pendingCR) {
        buffer += '\r';
        pendingCR = false;
      }
      buffer += String(chunk ?? '');

      // A trailing CR may be the first half of CRLF split across chunks.
      // Hold it until the next chunk instead of treating it as a complete line.
      if (buffer.endsWith('\r')) {
        buffer = buffer.slice(0, -1);
        pendingCR = true;
      }

      const events = [];

      for (;;) {
        const match = /\r\n|\n|\r/.exec(buffer);
        if (!match) break;

        const line = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);

        if (line === '') {
          if (dataLines.length > 0) {
            events.push({
              type: eventType || 'message',
              data: dataLines.join('\n')
            });
          }
          eventType = '';
          dataLines = [];
          continue;
        }

        if (line.startsWith(':')) continue;

        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        let value = colon < 0 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);

        if (field === 'event') eventType = value;
        else if (field === 'data') dataLines.push(value);
      }

      return events;
    };
  };

  const SSE_RELEVANT_TYPES = new Set([
    'server.connected',
    'session.revert.staged',
    'session.revert.cleared',
    'session.revert.committed',
    'session.inbox.cancelled',
    'session.deleted',
    'session.created',
    'session.moved'
  ]);

  const SSE_RELEVANT_PATTERN =
    /"type"\s*:\s*"(?:server\.connected|session\.(?:revert\.(?:staged|cleared|committed)|inbox\.cancelled|deleted|created|moved))"/;

  const isRelevantSseRecord = (record) =>
    Boolean(record) && (SSE_RELEVANT_TYPES.has(record.type) || SSE_RELEVANT_PATTERN.test(record.data || ''));

  // Server-side commit deletes messages with `seq >= boundary.seq`; in forked
  // sessions message IDs are not chronological, so prefer order keys and only
  // fall back to ID comparison for entries without one.
  const collectCommittedTurnIds = (turns, boundaryMessageID, orderKey) => {
    const ids = new Set();
    const hasOrder = Number.isFinite(orderKey);

    for (const turn of turns || []) {
      if (!turn?.id) continue;
      const seq = Number.isFinite(turn.seq) ? turn.seq : null;

      if (hasOrder && seq != null) {
        if (seq >= orderKey) ids.add(turn.id);
      } else if (String(turn.id) >= String(boundaryMessageID)) {
        ids.add(turn.id);
      }
    }

    return ids;
  };

  const planCommitCleanup = ({
    turns,
    pending,
    boundaryMessageID,
    orderKey,
    cutoff
  }) => {
    const hasCutoff = Number.isFinite(cutoff);
    const isBeforeCutoff = (seq) => !hasCutoff || !Number.isFinite(seq) || seq <= cutoff;
    const eligibleTurns = (turns || []).filter((turn) => turn?.id && isBeforeCutoff(turn.seq));
    const turnIds = collectCommittedTurnIds(eligibleTurns, boundaryMessageID, orderKey);

    const resolved = Number.isFinite(orderKey) ? orderKey : null;
    const pendingIds = new Set();
    const pendingEntries = pending instanceof Map ? pending.entries() : Object.entries(pending || {});

    for (const [assistantId, item] of pendingEntries) {
      if (!assistantId || !isBeforeCutoff(item?.seq)) continue;
      if (resolved != null && Number.isFinite(item?.seq)) {
        if (item.seq >= resolved) pendingIds.add(assistantId);
      } else if (String(assistantId) >= String(boundaryMessageID)) {
        pendingIds.add(assistantId);
      }
    }

    return { turnIds, pendingIds };
  };

  const shouldHoldDomScan = ({ stale, holdUntil, now }) =>
    Boolean(stale) && (!Number.isFinite(holdUntil) || holdUntil > now);

  const nextReconcileDelay = (retryAt, now, fallback = 5000) => {
    const remaining = Number.isFinite(retryAt) ? retryAt - now : 0;
    return remaining > 0 ? Math.max(1000, remaining) : fallback;
  };

  const nextSseBackoff = ({
    previous,
    connected,
    uptime,
    min = 1000,
    max = 30000,
    stableMs = 5000
  }) => {
    if (connected && uptime >= stableMs) return min;
    return Math.min(Math.max(min, previous * 2), max);
  };

  const trimTrailingSlash = (value) => (value.length > 1 ? value.replace(/\/+$/, '') : value);

  const normalizeBaseUrl = (value) => {
    if (typeof value !== 'string' || !value) return null;
    try {
      const fallback = typeof location !== 'undefined' ? location.origin : 'http://localhost';
      const parsed = new URL(value, fallback);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      const path = trimTrailingSlash(parsed.pathname || '');
      return `${parsed.origin}${path === '/' ? '' : path}`;
    } catch {
      return null;
    }
  };

  const getServerKeyFromPath = (path = location.pathname) => {
    const match = String(path).match(/\/server\/([^/]+)/);
    return match ? match[1] : null;
  };

  const getServerScope = () => getServerKeyFromPath() || location.origin;

  const parseOpenCodeRoute = (path = location.pathname) => {
    const clean = String(path).split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
    const match = clean.match(/^(?:.*?\/server\/([^/]+))?\/session\/(ses_[^/]+)$/);
    if (!match) return null;
    return { serverKey: match[1] || null, sessionId: match[2] };
  };

  const isLikelyOpenCodeRoute = (path = location.pathname) =>
    Boolean(parseOpenCodeRoute(path));

  const getRouteSessionId = (path = location.pathname) =>
    parseOpenCodeRoute(path)?.sessionId ?? null;

  const getSessionId = () => getRouteSessionId() || `path:${location.pathname}`;

  const decodeServerOrigin = () => {
    const key = getServerKeyFromPath();
    if (!key) return location.origin;
    try {
      const b64 = key.replace(/-/g, '+').replace(/_/g, '/');
      const pad = b64.length % 4 ? '='.repeat(4 - (b64.length % 4)) : '';
      const decoded = atob(b64 + pad);
      if (/^https?:\/\//i.test(decoded)) return trimTrailingSlash(decoded);
    } catch { /* fallback */ }
    return location.origin;
  };

  const isBaseForCurrentServer = (baseUrl, decodedServerUrl, pageOrigin) => {
    const normalized = normalizeBaseUrl(baseUrl);
    if (!normalized) return false;

    let base;
    try {
      base = new URL(normalized);
    } catch {
      return false;
    }

    if (pageOrigin) {
      try {
        if (base.origin === new URL(pageOrigin).origin) return true;
      } catch { /* ignore */ }
    }

    if (!decodedServerUrl) return false;
    let decoded;
    try {
      decoded = new URL(decodedServerUrl);
    } catch {
      return false;
    }
    if (base.origin !== decoded.origin) return false;

    const basePath = trimTrailingSlash(base.pathname || '');
    const decodedPath = trimTrailingSlash(decoded.pathname || '');
    if (!decodedPath || decodedPath === '/') return true;
    return basePath === decodedPath || basePath.startsWith(`${decodedPath}/`);
  };

  const prefersReducedMotion = () =>
    typeof matchMedia === 'function' &&
    matchMedia('(prefers-reduced-motion: reduce)').matches;

  const readJsonStorage = (key, fallback) => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  };

  const writeJsonStorage = (key, value) => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  };

  const isAuthoritativeTurn = (turn) =>
    Boolean(turn?.fromApi) || Number.isFinite(turn?.seq);

  const isForeignDomTurn = (sessionId, turn) => {
    if (!turn?.id || isAuthoritativeTurn(turn)) return false;
    const owner = turnOwners.get(turn.id);
    return Boolean(owner && owner !== sessionId);
  };

  // Убирает DOM-only ходы, которые API подтвердил за другой сессией.
  // Чистая функция: используется при миграции storage и в тестах.
  const pruneForeignDomTurns = (all, seedOwners) => {
    const owners = new Map(seedOwners || []);

    for (const [sessionId, entry] of Object.entries(all || {})) {
      if (!Array.isArray(entry?.items)) continue;
      for (const item of entry.items) {
        if (!item?.id || !isAuthoritativeTurn(item)) continue;
        if (!owners.has(item.id)) owners.set(item.id, sessionId);
      }
    }

    let changed = false;
    for (const [sessionId, entry] of Object.entries(all || {})) {
      if (!Array.isArray(entry?.items)) continue;
      const items = entry.items.filter((item) => {
        if (!item?.id) return false;
        const owner = owners.get(item.id);
        if (owner && owner !== sessionId && !isAuthoritativeTurn(item)) {
          changed = true;
          return false;
        }
        return true;
      });
      if (items.length !== entry.items.length) entry.items = items;
    }

    return { owners, changed };
  };

  const getSessionMap = (sessionId) => {
    let map = sessionStore.get(sessionId);
    if (!map) {
      map = new Map();
      const all = readJsonStorage(STORAGE_TURNS_KEY, {});
      const saved = all[sessionId];
      let needsPersist = false;
      if (saved && Array.isArray(saved.items)) {
        for (const item of saved.items) {
          if (!item || !item.id) continue;

          // DOM-only запись могла переехать из соседней вкладки OpenCode.
          // Если API уже подтвердил этот ID за другой сессией — не загружаем.
          if (isForeignDomTurn(sessionId, item)) {
            needsPersist = true;
            continue;
          }

          map.set(item.id, {
            ...item,
            seq: Number.isFinite(item.seq) ? item.seq : null,
            assistantSeq: Number.isFinite(item.assistantSeq) ? item.assistantSeq : null,
            assistantCompleted: Number.isFinite(item.assistantCompleted)
              ? item.assistantCompleted
              : null,
            assistantFromApi: Boolean(item.assistantFromApi),
            rowIndex: Number.isFinite(item.rowIndex) ? item.rowIndex : null,
            top: Number.isFinite(item.top) ? item.top : null,
            userText: typeof item.userText === 'string' ? item.userText : '',
            assistantText: typeof item.assistantText === 'string' ? item.assistantText : '',
            fromApi: Boolean(item.fromApi)
          });

          if (isAuthoritativeTurn(item)) claimTurnOwner(sessionId, item.id);
        }
      }
      sessionStore.set(sessionId, map);
      if (needsPersist) schedulePersist(sessionId);
    }
    return map;
  };

  const dirtySessions = new Set();
  let persistTimer = 0;

  const flushPersist = () => {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = 0;
    }
    if (!scriptEnabled) return;
    if (dirtySessions.size === 0) return;

    const all = readJsonStorage(STORAGE_TURNS_KEY, {});
    const bookmarkAll = readJsonStorage(STORAGE_BOOKMARKS_KEY, {});

    for (const sessionId of dirtySessions) {
      const map = sessionStore.get(sessionId);
      if (!map) continue;

      const bookmarkSet = new Set(
        Array.isArray(bookmarkAll[sessionId]) ? bookmarkAll[sessionId] : []
      );

      // Сначала самые новые по seq; ходы без seq — в начале и вытесняются первыми,
      // если только на них нет закладки.
      const sorted = [...map.values()].sort((a, b) => {
        const aSeq = Number.isFinite(a.seq) ? a.seq : -Infinity;
        const bSeq = Number.isFinite(b.seq) ? b.seq : -Infinity;
        if (aSeq !== bSeq) return aSeq - bSeq;
        return String(a.id).localeCompare(String(b.id));
      });

      const newest = sorted.slice(-STORAGE_CONFIG.maxTurnsPerSession);
      const keptIds = new Set(newest.map((t) => t.id));
      const bookmarked = sorted.filter(
        (t) => bookmarkSet.has(t.id) && !keptIds.has(t.id)
      );

      all[sessionId] = {
        updatedAt: Date.now(),
        items: [...bookmarked, ...newest].map((t) => {
          const hasSeq = Number.isFinite(t.seq);
          return {
            id: t.id,
            seq: t.seq ?? null,
            assistantSeq: t.assistantSeq ?? null,
            assistantCompleted: t.assistantCompleted ?? null,
            // top/rowIndex зависят от layout; при наличии seq они не нужны.
            rowIndex: hasSeq ? null : (t.rowIndex ?? null),
            top: hasSeq ? null : (t.top ?? null),
            userText: cleanText(t.userText || '', STORAGE_CONFIG.userPreviewLimit),
            assistantText: cleanText(t.assistantText || '', STORAGE_CONFIG.assistantPreviewLimit),
            fromApi: Boolean(t.fromApi),
            assistantFromApi: Boolean(t.assistantFromApi)
          };
        })
      };
    }

    dirtySessions.clear();

    // Ограничиваем число сохранённых сессий (LRU)
    let keys = Object.keys(all);
    if (keys.length > CONFIG.maxCachedSessions) {
      keys
        .sort((a, b) => (all[a].updatedAt || 0) - (all[b].updatedAt || 0))
        .slice(0, keys.length - CONFIG.maxCachedSessions)
        .forEach((k) => delete all[k]);
    }

    // Ограничение по размеру: вытесняем самые старые сессии, пока не влезаем.
    let serialized = JSON.stringify(all);
    if (serialized.length > STORAGE_CONFIG.maxSerializedChars) {
      keys = Object.keys(all).sort(
        (a, b) => (all[a].updatedAt || 0) - (all[b].updatedAt || 0)
      );
      while (serialized.length > STORAGE_CONFIG.maxSerializedChars && keys.length > 1) {
        delete all[keys.shift()];
        serialized = JSON.stringify(all);
      }
    }

    if (writeJsonStorage(STORAGE_TURNS_KEY, all)) return;

    // Квота всё ещё превышена — удаляем старые сессии по одной и пробуем снова.
    const retryKeys = Object.keys(all).sort(
      (a, b) => (all[a].updatedAt || 0) - (all[b].updatedAt || 0)
    );
    for (const key of retryKeys) {
      if (Object.keys(all).length <= 1) break;
      delete all[key];
      if (writeJsonStorage(STORAGE_TURNS_KEY, all)) return;
    }

    console.warn('[OpenCode Minimap] Failed to save history: localStorage quota exceeded');
  };

  const schedulePersist = (sessionId) => {
    if (sessionId) dirtySessions.add(sessionId);
    if (!scriptEnabled) return;
    if (persistTimer) return;
    persistTimer = setTimeout(flushPersist, 450);
  };

  const removeBookmarks = (sessionId, ids = null) => {
    const all = readJsonStorage(STORAGE_BOOKMARKS_KEY, {});
    const current = all[sessionId];
    if (!Array.isArray(current)) return false;

    if (ids === null) {
      delete all[sessionId];
    } else {
      const next = current.filter((id) => !ids.has(id));
      if (next.length === current.length) return false;
      if (next.length > 0) all[sessionId] = next;
      else delete all[sessionId];
    }

    writeJsonStorage(STORAGE_BOOKMARKS_KEY, all);
    if (typeof onBookmarksUpdated === 'function') onBookmarksUpdated();
    return true;
  };

  const rememberTombstones = (map, sessionId, ids, limit = SOFT_TOMBSTONE_LIMIT) => {
    let set = map.get(sessionId);
    if (!set) {
      set = new Set();
      map.set(sessionId, set);
    }
    for (const id of ids) set.add(id);
    if (Number.isFinite(limit)) {
      while (set.size > limit) set.delete(set.values().next().value);
    }
    return set;
  };

  const purgeTurnIds = (sessionId, ids, options = {}) => {
    if (!sessionId || !ids || ids.size === 0) return false;

    const terminal = options.terminal === true;
    rememberTombstones(
      terminal ? terminalTurnIds : prunedTurnIds,
      sessionId,
      ids,
      terminal ? Infinity : SOFT_TOMBSTONE_LIMIT
    );
    if (terminal) {
      const pruned = prunedTurnIds.get(sessionId);
      if (pruned) {
        for (const id of ids) pruned.delete(id);
        if (pruned.size === 0) prunedTurnIds.delete(sessionId);
      }
    }

    const map = sessionStore.get(sessionId);
    let changed = false;

    if (map) {
      for (const id of ids) {
        if (map.delete(id)) changed = true;
      }
    }

    for (const id of ids) {
      if (turnOwners.get(id) === sessionId) {
        turnOwners.delete(id);
        changed = true;
      }
    }

    const pending = pendingAssistants.get(sessionId);
    if (pending) {
      for (const id of ids) {
        if (pending.delete(id)) changed = true;
      }
      if (pending.size === 0) pendingAssistants.delete(sessionId);
    }

    const bookmarksChanged = removeBookmarks(sessionId, ids);
    if (changed) schedulePersist(sessionId);
    if (changed || bookmarksChanged) notifyDataUpdated();
    return changed || bookmarksChanged;
  };

  const purgeSession = (sessionId) => {
    if (!sessionId) return false;

    deletedSessions.add(sessionId);
    bumpSessionEpoch(sessionId);

    const map = sessionStore.get(sessionId);
    const ids = new Set(map ? map.keys() : []);
    sessionStore.delete(sessionId);
    sessionReverts.delete(sessionId);
    pendingAssistants.delete(sessionId);
    terminalTurnIds.delete(sessionId);
    prunedTurnIds.delete(sessionId);
    staleSessionIds.delete(sessionId);
    sessionScanHold.delete(sessionId);
    dirtySessions.delete(sessionId);

    for (const [id, owner] of [...turnOwners]) {
      if (owner === sessionId || ids.has(id)) turnOwners.delete(id);
    }
    for (const key of [...sessionApiBase.keys()]) {
      if (key.endsWith(`|${sessionId}`)) sessionApiBase.delete(key);
    }
    for (const key of [...sessionMetaByKey.keys()]) {
      if (key.endsWith(`|${sessionId}`)) sessionMetaByKey.delete(key);
    }

    const all = readJsonStorage(STORAGE_TURNS_KEY, {});
    if (Object.prototype.hasOwnProperty.call(all, sessionId)) {
      delete all[sessionId];
      writeJsonStorage(STORAGE_TURNS_KEY, all);
    }

    removeBookmarks(sessionId, null);
    if (typeof onSessionPurged === 'function') onSessionPurged(sessionId);
    notifyDataUpdated();
    return true;
  };

  const pruneTurnsNotInSession = (sessionId, seenIds, maxSeq = null) => {
    if (!sessionId || !seenIds) return false;

    const map = sessionStore.get(sessionId);
    if (!map) return false;

    const remove = new Set();
    for (const [id, turn] of map) {
      if (seenIds.has(id)) continue;
      // Only prune turns the API could have returned. DOM-only or newer live
      // turns are left alone; a full asc pass covers everything up to maxSeq.
      if (!Number.isFinite(turn.seq)) continue;
      if (Number.isFinite(maxSeq) && turn.seq > maxSeq) continue;
      remove.add(id);
    }

    return remove.size > 0 ? purgeTurnIds(sessionId, remove) : false;
  };

  const commitSessionRevert = (sessionId, boundaryMessageID, eventCreated = null) => {
    if (!sessionId || !boundaryMessageID) return false;

    const map = getSessionMap(sessionId);
    const cutoff = Number.isFinite(eventCreated) ? eventCreated : null;
    const turnSnapshot = [...map.values()];
    const pendingSnapshot = pendingAssistants.get(sessionId)
      ? new Map(pendingAssistants.get(sessionId))
      : null;
    const revert = sessionReverts.get(sessionId);
    const knownOrder = revert?.messageID === boundaryMessageID
      ? revert.orderKey
      : getRevertOrderKey(sessionId, boundaryMessageID);

    // The server already deleted the messages, so stop hiding immediately.
    // The snapshot below keeps a prompt sent right after commit out of cleanup.
    clearSessionRevert(sessionId);
    bumpSessionEpoch(sessionId);
    staleSessionIds.add(sessionId);
    // Until the post-commit history is reconciled, the DOM may still contain
    // rows from the deleted projection. Do not let them back into the cache.
    sessionScanHold.set(sessionId, Date.now() + SCAN_HOLD_MS);
    if (typeof onSessionCommit === 'function') onSessionCommit(sessionId);

    const finalize = (orderKey) => {
      const { turnIds, pendingIds } = planCommitCleanup({
        turns: turnSnapshot,
        pending: pendingSnapshot,
        boundaryMessageID,
        orderKey,
        cutoff
      });

      if (turnIds.size > 0) purgeTurnIds(sessionId, turnIds, { terminal: true });

      if (pendingIds.size > 0) {
        const pending = pendingAssistants.get(sessionId);
        if (pending) {
          for (const id of pendingIds) pending.delete(id);
          if (pending.size === 0) pendingAssistants.delete(sessionId);
        }
      }

      notifyDataUpdated();
    };

    if (Number.isFinite(knownOrder)) {
      finalize(knownOrder);
      return true;
    }

    resolveRevertOrderKey(sessionId, boundaryMessageID)
      .then((orderKey) => finalize(orderKey))
      .catch(() => finalize(null));
    return true;
  };

  const cancelInboxTurn = (sessionId, inboxID) => {
    if (!sessionId || !inboxID) return false;

    const removed = purgeTurnIds(sessionId, new Set([inboxID]), { terminal: true });
    if (!removed) notifyDataUpdated();
    return true;
  };

  const dispatchServerEvent = (payload, fallbackType) => {
    const type = typeof payload?.type === 'string' ? payload.type : fallbackType;
    if (!type) return;

    const data = payload?.data && typeof payload.data === 'object' ? payload.data : payload;
    if (!data || typeof data !== 'object') return;

    if (type === 'server.connected') {
      serverConnectedAt = Date.now();
      if (typeof onServerConnected === 'function') onServerConnected();
      return;
    }

    const sessionId = data.sessionID || data.sessionId;
    if (!sessionId?.startsWith('ses_')) return;

    if (type === 'session.revert.staged') {
      const messageID = data.revert?.messageID || data.revert?.messageId || data.messageID;
      if (messageID) {
        bumpSessionEpoch(sessionId);
        if (setSessionRevert(sessionId, messageID, { eventAt: Date.now() })) {
          notifyDataUpdated();
        }
      }
      return;
    }

    if (type === 'session.revert.cleared') {
      bumpSessionEpoch(sessionId);
      if (clearSessionRevert(sessionId)) notifyDataUpdated();
      return;
    }

    if (type === 'session.revert.committed') {
      const boundary = data.to || data.messageID;
      const eventCreated = Number.isFinite(payload?.created) ? payload.created : null;
      if (boundary) commitSessionRevert(sessionId, boundary, eventCreated);
      return;
    }

    if (type === 'session.deleted') {
      purgeSession(sessionId);
      return;
    }

    if (type === 'session.created') {
      deletedSessions.delete(sessionId);
      staleSessionIds.delete(sessionId);
      sessionScanHold.delete(sessionId);
      terminalTurnIds.delete(sessionId);
      prunedTurnIds.delete(sessionId);
      return;
    }

    if (type === 'session.moved') {
      const directory = data.location?.directory || data.directory;
      const baseUrl = sessionApiBase.get(`${getServerScope()}|${sessionId}`);
      if (typeof directory === 'string' && directory && baseUrl) {
        sessionMetaByKey.set(`${getServerScope()}|${baseUrl}|${sessionId}`, {
          directory,
          updatedAt: Date.now()
        });
      }
      return;
    }

    if (type === 'session.inbox.cancelled') {
      if (data.inboxID) cancelInboxTurn(sessionId, data.inboxID);
    }
  };

  const handleServerEvent = (payload, fallbackType) => {
    if (!scriptEnabled) {
      if (bufferedServerEvents.length < 200) {
        bufferedServerEvents.push({ payload, fallbackType });
      }
      return;
    }
    dispatchServerEvent(payload, fallbackType);
  };

  const replayBufferedServerEvents = () => {
    const events = bufferedServerEvents.splice(0);
    for (const event of events) dispatchServerEvent(event.payload, event.fallbackType);
  };

  // Запоминает, какой сессии API подтвердил message ID, и убирает
  // неподтверждённые копии этого ID из других сессий.
  const claimTurnOwner = (sessionId, id) => {
    if (!sessionId || !id) return false;
    if (!turnOwners.has(id)) {
      turnOwners.set(id, sessionId);
      return false;
    }
    if (turnOwners.get(id) === sessionId) return false;

    let pruned = false;
    for (const [otherSessionId, map] of sessionStore) {
      if (otherSessionId === sessionId) continue;
      const turn = map.get(id);
      if (!turn || isAuthoritativeTurn(turn)) continue;
      map.delete(id);
      schedulePersist(otherSessionId);
      pruned = true;
    }

    if (pruned) notifyDataUpdated();
    return pruned;
  };

  // Чистит историю, испорченную старой версией скрипта: DOM-only ход,
  // который API подтвердил за другой сессией, удаляется из storage и памяти.
  const cleanupMisattributedTurns = () => {
    const seed = new Map(turnOwners);
    for (const [sessionId, map] of sessionStore) {
      for (const [id, turn] of map) {
        if (!isAuthoritativeTurn(turn) || seed.has(id)) continue;
        seed.set(id, sessionId);
      }
    }

    const all = readJsonStorage(STORAGE_TURNS_KEY, {});
    const { owners, changed } = pruneForeignDomTurns(all, seed);

    for (const [id, sessionId] of owners) {
      if (!turnOwners.has(id)) turnOwners.set(id, sessionId);
    }

    let memoryChanged = false;
    for (const [sessionId, map] of sessionStore) {
      for (const [id, turn] of map) {
        if (!isForeignDomTurn(sessionId, turn)) continue;
        map.delete(id);
        memoryChanged = true;
        schedulePersist(sessionId);
      }
    }

    if (changed) writeJsonStorage(STORAGE_TURNS_KEY, all);
    return changed || memoryChanged;
  };

  const upsertTurn = (sessionId, id, patch) => {
    if (!sessionId || !id) return false;
    if (deletedSessions.has(sessionId)) return false;
    if (!scriptEnabled && !isLikelyOpenCodeRoute()) return false;

    const authoritative = isAuthoritativeTurn(patch);
    if (terminalTurnIds.get(sessionId)?.has(id)) return false;

    const pruned = prunedTurnIds.get(sessionId);
    if (pruned?.has(id)) {
      // A pruned ID may be restored only by a fresh authoritative API turn.
      if (!authoritative) return false;
      pruned.delete(id);
      if (pruned.size === 0) prunedTurnIds.delete(sessionId);
    }

    if (authoritative) {
      claimTurnOwner(sessionId, id);
    } else if (turnOwners.has(id) && turnOwners.get(id) !== sessionId) {
      return false;
    }

    const map = getSessionMap(sessionId);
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

    if (Number.isFinite(patch.seq) && next.seq !== patch.seq) {
      next.seq = patch.seq;
      changed = true;
    }
    if (patch.rowIndex != null && next.rowIndex !== patch.rowIndex) {
      next.rowIndex = patch.rowIndex;
      changed = true;
    }
    if (patch.top != null && Number.isFinite(patch.top)) {
      if (next.top == null || Math.abs(next.top - patch.top) > 1) {
        next.top = Math.round(patch.top);
        changed = true;
      }
    }
    if (patch.fromApi && !next.fromApi) {
      next.fromApi = true;
      changed = true;
    }
    if (patch.userText) {
      const cleaned = cleanText(patch.userText, CONFIG.userPreviewLimit);
      // Текст из API чище, чем из DOM — не затираем его DOM-версией
      if (cleaned && (!next.userText || patch.fromApi || !next.fromApi)) {
        if (next.userText !== cleaned) {
          next.userText = cleaned;
          changed = true;
        }
      }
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
          next.assistantSeq = nextSeq;
          next.assistantCompleted = nextCompleted;
          next.assistantFromApi = true;
        }
      }
    }

    if (changed) {
      map.set(id, next);
      schedulePersist(sessionId);
    }
    return changed;
  };

  // --- Парсер JSON-ответов OpenCode API ---
  const extractPartsText = (parts) => {
    if (!Array.isArray(parts)) return '';
    const chunks = [];
    for (const p of parts) {
      if (!p || typeof p !== 'object') continue;
      if (p.type === 'text' && !p.synthetic && !p.ignored && typeof p.text === 'string') {
        const t = p.text.trim();
        if (t) chunks.push(t);
      }
    }
    return chunks.join(' ');
  };

  const extractContentText = (content) => {
    if (!Array.isArray(content)) return '';
    const chunks = [];
    for (const part of content) {
      if (
        part?.type === 'text' &&
        !part.synthetic &&
        !part.ignored &&
        typeof part.text === 'string'
      ) {
        const text = part.text.trim();
        if (text) chunks.push(text);
      }
    }
    return chunks.join(' ');
  };

  const getApiList = (payload) => {
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload?.data)) return payload.data;
    if (Array.isArray(payload?.messages)) return payload.messages;
    if (payload?.data && typeof payload.data === 'object') return [payload.data];
    return null;
  };

  const parseApiItem = (item) => {
    if (!item || typeof item !== 'object') return null;

    const info = item.info && typeof item.info === 'object' ? item.info : item;
    if (typeof info.id !== 'string') return null;

    const created = Number.isFinite(info.time?.created) ? info.time.created : null;
    const completed = Number.isFinite(info.time?.completed) ? info.time.completed : null;

    // v1
    if (info.role === 'user' || info.role === 'assistant') {
      const parts =
        Array.isArray(item.parts) && item.parts.length > 0
          ? item.parts
          : info.parts;
      return {
        kind: info.role,
        id: info.id,
        parentID: info.parentID || info.parentId || null,
        sessionID: info.sessionID || info.sessionId || null,
        text: extractPartsText(parts),
        created,
        completed
      };
    }

    // v2
    if (info.type === 'user') {
      return {
        kind: 'user',
        id: info.id,
        parentID: null,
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

  // Node-only test hook; browsers have window, Node does not.
  if (typeof module === 'object' && module.exports && typeof window === 'undefined') {
    module.exports = {
      parseApiItem,
      getApiList,
      extractPartsText,
      extractContentText,
      cleanText,
      createSseParser,
      isRelevantSseRecord,
      collectCommittedTurnIds,
      planCommitCleanup,
      shouldHoldDomScan,
      nextReconcileDelay,
      nextSseBackoff,
      isLikelyOpenCodeRoute,
      getRouteSessionId,
      isBaseForCurrentServer,
      pruneForeignDomTurns
    };
    return;
  }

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
  const pendingAssistants = new Map(); // sessionId -> Map<assistantId, { text, seq, completed, parentID }>

  const rememberPendingAssistant = (sessionId, message) => {
    if (!Number.isFinite(message.created)) return false;
    let pending = pendingAssistants.get(sessionId);
    if (!pending) {
      pending = new Map();
      pendingAssistants.set(sessionId, pending);
    }

    const prev = pending.get(message.id);
    if (prev) {
      const text = message.text || prev.text;
      const completed = message.completed ?? prev.completed;
      const parentID = message.parentID || prev.parentID;
      if (
        text === prev.text &&
        completed === prev.completed &&
        parentID === prev.parentID
      ) {
        return false;
      }
      pending.set(message.id, { text, seq: message.created, completed, parentID });
      return true;
    }

    pending.set(message.id, {
      text: message.text,
      seq: message.created,
      completed: message.completed,
      parentID: message.parentID || null
    });
    return true;
  };

  const resolvePendingAssistants = (sessionId) => {
    const pending = pendingAssistants.get(sessionId);
    if (!pending || pending.size === 0) return false;

    const map = getSessionMap(sessionId);
    let changed = false;

    for (const [assistantId, item] of pending) {
      const parentId = item.parentID || findPrecedingUserId(sessionId, item.seq);
      if (!parentId || !map.has(parentId)) continue;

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

  const ingestApiMessages = (fallbackSessionId, payload) => {
    if (!scriptEnabled && !isLikelyOpenCodeRoute()) return false;
    const list = getApiList(payload);
    if (!list || list.length === 0) return false;

    const parsed = list
      .map(parseApiItem)
      .filter(Boolean)
      .sort((a, b) => (a.created ?? Infinity) - (b.created ?? Infinity));

    let anyChange = false;
    const lastUserIds = new Map();
    const touchedSessions = new Set();

    for (const message of parsed) {
      const sid = message.sessionID || fallbackSessionId;
      touchedSessions.add(sid);

      if (message.kind === 'user') {
        lastUserIds.set(sid, message.id);
        if (upsertTurn(sid, message.id, {
          seq: message.created,
          userText: message.text || '(no text)',
          fromApi: true
        })) {
          anyChange = true;
        }
        continue;
      }

      if (message.kind !== 'assistant' || !message.text) continue;

      const parentId = message.parentID
        || lastUserIds.get(sid)
        || findPrecedingUserId(sid, message.created);

      // Не создаём фантомный ход из assistant, если user ещё не загружен.
      if (!parentId || !getSessionMap(sid).has(parentId)) {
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

    if (anyChange) notifyDataUpdated();

    return anyChange;
  };

  // --- Пассивный перехват window.fetch (до загрузки SPA) ---
  let nativeFetch = null;
  try {
    const fetchImpl = window.fetch;
    if (typeof fetchImpl === 'function') nativeFetch = fetchImpl.bind(window);
  } catch {
    nativeFetch = null;
  }

  const shouldTap = () =>
    tapEnabled && (scriptEnabled || isLikelyOpenCodeRoute());

  const getRequestBaseInfo = (urlStr, init, input) => {
    if (!urlStr || !urlStr.includes('/session')) return null;
    try {
      const parsed = new URL(urlStr, location.origin);
      const pathMatch = parsed.pathname.match(
        /^(.*)\/session\/([^/]+)(\/message)?\/?$/
      );
      if (!pathMatch) return null;

      let sid;
      try {
        sid = decodeURIComponent(pathMatch[2]);
      } catch {
        sid = pathMatch[2];
      }
      if (!sid.startsWith('ses_')) return null;

      const baseUrl = normalizeBaseUrl(`${parsed.origin}${pathMatch[1] || ''}`);
      if (!baseUrl) return null;

      let auth = null;
      let headerDirectory = null;
      const headerSources = [];
      if (init?.headers) headerSources.push(init.headers);
      if (typeof Request !== 'undefined' && input instanceof Request) {
        headerSources.push(input.headers);
      }

      for (const source of headerSources) {
        try {
          const headers = source instanceof Headers ? source : new Headers(source);
          const value = headers.get('authorization');
          if (value) auth = value;
          const directory = headers.get('x-opencode-directory');
          if (directory) headerDirectory = directory;
        } catch { /* ignore */ }
      }

      const directory =
        parsed.searchParams.get('location[directory]') ||
        parsed.searchParams.get('directory') ||
        headerDirectory ||
        null;

      return {
        sid,
        baseUrl,
        origin: parsed.origin,
        apiPrefix: pathMatch[1] || '',
        directory,
        auth,
        isMessage: Boolean(pathMatch[3])
      };
    } catch {
      return null;
    }
  };

  const rememberRequestBase = (info, scope) => {
    if (!info || scope !== getServerScope()) return;
    // Фоновые запросы других сессий не должны перетирать base/auth текущей.
    if (info.sid !== getRouteSessionId()) return;
    if (!isBaseForCurrentServer(info.baseUrl, decodeServerOrigin(), location.origin)) return;

    const key = `${scope}|${info.baseUrl}`;
    const previous = apiMetaByBase.get(key);
    apiMetaByBase.set(key, {
      baseUrl: info.baseUrl,
      origin: info.origin,
      apiPrefix: info.apiPrefix,
      directory: info.directory || previous?.directory || null,
      auth: info.auth || previous?.auth || null,
      updatedAt: Date.now()
    });
    sessionApiBase.set(`${scope}|${info.sid}`, info.baseUrl);
  };

  const isEventStreamUrl = (urlStr) => {
    if (!urlStr || !urlStr.includes('event')) return false;
    try {
      const parsed = new URL(urlStr, location.origin);
      return /\/event\/?$/.test(parsed.pathname);
    } catch {
      return false;
    }
  };

  const consumeSseResponse = async (response, requestScope) => {
    if (!response?.body || typeof response.body.getReader !== 'function') return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const parser = createSseParser();
    let finished = false;
    let handlerErrorLogged = false;

    const dispatch = (records) => {
      for (const record of records) {
        if (requestScope !== getServerScope()) continue;
        if (!isRelevantSseRecord(record)) continue;

        let payload;
        try {
          payload = JSON.parse(record.data);
        } catch {
          continue;
        }
        if (!payload || typeof payload !== 'object') continue;

        try {
          handleServerEvent(payload, record.type);
        } catch (error) {
          if (!handlerErrorLogged) {
            handlerErrorLogged = true;
            console.warn('[OpenCode Minimap] event handler failed:', error);
          }
        }
      }
    };

    try {
      for (;;) {
        if (!tapEnabled && !scriptEnabled) {
          return;
        }
        const { value, done } = await reader.read();
        if (done) {
          finished = true;
          break;
        }
        dispatch(parser(decoder.decode(value, { stream: true })));
      }
      dispatch(parser(decoder.decode()));
    } catch {
      /* stream aborted or server went away */
    } finally {
      if (!finished) {
        try {
          await reader.cancel();
        } catch { /* ignore */ }
      }
      try {
        reader.releaseLock();
      } catch { /* ignore */ }
    }
  };

  const installFetchTap = () => {
    if (tapInstalled || !nativeFetch) return;

    try {
      tappedFetch = function (input, init) {
        if (!tapEnabled || !shouldTap()) return nativeFetch(input, init);

        const urlStr = typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input?.url || '';

        const requestScope = getServerScope();
        const info = getRequestBaseInfo(urlStr, init, input);
        rememberRequestBase(info, requestScope);

        const requestedAt = Date.now();
        const requestEpoch = info ? getSessionEpoch(info.sid) : 0;
        const eventStream = isEventStreamUrl(urlStr);
        const promise = nativeFetch(input, init);

        if (eventStream) {
          promise.then((res) => {
            if (!tapEnabled || !shouldTap()) return;
            if (!res || !res.ok) return;
            const ct = res.headers?.get('content-type') || '';
            if (!ct.includes('text/event-stream')) return;

            let clone;
            try {
              clone = res.clone();
            } catch {
              return;
            }

            tappedSseStreams += 1;
            if (typeof onSseTapStart === 'function') onSseTapStart();
            consumeSseResponse(clone, requestScope).finally(() => {
              tappedSseStreams = Math.max(0, tappedSseStreams - 1);
            });
          }).catch(() => {});
        }

        if (info?.isMessage) {
          promise.then((res) => {
            if (!tapEnabled || !shouldTap()) return;
            if (!res || !res.ok) return;
            if (requestScope !== getServerScope()) return;
            if (requestEpoch !== getSessionEpoch(info.sid)) return;
            const ct = res.headers?.get('content-type') || '';
            if (!ct.includes('json')) return;
            res.clone().json().then((data) => ingestApiMessages(info.sid, data)).catch(() => {});
          }).catch(() => {});
        }

        // Метаданные сессии: revert.messageID скрывает часть истории от приложения.
        if (info && !info.isMessage) {
          promise.then((res) => {
            if (!tapEnabled || !shouldTap()) return;
            if (!res || !res.ok) return;
            if (requestScope !== getServerScope()) return;
            if (requestEpoch !== getSessionEpoch(info.sid)) return;
            const ct = res.headers?.get('content-type') || '';
            if (!ct.includes('json')) return;
            res.clone().json().then((data) => {
              if (applySessionMeta(info.sid, data, info.baseUrl, requestedAt)) notifyDataUpdated();
            }).catch(() => {});
          }).catch(() => {});
        }

        return promise;
      };

      window.fetch = tappedFetch;
      tapInstalled = window.fetch === tappedFetch;
      tapEnabled = tapInstalled;
    } catch (error) {
      tapInstalled = false;
      tapEnabled = false;
      tappedFetch = null;
      console.warn('[OpenCode Minimap] Failed to install the fetch tap:', error);
    }
  };

  installFetchTap();

  const getCandidateDirectory = (scope, baseUrl, sessionId) => {
    const meta = apiMetaByBase.get(`${scope}|${baseUrl}`);
    if (meta?.directory) return meta.directory;
    return sessionMetaByKey.get(`${scope}|${baseUrl}|${sessionId}`)?.directory ?? null;
  };

  const resolveApiBase = (sessionId) => {
    const scope = getServerScope();
    const pageOrigin = location.origin;
    const decoded = decodeServerOrigin();
    const decodedBase = normalizeBaseUrl(decoded);
    const candidates = [];
    const seen = new Set();

    const add = (baseUrl, source, allowAuth = true) => {
      const base = normalizeBaseUrl(baseUrl);
      if (!base || seen.has(base)) return;
      if (!isBaseForCurrentServer(base, decoded, pageOrigin)) return;
      seen.add(base);
      const meta = apiMetaByBase.get(`${scope}|${base}`);
      const basePath = trimTrailingSlash(new URL(base).pathname || '');
      candidates.push({
        baseUrl: base,
        apiPrefix: basePath === '/' ? '' : basePath,
        auth: allowAuth ? meta?.auth ?? null : null,
        directory: getCandidateDirectory(scope, base, sessionId),
        source
      });
    };

    // 1. Base, реально увиденный fetch-tap для текущей сессии.
    const observed = sessionApiBase.get(`${scope}|${sessionId}`);
    if (observed) add(observed, 'observed-session');

    // 2. Известные метаданные для decoded base.
    if (decodedBase) {
      if (!/\/api$/.test(decodedBase)) add(`${decodedBase}/api`, 'decoded-api');
      add(decodedBase, 'decoded');
    }

    // 3. Наблюдаемый same-origin base текущей страницы/прокси.
    add(`${pageOrigin}/api`, 'page-api');
    add(pageOrigin, 'page');

    // 4. Безопасные fallback-кандидаты того же сервера, без auth.
    if (decodedBase) {
      if (!/\/api$/.test(decodedBase)) add(`${decodedBase}/api`, 'fallback-decoded-api', false);
      add(decodedBase, 'fallback-decoded', false);
    }
    add(`${pageOrigin}/api`, 'fallback-page-api', false);
    add(pageOrigin, 'fallback-page', false);

    const first = candidates[0] || null;
    return {
      baseUrl: first?.baseUrl ?? null,
      auth: first?.auth ?? null,
      directory: first?.directory ?? null,
      candidates
    };
  };

  const buildSessionRequest = (candidate, sessionId, suffix = '', params = null) => {
    const url = new URL(
      `${candidate.baseUrl}/session/${encodeURIComponent(sessionId)}${suffix}`
    );

    if (candidate.directory) {
      url.searchParams.set('location[directory]', candidate.directory);
      if (!candidate.apiPrefix) url.searchParams.set('directory', candidate.directory);
    }

    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value == null) continue;
        url.searchParams.set(key, String(value));
      }
    }

    const headers = {};
    if (candidate.auth) headers.Authorization = candidate.auth;
    if (!candidate.apiPrefix && candidate.directory) {
      headers['x-opencode-directory'] = candidate.directory;
    }

    return { url, headers };
  };

  const getSessionFetchOptions = (headers, timeoutMs = 10000) => {
    const timeoutSignal =
      typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? AbortSignal.timeout(timeoutMs)
        : undefined;
    return {
      credentials: 'include',
      headers,
      ...(timeoutSignal ? { signal: timeoutSignal } : {})
    };
  };

  const revertOrderRequests = new Map();

  const resolveRevertOrderKey = (sessionId, messageID) => {
    const requestKey = `${sessionId}|${messageID}`;
    const existing = revertOrderRequests.get(requestKey);
    if (existing) return existing;

    const request = (async () => {
      if (!nativeFetch || !sessionId?.startsWith('ses_') || !messageID?.startsWith('msg_')) {
        return null;
      }

      for (const candidate of resolveApiBase(sessionId).candidates) {
        const { url, headers } = buildSessionRequest(
          candidate,
          sessionId,
          `/message/${encodeURIComponent(messageID)}`
        );

        try {
          const res = await nativeFetch(
            url.href,
            getSessionFetchOptions(headers, 10000)
          );
          if (!res.ok) continue;
          const ct = res.headers?.get('content-type') || '';
          if (!ct.includes('json')) continue;

          const payload = await res.json();
          const raw = payload?.data && typeof payload.data === 'object' ? payload.data : payload;
          const created = Number.isFinite(raw?.time?.created)
            ? raw.time.created
            : parseApiItem(raw)?.created;
          if (Number.isFinite(created)) return created;
        } catch {
          /* try the next base */
        }
      }

      return null;
    })();

    revertOrderRequests.set(requestKey, request);
    request.then(() => {
      if (revertOrderRequests.get(requestKey) === request) {
        revertOrderRequests.delete(requestKey);
      }
    }, () => {
      if (revertOrderRequests.get(requestKey) === request) {
        revertOrderRequests.delete(requestKey);
      }
    });
    return request;
  };

  const warmRevertOrderKey = (sessionId, messageID) => {
    resolveRevertOrderKey(sessionId, messageID).then((orderKey) => {
      if (!Number.isFinite(orderKey)) return;
      const revert = sessionReverts.get(sessionId);
      if (!revert || revert.messageID !== messageID || Number.isFinite(revert.orderKey)) return;
      revert.orderKey = orderKey;
    }).catch(() => {});
  };

  // --- Запуск UI после загрузки DOM ---
  const isOpenCodePage = () =>
    Boolean(document.getElementById('oc-theme-preload-script')) ||
    Boolean(document.querySelector('[data-opencode-mounted]')) ||
    (document.documentElement.dataset.theme || '').startsWith('oc-');

  const bootUi = () => {
    // --- Стили ---
    const style = document.createElement('style');
    style.id = 'oc-qnav-styles';
    style.textContent = `
      .oc-qnav-root,
      .oc-qnav-popover {
        --qnav-tick: rgba(255, 255, 255, 0.38);
        --qnav-tick-active: rgba(255, 255, 255, 0.82);
        --qnav-tick-hover: #ffffff;
        --qnav-tick-bookmark: #60a5fa;
        --qnav-rail-bg: rgba(10, 12, 16, 0.38);
        --qnav-rail-border: rgba(255, 255, 255, 0.06);
        --qnav-card-bg: rgba(24, 27, 35, 0.93);
        --qnav-card-border: rgba(255, 255, 255, 0.1);
        --qnav-card-shadow: 0 12px 32px rgba(0, 0, 0, 0.5), 0 2px 6px rgba(0, 0, 0, 0.28);
        --qnav-title: rgba(244, 246, 250, 0.96);
        --qnav-body: rgba(168, 177, 194, 0.84);
        --qnav-icon: rgba(168, 177, 194, 0.72);
        --qnav-icon-hover: #ffffff;
        --qnav-focus-ring: rgba(96, 165, 250, 0.95);
      }

      .oc-qnav-root {
        position: fixed;
        top: 50%;
        transform: translateY(-50%);
        z-index: 9999;
        pointer-events: none;
        user-select: none;
        font-family: var(--font-family-text, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
      }

      .oc-qnav-root.oc-qnav-light,
      .oc-qnav-popover.oc-qnav-light {
        --qnav-tick: rgba(15, 23, 42, 0.55);
        --qnav-tick-active: rgba(15, 23, 42, 0.78);
        --qnav-tick-hover: #0f172a;
        --qnav-tick-bookmark: #2563eb;
        --qnav-rail-bg: rgba(255, 255, 255, 0.62);
        --qnav-rail-border: rgba(15, 23, 42, 0.08);
        --qnav-card-bg: rgba(255, 255, 255, 0.95);
        --qnav-card-border: rgba(15, 23, 42, 0.1);
        --qnav-card-shadow: 0 12px 28px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.06);
        --qnav-title: rgba(15, 23, 42, 0.95);
        --qnav-body: rgba(71, 85, 105, 0.88);
        --qnav-icon: rgba(100, 116, 139, 0.78);
        --qnav-icon-hover: #0f172a;
        --qnav-focus-ring: rgba(37, 99, 235, 0.95);
      }

      .oc-qnav-rail {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        max-height: 66vh;
        overflow-y: auto;
        scrollbar-width: none;
        padding: 8px 10px 8px 4px;
        pointer-events: auto;
        background: var(--qnav-rail-bg);
        border: 1px solid var(--qnav-rail-border);
        border-radius: 12px;
        backdrop-filter: blur(6px);
        -webkit-backdrop-filter: blur(6px);
      }
      .oc-qnav-rail::-webkit-scrollbar { display: none; }

      .oc-qnav-root[data-side="right"] .oc-qnav-rail {
        align-items: flex-end;
        padding: 8px 4px 8px 10px;
      }

      .oc-qnav-item {
        display: flex;
        flex: 0 0 auto;
        align-items: center;
        height: var(--qnav-pitch, 13px);
        width: 32px;
        cursor: pointer;
        background: transparent;
        border: 0;
        padding: 0;
        outline: none;
      }
      .oc-qnav-root[data-side="right"] .oc-qnav-item {
        justify-content: flex-end;
      }

      .oc-qnav-bar {
        display: block;
        height: var(--qnav-bar-height, 2.5px);
        width: 12px;
        border-radius: 999px;
        background: var(--qnav-tick);
        transition:
          width 150ms cubic-bezier(0.22, 1, 0.36, 1),
          background-color 140ms ease,
          opacity 140ms ease;
      }

      .oc-qnav-item.is-active .oc-qnav-bar {
        background: var(--qnav-tick-active);
      }

      .oc-qnav-item.is-bookmarked .oc-qnav-bar {
        background: var(--qnav-tick-bookmark);
      }

      .oc-qnav-item.is-hovered .oc-qnav-bar {
        background: var(--qnav-tick-hover);
      }

      .oc-qnav-item:focus-visible .oc-qnav-bar {
        box-shadow: 0 0 0 2px var(--qnav-focus-ring);
      }

      .oc-qnav-popover {
        position: fixed;
        z-index: 10000;
        width: 336px;
        max-width: calc(100vw - 68px);
        padding: 12px 14px;
        border-radius: 12px;
        background: var(--qnav-card-bg);
        border: 1px solid var(--qnav-card-border);
        box-shadow: var(--qnav-card-shadow);
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
        pointer-events: auto;
        cursor: pointer;
        opacity: 0;
        transform: translateX(-4px) scale(0.985);
        transition: opacity 130ms ease, transform 150ms cubic-bezier(0.22, 1, 0.36, 1);
        visibility: hidden;
        font-family: var(--font-family-text, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
      }

      .oc-qnav-popover.is-open {
        opacity: 1;
        transform: translateX(0) scale(1);
        visibility: visible;
      }

      .oc-qnav-pop-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        margin-bottom: 6px;
      }

      .oc-qnav-pop-title {
        flex: 1;
        min-width: 0;
        font-size: 13px;
        font-weight: 500;
        line-height: 1.35;
        color: var(--qnav-title);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .oc-qnav-bookmark-btn {
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 24px;
        height: 24px;
        margin: -4px -4px -4px 0;
        border: 0;
        border-radius: 6px;
        background: transparent;
        color: var(--qnav-icon);
        cursor: pointer;
        transition: color 120ms ease, background-color 120ms ease;
      }
      .oc-qnav-bookmark-btn:hover {
        color: var(--qnav-icon-hover);
        background: rgba(128, 128, 128, 0.14);
      }
      .oc-qnav-bookmark-btn.is-bookmarked {
        color: var(--qnav-tick-bookmark);
      }
      .oc-qnav-bookmark-btn:focus-visible {
        outline: none;
        box-shadow: 0 0 0 2px var(--qnav-focus-ring);
      }

      .oc-qnav-pop-body {
        font-size: 12.5px;
        line-height: 1.48;
        color: var(--qnav-body);
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
        word-break: break-word;
      }

      .oc-qnav-pop-body.is-empty {
        font-style: italic;
        opacity: 0.6;
      }

      @media (prefers-reduced-motion: reduce) {
        .oc-qnav-bar,
        .oc-qnav-popover,
        .oc-qnav-bookmark-btn {
          transition: none;
          animation: none;
        }
      }

      @media (pointer: coarse) {
        .oc-qnav-root,
        .oc-qnav-popover {
          display: none !important;
        }
      }
    `;
    document.head.appendChild(style);

    // --- DOM виджета ---
    const root = document.createElement('div');
    root.className = 'oc-qnav-root';
    root.dataset.side = CONFIG.side;
    root.style.display = 'none';

    const rail = document.createElement('div');
    rail.className = 'oc-qnav-rail';
    rail.setAttribute('role', 'navigation');
    rail.setAttribute('aria-label', 'Message navigation');
    root.appendChild(rail);

    const popover = document.createElement('div');
    popover.className = 'oc-qnav-popover';
    popover.innerHTML = `
      <div class="oc-qnav-pop-head">
        <div class="oc-qnav-pop-title"></div>
        <button type="button" class="oc-qnav-bookmark-btn" title="Bookmark" aria-label="Bookmark" aria-pressed="false">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"></path>
          </svg>
        </button>
      </div>
      <div class="oc-qnav-pop-body"></div>
    `;

    document.body.appendChild(root);
    document.body.appendChild(popover);

    const popTitle = popover.querySelector('.oc-qnav-pop-title');
    const popBody = popover.querySelector('.oc-qnav-pop-body');
    const popBookmarkBtn = popover.querySelector('.oc-qnav-bookmark-btn');
    const popBookmarkSvg = popBookmarkBtn.querySelector('svg');

    // --- Состояние UI ---
    let currentSessionId = getSessionId();
    let currentServerScope = getServerScope();
    let currentRouteKey = `${currentServerScope}|${currentSessionId}`;
    let activeTimeline = null;
    let pendingTimeline = null;
    let timelineBindTimer = 0;
    const timelineBindings = new WeakMap(); // timeline element -> `${serverScope}|${sessionId}`
    let orderedTurns = [];
    let itemButtons = [];
    let viewport = null;
    let hoveredIndex = -1;
    let hoveredTurnId = null;
    let hideTimer = 0;
    let rescanTimer = 0;
    let rafScroll = 0;
    let resizeObserver = null;
    const hydratedSessions = new Set(); // `${serverScope}|${sessionId}`
    const hydrateInFlight = new Set(); // `${serverScope}|${sessionId}`
    const hydrationFailures = new Map(); // `${serverScope}|${sessionId}` -> { attempts, retryAt }
    const HYDRATION_MAX_ATTEMPTS = 3;
    const HYDRATION_RETRY_MS = 1500;
    const HYDRATION_COOLDOWN_MS = 30000;

    // --- Закладки ---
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
      if (!writeJsonStorage(STORAGE_BOOKMARKS_KEY, all)) {
        console.warn('[OpenCode Minimap] Failed to save bookmarks: localStorage quota exceeded');
      }

      return set.has(msgId);
    };

    // --- Поиск виртуального вьюпорта OpenCode ---
    const isUsableViewport = (el) => {
      if (!el || !el.isConnected) return false;
      if (el.getClientRects().length === 0) return false;
      const rect = el.getBoundingClientRect();
      if (rect.height <= 40 || rect.width <= 80) return false;
      return el.clientHeight > 0 && el.scrollHeight >= el.clientHeight;
    };

    const findViewport = () => {
      const exact = document.querySelector(SELECTORS.viewport);
      if (isUsableViewport(exact)) return exact;

      for (const selector of SELECTORS.viewportFallback) {
        for (const el of document.querySelectorAll(selector)) {
          if (isUsableViewport(el)) return el;
        }
      }
      return null;
    };

    const findViewportForTimeline = (timeline) => {
      if (!timeline || !timeline.isConnected) return null;
      const scroll = timeline.closest('[data-slot="session-timeline-scroll"]');
      if (!scroll) return null;

      const candidates = [
        ...scroll.querySelectorAll(':scope > .scroll-view__viewport[data-scrollable]'),
        ...scroll.querySelectorAll(':scope > .scroll-view__viewport'),
        ...scroll.querySelectorAll(':scope > [data-scrollable]')
      ];
      for (const el of candidates) {
        if (isUsableViewport(el)) return el;
      }
      return null;
    };

    const getRouteKey = () => `${getServerScope()}|${getSessionId()}`;

    const clearTimelineBindTimer = () => {
      if (!timelineBindTimer) return;
      clearTimeout(timelineBindTimer);
      timelineBindTimer = 0;
    };

    const scheduleTimelineBindCheck = () => {
      if (timelineBindTimer) return;
      timelineBindTimer = setTimeout(() => {
        timelineBindTimer = 0;
        renderRail();
      }, CONFIG.timelineBindMs + 30);
    };

    // OpenCode держит timeline-узлы открытых вкладок в памяти и может
    // переставить их раньше, чем обновится URL. Поэтому DOM-узел привязываем
    // к сессии и сканируем только тот, что принадлежит текущему route.
    const resolveTimelineForRoute = (routeKey = getRouteKey()) => {
      const nodes = [...document.querySelectorAll(SELECTORS.timeline)].filter(
        (el) => el.isConnected
      );
      if (nodes.length === 0) {
        pendingTimeline = null;
        clearTimelineBindTimer();
        return null;
      }

      const bound = nodes.filter((el) => timelineBindings.get(el) === routeKey);
      if (bound.length > 0) {
        pendingTimeline = null;
        clearTimelineBindTimer();
        return bound[bound.length - 1];
      }

      // Пока в DOM есть timeline другой сессии, новый узел не трогаем:
      // приложение ещё не закончило переключение вкладки.
      if (nodes.some((el) => timelineBindings.has(el))) {
        pendingTimeline = null;
        clearTimelineBindTimer();
        return null;
      }

      const unknown = nodes.filter((el) => !timelineBindings.has(el));
      if (unknown.length !== 1) {
        pendingTimeline = null;
        clearTimelineBindTimer();
        return null;
      }

      const node = unknown[0];
      const now = Date.now();
      if (
        !pendingTimeline ||
        pendingTimeline.node !== node ||
        pendingTimeline.routeKey !== routeKey
      ) {
        pendingTimeline = { node, routeKey, since: now };
        scheduleTimelineBindCheck();
        return null;
      }

      if (now - pendingTimeline.since < CONFIG.timelineBindMs) {
        scheduleTimelineBindCheck();
        return null;
      }

      timelineBindings.set(node, routeKey);
      pendingTimeline = null;
      clearTimelineBindTimer();
      return node;
    };

    const getVirtualRows = (container = activeTimeline) => {
      if (!container) return [];
      const rows = [];
      const wrappers = container.querySelectorAll(SELECTORS.rowWrapper);

      for (const wrapper of wrappers) {
        const key = wrapper.dataset.timelineKey || '';
        const msgEl = wrapper.querySelector(SELECTORS.message);
        if (!msgEl) continue;

        const msgId = msgEl.dataset.messageId;
        const rowType = msgEl.dataset.timelineRow || '';
        const indexEl = wrapper.querySelector(SELECTORS.index);
        const rowIndex = indexEl ? Number(indexEl.dataset.index) : null;
        const top = parseFloat(wrapper.style.top);

        const isUser = ROW_TYPES.user.has(rowType) || key.startsWith('user-message:');
        const isAssistant =
          ROW_TYPES.assistant.has(rowType) || key.startsWith('assistant-part:');

        const isTurnPart =
          isUser ||
          isAssistant ||
          ROW_TYPES.highlight.has(rowType) ||
          key.startsWith('thinking:') ||
          key.startsWith('error:') ||
          key.startsWith('retry:') ||
          key.startsWith('turn-divider:');

        const isIgnored = !isTurnPart;

        rows.push({
          wrapper,
          msgEl,
          msgId,
          key,
          rowType,
          rowIndex: Number.isFinite(rowIndex) ? rowIndex : null,
          top: Number.isFinite(top) ? top : wrapper.offsetTop,
          isUser,
          isAssistant,
          isIgnored
        });
      }

      return rows;
    };

    // Аккуратное извлечение текста промпта без бейджей модели/статуса
    const extractUserTextFromRow = (msgEl) => {
      let direct = null;
      for (const selector of SELECTORS.userText) {
        direct = msgEl.querySelector(selector);
        if (direct) break;
      }

      if (direct) {
        const t = cleanText(direct.textContent, CONFIG.userPreviewLimit);
        if (t) return t;
      }

      const container =
        msgEl.querySelector(SELECTORS.userMessageContainer) ||
        msgEl.querySelector(SELECTORS.sessionTurnMessage) ||
        msgEl;

      const clone = container.cloneNode(true);
      clone.querySelectorAll(
        'button, svg, [data-slot*="meta"], [data-slot*="badge"], [data-slot*="status"], [data-slot*="footer"], [data-slot*="header"], [data-slot*="action"], [data-slot*="copy"]'
      ).forEach((n) => n.remove());

      return cleanText(clone.textContent, CONFIG.userPreviewLimit);
    };

    const extractAssistantTextFromRow = (msgEl) => {
      const body = msgEl.querySelector(SELECTORS.assistantText);
      if (!body) return '';
      return cleanText(body.textContent, CONFIG.assistantPreviewLimit);
    };

    // --- Сканирование текущего DOM и обновление кэша ---
    const scanMountedDom = (timeline = activeTimeline) => {
      if (!timeline || !timeline.isConnected) return false;

      const routeKey = getRouteKey();
      if (timelineBindings.get(timeline) !== routeKey) return false;
      if (`${currentServerScope}|${currentSessionId}` !== routeKey) return false;

      const now = Date.now();
      const holdUntil = sessionScanHold.get(currentSessionId);
      if (shouldHoldDomScan({
        stale: staleSessionIds.has(currentSessionId),
        holdUntil,
        now
      })) {
        return false;
      }
      if (Number.isFinite(holdUntil) && holdUntil <= now) {
        sessionScanHold.delete(currentSessionId);
      }

      const rows = getVirtualRows(timeline);
      let changed = false;

      for (const row of rows) {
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
          // assistantSeq/assistantCompleted не передаём: upsertTurn сам решит,
          // можно ли обновить превью (финальный API-текст имеет приоритет).
          if (assistantText && upsertTurn(currentSessionId, row.msgId, { assistantText })) {
            changed = true;
          }
        }
      }

      return changed;
    };

    // --- Догрузка истории из локального API (если fetch пропустили) ---
    const tryHydrateFromApi = async (sessionId, attempt = 0, options = {}) => {
      if (!sessionId?.startsWith('ses_')) return;
      if (deletedSessions.has(sessionId)) return;
      if (!nativeFetch) return;

      const reconcile = Boolean(options.reconcile);
      const force = Boolean(options.force);
      const retry = options.retry !== false;
      const hydrationKey = `${getServerScope()}|${sessionId}`;
      if (hydrateInFlight.has(hydrationKey)) return;
      if (!force && hydratedSessions.has(hydrationKey)) return;

      const failure = hydrationFailures.get(hydrationKey);
      // Плановый retry (attempt > 0) не должен блокироваться собственным retryAt.
      if (!force && attempt === 0 && failure?.retryAt > Date.now()) return;

      // Pending из desc-страниц мог быть привязан к неверному user при переходе
      // на asc-гидратацию. Asc-проход заново соберёт историю и разложит его сам.
      pendingAssistants.delete(sessionId);

      const epochAtStart = getSessionEpoch(sessionId);
      const seenUserIds = reconcile ? new Set() : null;
      let maxSeqSeen = null;

      hydrateInFlight.add(hydrationKey);
      dataUpdateSuppression += 1;
      let success = false;

      try {
        const resolved = resolveApiBase(sessionId);

        for (const candidate of resolved.candidates) {
          const { url: base, headers } = buildSessionRequest(candidate, sessionId, '/message', {
            limit: '200',
            order: 'asc'
          });

          let cursor = null;
          let page = 0;
          let baseWorked = false;
          let baseComplete = true;

          do {
            const url = new URL(base.href);

            // ВАЖНО: cursor нельзя комбинировать с order.
            if (cursor) {
              url.searchParams.delete('order');
              url.searchParams.set('cursor', cursor);
            }

            const res = await nativeFetch(
              url.href,
              getSessionFetchOptions(headers, 15000)
            );

            // A commit/delete happened while this page was in flight. The
            // response may still contain the removed messages.
            if (getSessionEpoch(sessionId) !== epochAtStart) {
              baseComplete = false;
              break;
            }

            const contentType = res.headers?.get('content-type') || '';
            const data = res.ok && contentType.includes('json')
              ? await res.json()
              : null;
            const pageItems = data ? getApiList(data) : null;

            if (!pageItems) {
              baseComplete = false;
              break;
            }

            baseWorked = true;

            if (pageItems.length > 0) {
              if (seenUserIds) {
                for (const item of pageItems) {
                  const parsed = parseApiItem(item);
                  if (parsed?.kind !== 'user') continue;
                  seenUserIds.add(parsed.id);
                  if (Number.isFinite(parsed.created)) {
                    maxSeqSeen = maxSeqSeen == null
                      ? parsed.created
                      : Math.max(maxSeqSeen, parsed.created);
                  }
                }
              }
              ingestApiMessages(sessionId, data);
            }

            cursor = data?.cursor?.next ?? null;
            page += 1;

            // cursor.next может быть не-null на последней странице; пустая
            // страница означает конец, а не повод для ещё одного круга.
            if (pageItems.length === 0) {
              cursor = null;
              break;
            }
          } while (cursor && page < 20);

          if (cursor) baseComplete = false;

          // Если base ответил валидным JSON, другие кандидаты не пробуем:
          // при неполной пагинации нужен retry, а не чужой base.
          if (baseWorked) {
            success = baseComplete;
            break;
          }
        }
      } catch {
        /* ниже сработает retry/cooldown */
      } finally {
        hydrateInFlight.delete(hydrationKey);
        finishDataUpdateBatch();

        if (success) {
          if (!deletedSessions.has(sessionId)) {
            hydratedSessions.add(hydrationKey);
            hydrationFailures.delete(hydrationKey);
            if (reconcile) {
              pruneTurnsNotInSession(sessionId, seenUserIds, maxSeqSeen);
              staleSessionIds.delete(sessionId);
              sessionScanHold.delete(sessionId);
              syncSessionMeta(sessionId, true);
            }
          }
        } else {
          const previousAttempts = hydrationFailures.get(hydrationKey)?.attempts ?? attempt;
          const attempts = previousAttempts + 1;
          const delay = attempts <= HYDRATION_MAX_ATTEMPTS
            ? HYDRATION_RETRY_MS * attempts
            : HYDRATION_COOLDOWN_MS;

          hydrationFailures.set(hydrationKey, {
            attempts,
            retryAt: Date.now() + delay
          });

          if (retry && attempts <= HYDRATION_MAX_ATTEMPTS) {
            setTimeout(() => tryHydrateFromApi(sessionId, attempts, options), delay);
          }
        }
      }
    };

    // --- Синхронизация метаданных сессии (fallback для revert) ---
    const sessionMetaSyncAt = new Map();
    const sessionMetaInFlight = new Set();

    const syncSessionMeta = async (sessionId, force = false) => {
      if (!sessionId?.startsWith('ses_') || !nativeFetch) return false;
      if (deletedSessions.has(sessionId)) return false;

      const syncKey = `${getServerScope()}|${sessionId}`;
      if (sessionMetaInFlight.has(syncKey)) return false;

      const lastSync = sessionMetaSyncAt.get(syncKey) || 0;
      if (!force && Date.now() - lastSync < 5000) return false;

      sessionMetaSyncAt.set(syncKey, Date.now());
      sessionMetaInFlight.add(syncKey);
      const requestedAt = Date.now();
      const requestEpoch = getSessionEpoch(sessionId);

      try {
        for (const candidate of resolveApiBase(sessionId).candidates) {
          const { url, headers } = buildSessionRequest(candidate, sessionId);

          try {
            const res = await nativeFetch(
              url.href,
              getSessionFetchOptions(headers, 10000)
            );
            if (!res.ok) continue;
            const ct = res.headers?.get('content-type') || '';
            if (!ct.includes('json')) continue;

            const data = await res.json();
            if (requestEpoch !== getSessionEpoch(sessionId)) return false;
            if (applySessionMeta(sessionId, data, candidate.baseUrl, requestedAt)) {
              notifyDataUpdated();
            }
            return true;
          } catch {
            /* try the next base */
          }
        }
      } finally {
        sessionMetaInFlight.delete(syncKey);
      }

      return false;
    };

    // --- Собственный SSE fallback, если поток приложения не был перехвачен ---
    let ownEventController = null;
    let ownEventScope = null;
    let ownEventRetryTimer = 0;
    let ownEventRetryDelay = 1000;
    let ownEventWarned = false;
    let ownEventStartedAt = 0;

    const stopOwnEventStream = () => {
      const controller = ownEventController;
      ownEventController = null;
      ownEventScope = null;
      if (ownEventRetryTimer) {
        clearTimeout(ownEventRetryTimer);
        ownEventRetryTimer = 0;
      }
      if (controller) controller.abort();
    };

    const scheduleOwnEventStream = (delay = 1500) => {
      if (ownEventController || ownEventRetryTimer || tappedSseStreams > 0) return;
      ownEventRetryTimer = setTimeout(() => {
        ownEventRetryTimer = 0;
        startOwnEventStream();
      }, delay);
    };

    const startOwnEventStream = () => {
      if (ownEventController || ownEventRetryTimer || tappedSseStreams > 0) return;

      const sessionId = getRouteSessionId();
      if (!sessionId) {
        scheduleOwnEventStream(3000);
        return;
      }

      const candidates = resolveApiBase(sessionId).candidates;
      if (candidates.length === 0) {
        scheduleOwnEventStream(3000);
        return;
      }

      const controller = new AbortController();
      const scope = getServerScope();
      ownEventController = controller;
      ownEventScope = scope;
      ownEventStartedAt = Date.now();

      const connect = async (index) => {
        if (controller.signal.aborted) return;
        if (index >= candidates.length) throw new Error('event stream unavailable');

        const candidate = candidates[index];
        const url = new URL(`${candidate.baseUrl}/event`);
        const headers = {};
        if (candidate.auth) headers.Authorization = candidate.auth;

        let res;
        try {
          res = await nativeFetch(url.href, {
            credentials: 'include',
            headers,
            signal: controller.signal
          });
        } catch {
          return connect(index + 1);
        }

        if (!res || !res.ok) {
          try { await res?.body?.cancel?.(); } catch { /* ignore */ }
          return connect(index + 1);
        }

        const ct = res.headers?.get('content-type') || '';
        if (!ct.includes('text/event-stream')) {
          try { await res.body?.cancel?.(); } catch { /* ignore */ }
          return connect(index + 1);
        }

        return consumeSseResponse(res, scope);
      };

      connect(0).finally(() => {
        if (ownEventController !== controller) return;
        ownEventController = null;
        ownEventScope = null;

        const connected = serverConnectedAt >= ownEventStartedAt;
        const uptime = connected ? Date.now() - serverConnectedAt : 0;
        const next = nextSseBackoff({
          previous: ownEventRetryDelay,
          connected,
          uptime
        });

        if (next === 1000) {
          ownEventWarned = false;
        } else if (!ownEventWarned) {
          ownEventWarned = true;
          console.warn('[OpenCode Minimap] event stream fallback failed; retrying with backoff');
        }

        ownEventRetryDelay = next;
        scheduleOwnEventStream(next);
      }).catch(() => {});
    };

    onSseTapStart = stopOwnEventStream;
    onBookmarksUpdated = () => {
      bookmarksSessionId = null;
      bookmarksCache = new Set();
    };

    // --- Reconcile after a commit or a reconnect ---
    const reconcileTimers = new Map(); // `${scope}|${sessionId}` -> timer
    const reconcileActive = new Set(); // `${scope}|${sessionId}`

    const requestSessionReconcile = (sessionId, delay = 0) => {
      if (!sessionId?.startsWith('ses_') || deletedSessions.has(sessionId)) return;

      for (const [id, until] of sessionScanHold) {
        if (until <= Date.now()) sessionScanHold.delete(id);
      }

      staleSessionIds.add(sessionId);
      if (!sessionScanHold.has(sessionId)) {
        sessionScanHold.set(sessionId, Date.now() + SCAN_HOLD_MS);
      }

      const key = `${getServerScope()}|${sessionId}`;
      if (reconcileActive.has(key) || reconcileTimers.has(key)) return;
      reconcileActive.add(key);

      const schedule = (wait) => {
        if (wait <= 0) {
          run();
          return;
        }
        const timer = setTimeout(() => {
          reconcileTimers.delete(key);
          run();
        }, wait);
        reconcileTimers.set(key, timer);
      };

      const run = async () => {
        reconcileTimers.delete(key);

        if (deletedSessions.has(sessionId) || !staleSessionIds.has(sessionId)) {
          if (deletedSessions.has(sessionId)) {
            staleSessionIds.delete(sessionId);
            sessionScanHold.delete(sessionId);
          }
          reconcileActive.delete(key);
          return;
        }

        try {
          if (hydrateInFlight.has(key)) {
            schedule(1000);
            return;
          }

          hydratedSessions.delete(key);
          hydrationFailures.delete(key);
          await tryHydrateFromApi(sessionId, 0, {
            force: true,
            reconcile: true,
            retry: false
          });

          if (!staleSessionIds.has(sessionId) || deletedSessions.has(sessionId)) {
            reconcileActive.delete(key);
            return;
          }

          const failure = hydrationFailures.get(key);
          schedule(nextReconcileDelay(failure?.retryAt, Date.now()));
        } catch (error) {
          console.warn('[OpenCode Minimap] reconcile failed:', error);
          if (!staleSessionIds.has(sessionId) || deletedSessions.has(sessionId)) {
            reconcileActive.delete(key);
            return;
          }
          schedule(5000);
        }
      };

      schedule(delay);
    };

    const markSessionsStale = () => {
      for (const sessionId of sessionStore.keys()) staleSessionIds.add(sessionId);
      const stored = readJsonStorage(STORAGE_TURNS_KEY, {});
      for (const sessionId of Object.keys(stored)) {
        if (sessionId.startsWith('ses_')) staleSessionIds.add(sessionId);
      }
    };

    const resyncCurrentSession = () => {
      markSessionsStale();
      const sessionId = getRouteSessionId();
      if (sessionId) requestSessionReconcile(sessionId);
    };

    onServerConnected = resyncCurrentSession;
    onSessionCommit = (sessionId) => requestSessionReconcile(sessionId, 200);

    onSessionPurged = (sessionId) => {
      const suffix = `|${sessionId}`;
      for (const key of [...hydratedSessions]) {
        if (key.endsWith(suffix)) hydratedSessions.delete(key);
      }
      for (const key of [...hydrateInFlight]) {
        if (key.endsWith(suffix)) hydrateInFlight.delete(key);
      }
      for (const key of [...hydrationFailures.keys()]) {
        if (key.endsWith(suffix)) hydrationFailures.delete(key);
      }
      for (const key of [...sessionMetaSyncAt.keys()]) {
        if (key.endsWith(suffix)) sessionMetaSyncAt.delete(key);
      }
      for (const key of [...sessionMetaInFlight]) {
        if (key.endsWith(suffix)) sessionMetaInFlight.delete(key);
      }
      for (const [key, timer] of [...reconcileTimers]) {
        if (!key.endsWith(suffix)) continue;
        clearTimeout(timer);
        reconcileTimers.delete(key);
        reconcileActive.delete(key);
      }
      for (const key of [...reconcileActive]) {
        if (key.endsWith(suffix)) reconcileActive.delete(key);
      }
    };

    scheduleOwnEventStream(1200);
    setInterval(() => {
      if (ownEventController || ownEventRetryTimer || tappedSseStreams > 0) return;
      startOwnEventStream();
    }, 5000);

    // --- Сортировка ходов в хронологическом порядке ---
    const getOrderedTurns = () => {
      const map = getSessionMap(currentSessionId);
      const list = [...map.values()].filter(
        (t) =>
          (t.userText || Number.isFinite(t.seq)) &&
          !isRevertedTurn(currentSessionId, t.id) &&
          !isForeignDomTurn(currentSessionId, t)
      );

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

    // --- Тема и позиционирование ---
    const syncTheme = () => {
      const isLight = document.documentElement.dataset.colorScheme === 'light';
      root.classList.toggle('oc-qnav-light', isLight);
      popover.classList.toggle('oc-qnav-light', isLight);
    };

    const positionRail = () => {
      if (!viewport || orderedTurns.length < CONFIG.minMessages) return;
      const rect = viewport.getBoundingClientRect();
      if (CONFIG.side === 'right') {
        root.style.left = 'auto';
        root.style.right = `${Math.max(4, window.innerWidth - rect.right + CONFIG.offsetX)}px`;
      } else {
        root.style.right = 'auto';
        root.style.left = `${Math.max(4, rect.left + CONFIG.offsetX)}px`;
      }
    };

    // --- Волна и подсветка ---
    const updateTickLabels = () => {
      itemButtons.forEach((btn, i) => {
        const turn = orderedTurns[i];
        if (!turn) return;
        const preview = cleanText(turn.userText || '', 60);
        btn.setAttribute(
          'aria-label',
          preview ? `Message ${i + 1}: ${preview}` : `Message ${i + 1}`
        );
      });
    };

    const updateWave = () => {
      updateTickLabels();
      const bookmarks = getBookmarks();
      itemButtons.forEach((btn, i) => {
        const turn = orderedTurns[i];
        const bar = btn.firstElementChild;
        const isBookmarked = turn ? bookmarks.has(turn.id) : false;

        btn.classList.toggle('is-bookmarked', isBookmarked);
        btn.classList.toggle('is-hovered', i === hoveredIndex);

        if (hoveredIndex === -1 || prefersReducedMotion()) {
          bar.style.width = `${isBookmarked ? BOOKMARK_REST_WIDTH : REST_WIDTH}px`;
        } else {
          const dist = Math.abs(i - hoveredIndex);
          bar.style.width = `${dist < WAVE_WIDTHS.length ? WAVE_WIDTHS[dist] : WAVE_BASE}px`;
        }
      });
    };

    const updateActiveTicks = () => {
      rafScroll = 0;
      if (!viewport || orderedTurns.length === 0) return;

      const vRect = viewport.getBoundingClientRect();
      const pad = 20;
      const visibleIds = new Set();
      let closestId = null;
      let closestDist = Infinity;

      const rows = getVirtualRows();
      for (const row of rows) {
        if (row.isIgnored) continue;
        const r = row.wrapper.getBoundingClientRect();
        const visible = r.bottom > vRect.top + pad && r.top < vRect.bottom - pad;
        if (visible) visibleIds.add(row.msgId);

        const dist = Math.abs(r.top - vRect.top);
        if (dist < closestDist) {
          closestDist = dist;
          closestId = row.msgId;
        }
      }

      if (visibleIds.size === 0 && closestId) {
        visibleIds.add(closestId);
      }

      // Если видимых ходов несколько, aria-current получает ближайший к верху.
      const currentId = closestId && visibleIds.has(closestId)
        ? closestId
        : visibleIds.values().next().value ?? null;

      itemButtons.forEach((btn, i) => {
        const turn = orderedTurns[i];
        const isActive = Boolean(turn && visibleIds.has(turn.id));
        btn.classList.toggle('is-active', isActive);

        if (turn && turn.id === currentId) btn.setAttribute('aria-current', 'true');
        else btn.removeAttribute('aria-current');
      });
    };

    const onViewportScroll = () => {
      if (rafScroll) return;
      rafScroll = requestAnimationFrame(() => {
        rafScroll = 0;
        updateActiveTicks();
        scheduleScan(140);
        scheduleHide();
      });
    };

    // --- Поповер ---
    const renderPopoverContent = (turn, index) => {
      const isBookmarked = getBookmarks().has(turn.id);
      popTitle.textContent = turn.userText || `Message #${index + 1}`;

      if (turn.assistantText) {
        popBody.textContent = turn.assistantText;
        popBody.classList.remove('is-empty');
      } else {
        popBody.textContent = 'Response preview not loaded yet';
        popBody.classList.add('is-empty');
      }

      popBookmarkBtn.classList.toggle('is-bookmarked', isBookmarked);
      popBookmarkBtn.setAttribute('aria-pressed', String(isBookmarked));
      popBookmarkSvg.setAttribute('fill', isBookmarked ? 'currentColor' : 'none');
    };

    const positionPopover = (btn) => {
      const btnRect = btn.getBoundingClientRect();
      const railRect = rail.getBoundingClientRect();

      popover.style.visibility = 'hidden';
      popover.classList.add('is-open');
      const popRect = popover.getBoundingClientRect();

      const top = Math.min(
        Math.max(12, btnRect.top + btnRect.height / 2 - popRect.height / 2),
        window.innerHeight - popRect.height - 12
      );

      const left = CONFIG.side === 'right'
        ? Math.max(12, railRect.left - popRect.width - 10)
        : Math.min(window.innerWidth - popRect.width - 12, railRect.right + 8);

      popover.style.top = `${Math.round(top)}px`;
      popover.style.left = `${Math.round(left)}px`;
      popover.style.visibility = '';
    };

    const hidePopover = () => {
      hoveredIndex = -1;
      hoveredTurnId = null;
      popover.classList.remove('is-open');
    };

    const refreshPopover = () => {
      if (!hoveredTurnId) return;

      const index = orderedTurns.findIndex((t) => t.id === hoveredTurnId);
      const turn = index >= 0 ? orderedTurns[index] : null;
      if (!turn) {
        hidePopover();
        updateWave();
        return;
      }

      hoveredIndex = index;
      renderPopoverContent(turn, index);

      if (popover.classList.contains('is-open')) {
        const btn = itemButtons[index];
        if (btn) positionPopover(btn);
      }
    };

    const showPopover = (index) => {
      clearTimeout(hideTimer);

      const turn = orderedTurns[index];
      const btn = itemButtons[index];
      if (!turn || !btn) return;

      hoveredIndex = index;
      hoveredTurnId = turn.id;
      updateWave();

      renderPopoverContent(turn, index);
      positionPopover(btn);
    };

    const scheduleHide = () => {
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        hidePopover();
        updateWave();
      }, 150);
    };

    // --- Безопасная анимация найденного сообщения (без правки классов DOM) ---
    const flashElement = (target) => {
      if (!target || typeof target.animate !== 'function') return null;
      const isLight = document.documentElement.dataset.colorScheme === 'light';
      const tint = isLight ? 'rgba(37, 99, 235, 0.14)' : 'rgba(96, 165, 250, 0.16)';
      try {
        return target.animate(
          [
            { backgroundColor: tint, borderRadius: '8px' },
            { backgroundColor: 'transparent', borderRadius: '8px' }
          ],
          { duration: 950, easing: 'ease-out' }
        );
      } catch {
        return null;
      }
    };

    const getFlashTarget = (row) =>
      row.querySelector(SELECTORS.sessionTurnMessage) || row;

    const isFlashTargetVisible = (target, vp) => {
      const vpRect = vp.getBoundingClientRect();
      const header = vp.querySelector(SELECTORS.sessionTitle);
      const headerHeight = header instanceof HTMLElement ? header.offsetHeight : 0;
      const rect = target.getBoundingClientRect();
      return rect.width > 0
        && rect.height > 0
        && rect.bottom > vpRect.top + headerHeight
        && rect.top < vpRect.bottom;
    };

    // --- Нативная hash-навигация: приложение само обрабатывает #message-<id> ---
    const findTurnRow = (id, root = activeTimeline?.isConnected ? activeTimeline : null) => {
      const byId = root
        ? root.querySelector(`#${CSS.escape(`message-${id}`)}`)
        : document.getElementById(`message-${id}`);
      if (byId) return byId;

      return (root || document).querySelector(
        `[data-message-id="${CSS.escape(id)}"]`
      );
    };

    const getTurnView = (id) => {
      const timeline = activeTimeline?.isConnected ? activeTimeline : null;
      const vp = (timeline && findViewportForTimeline(timeline)) || findViewport();
      const row = timeline ? findTurnRow(id, timeline) : null;
      const target = row ? getFlashTarget(row) : null;
      return {
        target,
        visible: !!(vp && target && isFlashTargetVisible(target, vp))
      };
    };

    // replaceState не создаёт запись истории: Back не листает сообщения.
    // Popstate просит роутер применить новый hash.
    const go = (url) => {
      history.replaceState(history.state, '', url);
      window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    };

    let hashNavToken = 0;
    let activeFlash = null;
    let cancelNavigation = () => {};

    const ensureTurnVisible = (index) => {
      const btn = itemButtons[index];
      if (!btn) return;

      const railRect = rail.getBoundingClientRect();
      const rect = btn.getBoundingClientRect();
      if (rect.top < railRect.top) {
        rail.scrollTop -= railRect.top - rect.top;
      } else if (rect.bottom > railRect.bottom) {
        rail.scrollTop += rect.bottom - railRect.bottom;
      }
    };

    const navigateToTurn = (turnOrIndex) => {
      const index = typeof turnOrIndex === 'number'
        ? turnOrIndex
        : orderedTurns.indexOf(turnOrIndex);
      const turn = index >= 0 ? orderedTurns[index] : turnOrIndex;

      if (!turn?.id) return;

      if (index >= 0) {
        ensureTurnVisible(index);
        if (hoveredTurnId === turn.id && popover.classList.contains('is-open')) {
          refreshPopover();
        }
      }
      cancelNavigation();

      const hash = `#message-${turn.id}`;
      const token = ++hashNavToken;
      const deadline = performance.now() + CONFIG.verifyTimeoutMs;
      let done = false;
      let pollTimer = 0;
      let repeatRaf = 0;

      const onInterrupt = () => interrupt();
      const onKeyInterrupt = (e) => {
        if (e.altKey) return;
        if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) {
          interrupt();
        }
      };

      const listenerVp = activeTimeline?.isConnected
        ? findViewportForTimeline(activeTimeline)
        : findViewport();

      const removeInterruptListeners = () => {
        if (listenerVp) {
          listenerVp.removeEventListener('wheel', onInterrupt);
          listenerVp.removeEventListener('pointerdown', onInterrupt);
          listenerVp.removeEventListener('touchstart', onInterrupt);
        }
        window.removeEventListener('keydown', onKeyInterrupt);
      };

      const stopPolling = () => {
        if (done) return;
        done = true;
        clearTimeout(pollTimer);
        if (repeatRaf) {
          cancelAnimationFrame(repeatRaf);
          repeatRaf = 0;
        }
        removeInterruptListeners();
      };

      const cancel = () => {
        stopPolling();
        activeFlash?.cancel();
        activeFlash = null;
      };

      const interrupt = () => {
        if (token !== hashNavToken) return;
        hashNavToken += 1;
        cancel();
      };

      if (listenerVp) {
        listenerVp.addEventListener('wheel', onInterrupt, { passive: true });
        listenerVp.addEventListener('pointerdown', onInterrupt, { passive: true });
        listenerVp.addEventListener('touchstart', onInterrupt, { passive: true });
      }
      window.addEventListener('keydown', onKeyInterrupt, { passive: true });
      cancelNavigation = cancel;

      const verify = () => {
        if (done) return;
        if (token !== hashNavToken) {
          stopPolling();
          return;
        }

        // Очистка hash приложением — это отказ, а не временная ошибка.
        if (location.hash !== hash) {
          stopPolling();
          console.info('[OpenCode Minimap] hash was changed by the app, verification stopped');
          return;
        }

        const view = getTurnView(turn.id);
        if (view.visible) {
          activeFlash?.cancel();
          activeFlash = flashElement(view.target);
          stopPolling();
          return;
        }

        if (performance.now() >= deadline) {
          stopPolling();
          console.warn(
            `[OpenCode Minimap] message ${turn.id} did not become visible within ${CONFIG.verifyTimeoutMs} ms`
          );
          return;
        }

        pollTimer = setTimeout(verify, CONFIG.verifyPollMs);
      };

      const base = location.pathname + location.search;
      if (location.hash !== hash) {
        go(base + hash);
        verify();
        return;
      }

      // Роутер игнорирует неизменившийся hash. Если цель уже видна,
      // достаточно подсветки. Иначе просим приложение сбросить hash через
      // несуществующий message-id: он очищается сам, после чего цель снова
      // становится настоящим изменением hash, и приложение выполняет seek.
      if (getTurnView(turn.id).visible) {
        verify();
        return;
      }

      const sentinelHash = `#message-${REPEAT_HASH_ID}`;
      go(base + sentinelHash);
      const resetStarted = performance.now();
      const waitForReset = () => {
        if (done || token !== hashNavToken) return;
        if (location.hash === '') {
          go(base + hash);
          verify();
          return;
        }
        if (location.hash !== sentinelHash) {
          stopPolling();
          return;
        }
        if (performance.now() - resetStarted >= REPEAT_RESET_TIMEOUT_MS) {
          stopPolling();
          history.replaceState(history.state, '', base);
          console.warn(`[OpenCode Minimap] failed to reset the hash for ${turn.id}`);
          return;
        }
        repeatRaf = requestAnimationFrame(waitForReset);
      };
      waitForReset();
    };

    // --- Подписка на вьюпорт и рендер шкалы ---
    const attachViewport = (newVp) => {
      if (viewport === newVp) return;
      if (viewport) {
        viewport.removeEventListener('scroll', onViewportScroll);
        if (resizeObserver) resizeObserver.disconnect();
      }
      viewport = newVp;
      if (viewport) {
        viewport.addEventListener('scroll', onViewportScroll, { passive: true });
        resizeObserver = new ResizeObserver(positionRail);
        resizeObserver.observe(viewport);
      }
    };

    let timelineObserver = null;
    let timelineObserverTarget = null;
    let textScanTimer = 0;

    const observeTimelineText = (timeline = activeTimeline) => {
      if (timeline === timelineObserverTarget) return;

      timelineObserver?.disconnect();
      timelineObserverTarget = timeline;
      if (!timeline) return;

      timelineObserver = new MutationObserver(() => {
        // Троттлинг: во время стриминга сканируем не чаще раза в 250 мс.
        if (textScanTimer) return;
        textScanTimer = setTimeout(() => {
          textScanTimer = 0;
          scheduleScan(0);
        }, 250);
      });
      timelineObserver.observe(timeline, {
        characterData: true,
        childList: true,
        subtree: true
      });
    };

    let lastRenderedSig = '';

    // --- Независимый probe: только диагностика, DOM не чинит ---
    let probeTimer = 0;
    let probeTimerDue = Infinity;
    let probeKey = '';
    let probeRunCount = 0;
    let probeWarned = false;
    let probeInfoShown = false;
    let probeEarlyScheduled = false;

    const probeDetails = () => ({
      scriptVersion: SCRIPT_VERSION,
      href: location.href,
      title: document.title
    });

    const warnProbe = (message, details = {}) => {
      if (probeWarned) return;
      probeWarned = true;
      console.warn('[OpenCode Minimap] probe:', {
        ...probeDetails(),
        message,
        missing: [],
        ...details
      });
    };

    const infoProbe = (message, details = {}) => {
      if (probeInfoShown) return;
      probeInfoShown = true;
      console.info('[OpenCode Minimap] probe:', {
        ...probeDetails(),
        message,
        ...details
      });
    };

    const scheduleProbe = (delay = 2500) => {
      if (probeWarned) return;
      const due = Date.now() + delay;
      if (probeTimer && probeTimerDue <= due) return;
      if (probeTimer) clearTimeout(probeTimer);
      probeTimerDue = due;
      probeTimer = setTimeout(() => {
        probeTimer = 0;
        probeTimerDue = Infinity;
        runProbe();
      }, delay);
    };

    const resetProbe = () => {
      const key = location.pathname;
      if (key === probeKey) return;
      probeKey = key;
      probeRunCount = 0;
      probeWarned = false;
      probeInfoShown = false;
      probeEarlyScheduled = false;
      if (probeTimer) {
        clearTimeout(probeTimer);
        probeTimer = 0;
        probeTimerDue = Infinity;
      }
      scheduleProbe(2500);
    };

    const maybeScheduleEarlyProbe = () => {
      if (probeWarned || probeRunCount > 0 || probeEarlyScheduled) return;
      const timeline = document.querySelector(SELECTORS.timeline);
      if (!timeline || !timeline.querySelector(SELECTORS.rowWrapper)) return;
      if (!findViewport()) return;
      probeEarlyScheduled = true;
      scheduleProbe(800);
    };

    const runProbe = () => {
      if (!scriptEnabled || probeWarned || probeRunCount > 0) return;
      probeRunCount += 1;

      const viewport = findViewport();
      const timeline = document.querySelector(SELECTORS.timeline);
      const composer = document.querySelector(SELECTORS.composer);
      const rowWrappers = timeline
        ? [...timeline.querySelectorAll(SELECTORS.rowWrapper)]
        : [];
      const messages = timeline
        ? [...timeline.querySelectorAll(SELECTORS.message)]
        : [];
      const realRowWrappers = rowWrappers.filter(
        (wrapper) =>
          !wrapper.matches(SELECTORS.bottomSpacer) &&
          !wrapper.querySelector(SELECTORS.bottomSpacer)
      );
      const knownRows = messages.filter(
        (el) => isKnownRowType(el.dataset.timelineRow || '')
      ).length;
      const bottomSpacer = timeline
        ? Boolean(timeline.querySelector(SELECTORS.bottomSpacer))
        : false;

      const missing = [];
      if (!viewport) missing.push('viewport');
      if (!timeline) missing.push('timeline');

      if (missing.length > 0) {
        warnProbe('DOM anchors are missing', {
          missing,
          composer: Boolean(composer),
          bottomSpacer
        });
        return;
      }

      if (realRowWrappers.length > 0 && messages.length === 0) {
        warnProbe('rows are present, but data-message-id is not recognized', {
          missing: ['data-message-id'],
          rowWrappers: rowWrappers.length
        });
        return;
      }

      if (messages.length > 0 && rowWrappers.length === 0) {
        warnProbe('messages are present, but data-timeline-key is not recognized', {
          missing: ['data-timeline-key'],
          messages: messages.length
        });
        return;
      }

      if (rowWrappers.length > 0 && messages.length > 0 && knownRows === 0) {
        warnProbe('rows are present, but data-timeline-row is not recognized', {
          missing: ['data-timeline-row'],
          rowWrappers: rowWrappers.length,
          messages: messages.length
        });
        return;
      }

      if (realRowWrappers.length === 0) {
        if (composer && bottomSpacer) {
          infoProbe('empty session: no rows, composer and bottom-spacer are in place');
          return;
        }
        if (composer && !bottomSpacer) {
          warnProbe('no rows and no bottom-spacer — row selectors or loading', {
            missing: ['data-timeline-key', 'data-timeline-row', 'bottom-spacer'],
            composer: true
          });
          return;
        }
      }

      if (!composer) {
        infoProbe('composer not found: the selector may have changed');
      }
    };

    const applyRailMetrics = () => {
      const dpr = window.devicePixelRatio || 1;
      const basePitch = orderedTurns.length > 35 ? 8 : orderedTurns.length > 20 ? 10 : 13;
      const pitchDev = Math.max(1, Math.round(basePitch * dpr));
      const barDev = Math.max(1, Math.round(2.5 * dpr));
      rail.style.setProperty('--qnav-pitch', `${pitchDev / dpr}px`);
      rail.style.setProperty('--qnav-bar-height', `${barDev / dpr}px`);
    };

    const renderRail = () => {
      const sid = getSessionId();
      const scope = getServerScope();
      const routeKey = `${scope}|${sid}`;
      if (routeKey !== currentRouteKey) {
        hashNavToken += 1;
        cancelNavigation();
        currentSessionId = sid;
        currentServerScope = scope;
        currentRouteKey = routeKey;
        activeTimeline = null;
        pendingTimeline = null;
        clearTimelineBindTimer();
        attachViewport(null);
        observeTimelineText(null);
        hidePopover();
        lastRenderedSig = '';
        resetProbe();

        if (ownEventScope && ownEventScope !== scope) {
          stopOwnEventStream();
          scheduleOwnEventStream(1000);
        }
      }

      // Гидратацию запускаем сразу: пока timeline переключается, API уже
      // может вернуть историю новой сессии.
      if (staleSessionIds.has(currentSessionId)) {
        requestSessionReconcile(currentSessionId);
      } else {
        tryHydrateFromApi(currentSessionId);
        syncSessionMeta(currentSessionId);
      }

      const timeline = resolveTimelineForRoute(routeKey);
      const vp = timeline ? findViewportForTimeline(timeline) : null;

      if (!timeline || !vp) {
        activeTimeline = null;
        attachViewport(null);
        observeTimelineText(null);
        root.style.display = 'none';
        hidePopover();
        return;
      }

      activeTimeline = timeline;
      attachViewport(vp);
      scanMountedDom(timeline);
      observeTimelineText(timeline);
      maybeScheduleEarlyProbe();

      // Запоминаем позицию рейла и hover до возможной перестройки.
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

      const activeEl = document.activeElement;
      let focusState = null;
      if (activeEl instanceof Element) {
        if (rail.contains(activeEl)) {
          const tick = activeEl.closest('.oc-qnav-item');
          const index = tick ? itemButtons.indexOf(tick) : -1;
          focusState = {
            kind: 'tick',
            turnId: index >= 0 ? orderedTurns[index]?.id ?? null : null,
            index
          };
        } else if (popover.contains(activeEl)) {
          const index = hoveredTurnId
            ? orderedTurns.findIndex((t) => t.id === hoveredTurnId)
            : -1;
          focusState = { kind: 'bookmark', turnId: hoveredTurnId, index };
        }
      }

      orderedTurns = getOrderedTurns();
      if (orderedTurns.length < CONFIG.minMessages) {
        root.style.display = 'none';
        hidePopover();
        lastRenderedSig = '';
        return;
      }

      applyRailMetrics();

      const sig = `${currentSessionId}#${orderedTurns.map((t) => t.id).join('|')}`;
      if (sig === lastRenderedSig) {
        root.style.display = 'block';
        positionRail();
        updateTickLabels();
        refreshPopover();
        updateActiveTicks();
        return;
      }
      lastRenderedSig = sig;

      rail.innerHTML = '';
      const frag = document.createDocumentFragment();
      itemButtons = orderedTurns.map((_, i) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'oc-qnav-item';
        btn.setAttribute('aria-label', `Message ${i + 1}`);

        const bar = document.createElement('span');
        bar.className = 'oc-qnav-bar';
        btn.appendChild(bar);

        btn.addEventListener('mouseenter', () => showPopover(i));
        btn.addEventListener('focus', () => showPopover(i));
        btn.addEventListener('click', () => navigateToTurn(i));

        frag.appendChild(btn);
        return btn;
      });

      rail.appendChild(frag);
      root.style.display = 'block';
      positionRail();

      // Восстанавливаем hover по id и позицию по первому видимому ходу.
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

      updateWave();
      if (hoveredIndex >= 0) refreshPopover();
      else hidePopover();
      updateActiveTicks();

      if (focusState) {
        if (focusState.kind === 'bookmark') {
          const turnIndex = focusState.turnId
            ? orderedTurns.findIndex((t) => t.id === focusState.turnId)
            : -1;
          if (turnIndex >= 0) {
            showPopover(turnIndex);
            ensureTurnVisible(turnIndex);
            try {
              popBookmarkBtn.focus({ preventScroll: true });
            } catch {
              popBookmarkBtn.focus();
            }
          }
        }

        if (focusState.kind === 'tick' || !document.activeElement?.closest?.('.oc-qnav-popover')) {
          let targetIndex = focusState.turnId
            ? orderedTurns.findIndex((t) => t.id === focusState.turnId)
            : -1;
          if (targetIndex < 0) {
            targetIndex = Math.min(Math.max(focusState.index, 0), itemButtons.length - 1);
          }

          const target = itemButtons[targetIndex];
          if (target) {
            try {
              target.focus({ preventScroll: true });
            } catch {
              target.focus();
            }
            ensureTurnVisible(targetIndex);
          }
        }
      }
    };

    const scheduleRescan = (delay = 180) => {
      clearTimeout(rescanTimer);
      rescanTimer = setTimeout(renderRail, delay);
    };

    let scanTimer = 0;
    const scheduleScan = (delay = 160) => {
      clearTimeout(scanTimer);
      scanTimer = setTimeout(() => {
        const routeKey = getRouteKey();
        if (
          routeKey !== currentRouteKey ||
          !activeTimeline ||
          timelineBindings.get(activeTimeline) !== routeKey
        ) {
          scheduleRescan(0);
          return;
        }

        const beforeIds = orderedTurns.map((t) => t.id).join('|');
        if (!scanMountedDom(activeTimeline)) {
          updateTickLabels();
          updateActiveTicks();
          return;
        }

        orderedTurns = getOrderedTurns();
        const afterIds = orderedTurns.map((t) => t.id).join('|');
        if (beforeIds !== afterIds) {
          scheduleRescan(0);
          return;
        }

        updateTickLabels();
        refreshPopover();
        updateActiveTicks();
      }, delay);
    };

    onDataUpdated = () => scheduleRescan(60);

    // --- События виджета ---
    rail.addEventListener('mouseleave', scheduleHide);
    popover.addEventListener('mouseenter', () => clearTimeout(hideTimer));
    popover.addEventListener('mouseleave', scheduleHide);

    rail.addEventListener('focusout', (e) => {
      if (e.relatedTarget instanceof Node && popover.contains(e.relatedTarget)) return;
      if (e.relatedTarget instanceof Node && rail.contains(e.relatedTarget)) return;
      scheduleHide();
    });

    popover.addEventListener('focusout', (e) => {
      if (e.relatedTarget instanceof Node && popover.contains(e.relatedTarget)) return;
      if (e.relatedTarget instanceof Node && rail.contains(e.relatedTarget)) return;
      scheduleHide();
    });

    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !popover.classList.contains('is-open')) return;
      hidePopover();
      updateWave();
    });

    popover.addEventListener('click', () => {
      const turn = hoveredTurnId
        ? orderedTurns.find((t) => t.id === hoveredTurnId)
        : null;
      if (turn) navigateToTurn(turn);
    });

    popBookmarkBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!hoveredTurnId) return;
      const isNow = toggleBookmark(hoveredTurnId);
      popBookmarkBtn.classList.toggle('is-bookmarked', isNow);
      popBookmarkBtn.setAttribute('aria-pressed', String(isNow));
      popBookmarkSvg.setAttribute('fill', isNow ? 'currentColor' : 'none');
      updateWave();
    });

    window.addEventListener('resize', () => {
      applyRailMetrics();
      positionRail();
      if (popover.classList.contains('is-open')) refreshPopover();
    }, { passive: true });

    window.addEventListener('storage', (e) => {
      if (e.key !== STORAGE_BOOKMARKS_KEY) return;
      bookmarksSessionId = null;
      bookmarksCache = new Set();
      updateWave();
      refreshPopover();
    });

    // --- Наблюдение за DOM, темой и SPA-переходами ---
    const appRoot = document.getElementById('root') || document.body;
    new MutationObserver(() => scheduleRescan(220)).observe(appRoot, {
      childList: true,
      subtree: true
    });

    new MutationObserver(syncTheme).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-color-scheme', 'data-theme']
    });

    const wrapHistory = (method) => {
      const orig = history[method];
      history[method] = function (...args) {
        const res = orig.apply(this, args);
        scheduleRescan(120);
        return res;
      };
    };
    wrapHistory('pushState');
    wrapHistory('replaceState');
    window.addEventListener('popstate', () => scheduleRescan(120));

    window.addEventListener('pagehide', flushPersist);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushPersist();
    });

    syncTheme();
    resetProbe();
    scheduleRescan(250);
  };

  let uiStarted = false;
  let confirmTimer = 0;

  const stopTapAndClear = () => {
    if (confirmTimer) {
      clearTimeout(confirmTimer);
      confirmTimer = 0;
    }

    scriptEnabled = false;
    tapEnabled = false;
    tapInstalled = false;

    sessionStore.clear();
    sessionReverts.clear();
    sessionEpochs.clear();
    nextSessionEpoch = 1;
    deletedSessions.clear();
    terminalTurnIds.clear();
    prunedTurnIds.clear();
    staleSessionIds.clear();
    sessionScanHold.clear();
    pendingAssistants.clear();
    turnOwners.clear();
    dirtySessions.clear();
    apiMetaByBase.clear();
    sessionApiBase.clear();
    sessionMetaByKey.clear();
    bufferedServerEvents.length = 0;
    dataUpdateSuppression = 0;
    dataUpdatePending = false;
    serverConnectedAt = 0;

    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = 0;
    }

    if (nativeFetch && window.fetch === tappedFetch) {
      try {
        window.fetch = nativeFetch;
      } catch { /* ignore */ }
    }
    tappedFetch = null;
  };

  const startUiOnce = () => {
    if (uiStarted) return;
    uiStarted = true;
    if (confirmTimer) {
      clearTimeout(confirmTimer);
      confirmTimer = 0;
    }

    scriptEnabled = true;
    if (tapInstalled) tapEnabled = true;
    cleanupMisattributedTurns();
    schedulePersist();
    bootUi();
    replayBufferedServerEvents();
    for (const [sessionId, revert] of sessionReverts) {
      if (!Number.isFinite(revert.orderKey)) {
        warmRevertOrderKey(sessionId, revert.messageID);
      }
    }
  };

  const confirmOpenCode = () => {
    if (!isOpenCodePage()) return false;
    startUiOnce();
    return true;
  };

  const boot = () => {
    if (confirmOpenCode()) return;

    let attempts = 0;
    const retry = () => {
      if (uiStarted) return;
      if (confirmOpenCode()) return;

      if (isLikelyOpenCodeRoute() && attempts < 12) {
        attempts += 1;
        confirmTimer = setTimeout(retry, 250);
        return;
      }

      stopTapAndClear();
    };

    retry();
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();