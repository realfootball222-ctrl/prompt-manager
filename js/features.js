// Модуль Быстрого списка (фильтры + 1-тап копирование),
// глобального поиска (Ctrl+K) с перелётом к ноде и Инбокса (с поддержкой Правки)

import { getNodeRevisions, getRevisionStats } from "./store.js";

export function escapeHtml(str = "") {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// Надёжное копирование в буфер обмена (десктоп + Android)
export async function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Переходим на резервный способ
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

// Находим корневую ветку (верхнего предка) для любой карты
export function getRootNodeId(nodeId, nodesMap) {
  let cur = nodesMap.get(nodeId);
  const visited = new Set();

  while (cur && cur.parentId && nodesMap.has(cur.parentId) && !visited.has(cur.id)) {
    visited.add(cur.id);
    cur = nodesMap.get(cur.parentId);
  }
  return cur ? cur.id : nodeId;
}

// Строим читаемый путь до родителя (например: «Проекты / Дизайн»)
export function getParentPath(node, nodesMap) {
  if (!node.parentId || !nodesMap.has(node.parentId)) return "";
  const chain = [];
  const visited = new Set([node.id]);
  let cur = nodesMap.get(node.parentId);

  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    chain.unshift(cur.title || "Без названия");
    cur = cur.parentId && nodesMap.has(cur.parentId) ? nodesMap.get(cur.parentId) : null;
  }
  return chain.join(" / ");
}

