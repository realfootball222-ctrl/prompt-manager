// Модуль инспектора карты:
// 3 вкладки «Промты | Заметки | Правки», нумерованные аккордеоны, парсер {{переменных}},
// трекер правок (Открыто / Готово / Срочно) с прогресс-баром, фильтрами и копированием,
// статус «На чём остановился», теги, автосохранение и свайп вниз на телефоне

import { generateId, getNodeRevisions, getRevisionStats } from "./store.js";

const COLOR_PALETTE = [
  { hex: "#f59e0b", name: "Янтарный" },
  { hex: "#3b82f6", name: "Синий" },
  { hex: "#a855f7", name: "Фиолетовый" },
  { hex: "#10b981", name: "Изумрудный" },
  { hex: "#f43f5e", name: "Коралловый" },
  { hex: "#64748b", name: "Графитовый" }
];

const VALID_TABS = ["prompts", "notes", "revisions"];

function escapeHtml(str = "") {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// Извлекаем уникальные имена переменных формата {{Переменная}} из текста промта
function extractVariables(text = "") {
  const regex = /\{\{\s*([^{}]+?)\s*\}\}/g;
  const result = [];
  const seen = new Set();
  let match;

  while ((match = regex.exec(text)) !== null) {
    const key = match[1].trim();
    if (key && !seen.has(key)) {
      seen.add(key);
      result.push(key);
    }
  }
  return result;
}

// Подставляем введённые значения переменных перед копированием в буфер
function compilePromptText(text = "", valuesMap = {}) {
  return text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (fullMatch, rawKey) => {
    const key = rawKey.trim();
    const val = (valuesMap[key] || "").trim();
    return val ? val : fullMatch;
  });
}

// Надёжное копирование в буфер обмена (десктоп + Android)
async function copyToClipboard(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Переходим на резервный метод
    }
  }
  const helper = document.createElement("textarea");
  helper.value = text;
  helper.setAttribute("readonly", "");
  helper.style.position = "fixed";
  helper.style.opacity = "0";
  document.body.appendChild(helper);
  helper.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(helper);
  return ok;
}

function cloneNode(node) {
  return {
    ...node,
    tags: Array.isArray(node.tags) ? [...node.tags] : [],
    prompts: Array.isArray(node.prompts) ? node.prompts.map((p) => ({ ...p })) : [],
    notes: Array.isArray(node.notes) ? node.notes.map((n) => ({ ...n })) : [],
    revisions: getNodeRevisions(node)
  };
}

function getDescendantIds(rootId, allNodes) {
  const result = new Set([rootId]);
  const queue = [rootId];

  while (queue.length > 0) {
    const cur = queue.shift();
    for (const n of allNodes) {
      if (n.parentId === cur && !result.has(n.id)) {
        result.add(n.id);
        queue.push(n.id);
      }
    }
  }
  return result;
}

function buildBreadcrumbs(node, allNodes) {
  const map = new Map(allNodes.map((n) => [n.id, n]));
  const chain = [];
  const visited = new Set();
  let cur = node;

  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    chain.unshift(cur);
    cur = cur.parentId ? map.get(cur.parentId) : null;
  }
  return chain;
}

