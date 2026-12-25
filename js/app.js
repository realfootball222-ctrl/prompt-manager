import { loginWithGoogle, logoutUser, subscribeAuth } from "./firebase.js";
import { store } from "./store.js";
import { createBoardCanvas } from "./canvas.js";
import { createInspector } from "./inspector.js";
import {
  escapeHtml,
  copyText,
  getRootNodeId,
  matchesNodeQuery,
  renderEnhancedCard,
  renderListToolbar,
  createGlobalSearch,
  createInboxController
} from "./features.js";
import { createSettingsController } from "./settings.js";

const VIEW_TITLES = {
  board: "Доска",
  list: "Быстрый список",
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
const navCountInbox = document.getElementById("nav-count-inbox");
const mobileCountInbox = document.getElementById("mobile-count-inbox");

const syncDot = document.getElementById("sync-dot");
const syncDotMobile = document.getElementById("sync-dot-mobile");
const syncLabel = document.getElementById("sync-label");

const userAvatar = document.getElementById("user-avatar");
const userName = document.getElementById("user-name");

// Контейнеры списков и настроек
const listToolbarEl = document.getElementById("list-toolbar");
const listContainer = document.getElementById("list-container");
const favoritesContainer = document.getElementById("favorites-container");

const settingsAvatar = document.getElementById("settings-avatar");
const settingsName = document.getElementById("settings-name");
const settingsEmail = document.getElementById("settings-email");
const settingsUid = document.getElementById("settings-uid");
const settingsSyncText = document.getElementById("settings-sync-text");
const settingsNodesCount = document.getElementById("settings-nodes-count");

const pwaSwStatus = document.getElementById("pwa-sw-status");
const pwaDisplayMode = document.getElementById("pwa-display-mode");
const btnInstallPwa = document.getElementById("btn-install-pwa");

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
let deferredInstallPrompt = null;

function showToast(message) {
  toastEl.textContent = message;
  toastEl.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.add("hidden");
  }, 2500);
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

// Перелёт камеры на доске к нужной карте (с авто-раскрытием свёрнутых веток)
async function flyToNodeOnBoard(nodeId, openInspector = false) {
  await store.expandAncestors(nodeId);
  if (store.getState().activeView !== "board") {
    store.setView("board");
  }
  if (openInspector) {
    store.setSelectedNode(nodeId);
  }
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      boardCanvas.focusNode(nodeId, openInspector);
    });
  });
}

// Инициализация инспектора карты
const inspector = createInspector({
  drawerEl: document.getElementById("inspector-drawer"),
  backdropEl: document.getElementById("inspector-backdrop"),
  onUpdateNode: (nodeId, patch) => store.updateNode(nodeId, patch),
  onDeleteNode: (nodeId) => confirmAndDeleteNode(nodeId),
  onSelectNode: (nodeId) => store.setSelectedNode(nodeId),
  onClose: () => store.setSelectedNode(null),
  onToast: (msg) => showToast(msg)
});