function formatShortDate(ts) {
  if (!ts) return "";
  return new Date(ts).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

// Проверка совпадения карты со строкой поиска (включая Правки)
export function matchesNodeQuery(node, q) {
  if (!q) return true;
  if ((node.title || "").toLowerCase().includes(q)) return true;
  if ((node.statusNote || "").toLowerCase().includes(q)) return true;
  if (Array.isArray(node.tags) && node.tags.some((t) => t.toLowerCase().includes(q))) return true;
  if (
    Array.isArray(node.prompts) &&
    node.prompts.some((p) => `${p.title} ${p.body}`.toLowerCase().includes(q))
  ) {
    return true;
  }
  if (
    Array.isArray(node.notes) &&
    node.notes.some((n) => `${n.title} ${n.body}`.toLowerCase().includes(q))
  ) {
    return true;
  }
  const revisions = getNodeRevisions(node);
  if (revisions.some((r) => `${r.text} ${r.details}`.toLowerCase().includes(q))) {
    return true;
  }
  return false;
}

// Формирует бейдж правок для карточки в Списке и Избранном
function renderRevisionBadge(revStats) {
  if (revStats.total === 0) {
    return `<span class="mini-badge mini-badge-zero">Правки: 0</span>`;
  }
  if (revStats.open === 0) {
    return `<span class="mini-badge mini-badge-rev-done">Правки: ${revStats.done}/${revStats.total} ✓</span>`;
  }
  if (revStats.urgentOpen > 0) {
    return `<span class="mini-badge mini-badge-rev-urgent">! Правки: ${revStats.done}/${revStats.total}</span>`;
  }
  return `<span class="mini-badge mini-badge-rev">Правки: ${revStats.done}/${revStats.total}</span>`;
}

// =========================================================
// 1. Отрисовка Быстрого списка и Избранного (с 1-тап копированием)
// =========================================================
export function renderEnhancedCard(node, nodesMap, activeTag = "") {
  const path = getParentPath(node, nodesMap);
  const prompts = Array.isArray(node.prompts) ? node.prompts : [];
  const revStats = getRevisionStats(node);
  const notesCount = Array.isArray(node.notes) ? node.notes.length : 0;
  const tags = Array.isArray(node.tags) ? node.tags : [];
  const statusText = (node.statusNote || "").trim();

  const previewPrompts = prompts.slice(0, 3);
  const extraPromptsCount = Math.max(0, prompts.length - previewPrompts.length);

  return `
    <article class="node-card" data-node-id="${escapeHtml(node.id)}" style="--card-color: ${escapeHtml(node.color || "#f59e0b")}">
      <div class="node-card-head">
        <div>
          <div class="node-parent-chip">${path ? `↳ ${escapeHtml(path)}` : "Корневая ветка"}</div>
          <h3 class="node-card-title">${escapeHtml(node.title)}</h3>
        </div>

        <div class="node-card-actions">
          <button
            class="icon-btn"
            type="button"
            data-action="locate"
            data-id="${escapeHtml(node.id)}"
            title="Показать на доске"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="3"/>
              <path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>
            </svg>
          </button>

          <button
            class="icon-btn"
            type="button"
            data-action="add-child"
            data-id="${escapeHtml(node.id)}"
            title="Добавить дочернюю карту"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
              <line x1="12" y1="5" x2="12" y2="19"/>
              <line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
          </button>

          <button
            class="icon-btn ${node.isFavorite ? "fav-active" : ""}"
            type="button"
            data-action="favorite"
            data-id="${escapeHtml(node.id)}"
            title="В избранное"
          >
            <svg viewBox="0 0 24 24" fill="${node.isFavorite ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2">
              <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>
            </svg>
          </button>

          <button
            class="icon-btn danger-hover"
            type="button"
            data-action="delete"
            data-id="${escapeHtml(node.id)}"
            title="Удалить карту"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="3 6 5 6 21 6"/>
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
              <path d="M10 11v6M14 11v6"/>
            </svg>
          </button>
        </div>
      </div>

      ${statusText ? `<div class="card-status-preview">${escapeHtml(statusText)}</div>` : ""}

      ${
        previewPrompts.length > 0
          ? `
        <div class="quick-prompts-box">
          ${previewPrompts
            .map(
              (p, idx) => `
            <div class="quick-prompt-row">
              <span class="quick-prompt-num">${idx + 1}</span>
              <span class="quick-prompt-name">${escapeHtml((p.title || "").trim() || `Промт #${idx + 1}`)}</span>
              <button
                class="quick-copy-btn"
                type="button"
                data-action="quick-copy-prompt"
                data-node-id="${escapeHtml(node.id)}"
                data-prompt-id="${escapeHtml(p.id)}"
                title="Скопировать промт"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                  <rect x="9" y="9" width="13" height="13" rx="2"/>
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                </svg>
                <span>Копир.</span>
              </button>
            </div>
          `
            )
            .join("")}
          ${
            extraPromptsCount > 0
              ? `<div class="quick-more-hint">+ ещё ${extraPromptsCount} промт(ов) — нажми на карту, чтобы открыть все</div>`
              : ""
          }
        </div>
      `
          : ""
      }

      <div class="node-card-footer">
        <span class="mini-badge ${prompts.length > 0 ? "mini-badge-prompt" : "mini-badge-zero"}">&lt;/&gt; ${prompts.length}</span>
        ${renderRevisionBadge(revStats)}
        ${notesCount > 0 ? `<span class="mini-badge mini-badge-note">Зам: ${notesCount}</span>` : ""}
        ${tags
          .map(
            (t) =>
              `<button class="tag-filter-chip ${activeTag === t ? "active" : ""}" type="button" data-action="filter-tag" data-tag="${escapeHtml(t)}">#${escapeHtml(t)}</button>`
          )
          .join("")}
      </div>
    </article>
  `;
}

// Панель фильтров Быстрого списка (цветные чипы корневых веток + теги)
export function renderListToolbar(toolbarEl, state, nodesMap) {
  const nodes = state.nodes || [];
  if (nodes.length === 0) {
    toolbarEl.innerHTML = "";
    return;
  }

  const roots = nodes
    .filter((n) => !n.parentId || !nodesMap.has(n.parentId))
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  const branchCounts = new Map();
  for (const n of nodes) {
    const rid = getRootNodeId(n.id, nodesMap);
    branchCounts.set(rid, (branchCounts.get(rid) || 0) + 1);
  }

  const activeBranch =
    state.listBranchFilter !== "all" && nodesMap.has(state.listBranchFilter)
      ? state.listBranchFilter
      : "all";

  const tagCounts = new Map();
  for (const n of nodes) {
    if (!Array.isArray(n.tags)) continue;
    for (const t of n.tags) {
      tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
    }
  }
  const sortedTags = Array.from(tagCounts.entries()).sort((a, b) => b[1] - a[1]);

  toolbarEl.innerHTML = `
    <div class="chips-scroll" role="group" aria-label="Фильтр по веткам">
      <button class="branch-chip ${activeBranch === "all" ? "active" : ""}" type="button" data-branch-filter="all">
        <span>Все ветки</span>
        <span class="branch-chip-count">${nodes.length}</span>
      </button>
      ${roots
        .map(
          (r) => `
        <button
          class="branch-chip ${activeBranch === r.id ? "active" : ""}"
          type="button"
          data-branch-filter="${escapeHtml(r.id)}"
        >
          <span class="branch-chip-dot" style="--chip-color: ${escapeHtml(r.color || "#f59e0b")}"></span>
          <span>${escapeHtml(r.title)}</span>
          <span class="branch-chip-count">${branchCounts.get(r.id) || 1}</span>
        </button>
      `
        )
        .join("")}
    </div>

    ${
      sortedTags.length > 0
        ? `
      <div class="chips-scroll" role="group" aria-label="Фильтр по тегам">
        ${
          state.listTagFilter
            ? `<button class="tag-filter-chip active" type="button" data-tag-filter="">× Сбросить #${escapeHtml(state.listTagFilter)}</button>`
            : ""
        }
        ${sortedTags
          .map(
            ([tag, count]) => `
          <button
            class="tag-filter-chip ${state.listTagFilter === tag ? "active" : ""}"
            type="button"
            data-tag-filter="${escapeHtml(tag)}"
          >#${escapeHtml(tag)} · ${count}</button>
        `
          )
          .join("")}
      </div>
    `
        : ""
    }
  `;
}

// =========================================================
// 2. Глобальный поиск (Ctrl+K) с перелётом к ноде и быстрым копированием
// =========================================================
export function createGlobalSearch({
  inputEl,
  dropdownEl,
  getState,
  onQueryChange,
  onFlyToNode,
  onOpenNode,
  onOpenInbox,
  onToast
}) {
  let results = [];
  let activeIndex = -1;
  let isOpen = false;

  // Собираем совпадения по картам, промтам, заметкам, правкам и Инбоксу
  function computeResults(query) {
    const q = query.trim().toLowerCase();
    if (!q) return [];

    const { nodes, inbox } = getState();
    const nodesMap = new Map(nodes.map((n) => [n.id, n]));
    const hits = [];

    for (const node of nodes) {
      const path = getParentPath(node, nodesMap);
      const titleMatch = (node.title || "").toLowerCase().includes(q);
      const tagMatch = Array.isArray(node.tags) && node.tags.some((t) => t.toLowerCase().includes(q));
      const statusMatch = (node.statusNote || "").toLowerCase().includes(q);

      if (titleMatch || tagMatch || statusMatch) {
        hits.push({
          type: "node",
          nodeId: node.id,
          color: node.color || "#f59e0b",
          title: node.title || "Без названия",
          badge: "Карта",
          badgeClass: "",
          sub: path ? `${path}` : "Корневая ветка",
          copyBody: ""
        });
      }

      if (Array.isArray(node.prompts)) {
        node.prompts.forEach((p, idx) => {
          const text = `${p.title || ""} ${p.body || ""}`.toLowerCase();
          if (text.includes(q)) {
            hits.push({
              type: "prompt",
              nodeId: node.id,
              color: node.color || "#f59e0b",
              title: (p.title || "").trim() || `Промт #${idx + 1}`,
              badge: "Промт",
              badgeClass: "kind-prompt",
              sub: `${node.title}${p.body ? " — " + p.body.slice(0, 64) : ""}`,
              copyBody: (p.body || "").trim()
            });
          }
        });
      }

      if (Array.isArray(node.notes)) {
        node.notes.forEach((n, idx) => {
          const text = `${n.title || ""} ${n.body || ""}`.toLowerCase();
          if (text.includes(q)) {
            hits.push({
              type: "note",
              nodeId: node.id,
              color: node.color || "#3b82f6",
              title: (n.title || "").trim() || `Заметка #${idx + 1}`,
              badge: "Заметка",
              badgeClass: "kind-note",
              sub: `${node.title}${n.body ? " — " + n.body.slice(0, 64) : ""}`,
              copyBody: (n.body || "").trim()
            });
          }
        });
      }

      const revisions = getNodeRevisions(node);
      revisions.forEach((r, idx) => {
        const text = `${r.text || ""} ${r.details || ""}`.toLowerCase();
        if (text.includes(q)) {
          const isUrgentOpen = r.urgent && !r.done;
          const statusLabel = r.done ? "Готово" : isUrgentOpen ? "Срочно" : "Открыто";
          hits.push({
            type: "revision",
            nodeId: node.id,
            color: isUrgentOpen ? "#f43f5e" : node.color || "#f59e0b",
            title: (r.text || "").trim() || `Правка #${idx + 1}`,
            badge: isUrgentOpen ? "Срочно" : "Правка",
            badgeClass: isUrgentOpen ? "kind-revision-urgent" : "kind-revision",
            sub: `${node.title} · ${statusLabel}${r.details ? " — " + r.details.slice(0, 56) : ""}`,
            copyBody: r.details ? `${r.text}\n${r.details}`.trim() : (r.text || "").trim()
          });
        }
      });
    }

    for (const item of inbox || []) {
      const text = `${item.title || ""} ${item.body || ""}`.toLowerCase();
      if (text.includes(q)) {
        hits.push({
          type: "inbox",
          inboxId: item.id,
          color: "#10b981",
          title: item.title || "Быстрая заметка",
          badge: "Инбокс",
          badgeClass: "kind-inbox",
          sub: (item.body || "").slice(0, 72) || "Черновик в Инбоксе",
          copyBody: (item.body || item.title || "").trim()
        });
      }
    }

    return hits.slice(0, 14);
  }

  function close() {
    isOpen = false;
    activeIndex = -1;
    dropdownEl.classList.add("hidden");
  }

  function renderDropdown() {
    const q = inputEl.value.trim();
    if (!q) {
      close();
      return;
    }

    results = computeResults(q);
    isOpen = true;
    if (activeIndex >= results.length) activeIndex = results.length - 1;

    if (results.length === 0) {
      dropdownEl.innerHTML = `<div class="search-empty">По запросу «${escapeHtml(q)}» ничего не найдено</div>`;
      dropdownEl.classList.remove("hidden");
      return;
    }

    dropdownEl.innerHTML = `
      ${results
        .map(
          (res, idx) => `
        <div class="search-result-row ${idx === activeIndex ? "is-active" : ""}" data-search-idx="${idx}" role="option">
          <div class="search-res-main">
            <div class="search-res-top">
              <span class="search-color-dot" style="background: ${escapeHtml(res.color)}"></span>
              <span class="search-res-title">${escapeHtml(res.title)}</span>
              <span class="search-res-kind ${res.badgeClass}">${res.badge}</span>
            </div>
            <div class="search-res-sub">${escapeHtml(res.sub)}</div>
          </div>

          <div class="search-res-actions">
            ${
              res.copyBody
                ? `<button class="search-mini-btn" type="button" data-search-copy="${idx}" title="Скопировать текст">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2">
                      <rect x="9" y="9" width="13" height="13" rx="2"/>
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                    </svg>
                    Копир.
                  </button>`
                : ""
            }
            ${
              res.nodeId
                ? `<button class="search-mini-btn" type="button" data-search-fly="${idx}" title="Перелететь к карте на доске">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <circle cx="12" cy="12" r="3"/>
                      <path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>
                    </svg>
                  </button>`
                : ""
            }
          </div>
        </div>
      `
        )
        .join("")}
      <div class="search-hint-footer">
        <span>↑↓ выбор · Enter открыть</span>
        <span>Esc закрыть</span>
      </div>
    `;
    dropdownEl.classList.remove("hidden");
  }

  function activateResult(idx, forceBoard = false) {
    const res = results[idx];
    if (!res) return;

    close();
    inputEl.value = "";
    onQueryChange("");

    if (res.type === "inbox") {
      onOpenInbox();
      return;
    }

    if (forceBoard || window.innerWidth > 768) {
      onFlyToNode(res.nodeId, true);
    } else {
      onOpenNode(res.nodeId);
    }
  }

  inputEl.addEventListener("input", () => {
    activeIndex = 0;
    onQueryChange(inputEl.value);
    renderDropdown();
  });

  inputEl.addEventListener("focus", () => {
    if (inputEl.value.trim()) renderDropdown();
  });

  inputEl.addEventListener("keydown", (e) => {
    if (!isOpen || results.length === 0) {
      if (e.key === "Escape") {
        inputEl.value = "";
        onQueryChange("");
        close();
        inputEl.blur();
      }
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      activeIndex = (activeIndex + 1) % results.length;
      renderDropdown();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      activeIndex = (activeIndex - 1 + results.length) % results.length;
      renderDropdown();
    } else if (e.key === "Enter") {
      e.preventDefault();
      activateResult(activeIndex >= 0 ? activeIndex : 0);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
      inputEl.blur();
    }
  });

  dropdownEl.addEventListener("click", async (e) => {
    const copyBtn = e.target.closest("[data-search-copy]");
    if (copyBtn) {
      e.stopPropagation();
      const res = results[Number(copyBtn.dataset.searchCopy)];
      if (res && res.copyBody) {
        const ok = await copyText(res.copyBody);
        const hasVars = /\{\{.+?\}\}/.test(res.copyBody);
        onToast(
          ok
            ? hasVars
              ? `«${res.title}» скопирован (внутри есть {{переменные}})`
              : `«${res.title}» скопирован`
            : "Не удалось скопировать"
        );
      }
      return;
    }

    const flyBtn = e.target.closest("[data-search-fly]");
    if (flyBtn) {
      e.stopPropagation();
      activateResult(Number(flyBtn.dataset.searchFly), true);
      return;
    }

    const row = e.target.closest("[data-search-idx]");
    if (row) {
      activateResult(Number(row.dataset.searchIdx), false);
    }
  });

  document.addEventListener("click", (e) => {
    if (isOpen && !e.target.closest(".search-wrap")) {
      close();
    }
  });

  return {
    close,
    refresh() {
      if (isOpen) renderDropdown();
    }
  };
}

// =========================================================
// 3. Контроллер Инбокса и модального окна «Перенести в карту»
// =========================================================
export function createInboxController({
  formAddEl,
  titleInputEl,
  bodyInputEl,
  listEl,
  modalEl,
  modalFormEl,
  modalSelectNodeEl,
  modalKindSwitchEl,
  modalCloseBtn,
  modalCancelBtn,
  getState,
  onCreateInbox,
  onRemoveInbox,
  onMoveInboxToNode,
  onOpenNode,
  onToast
}) {
  let movingInboxId = null;
  let selectedMoveKind = "prompt"; // prompt | note | revision

  function setMoveKind(kind) {
    selectedMoveKind = kind;
    modalKindSwitchEl.querySelectorAll("[data-move-kind]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.moveKind === kind);
    });
  }

  function openMoveModal(inboxId) {
    const { nodes } = getState();
    if (nodes.length === 0) {
      onToast("Сначала создай хотя бы одну карту на Доске");
      return;
    }

    const nodesMap = new Map(nodes.map((n) => [n.id, n]));
    const sorted = [...nodes].sort((a, b) => a.title.localeCompare(b.title, "ru"));

    modalSelectNodeEl.innerHTML = sorted
      .map((n) => {
        const path = getParentPath(n, nodesMap);
        const label = path ? `${n.title} (${path})` : n.title;
        return `<option value="${escapeHtml(n.id)}">${escapeHtml(label)}</option>`;
      })
      .join("");

    movingInboxId = inboxId;
    setMoveKind("prompt");
    modalEl.classList.remove("hidden");
  }

  function closeMoveModal() {
    movingInboxId = null;
    modalEl.classList.add("hidden");
  }

  formAddEl.addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = titleInputEl.value.trim();
    const body = bodyInputEl.value.trim();
    if (!title && !body) {
      onToast("Напиши заголовок или текст заметки");
      return;
    }

    await onCreateInbox({ title, body });
    titleInputEl.value = "";
    bodyInputEl.value = "";
    onToast("Сохранено в Инбокс");
  });

  bodyInputEl.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      formAddEl.requestSubmit();
    }
  });

  listEl.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-inbox-action]");
    if (!btn) return;

    const action = btn.dataset.inboxAction;
    const id = btn.dataset.inboxId;
    const item = (getState().inbox || []).find((i) => i.id === id);
    if (!item) return;

    if (action === "move") {
      openMoveModal(id);
    } else if (action === "copy") {
      const text = (item.body || "").trim() || (item.title || "").trim();
      const ok = await copyText(text);
      onToast(ok ? "Текст из Инбокса скопирован" : "Не удалось скопировать");
    } else if (action === "delete") {
      if (window.confirm(`Удалить черновик «${item.title || "Без названия"}»?`)) {
        await onRemoveInbox(id);
        onToast("Черновик удалён");
      }
    }
  });

  modalKindSwitchEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-move-kind]");
    if (btn) setMoveKind(btn.dataset.moveKind);
  });

  modalCloseBtn.addEventListener("click", closeMoveModal);
  modalCancelBtn.addEventListener("click", closeMoveModal);
  modalEl.addEventListener("click", (e) => {
    if (e.target === modalEl) closeMoveModal();
  });

  modalFormEl.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!movingInboxId) return;
    const targetNodeId = modalSelectNodeEl.value;
    if (!targetNodeId) return;

    const inboxId = movingInboxId;
    const kind = selectedMoveKind;
    closeMoveModal();

    const ok = await onMoveInboxToNode(inboxId, targetNodeId, kind);
    if (ok) {
      const msg =
        kind === "prompt"
          ? "Перенесено в карту как промт"
          : kind === "revision"
          ? "Перенесено в карту как правка"
          : "Перенесено в карту как заметка";
      onToast(msg);
      onOpenNode(targetNodeId);
    }
  });

  function render(state) {
    const q = state.searchQuery;
    const items = (state.inbox || []).filter((item) => {
      if (!q) return true;
      return `${item.title || ""} ${item.body || ""}`.toLowerCase().includes(q);
    });

    if (items.length === 0) {
      listEl.innerHTML = `
        <div class="empty-state glass-card">
          <h3>${q ? "В Инбоксе ничего не найдено" : "Инбокс чист"}</h3>
          <p>${
            q
              ? "Попробуй изменить поисковый запрос."
              : "Кидай сюда любые сырые промты, мысли и куски ответов ИИ — потом в один клик разложишь их по нужным картам."
          }</p>
        </div>
      `;
      return;
    }

    listEl.innerHTML = items
      .map(
        (item) => `
      <article class="inbox-card">
        <div class="inbox-card-head">
          <h4 class="inbox-card-title">${escapeHtml(item.title || "Быстрая заметка")}</h4>
          <span class="inbox-card-date">${escapeHtml(formatShortDate(item.createdAt))}</span>
        </div>

        ${item.body ? `<div class="inbox-card-body">${escapeHtml(item.body)}</div>` : ""}

        <div class="inbox-card-actions">
          <button class="inbox-action-btn is-primary" type="button" data-inbox-action="move" data-inbox-id="${escapeHtml(item.id)}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M5 12h14M13 5l7 7-7 7"/>
            </svg>
            В карту...
          </button>

          <button class="inbox-action-btn" type="button" data-inbox-action="copy" data-inbox-id="${escapeHtml(item.id)}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="9" y="9" width="13" height="13" rx="2"/>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
            </svg>
            Копировать
          </button>

          <button class="inbox-action-btn is-danger" type="button" data-inbox-action="delete" data-inbox-id="${escapeHtml(item.id)}">
            Удалить
          </button>
        </div>
      </article>
    `
      )
      .join("");
  }

  return {
    render,
    closeMoveModal,
    isMoveModalOpen: () => !modalEl.classList.contains("hidden")
  };
}