export function createInspector({
  drawerEl,
  backdropEl,
  onUpdateNode,
  onDeleteNode,
  onSelectNode,
  onClose,
  onToast
}) {
  let allNodes = [];
  let currentNodeId = null;
  let draft = null;
  let activeTab = "prompts"; // prompts | notes | revisions
  let revFilter = "all"; // all | open | urgent | done
  let newRevUrgent = false;
  let showMetaSettings = false;
  let lastSyncedUpdatedAt = 0;

  const expandedPrompts = new Set();
  const expandedNotes = new Set();
  const expandedRevisions = new Set();
  const variableValues = new Map();

  let saveTimer = null;
  let dirtyPatch = null;

  // Состояние свайпа вниз для мобильной шторки
  let swipe = null;

  async function flushSave() {
    if (!saveTimer || !currentNodeId || !dirtyPatch) return;
    clearTimeout(saveTimer);
    saveTimer = null;

    const targetId = currentNodeId;
    const patchToSend = dirtyPatch;
    dirtyPatch = null;

    lastSyncedUpdatedAt = Date.now() + 200;
    await onUpdateNode(targetId, patchToSend);
  }

  function scheduleSave(patch) {
    if (!draft) return;
    Object.assign(draft, patch);
    dirtyPatch = { ...(dirtyPatch || {}), ...patch };

    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      flushSave();
    }, 450);
  }

  async function saveImmediate(patch) {
    if (!draft || !currentNodeId) return;
    Object.assign(draft, patch);
    clearTimeout(saveTimer);
    saveTimer = null;

    const merged = { ...(dirtyPatch || {}), ...patch };
    dirtyPatch = null;
    lastSyncedUpdatedAt = Date.now() + 200;
    await onUpdateNode(currentNodeId, merged);
  }

  // Возвращает правки под текущий фильтр с сохранением исходного порядкового номера
  function getFilteredRevisions() {
    if (!draft) return [];
    return draft.revisions
      .map((item, origIndex) => ({ item, origIndex }))
      .filter(({ item }) => {
        if (revFilter === "open") return !item.done;
        if (revFilter === "urgent") return !item.done && item.urgent;
        if (revFilter === "done") return item.done;
        return true;
      });
  }

  // Форматирование списка правок для копирования в чат ИИ или заказчику
  function formatRevisionsForCopy(entries) {
    return entries
      .map(({ item, origIndex }) => {
        const prefix =
          revFilter === "all"
            ? item.done
              ? "[✓] "
              : item.urgent
              ? "[!] "
              : "[ ] "
            : item.urgent && !item.done
            ? "[!] "
            : "";
        const mainLine = `${origIndex + 1}. ${prefix}${(item.text || "").trim() || "Без текста"}`;
        const details = (item.details || "").trim();
        return details ? `${mainLine}\n   ${details.replaceAll("\n", "\n   ")}` : mainLine;
      })
      .join("\n");
  }

  function renderVarsHtml(prompt) {
    const vars = extractVariables(prompt.body);
    if (vars.length === 0) return "";

    const stored = variableValues.get(prompt.id) || {};
    return `
      <div class="vars-box">
        <div class="vars-title">Переменные для подстановки</div>
        ${vars
          .map(
            (key) => `
          <label class="var-row">
            <span class="var-label" title="${escapeHtml(key)}">${escapeHtml(key)}</span>
            <input
              class="var-input"
              type="text"
              data-var-prompt="${escapeHtml(prompt.id)}"
              data-var-key="${escapeHtml(key)}"
              value="${escapeHtml(stored[key] || "")}"
              placeholder="Значение..."
            >
          </label>
        `
          )
          .join("")}
      </div>
    `;
  }

  function renderAccordionItem(item, index, total, kind) {
    const isPrompt = kind === "prompt";
    const isOpen = isPrompt ? expandedPrompts.has(item.id) : expandedNotes.has(item.id);
    const titleText = (item.title || "").trim();
    const copyLabel = isPrompt ? "Копировать промт" : "Копировать заметку";

    return `
      <div class="acc-item ${isPrompt ? "acc-item-prompt" : "acc-item-note"} ${isOpen ? "is-open" : ""}" data-acc-kind="${kind}" data-acc-id="${escapeHtml(item.id)}">
        <div class="acc-head" data-insp-action="toggle-acc">
          <span class="acc-num">${index + 1}</span>
          <span class="acc-title ${titleText ? "" : "is-placeholder"}" data-acc-title-display="${escapeHtml(item.id)}">
            ${titleText ? escapeHtml(titleText) : isPrompt ? "Промт без названия" : "Заметка без названия"}
          </span>

          <div class="acc-actions">
            <button class="acc-copy-pill" type="button" data-insp-action="copy-item" title="${copyLabel}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                <rect x="9" y="9" width="13" height="13" rx="2"/>
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
              </svg>
              <span>Копир.</span>
            </button>

            <button class="acc-icon-btn" type="button" data-insp-action="move-up" title="Выше" ${index === 0 ? "disabled" : ""}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                <polyline points="18 15 12 9 6 15"/>
              </svg>
            </button>

            <button class="acc-icon-btn" type="button" data-insp-action="move-down" title="Ниже" ${index === total - 1 ? "disabled" : ""}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                <polyline points="6 9 12 15 18 9"/>
              </svg>
            </button>

            <button class="acc-icon-btn danger-hover" type="button" data-insp-action="delete-item" title="Удалить">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polyline points="3 6 5 6 21 6"/>
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
              </svg>
            </button>

            <span class="acc-icon-btn acc-chevron" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                <polyline points="6 9 12 15 18 9"/>
              </svg>
            </span>
          </div>
        </div>

        ${
          isOpen
            ? `
          <div class="acc-body">
            <input
              class="acc-field-title"
              type="text"
              data-item-field="title"
              data-item-kind="${kind}"
              data-item-id="${escapeHtml(item.id)}"
              value="${escapeHtml(item.title || "")}"
              placeholder="${isPrompt ? "Название промта (напр.: Освещение, Телевизор)" : "Название заметки (напр.: Вводные заказчика)"}"
              maxlength="100"
            >

            <textarea
              class="acc-textarea"
              data-item-field="body"
              data-item-kind="${kind}"
              data-item-id="${escapeHtml(item.id)}"
              placeholder="${
                isPrompt
                  ? "Чистый текст промта для нейросети... Подсказка: используй {{Переменная}} для быстрой подстановки."
                  : "Текст заметки, детали, ссылки или мысли по этому ракурсу..."
              }"
            >${escapeHtml(item.body || "")}</textarea>

            ${isPrompt ? `<div data-vars-slot="${escapeHtml(item.id)}">${renderVarsHtml(item)}</div>` : ""}

            <button class="btn-copy-full" type="button" data-insp-action="copy-item">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                <rect x="9" y="9" width="13" height="13" rx="2"/>
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
              </svg>
              <span>${copyLabel}</span>
            </button>
          </div>
        `
            : ""
        }
      </div>
    `;
  }

  // Генерация одного пункта во вкладке «Правки»
  function renderRevisionItem(item, origIndex, totalCount) {
    const isExpanded = expandedRevisions.has(item.id);
    const isUrgentActive = item.urgent && !item.done;
    const detailsText = (item.details || "").trim();

    return `
      <div
        class="rev-item ${isUrgentActive ? "is-urgent" : ""} ${item.done ? "is-done" : ""} ${isExpanded ? "is-expanded" : ""}"
        data-rev-id="${escapeHtml(item.id)}"
      >
        <div class="rev-row">
          <input
            class="rev-check"
            type="checkbox"
            ${item.done ? "checked" : ""}
            data-insp-action="toggle-rev-done"
            title="${item.done ? "Вернуть в открытые" : "Отметить готовой"}"
          >
          <span class="rev-num">${origIndex + 1}</span>

          <div class="rev-main" data-insp-action="toggle-rev-expand">
            <div class="rev-text-display" data-rev-text-display="${escapeHtml(item.id)}">
              ${escapeHtml((item.text || "").trim() || "Правка без текста")}
            </div>
            ${
              !isExpanded && detailsText
                ? `<div class="rev-details-preview">${escapeHtml(detailsText)}</div>`
                : ""
            }
          </div>

          <div class="rev-row-actions">
            <button
              class="rev-flag-btn ${item.urgent ? "is-active" : ""}"
              type="button"
              data-insp-action="toggle-rev-urgent"
              title="${item.urgent ? "Снять метку «Срочно»" : "Пометить как «Срочно»"}"
            >!</button>

            <button
              class="acc-icon-btn danger-hover"
              type="button"
              data-insp-action="delete-rev"
              title="Удалить правку"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <line x1="18" y1="6" x2="6" y2="18"/>
                <line x1="6" y1="6" x2="18" y2="18"/>
              </svg>
            </button>
          </div>
        </div>

        ${
          isExpanded
            ? `
          <div class="rev-expand-body">
            <input
              class="rev-edit-input"
              type="text"
              data-rev-field="text"
              data-rev-id="${escapeHtml(item.id)}"
              value="${escapeHtml(item.text || "")}"
              placeholder="Суть правки..."
              maxlength="220"
            >

            <textarea
              class="rev-edit-details"
              data-rev-field="details"
              data-rev-id="${escapeHtml(item.id)}"
              placeholder="Детали, пояснения, размеры или ссылки (необязательно)..."
            >${escapeHtml(item.details || "")}</textarea>

            <div class="rev-expand-footer">
              <div class="rev-order-group">
                <button class="acc-icon-btn" type="button" data-insp-action="rev-move-up" title="Выше" ${origIndex === 0 ? "disabled" : ""}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                    <polyline points="18 15 12 9 6 15"/>
                  </svg>
                </button>
                <button class="acc-icon-btn" type="button" data-insp-action="rev-move-down" title="Ниже" ${origIndex === totalCount - 1 ? "disabled" : ""}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                    <polyline points="6 9 12 15 18 9"/>
                  </svg>
                </button>
              </div>

              <button class="rev-mini-pill" type="button" data-insp-action="copy-single-rev">
                Копировать пункт
              </button>
            </div>
          </div>
        `
            : ""
        }
      </div>
    `;
  }

  function renderDrawer() {
    if (!draft) {
      drawerEl.classList.remove("is-swiping", "is-open");
      drawerEl.style.transform = "";
      backdropEl.style.opacity = "";
      backdropEl.classList.remove("is-open");
      setTimeout(() => {
        if (!currentNodeId) {
          drawerEl.classList.add("hidden");
          backdropEl.classList.add("hidden");
          drawerEl.innerHTML = "";
        }
      }, 240);
      return;
    }

    drawerEl.style.setProperty("--insp-color", draft.color || "#f59e0b");

    const crumbs = buildBreadcrumbs(draft, allNodes);
    const forbiddenParents = getDescendantIds(draft.id, allNodes);
    const validParents = allNodes
      .filter((n) => !forbiddenParents.has(n.id))
      .sort((a, b) => a.title.localeCompare(b.title, "ru"));

    const promptsCount = draft.prompts.length;
    const notesCount = draft.notes.length;
    const revStats = getRevisionStats(draft);
    const revTabBadge = revStats.total > 0 ? `${revStats.done}/${revStats.total}` : "0";
    const revBadgeClass =
      revStats.urgentOpen > 0
        ? "is-urgent"
        : revStats.total > 0 && revStats.open === 0
        ? "is-all-done"
        : "";

    // Вкладка 1: Промты
    const promptsTabHtml = `
      <div>
        <div class="insp-section-label">
          <span>Список промтов карты</span>
          <span>${promptsCount} шт.</span>
        </div>

        ${
          promptsCount > 0
            ? `<div class="acc-list">${draft.prompts
                .map((p, idx) => renderAccordionItem(p, idx, promptsCount, "prompt"))
                .join("")}</div>`
            : `<div class="insp-empty-hint">Промтов пока нет. Нажми кнопку ниже, чтобы добавить первый (например, «Освещение» или «Телевизор»).</div>`
        }
      </div>

      <button class="btn-add-block" type="button" data-insp-action="add-prompt">+ Добавить промт</button>
    `;

    // Вкладка 2: Заметки (без старого чек-листа — только статус и заметки)
    const notesTabHtml = `
      <div class="status-card">
        <div class="insp-section-label">
          <span>На чём остановился</span>
        </div>
        <textarea
          class="status-textarea"
          id="insp-status-note"
          placeholder="Коротко запиши текущий статус: что уже сделал и какой следующий шаг..."
        >${escapeHtml(draft.statusNote || "")}</textarea>
      </div>

      <div>
        <div class="insp-section-label">
          <span>Заметки по карте</span>
          <span>${notesCount} шт.</span>
        </div>

        ${
          notesCount > 0
            ? `<div class="acc-list">${draft.notes
                .map((n, idx) => renderAccordionItem(n, idx, notesCount, "note"))
                .join("")}</div>`
            : `<div class="insp-empty-hint">Заметок пока нет. Добавляй сюда вводные данные, идеи, ссылки и мысли — каждую можно скопировать в один клик.</div>`
        }
      </div>

      <button class="btn-add-block" type="button" data-insp-action="add-note">+ Добавить заметку</button>
    `;

    // Вкладка 3: Правки
    const filteredRevs = getFilteredRevisions();
    const progressPct = revStats.total > 0 ? Math.round((revStats.done / revStats.total) * 100) : 0;
    const progressFillClass =
      revStats.total > 0 && revStats.open === 0
        ? "is-complete"
        : revStats.urgentOpen > 0
        ? "has-urgent"
        : "";

    const emptyRevHint =
      revStats.total === 0
        ? "Правок пока нет. Впиши первый пункт сверху и нажми Enter — можно быстро накидать весь список подряд."
        : revFilter === "urgent"
        ? "Открытых срочных правок нет — всё под контролем."
        : revFilter === "open"
        ? "Все правки закрыты!"
        : "Готовых правок пока нет.";

    const revisionsTabHtml = `
      <div class="rev-summary-card">
        <div class="rev-summary-top">
          <span class="rev-summary-title">Прогресс правок</span>
          <div class="rev-summary-meta">
            ${revStats.urgentOpen > 0 ? `<span class="rev-urgent-pill">Срочно: ${revStats.urgentOpen}</span>` : ""}
            <span>Готово ${revStats.done} из ${revStats.total}</span>
          </div>
        </div>
        <div class="rev-progress-track">
          <div class="rev-progress-fill ${progressFillClass}" style="width: ${progressPct}%"></div>
        </div>
      </div>

      <form id="insp-rev-form" class="rev-add-form">
        <input
          id="insp-rev-input"
          class="rev-add-input"
          type="text"
          placeholder="+ Новая правка (Enter)..."
          maxlength="220"
          autocomplete="off"
        >
        <button
          class="rev-urgent-toggle ${newRevUrgent ? "active" : ""}"
          type="button"
          data-insp-action="toggle-new-urgent"
          title="Пометить добавляемую правку как срочную"
        >!</button>
        <button class="rev-add-btn" type="submit" title="Добавить правку">+</button>
      </form>

      <div class="rev-controls-row">
        <div class="rev-filters" role="group" aria-label="Фильтр правок">
          <button class="rev-filter-btn ${revFilter === "all" ? "active" : ""}" type="button" data-rev-filter="all">Все</button>
          <button class="rev-filter-btn ${revFilter === "open" ? "active" : ""}" type="button" data-rev-filter="open">Откр.</button>
          <button class="rev-filter-btn is-urgent-tab ${revFilter === "urgent" ? "active" : ""}" type="button" data-rev-filter="urgent">Срочно</button>
          <button class="rev-filter-btn ${revFilter === "done" ? "active" : ""}" type="button" data-rev-filter="done">Готово</button>
        </div>

        <button
          class="rev-copy-list-btn"
          type="button"
          data-insp-action="copy-rev-list"
          ${filteredRevs.length === 0 ? "disabled" : ""}
          title="Скопировать текущий список правок"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
            <rect x="9" y="9" width="13" height="13" rx="2"/>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
          </svg>
          <span>Копир. (${filteredRevs.length})</span>
        </button>
      </div>

      ${
        filteredRevs.length > 0
          ? `<div class="rev-list">${filteredRevs
              .map(({ item, origIndex }) => renderRevisionItem(item, origIndex, draft.revisions.length))
              .join("")}</div>`
          : `<div class="insp-empty-hint">${emptyRevHint}</div>`
      }
    `;

    const activeBodyHtml =
      activeTab === "prompts"
        ? promptsTabHtml
        : activeTab === "revisions"
        ? revisionsTabHtml
        : notesTabHtml;

    drawerEl.innerHTML = `
      <div class="insp-handle-zone" aria-label="Потяните вниз, чтобы закрыть">
        <div class="insp-handle"></div>
      </div>

      <header class="insp-header">
        <div class="insp-top-row">
          <nav class="insp-breadcrumbs" aria-label="Путь карты">
            ${crumbs
              .map((c, idx) =>
                idx < crumbs.length - 1
                  ? `<button class="insp-crumb-btn" type="button" data-jump-node="${escapeHtml(c.id)}">${escapeHtml(c.title)}</button><span class="insp-crumb-sep">/</span>`
                  : `<span class="insp-crumb-current">${escapeHtml(c.title)}</span>`
              )
              .join("")}
          </nav>

          <div class="insp-header-actions">
            <button class="icon-btn ${showMetaSettings ? "fav-active" : ""}" type="button" data-insp-action="toggle-meta" title="Цвет и родительская ветка">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="12" cy="12" r="3"/>
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1z"/>
              </svg>
            </button>

            <button class="icon-btn ${draft.isFavorite ? "fav-active" : ""}" type="button" data-insp-action="toggle-fav" title="В избранное">
              <svg viewBox="0 0 24 24" fill="${draft.isFavorite ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2">
                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>
              </svg>
            </button>

            <button class="icon-btn danger-hover" type="button" data-insp-action="delete-node" title="Удалить карту">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polyline points="3 6 5 6 21 6"/>
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
              </svg>
            </button>

            <button class="icon-btn" type="button" data-insp-action="close" title="Закрыть (Esc)">&times;</button>
          </div>
        </div>

        <input
          id="insp-node-title"
          class="insp-title-input"
          type="text"
          value="${escapeHtml(draft.title || "")}"
          placeholder="Название карты"
          maxlength="80"
        >

        ${
          showMetaSettings
            ? `
          <div class="insp-meta-box">
            <div class="insp-meta-row">
              <span>Цвет ветки</span>
              <div class="insp-mini-colors">
                ${COLOR_PALETTE.map(
                  (c) => `
                  <button
                    class="insp-color-dot ${draft.color === c.hex ? "active" : ""}"
                    type="button"
                    data-set-color="${c.hex}"
                    style="--swatch: ${c.hex}"
                    title="${c.name}"
                  ></button>
                `
                ).join("")}
              </div>
            </div>

            <div class="insp-meta-row">
              <span>Родитель</span>
              <select id="insp-parent-select" class="insp-parent-select">
                <option value="">Без родителя (корень)</option>
                ${validParents
                  .map(
                    (p) =>
                      `<option value="${escapeHtml(p.id)}" ${draft.parentId === p.id ? "selected" : ""}>${escapeHtml(p.title)}</option>`
                  )
                  .join("")}
              </select>
            </div>
          </div>
        `
            : ""
        }

        <div class="insp-tags-bar">
          ${draft.tags
            .map(
              (tag) => `
            <span class="tag-chip">
              #${escapeHtml(tag)}
              <button class="tag-remove-btn" type="button" data-remove-tag="${escapeHtml(tag)}" title="Убрать тег">&times;</button>
            </span>
          `
            )
            .join("")}
          <input id="insp-tag-input" class="tag-add-input" type="text" placeholder="+ #тег (Enter)" maxlength="24">
        </div>
      </header>

      <div class="insp-tabs-wrap">
        <div class="insp-tabs" role="tablist">
          <button class="insp-tab-btn ${activeTab === "prompts" ? "active" : ""}" type="button" data-switch-tab="prompts" role="tab">
            <span>Промты</span>
            <span class="insp-tab-count">${promptsCount}</span>
          </button>
          <button class="insp-tab-btn ${activeTab === "notes" ? "active" : ""}" type="button" data-switch-tab="notes" role="tab">
            <span>Заметки</span>
            <span class="insp-tab-count">${notesCount}</span>
          </button>
          <button class="insp-tab-btn ${activeTab === "revisions" ? "active" : ""}" type="button" data-switch-tab="revisions" role="tab">
            <span>Правки</span>
            <span class="insp-tab-count ${revBadgeClass}">${revTabBadge}</span>
          </button>
        </div>
      </div>

      <div class="insp-body">
        ${activeBodyHtml}
      </div>
    `;

    drawerEl.classList.remove("hidden");
    backdropEl.classList.remove("hidden");
    requestAnimationFrame(() => {
      drawerEl.classList.add("is-open");
      backdropEl.classList.add("is-open");
    });
  }

  async function close() {
    await flushSave();
    currentNodeId = null;
    draft = null;
    showMetaSettings = false;
    renderDrawer();
    if (onClose) onClose();
  }

  function sync(state) {
    allNodes = state.nodes || [];
    const nextId = state.selectedNodeId || null;

    if (!nextId) {
      if (currentNodeId) {
        flushSave();
        currentNodeId = null;
        draft = null;
        showMetaSettings = false;
        renderDrawer();
      }
      return;
    }

    const found = allNodes.find((n) => n.id === nextId);

    if (!found) {
      currentNodeId = null;
      draft = null;
      renderDrawer();
      return;
    }

    // При открытии карты: если на доске выбран режим «Промты», «Заметки» или «Правки»,
    // открываем карту сразу на нужной вкладке
    if (nextId !== currentNodeId) {
      flushSave();
      currentNodeId = nextId;
      draft = cloneNode(found);

      if (state.activeView === "board" && VALID_TABS.includes(state.boardFilter)) {
        activeTab = state.boardFilter;
      } else if (VALID_TABS.includes(draft.defaultTab)) {
        activeTab = draft.defaultTab;
      } else {
        activeTab = "prompts";
      }

      revFilter = "all";
      newRevUrgent = false;
      showMetaSettings = false;
      expandedPrompts.clear();
      expandedNotes.clear();
      expandedRevisions.clear();
      lastSyncedUpdatedAt = found.updatedAt || 0;
      renderDrawer();
      return;
    }

    const isTypingInside =
      drawerEl.contains(document.activeElement) &&
      ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName);

    if (saveTimer || isTypingInside) return;

    if ((found.updatedAt || 0) > lastSyncedUpdatedAt) {
      draft = cloneNode(found);
      lastSyncedUpdatedAt = found.updatedAt || 0;
      renderDrawer();
    }
  }

  // =========================================================
  // Умный свайп вниз для закрытия шторки на S25 Ultra (<= 768px)
  // =========================================================
  drawerEl.addEventListener(
    "touchstart",
    (e) => {
      if (window.innerWidth > 768) return;
      if (!drawerEl.classList.contains("is-open") || e.touches.length !== 1) return;
      if (e.target.closest("input, textarea, select")) return;

      const touch = e.touches[0];
      const fromTopZone = Boolean(
        e.target.closest(".insp-handle-zone, .insp-header, .insp-tabs-wrap")
      );
      const bodyEl = drawerEl.querySelector(".insp-body");

      if (!fromTopZone && bodyEl && bodyEl.scrollTop > 2) return;

      swipe = {
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: Date.now(),
        fromTopZone,
        bodyEl,
        active: false,
        lastDy: 0
      };
    },
    { passive: true }
  );

  drawerEl.addEventListener(
    "touchmove",
    (e) => {
      if (!swipe || e.touches.length !== 1) return;

      const touch = e.touches[0];
      const dx = touch.clientX - swipe.startX;
      const dy = touch.clientY - swipe.startY;

      if (!swipe.active) {
        if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 10) {
          swipe = null;
          return;
        }
        if (dy < -8) {
          swipe = null;
          return;
        }

        if (dy > 8) {
          if (!swipe.fromTopZone && swipe.bodyEl && swipe.bodyEl.scrollTop > 2) {
            swipe = null;
            return;
          }
          swipe.active = true;
          drawerEl.classList.add("is-swiping");
        } else {
          return;
        }
      }

      if (e.cancelable) e.preventDefault();
      const offset = Math.max(0, dy);
      swipe.lastDy = offset;
      drawerEl.style.transform = `translateY(${offset}px)`;

      const height = drawerEl.offsetHeight || 520;
      const opacity = Math.max(0, 1 - offset / height);
      backdropEl.style.opacity = String(opacity);
    },
    { passive: false }
  );

  function finishSwipe() {
    if (!swipe) return;

    const wasActive = swipe.active;
    const distance = swipe.lastDy;
    const elapsed = Math.max(1, Date.now() - swipe.startTime);
    const velocity = distance / elapsed;
    swipe = null;

    if (!wasActive) return;

    drawerEl.classList.remove("is-swiping");
    backdropEl.style.opacity = "";

    if (distance > 110 || (distance > 45 && velocity > 0.42)) {
      drawerEl.style.transform = "";
      close();
    } else {
      drawerEl.style.transform = "";
    }
  }

  drawerEl.addEventListener("touchend", finishSwipe);
  drawerEl.addEventListener("touchcancel", finishSwipe);

  // =========================================================
  // Обработка кликов внутри шторки
  // =========================================================
  backdropEl.addEventListener("click", () => close());

  drawerEl.addEventListener("click", async (e) => {
    if (!draft) return;

    const jumpBtn = e.target.closest("[data-jump-node]");
    if (jumpBtn) {
      await flushSave();
      onSelectNode(jumpBtn.dataset.jumpNode);
      return;
    }

    const colorBtn = e.target.closest("[data-set-color]");
    if (colorBtn) {
      const color = colorBtn.dataset.setColor;
      await saveImmediate({ color });
      renderDrawer();
      return;
    }

    const removeTagBtn = e.target.closest("[data-remove-tag]");
    if (removeTagBtn) {
      const tag = removeTagBtn.dataset.removeTag;
      const nextTags = draft.tags.filter((t) => t !== tag);
      await saveImmediate({ tags: nextTags });
      renderDrawer();
      return;
    }

    const tabBtn = e.target.closest("[data-switch-tab]");
    if (tabBtn) {
      const nextTab = tabBtn.dataset.switchTab;
      if (!VALID_TABS.includes(nextTab) || nextTab === activeTab) return;
      await flushSave();
      activeTab = nextTab;
      await saveImmediate({ defaultTab: nextTab });
      renderDrawer();
      return;
    }

    // Переключение фильтра внутри вкладки «Правки»
    const filterBtn = e.target.closest("[data-rev-filter]");
    if (filterBtn) {
      await flushSave();
      revFilter = filterBtn.dataset.revFilter;
      renderDrawer();
      return;
    }

    const actionEl = e.target.closest("[data-insp-action]");
    if (!actionEl) return;

    const action = actionEl.dataset.inspAction;

    if (action === "close") {
      close();
      return;
    }

    if (action === "toggle-meta") {
      showMetaSettings = !showMetaSettings;
      renderDrawer();
      return;
    }

    if (action === "toggle-fav") {
      await saveImmediate({ isFavorite: !draft.isFavorite });
      renderDrawer();
      return;
    }

    if (action === "delete-node") {
      await flushSave();
      onDeleteNode(draft.id);
      return;
    }

    // Добавить промт
    if (action === "add-prompt") {
      await flushSave();
      const newItem = { id: generateId("p"), title: "", body: "" };
      const nextPrompts = [...draft.prompts, newItem];
      expandedPrompts.add(newItem.id);
      await saveImmediate({ prompts: nextPrompts });
      renderDrawer();
      const focusEl = drawerEl.querySelector(
        `[data-item-kind="prompt"][data-item-id="${newItem.id}"][data-item-field="title"]`
      );
      if (focusEl) focusEl.focus();
      return;
    }

    // Добавить заметку
    if (action === "add-note") {
      await flushSave();
      const newItem = { id: generateId("n"), title: "", body: "" };
      const nextNotes = [...draft.notes, newItem];
      expandedNotes.add(newItem.id);
      await saveImmediate({ notes: nextNotes });
      renderDrawer();
      const focusEl = drawerEl.querySelector(
        `[data-item-kind="note"][data-item-id="${newItem.id}"][data-item-field="title"]`
      );
      if (focusEl) focusEl.focus();
      return;
    }

    // Флажок срочности для новой добавляемой правки
    if (action === "toggle-new-urgent") {
      newRevUrgent = !newRevUrgent;
      actionEl.classList.toggle("active", newRevUrgent);
      const revInput = drawerEl.querySelector("#insp-rev-input");
      if (revInput) revInput.focus();
      return;
    }

    // Скопировать текущий отфильтрованный список правок
    if (action === "copy-rev-list") {
      await flushSave();
      const entries = getFilteredRevisions();
      if (entries.length === 0) return;
      const text = formatRevisionsForCopy(entries);
      const ok = await copyToClipboard(text);
      onToast(ok ? `Скопировано правок: ${entries.length}` : "Не удалось скопировать");
      return;
    }

    // Действия с отдельным пунктом во вкладке «Правки»
    const revEl = actionEl.closest("[data-rev-id]");
    if (revEl && action.startsWith("toggle-rev-") || revEl && ["delete-rev", "rev-move-up", "rev-move-down", "copy-single-rev"].includes(action)) {
      const revId = revEl.dataset.revId;
      const idx = draft.revisions.findIndex((r) => r.id === revId);
      if (idx === -1) return;

      if (action === "toggle-rev-expand") {
        await flushSave();
        if (expandedRevisions.has(revId)) expandedRevisions.delete(revId);
        else expandedRevisions.add(revId);
        renderDrawer();
        return;
      }

      if (action === "toggle-rev-done") {
        await flushSave();
        const nextRevs = draft.revisions.map((r) =>
          r.id === revId ? { ...r, done: !r.done } : r
        );
        await saveImmediate({ revisions: nextRevs, checklist: [] });
        renderDrawer();
        return;
      }

      if (action === "toggle-rev-urgent") {
        await flushSave();
        const nextRevs = draft.revisions.map((r) =>
          r.id === revId ? { ...r, urgent: !r.urgent } : r
        );
        await saveImmediate({ revisions: nextRevs, checklist: [] });
        renderDrawer();
        return;
      }

      if (action === "rev-move-up" && idx > 0) {
        await flushSave();
        const nextRevs = [...draft.revisions];
        [nextRevs[idx - 1], nextRevs[idx]] = [nextRevs[idx], nextRevs[idx - 1]];
        await saveImmediate({ revisions: nextRevs, checklist: [] });
        renderDrawer();
        return;
      }

      if (action === "rev-move-down" && idx < draft.revisions.length - 1) {
        await flushSave();
        const nextRevs = [...draft.revisions];
        [nextRevs[idx], nextRevs[idx + 1]] = [nextRevs[idx + 1], nextRevs[idx]];
        await saveImmediate({ revisions: nextRevs, checklist: [] });
        renderDrawer();
        return;
      }

      if (action === "copy-single-rev") {
        const item = draft.revisions[idx];
        const text = formatRevisionsForCopy([{ item, origIndex: idx }]);
        const ok = await copyToClipboard(text);
        onToast(ok ? `Правка #${idx + 1} скопирована` : "Не удалось скопировать");
        return;
      }

      if (action === "delete-rev") {
        await flushSave();
        expandedRevisions.delete(revId);
        const nextRevs = draft.revisions.filter((r) => r.id !== revId);
        await saveImmediate({ revisions: nextRevs, checklist: [] });
        renderDrawer();
        onToast("Правка удалена");
        return;
      }
    }

    // Действия с элементами аккордеона (Промты / Заметки)
    const accEl = actionEl.closest("[data-acc-id]");
    if (!accEl) return;

    const kind = accEl.dataset.accKind;
    const itemId = accEl.dataset.accId;
    const isPrompt = kind === "prompt";
    const listKey = isPrompt ? "prompts" : "notes";
    const expandedSet = isPrompt ? expandedPrompts : expandedNotes;
    const list = draft[listKey];
    const idx = list.findIndex((item) => item.id === itemId);
    if (idx === -1) return;

    if (action === "toggle-acc") {
      if (e.target.closest("button")) return;
      await flushSave();
      if (expandedSet.has(itemId)) expandedSet.delete(itemId);
      else expandedSet.add(itemId);
      renderDrawer();
      return;
    }

    if (action === "copy-item") {
      e.stopPropagation();
      const item = list[idx];
      const rawText = (item.body || "").trim();
      if (!rawText) {
        onToast(isPrompt ? "Текст промта пуст" : "Текст заметки пуст");
        return;
      }
      const finalText = isPrompt
        ? compilePromptText(rawText, variableValues.get(item.id) || {})
        : rawText;

      const ok = await copyToClipboard(finalText);
      const label = (item.title || "").trim() || `#${idx + 1}`;
      onToast(
        ok
          ? `${isPrompt ? "Промт" : "Заметка"} «${label}» скопирован${isPrompt ? "" : "а"}`
          : "Не удалось скопировать"
      );
      return;
    }

    if (action === "move-up" && idx > 0) {
      e.stopPropagation();
      await flushSave();
      const next = [...list];
      [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
      await saveImmediate({ [listKey]: next });
      renderDrawer();
      return;
    }

    if (action === "move-down" && idx < list.length - 1) {
      e.stopPropagation();
      await flushSave();
      const next = [...list];
      [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
      await saveImmediate({ [listKey]: next });
      renderDrawer();
      return;
    }

    if (action === "delete-item") {
      e.stopPropagation();
      const label = (list[idx].title || "").trim() || `#${idx + 1}`;
      if (!window.confirm(`Удалить ${isPrompt ? "промт" : "заметку"} «${label}»?`)) return;
      await flushSave();
      expandedSet.delete(itemId);
      const next = list.filter((item) => item.id !== itemId);
      await saveImmediate({ [listKey]: next });
      renderDrawer();
      onToast(isPrompt ? "Промт удалён" : "Заметка удалена");
    }
  });

  // =========================================================
  // Ввод текста с плавным автосохранением без сброса курсора
  // =========================================================
  drawerEl.addEventListener("input", (e) => {
    if (!draft) return;
    const target = e.target;

    if (target.id === "insp-node-title") {
      const val = target.value;
      const currentCrumb = drawerEl.querySelector(".insp-crumb-current");
      if (currentCrumb) currentCrumb.textContent = val.trim() || "Без названия";
      scheduleSave({ title: val.trim() || "Без названия" });
      return;
    }

    if (target.id === "insp-status-note") {
      scheduleSave({ statusNote: target.value });
      return;
    }

    if (target.dataset.varPrompt) {
      const pid = target.dataset.varPrompt;
      const key = target.dataset.varKey;
      const stored = variableValues.get(pid) || {};
      stored[key] = target.value;
      variableValues.set(pid, stored);
      return;
    }

    // Редактирование текста или деталей правки внутри раскрытого пункта
    if (target.dataset.revField) {
      const { revField, revId } = target.dataset;
      const nextRevs = draft.revisions.map((r) =>
        r.id === revId ? { ...r, [revField]: target.value } : r
      );

      if (revField === "text") {
        const displayEl = drawerEl.querySelector(`[data-rev-text-display="${revId}"]`);
        if (displayEl) {
          displayEl.textContent = target.value.trim() || "Правка без текста";
        }
      }

      scheduleSave({ revisions: nextRevs, checklist: [] });
      return;
    }

    if (target.dataset.itemField) {
      const { itemField, itemKind, itemId } = target.dataset;
      const listKey = itemKind === "prompt" ? "prompts" : "notes";

      const nextList = draft[listKey].map((item) =>
        item.id === itemId ? { ...item, [itemField]: target.value } : item
      );

      if (itemField === "title") {
        const displayEl = drawerEl.querySelector(`[data-acc-title-display="${itemId}"]`);
        if (displayEl) {
          const clean = target.value.trim();
          displayEl.textContent =
            clean || (itemKind === "prompt" ? "Промт без названия" : "Заметка без названия");
          displayEl.classList.toggle("is-placeholder", !clean);
        }
      }

      if (itemKind === "prompt" && itemField === "body") {
        const slot = drawerEl.querySelector(`[data-vars-slot="${itemId}"]`);
        if (slot) {
          const updatedPrompt = nextList.find((p) => p.id === itemId);
          slot.innerHTML = renderVarsHtml(updatedPrompt);
        }
      }

      scheduleSave({ [listKey]: nextList });
    }
  });

  drawerEl.addEventListener("change", async (e) => {
    if (!draft) return;
    if (e.target.id === "insp-parent-select") {
      const parentId = e.target.value || null;
      await saveImmediate({ parentId });
      renderDrawer();
      onToast("Связь ветки обновлена");
    }
  });

  // Добавление новой правки по Enter / кнопке «+»
  drawerEl.addEventListener("submit", async (e) => {
    if (!draft || e.target.id !== "insp-rev-form") return;
    e.preventDefault();

    const input = drawerEl.querySelector("#insp-rev-input");
    const text = (input?.value || "").trim();
    if (!text) return;

    await flushSave();
    const newRev = {
      id: generateId("rev"),
      text,
      details: "",
      done: false,
      urgent: newRevUrgent,
      createdAt: Date.now()
    };

    const nextRevs = [...draft.revisions, newRev];
    // Если пользователь добавил открытую правку, находясь в фильтре «Готово», сразу покажем её
    if (revFilter === "done") revFilter = "all";
    if (revFilter === "urgent" && !newRevUrgent) revFilter = "all";

    newRevUrgent = false;
    await saveImmediate({ revisions: nextRevs, checklist: [] });
    renderDrawer();

    const nextInput = drawerEl.querySelector("#insp-rev-input");
    if (nextInput) nextInput.focus();
  });

  drawerEl.addEventListener("keydown", async (e) => {
    if (!draft || e.target.id !== "insp-tag-input") return;
    if (e.key !== "Enter" && e.key !== ",") return;

    e.preventDefault();
    const raw = e.target.value.replace(/^#+/, "").trim().toLowerCase();
    if (!raw) return;

    if (!draft.tags.includes(raw)) {
      await flushSave();
      const nextTags = [...draft.tags, raw];
      await saveImmediate({ tags: nextTags });
      renderDrawer();
    } else {
      e.target.value = "";
    }

    const tagInput = drawerEl.querySelector("#insp-tag-input");
    if (tagInput) tagInput.focus();
  });

  return {
    sync,
    close,
    flushSave
  };
}
