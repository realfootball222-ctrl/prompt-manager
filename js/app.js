import { loginWithGoogle, logoutUser, subscribeAuth } from "./firebase.js";
import { store } from "./store.js";
import { createBoardCanvas } from "./canvas.js";
import { createInspector } from "./inspector.js";

const VIEW_TITLES = {
  board: "Доска",
  list: "Список карт",
  favorites: "Избранное",
  inbox: "Инбокс",
  settings: "Настройки"
};

// Элементы экранов
const loaderEl = document.getElementById("loader");
const authView = document.getElementById("auth-view");
const appShell = document.getElementById("app-shell");
const authErrorEl = document.getElementById("auth-error");
const contentArea = document.getElementById("content-area");

const btnLogin = document.getElementById("btn-login");
const btnLogoutSidebar = document.getElementById("btn-logout-sidebar");
const btnLogoutSettings = document.getElementById("btn-logout-settings");
const btnNewCard = document.getElementById("btn-new-card");
const btnBoardEmptyAdd = document.getElementById("btn-board-empty-add");

// Элементы навигации и шапки
const topbarTitle = document.getElementById("topbar-title");
const searchInput = document.getElementById("global-search");
const navCountNodes = document.getElementById("nav-count-nodes");
const navCountFav = document.getElementById("nav-count-fav");

const syncDot = document.getElementById("sync-dot");
const syncDotMobile = document.getElementById("sync-dot-mobile");
const syncLabel = document.getElementById("sync-label");

const userAvatar = document.getElementById("user-avatar");
const userName = document.getElementById("user-name");

// Контейнеры списков и настроек
const listContainer = document.getElementById("list-container");
const favoritesContainer = document.getElementById("favorites-container");

const settingsAvatar = document.getElementById("settings-avatar");
const settingsName = document.getElementById("settings-name");
const settingsEmail = document.getElementById("settings-email");
const settingsUid = document.getElementById("settings-uid");
const settingsSyncText = document.getElementById("settings-sync-text");
const settingsNodesCount = document.getElementById("settings-nodes-count");

// Элементы управления доской
const boardFilterEl = document.getElementById("board-filter");
const btnZoomIn = document.getElementById("btn-zoom-in");
const btnZoomOut = document.getElementById("btn-zoom-out");
const btnFitView = document.getElementById("btn-fit-view");
const btnAutoLayout = document.getElementById("btn-auto-layout");

// Модальное окно создания карты
const modalCreate = document.getElementById("modal-create-node");
const modalTitleEl = document.getElementById("modal-title");
const formCreate = document.getElementById("form-create-node");
const inputTitle = document.getElementById("input-node-title");
const selectParent = document.getElementById("select-node-parent");
const colorPicker = document.getElementById("color-picker");
const btnCloseModal = document.getElementById("btn-close-modal");
const btnCancelModal = document.getElementById("btn-cancel-modal");

const toastEl = document.getElementById("toast");

let selectedColor = "#f59e0b";
let toastTimer = null;
let prevView = null;

function escapeHtml(str = "") {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function showToast(message) {
  toastEl.textContent = message;
  toastEl.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.add("hidden");
  }, 2400);
}

function setModalColor(color) {
  selectedColor = color;
  colorPicker.querySelectorAll(".color-swatch").forEach((el) => {
    el.classList.toggle("active", el.dataset.color === color);
  });
}

async function confirmAndDeleteNode(nodeId) {
  const state = store.getState();
  const node = state.nodes.find((n) => n.id === nodeId);
  if (!node) return;
  const ok = window.confirm(`Удалить карту «${node.title}»? Дочерние карты при этом сохранятся.`);
  if (ok) {
    if (state.selectedNodeId === nodeId) {
      store.setSelectedNode(null);
    }
    await store.removeNode(nodeId);
    showToast("Карта удалена");
  }
}

