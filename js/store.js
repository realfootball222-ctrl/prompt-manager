import {
  subscribeNodes,
  subscribeInbox,
  saveNodeDoc,
  deleteNodeDoc,
  saveInboxDoc,
  deleteInboxDoc
} from "./firebase.js";

// Генерация уникального ID для карт, промтов, заметок, правок и черновиков
export function generateId(prefix = "node") {
  const rand =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

// Единый геттер списка правок карты с автомиграцией старого поля checklist
export function getNodeRevisions(node) {
  if (!node) return [];

  if (Array.isArray(node.revisions)) {
    return node.revisions.map((r) => ({
      id: typeof r.id === "string" && r.id ? r.id : generateId("rev"),
      text: typeof r.text === "string" ? r.text : "",
      details: typeof r.details === "string" ? r.details : "",
      done: Boolean(r.done),
      urgent: Boolean(r.urgent),
      createdAt: Number.isFinite(Number(r.createdAt)) ? Number(r.createdAt) : 0
    }));
  }

  // Безопасный перенос пунктов из старого чек-листа, если revisions ещё не сохранялись
  if (Array.isArray(node.checklist) && node.checklist.length > 0) {
    return node.checklist.map((c) => ({
      id: typeof c.id === "string" && c.id ? c.id : generateId("rev"),
      text: typeof c.text === "string" ? c.text : "",
      details: "",
      done: Boolean(c.done),
      urgent: false,
      createdAt: 0
    }));
  }

  return [];
}

// Краткая сводка по правкам карты для бейджей на Доске, в Списке и шторке
export function getRevisionStats(node) {
  const list = getNodeRevisions(node);
  const total = list.length;
  let done = 0;
  let urgentOpen = 0;

  for (const item of list) {
    if (item.done) {
      done += 1;
    } else if (item.urgent) {
      urgentOpen += 1;
    }
  }

  return {
    total,
    done,
    open: total - done,
    urgentOpen
  };
}

// Стартовый экран: на S25 Ultra сразу «Список», на ноуте — «Доска»
function getDefaultView() {
  return window.innerWidth <= 768 ? "list" : "board";
}

// Единое состояние приложения в памяти
const state = {
  user: null,
  activeView: getDefaultView(),
  boardFilter: "all", // all | prompts | notes | revisions
  listBranchFilter: "all", // all | rootNodeId
  listTagFilter: "", // "" | tagName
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

  setListBranchFilter(rootId) {
    state.listBranchFilter = rootId || "all";
    notify();
  },

  setListTagFilter(tag) {
    state.listTagFilter = state.listTagFilter === tag ? "" : tag;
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
    state.listBranchFilter = "all";
    state.listTagFilter = "";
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
      const offsetStep = 264;
      const spread =
        siblingIndex === 0
          ? 0
          : Math.ceil(siblingIndex / 2) * offsetStep * (siblingIndex % 2 === 1 ? 1 : -1);
      position = {
        x: Math.round((parent.position?.x ?? 200) + spread),
        y: Math.round((parent.position?.y ?? 100) + 180)
      };
    } else {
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
      notes: [],
      revisions: [],
      createdAt: now,
      updatedAt: now
    };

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
    existing.position = rounded;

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

  // Автоматически разворачиваем свёрнутых предков, чтобы дочерняя карта стала видна на доске
  async expandAncestors(nodeId) {
    if (!state.user) return false;
    const map = new Map(state.nodes.map((n) => [n.id, n]));
    const visited = new Set([nodeId]);
    let cur = map.get(nodeId);
    const toExpand = [];

    while (cur && cur.parentId && !visited.has(cur.parentId)) {
      visited.add(cur.parentId);
      const parent = map.get(cur.parentId);
      if (!parent) break;
      if (parent.isCollapsed) {
        parent.isCollapsed = false;
        toExpand.push(parent.id);
      }
      cur = parent;
    }

    if (toExpand.length === 0) return false;

    notify();
    const now = Date.now();
    await Promise.all(
      toExpand.map((id) =>
        saveNodeDoc(state.user.uid, { id, isCollapsed: false, updatedAt: now })
      )
    );
    return true;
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
  },

  // =========================================================
  // Операции с Инбоксом (быстрые черновики вне дерева)
  // =========================================================
  async createInboxItem({ title = "", body = "" }) {
    if (!state.user) return null;
    const cleanTitle = title.trim();
    const cleanBody = body.trim();
    if (!cleanTitle && !cleanBody) return null;

    const now = Date.now();
    const item = {
      id: generateId("inb"),
      title: cleanTitle || "Быстрая заметка",
      body: cleanBody,
      createdAt: now,
      updatedAt: now
    };

    await saveInboxDoc(state.user.uid, item);
    return item;
  },

  async updateInboxItem(itemId, patch) {
    if (!state.user) return;
    const existing = state.inbox.find((i) => i.id === itemId);
    if (!existing) return;

    await saveInboxDoc(state.user.uid, {
      ...existing,
      ...patch,
      updatedAt: Date.now()
    });
  },

  async removeInboxItem(itemId) {
    if (!state.user) return;
    await deleteInboxDoc(state.user.uid, itemId);
  },

  // Перенос черновика из Инбокса в выбранную карту (как промт, заметку или правку)
  async moveInboxToNode(inboxId, targetNodeId, kind = "prompt") {
    if (!state.user) return false;
    const draftItem = state.inbox.find((i) => i.id === inboxId);
    const targetNode = state.nodes.find((n) => n.id === targetNodeId);
    if (!draftItem || !targetNode) return false;

    const now = Date.now();

    if (kind === "revision") {
      const existingRevs = getNodeRevisions(targetNode);
      const revEntry = {
        id: generateId("rev"),
        text: (draftItem.title || "").trim() || (draftItem.body || "").trim().slice(0, 120) || "Правка из Инбокса",
        details: (draftItem.body || "").trim(),
        done: false,
        urgent: false,
        createdAt: now
      };

      await saveNodeDoc(state.user.uid, {
        ...targetNode,
        revisions: [...existingRevs, revEntry],
        checklist: [],
        defaultTab: "revisions",
        updatedAt: now
      });

      await deleteInboxDoc(state.user.uid, inboxId);
      return true;
    }

    const isPrompt = kind === "prompt";
    const fieldKey = isPrompt ? "prompts" : "notes";
    const existingList = Array.isArray(targetNode[fieldKey]) ? targetNode[fieldKey] : [];

    const entry = {
      id: generateId(isPrompt ? "p" : "n"),
      title: (draftItem.title || "").trim() || (isPrompt ? "Из Инбокса" : "Заметка из Инбокса"),
      body: (draftItem.body || "").trim()
    };

    await saveNodeDoc(state.user.uid, {
      ...targetNode,
      [fieldKey]: [...existingList, entry],
      defaultTab: isPrompt ? "prompts" : "notes",
      updatedAt: now
    });

    await deleteInboxDoc(state.user.uid, inboxId);
    return true;
  }
};
