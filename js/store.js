import {
  subscribeNodes,
  subscribeInbox,
  saveNodeDoc,
  deleteNodeDoc
} from "./firebase.js";

// Генерация уникального ID для карт, промтов и заметок
export function generateId(prefix = "node") {
  const rand =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

// Стартовый экран: на S25 Ultra сразу «Список», на ноуте — «Доска»
function getDefaultView() {
  return window.innerWidth <= 768 ? "list" : "board";
}

// Единое состояние приложения в памяти
const state = {
  user: null,
  activeView: getDefaultView(),
  nodes: [],
  inbox: [],
  searchQuery: "",
  selectedNodeId: null,
  syncStatus: "pending", // pending | ok | saving | offline | err
  syncLabel: "Подключение..."
};

const listeners = new Set();
let unsubNodes = null;
let unsubInbox = null;
let lastMeta = { fromCache: true, hasPendingWrites: false };

// Оповестить интерфейс об изменении состояния
function notify() {
  listeners.forEach((fn) => fn(state));
}

// Расчёт актуального статуса синхронизации с учётом сети и кэша Firestore
function refreshSyncBadge() {
  if (!navigator.onLine) {
    state.syncStatus = "offline";
    state.syncLabel = "Офлайн (кэш)";
  } else if (lastMeta.hasPendingWrites) {
    state.syncStatus = "saving";
    state.syncLabel = "Сохранение...";
  } else if (lastMeta.fromCache) {
    state.syncStatus = "pending";
    state.syncLabel = "Синхронизация...";
  } else {
    state.syncStatus = "ok";
    state.syncLabel = "Синхронизация: OK";
  }
  notify();
}

window.addEventListener("online", refreshSyncBadge);
window.addEventListener("offline", refreshSyncBadge);

export const store = {
  getState() {
    return state;
  },

  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  setView(view) {
    state.activeView = view;
    notify();
  },

  setSearchQuery(query) {
    state.searchQuery = query.trim().toLowerCase();
    notify();
  },

  // Запуск живой синхронизации после входа в Google
  startSync(user) {
    this.stopSync();
    state.user = user;
    state.syncStatus = "pending";
    state.syncLabel = "Загрузка базы...";
    notify();

    unsubNodes = subscribeNodes(
      user.uid,
      ({ items, fromCache, hasPendingWrites }) => {
        state.nodes = items;
        lastMeta = { fromCache, hasPendingWrites };
        refreshSyncBadge();
      },
      (err) => {
        console.error("Ошибка подписки на nodes:", err);
        state.syncStatus = "err";
        state.syncLabel =
          err.code === "permission-denied"
            ? "Доступ запрещён (Rules)"
            : "Ошибка синхронизации";
        notify();
      }
    );

    unsubInbox = subscribeInbox(
      user.uid,
      (items) => {
        state.inbox = items;
        notify();
      },
      (err) => {
        console.error("Ошибка подписки на inbox:", err);
      }
    );
  },

  // Очистка подписок при выходе из аккаунта
  stopSync() {
    if (unsubNodes) {
      unsubNodes();
      unsubNodes = null;
    }
    if (unsubInbox) {
      unsubInbox();
      unsubInbox = null;
    }
    state.user = null;
    state.nodes = [];
    state.inbox = [];
    state.selectedNodeId = null;
    state.searchQuery = "";
    notify();
  },

  // Создание новой карты по утверждённой схеме данных
  async createNode({ title, color = "#f59e0b", parentId = null }) {
    if (!state.user) return null;

    // Рассчитываем стартовые координаты для будущего графа, чтобы карты не ложились в одну точку
    const parent = parentId ? state.nodes.find((n) => n.id === parentId) : null;
    const siblingCount = state.nodes.filter((n) => (n.parentId || null) === parentId).length;
    const position = parent
      ? {
          x: (parent.position?.x || 120) + (siblingCount - 1) * 240,
          y: (parent.position?.y || 120) + 170
        }
      : {
          x: 140 + siblingCount * 260,
          y: 100
        };

    const now = Date.now();
    const newNode = {
      id: generateId("node"),
      parentId: parentId || null,
      title: title.trim(),
      color,
      icon: "folder",
      tags: [],
      isFavorite: false,
      isCollapsed: false,
      position,
      defaultTab: "prompts",
      prompts: [],
      statusNote: "",
      checklist: [],
      notes: [],
      createdAt: now,
      updatedAt: now
    };

    await saveNodeDoc(state.user.uid, newNode);
    return newNode;
  },

  // Частичное обновление существующей карты
  async updateNode(nodeId, patch) {
    if (!state.user) return;
    const existing = state.nodes.find((n) => n.id === nodeId);
    if (!existing) return;

    const updated = {
      ...existing,
      ...patch,
      updatedAt: Date.now()
    };

    await saveNodeDoc(state.user.uid, updated);
  },

  // Переключение звёздочки «Избранное»
  async toggleFavorite(nodeId) {
    const existing = state.nodes.find((n) => n.id === nodeId);
    if (!existing) return;
    await this.updateNode(nodeId, { isFavorite: !existing.isFavorite });
  },

  // Безопасное удаление карты (дочерние карты не теряются, а перепривязываются к родителю выше)
  async removeNode(nodeId) {
    if (!state.user) return;
    const target = state.nodes.find((n) => n.id === nodeId);
    if (!target) return;

    const children = state.nodes.filter((n) => n.parentId === nodeId);
    for (const child of children) {
      await saveNodeDoc(state.user.uid, {
        ...child,
        parentId: target.parentId || null,
        updatedAt: Date.now()
      });
    }

    await deleteNodeDoc(state.user.uid, nodeId);
  }
};