// Инициализируем инспектор карты (Этап 4)
const inspector = createInspector({
  drawerEl: document.getElementById("inspector-drawer"),
  backdropEl: document.getElementById("inspector-backdrop"),
  onUpdateNode: (nodeId, patch) => store.updateNode(nodeId, patch),
  onDeleteNode: (nodeId) => confirmAndDeleteNode(nodeId),
  onSelectNode: (nodeId) => store.setSelectedNode(nodeId),
  onClose: () => store.setSelectedNode(null),
  onToast: (msg) => showToast(msg)
});

// Инициализируем движок нодовой доски
const boardCanvas = createBoardCanvas({
  viewport: document.getElementById("board-viewport"),
  world: document.getElementById("board-world"),
  edgesSvg: document.getElementById("board-edges"),
  nodesLayer: document.getElementById("board-nodes"),
  emptyOverlay: document.getElementById("board-empty"),
  zoomLabel: document.getElementById("zoom-label"),
  onSelectNode: (nodeId) => {
    store.setSelectedNode(nodeId);
  },
  onAddChild: (parentId) => {
    openCreateModal(parentId);
  },
  onToggleFavorite: (nodeId) => {
    store.toggleFavorite(nodeId);
  },
  onToggleCollapse: (nodeId) => {
    store.toggleCollapse(nodeId);
  },
  onDeleteNode: (nodeId) => {
    confirmAndDeleteNode(nodeId);
  },
  onMoveNodeEnd: (nodeId, position) => {
    store.updateNodePosition(nodeId, position);
  },
  onAutoLayout: async (positions) => {
    await store.batchUpdatePositions(positions);
    showToast("Дерево выровнено и сохранено");
  }
});

