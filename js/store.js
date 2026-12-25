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
  boardFilter: "all", // all | prompts | notes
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

function notify() {
  listeners.forEach((fn) => fn(state));
}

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

  setBoardFilter(filter) {
    state.boardFilter = filter;
    notify();
  },

  setSearchQuery(query) {
    state.searchQuery = query.trim().toLowerCase();
    notify();
  },

  setSelectedNode(nodeId) {
    state.selectedNodeId = nodeId;
    notify();
  },

  // Запуск живой синхронизации после входа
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

  // Создание новой карты с аккуратным позиционированием относительно родителя
  async createNode({ title, color = "#f59e0b", parentId = null }) {
    if (!state.user) return null;

    const parent = parentId ? state.nodes.find((n) => n.id === parentId) : null;
    const siblings = state.nodes.filter((n) => (n.parentId || null) === parentId);
    const siblingIndex = siblings.length;

    let position;
    if (parent) {
      // Ставим дочерние карты веером под родителем
      const offsetStep = 264;
      const spread = siblingIndex === 0 ? 0 : Math.ceil(siblingIndex / 2) * offsetStep * (siblingIndex % 2 === 1 ? 1 : -1);
      position = {
        x: Math.round((parent.position?.x ?? 200) + spread),
        y: Math.round((parent.position?.y ?? 100) + 180)
      };
    } else {
      // Корневые карты ставим в ряд сверху
      const maxX = siblings.reduce((acc, n) => Math.max(acc, n.position?.x ?? 0), -180);
      position = {
        x: siblings.length === 0 ? 220 : Math.round(maxX + 300),
        y: 80
      };
    }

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

    // Если родитель был свёрнут — автоматически раскрываем ветку, чтобы новая карта была видна
    if (parent && parent.isCollapsed) {
      await this.updateNode(parent.id, { isCollapsed: false });
    }

    await saveNodeDoc(state.user.uid, newNode);
    return newNode;
  },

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

  // Быстрое сохранение новых координат карты после перетаскивания на доске
  async updateNodePosition(nodeId, position) {
    if (!state.user) return;
    const existing = state.nodes.find((n) => n.id === nodeId);
    if (!existing) return;

    const rounded = { x: Math.round(position.x), y: Math.round(position.y) };
    existing.position = rounded; // Сразу фиксируем локально, чтобы не было рывка до ответа сервера

    await saveNodeDoc(state.user.uid, {
      id: nodeId,
      position: rounded,
      updatedAt: Date.now()
    });
  },

  // Пакетное обновление координат после автовыравнивания дерева
  async batchUpdatePositions(positionMap) {
    if (!state.user) return;
    const now = Date.now();
    const tasks = [];

    for (const [nodeId, pos] of positionMap.entries()) {
      const existing = state.nodes.find((n) => n.id === nodeId);
      if (!existing) continue;

      const rounded = { x: Math.round(pos.x), y: Math.round(pos.y) };
      existing.position = rounded;
      tasks.push(
        saveNodeDoc(state.user.uid, {
          id: nodeId,
          position: rounded,
          updatedAt: now
        })
      );
    }

    await Promise.all(tasks);
  },

  async toggleFavorite(nodeId) {
    const existing = state.nodes.find((n) => n.id === nodeId);
    if (!existing) return;
    await this.updateNode(nodeId, { isFavorite: !existing.isFavorite });
  },

  async toggleCollapse(nodeId) {
    const existing = state.nodes.find((n) => n.id === nodeId);
    if (!existing) return;
    await this.updateNode(nodeId, { isCollapsed: !existing.isCollapsed });
  },

  // Удаление карты (дочерние не теряются, а поднимаются к родителю выше)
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