// Инициализация нодовой доски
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
  onCanvasClick: () => {
    if (store.getState().selectedNodeId) {
      inspector.close();
    }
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

// Инициализация Настроек и бэкапа JSON (Этап 6)
const settingsCtrl = createSettingsController({
  accentPickerEl: document.getElementById("settings-accent-picker"),
  snapToggleEl: document.getElementById("toggle-snap-grid"),
  edgeStyleSwitchEl: document.getElementById("settings-edge-style"),
  btnExportEl: document.getElementById("btn-export-json"),
  btnImportEl: document.getElementById("btn-import-json"),
  fileImportInputEl: document.getElementById("input-import-json"),
  getState: () => store.getState(),
  onConfigChange: (cfg) => {
    boardCanvas.setOptions(cfg);
  },
  onToast: (msg) => showToast(msg)
});

// Сразу применяем сохранённые настройки сетки и линий к доске
boardCanvas.setOptions(settingsCtrl.getConfig());

// Инициализация глобального поиска (Ctrl+K)
const globalSearch = createGlobalSearch({
  inputEl: searchInput,
  dropdownEl: document.getElementById("search-dropdown"),
  getState: () => store.getState(),
  onQueryChange: (val) => store.setSearchQuery(val),
  onFlyToNode: (nodeId, openInsp) => flyToNodeOnBoard(nodeId, openInsp),
  onOpenNode: (nodeId) => store.setSelectedNode(nodeId),
  onOpenInbox: () => store.setView("inbox"),
  onToast: (msg) => showToast(msg)
});

// Инициализация контроллера Инбокса
const inboxCtrl = createInboxController({
  formAddEl: document.getElementById("form-inbox-add"),
  titleInputEl: document.getElementById("input-inbox-title"),
  bodyInputEl: document.getElementById("input-inbox-body"),
  listEl: document.getElementById("inbox-list"),
  modalEl: document.getElementById("modal-move-inbox"),
  modalFormEl: document.getElementById("form-move-inbox"),
  modalSelectNodeEl: document.getElementById("select-move-target"),
  modalKindSwitchEl: document.getElementById("move-kind-switch"),
  modalCloseBtn: document.getElementById("btn-close-move-modal"),
  modalCancelBtn: document.getElementById("btn-cancel-move-modal"),
  getState: () => store.getState(),
  onCreateInbox: (payload) => store.createInboxItem(payload),
  onRemoveInbox: (id) => store.removeInboxItem(id),
  onMoveInboxToNode: (inboxId, targetNodeId, kind) =>
    store.moveInboxToNode(inboxId, targetNodeId, kind),
  onOpenNode: (nodeId) => store.setSelectedNode(nodeId),
  onToast: (msg) => showToast(msg)
});

function renderEmpty(title, subtitle) {
  return `
    <div class="empty-state glass-card">
      <h3>${escapeHtml(title)}</h3>
      <p>${escapeHtml(subtitle)}</p>
    </div>
  `;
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

  // Счётчики в навигации
  const favNodes = state.nodes.filter((n) => n.isFavorite);
  const inboxCount = (state.inbox || []).length;

  navCountNodes.textContent = String(state.nodes.length);
  settingsNodesCount.textContent = `${state.nodes.length} / ${inboxCount}`;

  navCountFav.textContent = String(favNodes.length);
  navCountFav.classList.toggle("hidden", favNodes.length === 0);

  navCountInbox.textContent = String(inboxCount);
  navCountInbox.classList.toggle("hidden", inboxCount === 0);

  mobileCountInbox.textContent = inboxCount > 9 ? "9+" : String(inboxCount);
  mobileCountInbox.classList.toggle("hidden", inboxCount === 0);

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

  // Быстрый список с фильтрами по ветке и тегу
  const nodesMap = new Map(state.nodes.map((n) => [n.id, n]));
  renderListToolbar(listToolbarEl, state, nodesMap);

  const q = state.searchQuery;
  const activeBranch =
    state.listBranchFilter !== "all" && nodesMap.has(state.listBranchFilter)
      ? state.listBranchFilter
      : "all";
  const activeTag = state.listTagFilter || "";

  const filteredList = state.nodes.filter((n) => {
    if (activeBranch !== "all" && getRootNodeId(n.id, nodesMap) !== activeBranch) return false;
    if (activeTag && (!Array.isArray(n.tags) || !n.tags.includes(activeTag))) return false;
    if (q && !matchesNodeQuery(n, q)) return false;
    return true;
  });

  listContainer.innerHTML =
    filteredList.length > 0
      ? filteredList.map((n) => renderEnhancedCard(n, nodesMap, activeTag)).join("")
      : renderEmpty(
          q || activeBranch !== "all" || activeTag ? "По фильтрам ничего не найдено" : "Список карт пуст",
          q || activeBranch !== "all" || activeTag
            ? "Попробуй сбросить фильтр ветки, тега или строку поиска."
            : "Создай первую карту кнопкой «+ Карта»."
        );

  // Избранное
  const filteredFavs = q ? favNodes.filter((n) => matchesNodeQuery(n, q)) : favNodes;
  favoritesContainer.innerHTML =
    filteredFavs.length > 0
      ? filteredFavs.map((n) => renderEnhancedCard(n, nodesMap, "")).join("")
      : renderEmpty(
          "В избранном пусто",
          "Нажми на звёздочку у любой карты, чтобы закрепить быстрый доступ к её промтам здесь."
        );

  // Инбокс и выпадашка поиска
  inboxCtrl.render(state);
  globalSearch.refresh();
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
// Управление доской и фильтрами списка
// =========================================================
boardFilterEl.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-filter]");
  if (!btn) return;
  store.setBoardFilter(btn.dataset.filter);
});

listToolbarEl.addEventListener("click", (e) => {
  const branchBtn = e.target.closest("[data-branch-filter]");
  if (branchBtn) {
    store.setListBranchFilter(branchBtn.dataset.branchFilter);
    return;
  }

  const tagBtn = e.target.closest("[data-tag-filter]");
  if (tagBtn) {
    store.setListTagFilter(tagBtn.dataset.tagFilter);
  }
});

