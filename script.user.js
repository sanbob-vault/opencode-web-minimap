// ==UserScript==
// @name         OpenCode Message Navigator (Codex Style)
// @namespace    http://tampermonkey.net/
// @version      1.0.0
// @description  Элегантная навигация по сообщениям в локальном OpenCode в стиле Codex
// @match        http://localhost:*/*
// @match        http://127.0.0.1:*/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(() => {
  'use strict';

  // Запускаемся только на страницах OpenCode
  const isOpenCodePage = () =>
    Boolean(document.getElementById('oc-theme-preload-script')) ||
    (document.documentElement.dataset.theme || '').startsWith('oc-') ||
    /\bOpenCode\b/i.test(document.title);

  if (!isOpenCodePage()) return;

  const CONFIG = {
    side: 'left',           // 'left' или 'right' относительно области чата
    offsetX: 14,            // отступ от края контейнера чата (px)
    minMessages: 1,         // минимум сообщений для показа шкалы
    enableHotkeys: true,    // Alt + ArrowUp / Alt + ArrowDown
    scrollTopMargin: 28,    // отступ сверху при прокрутке к сообщению (px)
    // Кастомные селекторы (при необходимости можно переопределить под свою сборку)
    selectors: {
      turn: '[data-component="session-turn"]',
      user: '[data-slot="user-message-text"], [data-component="user-message"], [data-message-role="user"], [data-role="user"]',
      assistant: '[data-slot="text-part-body"], [data-slot="session-turn-summary"], [data-component="markdown"], [data-message-role="assistant"], [data-role="assistant"]',
      row: '[data-timeline-key], [data-message-id], [data-component="session-turn"]'
    }
  };

  const WAVE_WIDTHS = [28, 21, 15, 11]; // ширины для дистанций 0, 1, 2, 3
  const WAVE_BASE = 8;                  // ширина остальных рисок при наведении
  const REST_WIDTH = 12;                // ширина рисок в покое
  const BOOKMARK_REST_WIDTH = 16;

  // --- Стили ---
  const style = document.createElement('style');
  style.id = 'oc-qnav-styles';
  style.textContent = `
    .oc-qnav-root {
      --qnav-tick: rgba(255, 255, 255, 0.24);
      --qnav-tick-active: rgba(255, 255, 255, 0.72);
      --qnav-tick-hover: #ffffff;
      --qnav-tick-bookmark: #60a5fa;
      --qnav-card-bg: rgba(24, 27, 35, 0.92);
      --qnav-card-border: rgba(255, 255, 255, 0.1);
      --qnav-card-shadow: 0 12px 32px rgba(0, 0, 0, 0.48), 0 2px 6px rgba(0, 0, 0, 0.28);
      --qnav-title: rgba(244, 246, 250, 0.95);
      --qnav-body: rgba(168, 177, 194, 0.82);
      --qnav-icon: rgba(168, 177, 194, 0.7);
      --qnav-icon-hover: #ffffff;
      --qnav-highlight: rgba(96, 165, 250, 0.14);

      position: fixed;
      top: 50%;
      transform: translateY(-50%);
      z-index: 9999;
      pointer-events: none;
      user-select: none;
      font-family: var(--font-family-text, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    }

    .oc-qnav-root.oc-qnav-light {
      --qnav-tick: rgba(15, 23, 42, 0.2);
      --qnav-tick-active: rgba(15, 23, 42, 0.68);
      --qnav-tick-hover: #0f172a;
      --qnav-tick-bookmark: #2563eb;
      --qnav-card-bg: rgba(255, 255, 255, 0.94);
      --qnav-card-border: rgba(15, 23, 42, 0.1);
      --qnav-card-shadow: 0 12px 28px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.06);
      --qnav-title: rgba(15, 23, 42, 0.94);
      --qnav-body: rgba(71, 85, 105, 0.88);
      --qnav-icon: rgba(100, 116, 139, 0.78);
      --qnav-icon-hover: #0f172a;
      --qnav-highlight: rgba(37, 99, 235, 0.1);
    }

    .oc-qnav-rail {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      max-height: 68vh;
      overflow-y: auto;
      scrollbar-width: none;
      padding: 8px 10px 8px 4px;
      pointer-events: auto;
    }
    .oc-qnav-rail::-webkit-scrollbar { display: none; }

    .oc-qnav-root[data-side="right"] .oc-qnav-rail {
      align-items: flex-end;
      padding: 8px 4px 8px 10px;
    }

    .oc-qnav-item {
      display: flex;
      align-items: center;
      height: var(--qnav-pitch, 13px);
      width: 34px;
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
      height: 2.5px;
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
      height: 2.5px;
    }

    .oc-qnav-popover {
      position: fixed;
      z-index: 10000;
      width: 330px;
      max-width: calc(100vw - 72px);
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
      opacity: 0.65;
    }

    @keyframes oc-qnav-pulse {
      0% { box-shadow: inset 3px 0 0 var(--qnav-tick-bookmark, #60a5fa); }
      100% { box-shadow: inset 3px 0 0 transparent; }
    }
    .oc-qnav-flash {
      animation: oc-qnav-pulse 1100ms ease-out;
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
  root.appendChild(rail);

  const popover = document.createElement('div');
  popover.className = 'oc-qnav-popover';
  popover.innerHTML = `
    <div class="oc-qnav-pop-head">
      <div class="oc-qnav-pop-title"></div>
      <button type="button" class="oc-qnav-bookmark-btn" title="Закладка" aria-label="Закладка">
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

  // --- Состояние ---
  let turns = [];
  let itemButtons = [];
  let scrollContainer = null;
  let hoveredIndex = -1;
  let hideTimer = null;
  let rafScroll = 0;
  let rescanTimer = 0;
  let resizeObserver = null;

  // --- Закладки в localStorage ---
  const storageKey = () => `oc-qnav-bookmarks:${location.pathname}`;

  const getBookmarks = () => {
    try {
      return new Set(JSON.parse(localStorage.getItem(storageKey()) || '[]'));
    } catch {
      return new Set();
    }
  };

  const toggleBookmark = (id) => {
    const set = getBookmarks();
    if (set.has(id)) set.delete(id);
    else set.add(id);
    try {
      localStorage.setItem(storageKey(), JSON.stringify([...set]));
    } catch { /* ignore quota errors */ }
    return set.has(id);
  };

  // --- Утилиты ---
  const cleanText = (str) => (str || '').replace(/\s+/g, ' ').trim();

  const makeTurnId = (el, userText, index) => {
    const nativeId =
      el.dataset?.messageId ||
      el.dataset?.timelineKey ||
      el.getAttribute('data-message-id') ||
      el.id;
    if (nativeId) return nativeId;
    return `${index}:${userText.slice(0, 48)}`;
  };

  const findScrollContainer = (el) => {
    let cur = el?.parentElement;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const cs = getComputedStyle(cur);
      const oy = cs.overflowY;
      if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && cur.scrollHeight > cur.clientHeight + 20) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  };

  const syncTheme = () => {
    const isLight = document.documentElement.dataset.colorScheme === 'light';
    root.classList.toggle('oc-qnav-light', isLight);
    popover.classList.toggle('oc-qnav-light', isLight);
  };

  // --- Извлечение сообщений из DOM ---
  const extractTurns = () => {
    const { turn: turnSel, user: userSel, assistant: assistantSel, row: rowSel } = CONFIG.selectors;
    const result = [];

    // Вариант 1: OpenCode рендерит обёртки session-turn (вопрос + ответ внутри одного блока)
    const turnNodes = [...document.querySelectorAll(turnSel)].filter(
      (n) => !n.closest('.oc-qnav-root') && n.offsetParent !== null
    );

    if (turnNodes.length > 0) {
      turnNodes.forEach((node, idx) => {
        const userEl = node.querySelector(userSel);
        const userText = cleanText(userEl?.textContent);
        if (!userText) return;

        const assistantNodes = [...node.querySelectorAll(assistantSel)].filter(
          (a) => !userEl || !userEl.contains(a)
        );
        const assistantText = cleanText(
          assistantNodes.map((a) => a.textContent).join(' ')
        );

        result.push({
          id: makeTurnId(node, userText, idx),
          el: node,
          userText,
          assistantText
        });
      });
      if (result.length > 0) return result;
    }

    // Вариант 2: Плоский список строк / таймлайн, где user-message идёт отдельным элементом
    const userNodes = [...document.querySelectorAll(userSel)].filter(
      (n) => !n.closest('.oc-qnav-root') && n.offsetParent !== null
    );

    // Убираем вложенные дубликаты (если сработали и родитель, и ребёнок)
    const topUserNodes = userNodes.filter(
      (n) => !userNodes.some((other) => other !== n && other.contains(n))
    );

    topUserNodes.forEach((uNode, idx) => {
      const userText = cleanText(uNode.textContent);
      if (!userText) return;

      const rowEl = uNode.closest(rowSel) || uNode;
      const nextUserNode = topUserNodes[idx + 1];
      const nextRowEl = nextUserNode ? (nextUserNode.closest(rowSel) || nextUserNode) : null;

      // Собираем текст ответа из следующих соседних блоков до следующего сообщения пользователя
      const chunks = [];
      let sibling = rowEl.nextElementSibling;
      let steps = 0;
      while (sibling && sibling !== nextRowEl && steps < 25) {
        if (nextUserNode && sibling.contains(nextUserNode)) break;
        const textParts = sibling.querySelectorAll(assistantSel);
        if (textParts.length > 0) {
          textParts.forEach((p) => {
            const t = cleanText(p.textContent);
            if (t) chunks.push(t);
          });
        } else if (!sibling.querySelector(userSel)) {
          const t = cleanText(sibling.textContent);
          if (t && t.length > 2) chunks.push(t);
        }
        sibling = sibling.nextElementSibling;
        steps++;
      }

      result.push({
        id: makeTurnId(rowEl, userText, idx),
        el: rowEl,
        userText,
        assistantText: cleanText(chunks.join(' '))
      });
    });

    return result;
  };

  // --- Позиционирование шкалы относительно чата ---
  const positionRail = () => {
    if (turns.length < CONFIG.minMessages) return;
    const rect = scrollContainer
      ? scrollContainer.getBoundingClientRect()
      : { left: 0, right: window.innerWidth, width: window.innerWidth };

    const margin = rect.width < 700 ? 6 : CONFIG.offsetX;
    if (CONFIG.side === 'right') {
      root.style.left = 'auto';
      root.style.right = `${Math.max(6, window.innerWidth - rect.right + margin)}px`;
    } else {
      root.style.right = 'auto';
      root.style.left = `${Math.max(6, rect.left + margin)}px`;
    }
  };

  // --- Анимация «волны» (fisheye) ---
  const updateWave = () => {
    const bookmarks = getBookmarks();
    itemButtons.forEach((btn, i) => {
      const bar = btn.firstElementChild;
      const isBookmarked = bookmarks.has(turns[i]?.id);
      btn.classList.toggle('is-bookmarked', isBookmarked);
      btn.classList.toggle('is-hovered', i === hoveredIndex);

      if (hoveredIndex === -1) {
        bar.style.width = `${isBookmarked ? BOOKMARK_REST_WIDTH : REST_WIDTH}px`;
      } else {
        const dist = Math.abs(i - hoveredIndex);
        const w = dist < WAVE_WIDTHS.length ? WAVE_WIDTHS[dist] : WAVE_BASE;
        bar.style.width = `${w}px`;
      }
    });
  };

  // --- Показ / скрытие всплывающей карточки ---
  const showPopover = (index) => {
    clearTimeout(hideTimer);
    hoveredIndex = index;
    updateWave();

    const turn = turns[index];
    const btn = itemButtons[index];
    if (!turn || !btn) return;

    const isBookmarked = getBookmarks().has(turn.id);
    popTitle.textContent = turn.userText;

    if (turn.assistantText) {
      popBody.textContent = turn.assistantText;
      popBody.classList.remove('is-empty');
    } else {
      popBody.textContent = 'Нет текстового ответа';
      popBody.classList.add('is-empty');
    }

    popBookmarkBtn.classList.toggle('is-bookmarked', isBookmarked);
    popBookmarkSvg.setAttribute('fill', isBookmarked ? 'currentColor' : 'none');

    // Расчёт координат карточки рядом с активной риской
    const btnRect = btn.getBoundingClientRect();
    const railRect = rail.getBoundingClientRect();

    popover.style.visibility = 'hidden';
    popover.classList.add('is-open');
    const popRect = popover.getBoundingClientRect();

    const top = Math.min(
      Math.max(12, btnRect.top + btnRect.height / 2 - popRect.height / 2),
      window.innerHeight - popRect.height - 12
    );

    let left;
    if (CONFIG.side === 'right') {
      left = Math.max(12, railRect.left - popRect.width - 10);
    } else {
      left = Math.min(window.innerWidth - popRect.width - 12, railRect.right + 8);
    }

    popover.style.top = `${Math.round(top)}px`;
    popover.style.left = `${Math.round(left)}px`;
    popover.style.visibility = '';
  };

  const scheduleHide = () => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      hoveredIndex = -1;
      popover.classList.remove('is-open');
      updateWave();
    }, 150);
  };

  // --- Скролл к сообщению ---
  const scrollToTurn = (index) => {
    const turn = turns[index];
    if (!turn || !turn.el) return;

    if (scrollContainer) {
      const cRect = scrollContainer.getBoundingClientRect();
      const tRect = turn.el.getBoundingClientRect();
      const targetTop = scrollContainer.scrollTop + (tRect.top - cRect.top) - CONFIG.scrollTopMargin;
      scrollContainer.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
    } else {
      turn.el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    turn.el.classList.remove('oc-qnav-flash');
    void turn.el.offsetWidth;
    turn.el.classList.add('oc-qnav-flash');
  };

  // --- Подсветка видимых сообщений ---
  const updateActiveTicks = () => {
    rafScroll = 0;
    if (turns.length === 0) return;

    const cRect = scrollContainer
      ? scrollContainer.getBoundingClientRect()
      : { top: 0, bottom: window.innerHeight };

    const pad = 24;
    let anyVisible = false;
    let closestIdx = 0;
    let closestDist = Infinity;

    turns.forEach((turn, i) => {
      const r = turn.el.getBoundingClientRect();
      const visible = r.bottom > cRect.top + pad && r.top < cRect.bottom - pad;
      itemButtons[i]?.classList.toggle('is-active', visible);
      if (visible) anyVisible = true;

      const dist = Math.abs(r.top - cRect.top);
      if (dist < closestDist) {
        closestDist = dist;
        closestIdx = i;
      }
    });

    if (!anyVisible && itemButtons[closestIdx]) {
      itemButtons[closestIdx].classList.add('is-active');
    }
  };

  const onScroll = () => {
    if (!rafScroll) rafScroll = requestAnimationFrame(updateActiveTicks);
  };

  // --- Рендер шкалы ---
  const attachScrollContainer = (newContainer) => {
    if (scrollContainer === newContainer) return;
    if (scrollContainer) {
      scrollContainer.removeEventListener('scroll', onScroll);
      if (resizeObserver) resizeObserver.disconnect();
    }
    scrollContainer = newContainer;
    if (scrollContainer) {
      scrollContainer.addEventListener('scroll', onScroll, { passive: true });
      resizeObserver = new ResizeObserver(positionRail);
      resizeObserver.observe(scrollContainer);
    }
  };

  const renderRail = () => {
    const newTurns = extractTurns();
    const signature = newTurns.map((t) => `${t.id}:${t.userText.length}:${t.assistantText.length}`).join('|');
    const prevSignature = turns.map((t) => `${t.id}:${t.userText.length}:${t.assistantText.length}`).join('|');

    if (signature === prevSignature) {
      positionRail();
      return;
    }

    turns = newTurns;

    if (turns.length < CONFIG.minMessages) {
      root.style.display = 'none';
      popover.classList.remove('is-open');
      hoveredIndex = -1;
      return;
    }

    attachScrollContainer(findScrollContainer(turns[0].el));

    // Компактный шаг, если сообщений много
    const pitch = turns.length > 35 ? 8 : turns.length > 20 ? 10 : 13;
    rail.style.setProperty('--qnav-pitch', `${pitch}px`);

    rail.innerHTML = '';
    const frag = document.createDocumentFragment();
    itemButtons = turns.map((_, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'oc-qnav-item';
      btn.setAttribute('aria-label', `Сообщение ${i + 1}`);

      const bar = document.createElement('span');
      bar.className = 'oc-qnav-bar';
      btn.appendChild(bar);

      btn.addEventListener('mouseenter', () => showPopover(i));
      btn.addEventListener('click', () => scrollToTurn(i));

      frag.appendChild(btn);
      return btn;
    });

    rail.appendChild(frag);
    root.style.display = 'block';
    positionRail();
    updateWave();
    updateActiveTicks();
  };

  const scheduleRescan = (delay = 220) => {
    clearTimeout(rescanTimer);
    rescanTimer = setTimeout(renderRail, delay);
  };

  // --- События ---
  rail.addEventListener('mouseleave', scheduleHide);
  popover.addEventListener('mouseenter', () => clearTimeout(hideTimer));
  popover.addEventListener('mouseleave', scheduleHide);

  popover.addEventListener('click', () => {
    if (hoveredIndex >= 0) scrollToTurn(hoveredIndex);
  });

  popBookmarkBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (hoveredIndex < 0 || !turns[hoveredIndex]) return;
    const isNowBookmarked = toggleBookmark(turns[hoveredIndex].id);
    popBookmarkBtn.classList.toggle('is-bookmarked', isNowBookmarked);
    popBookmarkSvg.setAttribute('fill', isNowBookmarked ? 'currentColor' : 'none');
    updateWave();
  });

  window.addEventListener('resize', positionRail, { passive: true });
  window.addEventListener('scroll', onScroll, { passive: true });

  // Горячие клавиши Alt + Up / Down
  if (CONFIG.enableHotkeys) {
    window.addEventListener('keydown', (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      if (turns.length === 0) return;

      const activeIdx = itemButtons.findIndex((b) => b.classList.contains('is-active'));
      const current = activeIdx === -1 ? 0 : activeIdx;
      const next = e.key === 'ArrowDown'
        ? Math.min(turns.length - 1, current + 1)
        : Math.max(0, current - 1);

      e.preventDefault();
      scrollToTurn(next);
    });
  }

  // Наблюдение за изменениями DOM и темой
  const appRoot = document.getElementById('root') || document.body;
  new MutationObserver(() => scheduleRescan(240)).observe(appRoot, {
    childList: true,
    subtree: true
  });

  new MutationObserver(syncTheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-color-scheme', 'data-theme']
  });

  // Отслеживание SPA-навигации (смена сессий)
  const wrapHistory = (method) => {
    const orig = history[method];
    history[method] = function (...args) {
      const res = orig.apply(this, args);
      hoveredIndex = -1;
      popover.classList.remove('is-open');
      scheduleRescan(150);
      return res;
    };
  };
  wrapHistory('pushState');
  wrapHistory('replaceState');
  window.addEventListener('popstate', () => scheduleRescan(150));

  syncTheme();
  scheduleRescan(300);
})();