// HTML-разметка карточки для режимов «Список» и «Избранное»
function renderListCard(node, nodesMap) {
  const parent = node.parentId ? nodesMap.get(node.parentId) : null;
  const promptsCount = Array.isArray(node.prompts) ? node.prompts.length : 0;
  const checklist = Array.isArray(node.checklist) ? node.checklist : [];
  const doneCount = checklist.filter((item) => item.done).length;
  const notesCount = Array.isArray(node.notes) ? node.notes.length : 0;
  const tags = Array.isArray(node.tags) ? node.tags : [];

  return `
    <article class="node-card" data-node-id="${escapeHtml(node.id)}" style="--card-color: ${escapeHtml(node.color || "#f59e0b")}">
      <div class="node-card-head">
        <div>
          ${
            parent
              ? `<div class="node-parent-chip">↳ ${escapeHtml(parent.title)}</div>`
              : `<div class="node-parent-chip">Корневая ветка</div>`
          }
          <h3 class="node-card-title">${escapeHtml(node.title)}</h3>
        </div>

        <div class="node-card-actions">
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

      <div class="node-card-footer">
        <span class="mini-badge mini-badge-prompt">&lt;/&gt; ${promptsCount}</span>
        <span class="mini-badge mini-badge-note">Задачи: ${doneCount}/${checklist.length}</span>
        ${notesCount > 0 ? `<span class="mini-badge">Заметок: ${notesCount}</span>` : ""}
        ${tags.slice(0, 3).map((t) => `<span class="mini-badge">#${escapeHtml(t)}</span>`).join("")}
      </div>
    </article>
  `;
}

function renderEmpty(title, subtitle) {
  return `
    <div class="empty-state glass-card">
      <h3>${escapeHtml(title)}</h3>
      <p>${escapeHtml(subtitle)}</p>
    </div>
  `;
}

// Поиск по заголовку, тегам, статусу, промтам и заметкам
function matchesNodeQuery(node, q) {
  if (!q) return true;
  if ((node.title || "").toLowerCase().includes(q)) return true;
  if ((node.statusNote || "").toLowerCase().includes(q)) return true;
  if (Array.isArray(node.tags) && node.tags.some((t) => t.toLowerCase().includes(q))) return true;
  if (Array.isArray(node.prompts) && node.prompts.some((p) => `${p.title} ${p.body}`.toLowerCase().includes(q))) return true;
  if (Array.isArray(node.notes) && node.notes.some((n) => `${n.title} ${n.body}`.toLowerCase().includes(q))) return true;
  return false;
}

// Главный рендер интерфейса при изменениях в store
function render(state) {
  const isBoard = state.activeView === "board";

  topbarTitle.textContent = VIEW_TITLES[state.activeView] || "Промт.ИИ";
  contentArea.classList.toggle("is-board-mode", isBoard);
  appShell.classList.toggle("inspector-open", Boolean(state.selectedNodeId));

  document.querySelectorAll("[data-view]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === state.activeView);
  });

  document.querySelectorAll(".view-pane").forEach((pane) => {
    pane.classList.toggle("active", pane.dataset.pane === state.activeView);
  });

  boardFilterEl.querySelectorAll("[data-filter]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.filter === state.boardFilter);
  });

  // Индикатор синхронизации
  syncDot.className = `dot dot-${state.syncStatus}`;
  syncDotMobile.className = `dot dot-${state.syncStatus} mobile-only`;
  syncLabel.textContent = state.syncLabel;
  settingsSyncText.textContent = state.syncLabel;

  // Счётчики
  const favNodes = state.nodes.filter((n) => n.isFavorite);
  navCountNodes.textContent = String(state.nodes.length);
  settingsNodesCount.textContent = String(state.nodes.length);

  navCountFav.textContent = String(favNodes.length);
  navCountFav.classList.toggle("hidden", favNodes.length === 0);

  // Доска
  boardCanvas.render({
    nodes: state.nodes,
    boardFilter: state.boardFilter,
    searchQuery: state.searchQuery,
    selectedNodeId: state.selectedNodeId
  });

  if (isBoard && prevView !== "board") {
    boardCanvas.onShowBoard();
  }
  prevView = state.activeView;

  // Шторка инспектора карты
  inspector.sync(state);

  // Список и Избранное
  const q = state.searchQuery;
  const filteredNodes = q ? state.nodes.filter((n) => matchesNodeQuery(n, q)) : state.nodes;
  const nodesMap = new Map(state.nodes.map((n) => [n.id, n]));

  listContainer.innerHTML =
    filteredNodes.length > 0
      ? filteredNodes.map((n) => renderListCard(n, nodesMap)).join("")
      : renderEmpty(
          q ? "Ничего не найдено" : "Список карт пуст",
          q ? "Попробуй очистить поиск." : "Создай первую карту кнопкой «+ Карта»."
        );

  const filteredFavs = q ? favNodes.filter((n) => matchesNodeQuery(n, q)) : favNodes;

  favoritesContainer.innerHTML =
    filteredFavs.length > 0
      ? filteredFavs.map((n) => renderListCard(n, nodesMap)).join("")
      : renderEmpty(
          "В избранном пусто",
          "Нажми на звёздочку у любой карты, чтобы закрепить быстрый доступ к ней здесь."
        );
}

// =========================================================
// Модальное окно создания карты
// =========================================================
function openCreateModal(presetParentId = "") {
  const { nodes } = store.getState();

  const optionsHtml = ['<option value="">Без родителя (корневая карта)</option>'];
  const sorted = [...nodes].sort((a, b) => a.title.localeCompare(b.title, "ru"));
  for (const node of sorted) {
    optionsHtml.push(`<option value="${escapeHtml(node.id)}">${escapeHtml(node.title)}</option>`);
  }
  selectParent.innerHTML = optionsHtml.join("");
  selectParent.value = presetParentId || "";

  const parentNode = presetParentId ? nodes.find((n) => n.id === presetParentId) : null;
  if (parentNode && parentNode.color) {
    setModalColor(parentNode.color);
    modalTitleEl.textContent = `Ветка от «${parentNode.title}»`;
  } else {
    modalTitleEl.textContent = "Новая карта";
  }

  inputTitle.value = "";
  modalCreate.classList.remove("hidden");
  setTimeout(() => inputTitle.focus(), 40);
}

function closeCreateModal() {
  modalCreate.classList.add("hidden");
}

btnNewCard.addEventListener("click", () => openCreateModal(""));
btnBoardEmptyAdd.addEventListener("click", () => openCreateModal(""));
btnCloseModal.addEventListener("click", closeCreateModal);
btnCancelModal.addEventListener("click", closeCreateModal);

modalCreate.addEventListener("click", (e) => {
  if (e.target === modalCreate) closeCreateModal();
});

colorPicker.addEventListener("click", (e) => {
  const swatch = e.target.closest(".color-swatch");
  if (!swatch) return;
  setModalColor(swatch.dataset.color);
});

formCreate.addEventListener("submit", async (e) => {
  e.preventDefault();
  const title = inputTitle.value.trim();
  if (!title) return;

  const parentId = selectParent.value || null;
  closeCreateModal();

  try {
    const created = await store.createNode({ title, color: selectedColor, parentId });
    showToast(`Карта «${title}» создана`);
    if (created) store.setSelectedNode(created.id);
  } catch (err) {
    console.error("Ошибка создания карты:", err);
    showToast("Не удалось сохранить карту");
  }
});

// =========================================================
// Кнопки управления доской
// =========================================================
boardFilterEl.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-filter]");
  if (!btn) return;
  store.setBoardFilter(btn.dataset.filter);
});

btnZoomIn.addEventListener("click", () => boardCanvas.zoomIn());
btnZoomOut.addEventListener("click", () => boardCanvas.zoomOut());
btnFitView.addEventListener("click", () => boardCanvas.fitToView());
btnAutoLayout.addEventListener("click", () => boardCanvas.runAutoLayout());

// =========================================================
// Навигация, поиск и клики в списке
// =========================================================
document.addEventListener("click", async (e) => {
  const navBtn = e.target.closest("[data-view]");
  if (navBtn) {
    store.setView(navBtn.dataset.view);
    return;
  }

  const actionBtn = e.target.closest("[data-action]");
  if (actionBtn) {
    e.stopPropagation();
    const { action, id } = actionBtn.dataset;

    if (action === "favorite") {
      await store.toggleFavorite(id);
    } else if (action === "add-child") {
      openCreateModal(id);
    } else if (action === "delete") {
      await confirmAndDeleteNode(id);
    }
    return;
  }

  const card = e.target.closest(".node-card");
  if (card) {
    store.setSelectedNode(card.dataset.nodeId);
  }
});

searchInput.addEventListener("input", (e) => {
  store.setSearchQuery(e.target.value);
});

document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    searchInput.focus();
  } else if (e.key === "Escape") {
    if (!modalCreate.classList.contains("hidden")) {
      closeCreateModal();
    } else if (store.getState().selectedNodeId) {
      inspector.close();
    }
  }
});

// =========================================================
// Авторизация
// =========================================================
btnLogin.addEventListener("click", async () => {
  authErrorEl.classList.add("hidden");
  btnLogin.disabled = true;
  btnLogin.textContent = "Открываем окно Google...";

  try {
    await loginWithGoogle();
  } catch (err) {
    console.error("Ошибка входа:", err);
    authErrorEl.textContent = `Ошибка входа: ${err.code || err.message}`;
    authErrorEl.classList.remove("hidden");
  } finally {
    btnLogin.disabled = false;
    btnLogin.textContent = "Войти через Google";
  }
});

async function handleLogout() {
  await inspector.flushSave();
  await logoutUser();
}

btnLogoutSidebar.addEventListener("click", handleLogout);
btnLogoutSettings.addEventListener("click", handleLogout);

store.subscribe(render);

subscribeAuth((user) => {
  loaderEl.classList.add("hidden");

  if (user) {
    authView.classList.add("hidden");
    appShell.classList.remove("hidden");

    const avatarSrc = user.photoURL || "";
    userAvatar.src = avatarSrc;
    settingsAvatar.src = avatarSrc;
    userAvatar.classList.toggle("hidden", !avatarSrc);
    settingsAvatar.classList.toggle("hidden", !avatarSrc);

    userName.textContent = user.displayName || "Пользователь";
    settingsName.textContent = user.displayName || "Пользователь";
    settingsEmail.textContent = user.email || "";
    settingsUid.textContent = `${user.uid.slice(0, 10)}...`;

    store.startSync(user);
  } else {
    store.stopSync();
    appShell.classList.add("hidden");
    authView.classList.remove("hidden");
  }
});