btnZoomIn.addEventListener("click", () => boardCanvas.zoomIn());
btnZoomOut.addEventListener("click", () => boardCanvas.zoomOut());
btnFitView.addEventListener("click", () => boardCanvas.fitToView());
btnAutoLayout.addEventListener("click", () => boardCanvas.runAutoLayout());

contentArea.addEventListener("click", (e) => {
  const state = store.getState();
  if (!state.selectedNodeId || state.activeView === "board") return;
  if (
    e.target.closest(".node-card") ||
    e.target.closest(".list-toolbar") ||
    e.target.closest("button") ||
    e.target.closest("input") ||
    e.target.closest("textarea")
  ) {
    return;
  }
  inspector.close();
});

// =========================================================
// Навигация, клики по карточкам Списка и горячие клавиши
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
    const { action, id, nodeId, promptId, tag } = actionBtn.dataset;

    if (action === "locate") {
      await flyToNodeOnBoard(id, false);
    } else if (action === "favorite") {
      await store.toggleFavorite(id);
    } else if (action === "add-child") {
      openCreateModal(id);
    } else if (action === "delete") {
      await confirmAndDeleteNode(id);
    } else if (action === "filter-tag") {
      store.setView("list");
      store.setListTagFilter(tag);
    } else if (action === "quick-copy-prompt") {
      const node = store.getState().nodes.find((n) => n.id === nodeId);
      const prompt = node?.prompts?.find((p) => p.id === promptId);
      const body = (prompt?.body || "").trim();
      if (!body) {
        showToast("Текст промта пуст");
        return;
      }
      const ok = await copyText(body);
      const label = (prompt.title || "").trim() || "Промт";
      const hasVars = /\{\{.+?\}\}/.test(body);
      showToast(
        ok
          ? hasVars
            ? `«${label}» скопирован (есть {{переменные}})`
            : `«${label}» скопирован`
          : "Не удалось скопировать"
      );
    }
    return;
  }

  const card = e.target.closest(".node-card");
  if (card) {
    store.setSelectedNode(card.dataset.nodeId);
  }
});

document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    searchInput.focus();
    searchInput.select();
  } else if (e.key === "Escape") {
    if (!modalCreate.classList.contains("hidden")) {
      closeCreateModal();
    } else if (inboxCtrl.isMoveModalOpen()) {
      inboxCtrl.closeMoveModal();
    } else if (store.getState().selectedNodeId) {
      inspector.close();
    }
  }
});

// =========================================================
// Регистрация Service Worker и кнопка установки PWA (Этап 6)
// =========================================================
function initPwa() {
  const isStandalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true;

  if (pwaDisplayMode) {
    pwaDisplayMode.textContent = isStandalone ? "Установлено (PWA)" : "Браузер";
  }

  // Перехватываем системное предложение установки PWA, чтобы показать нашу кнопку в Настройках
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    if (btnInstallPwa && !isStandalone) {
      btnInstallPwa.classList.remove("hidden");
    }
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    if (btnInstallPwa) btnInstallPwa.classList.add("hidden");
    if (pwaDisplayMode) pwaDisplayMode.textContent = "Установлено (PWA)";
    showToast("Приложение установлено!");
  });

  if (btnInstallPwa) {
    btnInstallPwa.addEventListener("click", async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      const { outcome } = await deferredInstallPrompt.userChoice;
      if (outcome === "accepted") {
        btnInstallPwa.classList.add("hidden");
      }
      deferredInstallPrompt = null;
    });
  }

  // Регистрируем Service Worker для офлайн-работы
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", async () => {
      try {
        const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
        if (pwaSwStatus) {
          pwaSwStatus.textContent = reg.active ? "Активен (готов к офлайну)" : "Кэшируется...";
        }
        reg.addEventListener("updatefound", () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener("statechange", () => {
            if (worker.state === "activated" && pwaSwStatus) {
              pwaSwStatus.textContent = "Активен (готов к офлайну)";
            }
          });
        });
      } catch (err) {
        console.error("Ошибка регистрации Service Worker:", err);
        if (pwaSwStatus) pwaSwStatus.textContent = "Ошибка кэша";
      }
    });
  } else if (pwaSwStatus) {
    pwaSwStatus.textContent = "Не поддерживается";
  }
}

initPwa();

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
  settingsCtrl.stopSync();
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
    settingsCtrl.startSync(user.uid);
  } else {
    settingsCtrl.stopSync();
    store.stopSync();
    appShell.classList.add("hidden");
    authView.classList.remove("hidden");
  }
});
