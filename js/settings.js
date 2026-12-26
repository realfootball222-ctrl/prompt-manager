// Модуль Настроек и бэкапа JSON:
// выбор акцентного цвета, привязка карт к сетке, стиль линий доски,
// синхронизация настроек в users/{uid}/meta/config и Экспорт / Импорт всей базы (с поддержкой правок)

import {
  doc,
  setDoc,
  onSnapshot
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { db, saveNodeDoc, saveInboxDoc } from "./firebase.js";
import { generateId, getNodeRevisions } from "./store.js";

const STORAGE_KEY = "prompt_ai_user_config_v1";

export const ACCENT_PRESETS = [
  { id: "amber", name: "Янтарный", hex: "#f59e0b", hover: "#fbbf24", soft: "rgba(245, 158, 11, 0.14)" },
  { id: "blue", name: "Синий", hex: "#3b82f6", hover: "#60a5fa", soft: "rgba(59, 130, 246, 0.15)" },
  { id: "purple", name: "Фиолетовый", hex: "#a855f7", hover: "#c084fc", soft: "rgba(168, 85, 247, 0.15)" },
  { id: "emerald", name: "Изумрудный", hex: "#10b981", hover: "#34d399", soft: "rgba(16, 185, 129, 0.15)" },
  { id: "coral", name: "Коралловый", hex: "#f43f5e", hover: "#fb7185", soft: "rgba(244, 63, 94, 0.15)" },
  { id: "cyan", name: "Бирюзовый", hex: "#06b6d4", hover: "#22d3ee", soft: "rgba(6, 182, 212, 0.15)" }
];

const DEFAULT_CONFIG = {
  accent: "#f59e0b",
  snapToGrid: true,
  edgeStyle: "dashed" // dashed | solid
};

function readLocalConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function writeLocalConfig(cfg) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // Игнорируем ограничения приватного режима браузера
  }
}

// Применяем выбранный акцентный цвет к CSS-переменным страницы
export function applyThemeAccent(hex) {
  const preset = ACCENT_PRESETS.find((p) => p.hex === hex) || ACCENT_PRESETS[0];
  const root = document.documentElement.style;
  root.setProperty("--accent", preset.hex);
  root.setProperty("--accent-hover", preset.hover);
  root.setProperty("--accent-soft", preset.soft);
}

// Проверка и нормализация структуры импортируемой карты (с конвертацией старого checklist -> revisions)
function normalizeImportedNode(raw) {
  const now = Date.now();
  const validTabs = ["prompts", "notes", "revisions"];

  let revisions = [];
  if (Array.isArray(raw.revisions)) {
    revisions = raw.revisions.map((r) => ({
      id: typeof r.id === "string" && r.id ? r.id : generateId("rev"),
      text: typeof r.text === "string" ? r.text : "",
      details: typeof r.details === "string" ? r.details : "",
      done: Boolean(r.done),
      urgent: Boolean(r.urgent),
      createdAt: Number.isFinite(Number(r.createdAt)) ? Number(r.createdAt) : now
    }));
  } else if (Array.isArray(raw.checklist)) {
    revisions = raw.checklist.map((c) => ({
      id: typeof c.id === "string" && c.id ? c.id : generateId("rev"),
      text: typeof c.text === "string" ? c.text : "",
      details: "",
      done: Boolean(c.done),
      urgent: false,
      createdAt: now
    }));
  }

  return {
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : generateId("node"),
    parentId: typeof raw.parentId === "string" && raw.parentId.trim() ? raw.parentId.trim() : null,
    title: typeof raw.title === "string" && raw.title.trim() ? raw.title.trim().slice(0, 80) : "Без названия",
    color: typeof raw.color === "string" && raw.color.startsWith("#") ? raw.color : "#f59e0b",
    icon: typeof raw.icon === "string" ? raw.icon : "folder",
    tags: Array.isArray(raw.tags) ? raw.tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean) : [],
    isFavorite: Boolean(raw.isFavorite),
    isCollapsed: Boolean(raw.isCollapsed),
    position: {
      x: Number.isFinite(Number(raw.position?.x)) ? Math.round(Number(raw.position.x)) : 180,
      y: Number.isFinite(Number(raw.position?.y)) ? Math.round(Number(raw.position.y)) : 100
    },
    defaultTab: validTabs.includes(raw.defaultTab) ? raw.defaultTab : "prompts",
    prompts: Array.isArray(raw.prompts)
      ? raw.prompts.map((p) => ({
          id: typeof p.id === "string" && p.id ? p.id : generateId("p"),
          title: typeof p.title === "string" ? p.title : "",
          body: typeof p.body === "string" ? p.body : ""
        }))
      : [],
    statusNote: typeof raw.statusNote === "string" ? raw.statusNote : "",
    notes: Array.isArray(raw.notes)
      ? raw.notes.map((n) => ({
          id: typeof n.id === "string" && n.id ? n.id : generateId("n"),
          title: typeof n.title === "string" ? n.title : "",
          body: typeof n.body === "string" ? n.body : ""
        }))
      : [],
    revisions,
    checklist: [],
    createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : now,
    updatedAt: now
  };
}

function normalizeImportedInbox(raw) {
  const now = Date.now();
  return {
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : generateId("inb"),
    title: typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : "Быстрая заметка",
    body: typeof raw.body === "string" ? raw.body : "",
    createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : now,
    updatedAt: now
  };
}

export function createSettingsController({
  accentPickerEl,
  snapToggleEl,
  edgeStyleSwitchEl,
  btnExportEl,
  btnImportEl,
  fileImportInputEl,
  getState,
  onConfigChange,
  onToast
}) {
  let config = readLocalConfig();
  let currentUid = null;
  let unsubConfig = null;

  applyThemeAccent(config.accent);

  function renderControls() {
    if (accentPickerEl) {
      accentPickerEl.innerHTML = ACCENT_PRESETS.map(
        (preset) => `
        <button
          class="accent-swatch ${config.accent === preset.hex ? "active" : ""}"
          type="button"
          data-accent-hex="${preset.hex}"
          style="--swatch: ${preset.hex}"
          title="${preset.name}"
          aria-label="${preset.name}"
        ></button>
      `
      ).join("");
    }

    if (snapToggleEl) {
      snapToggleEl.checked = Boolean(config.snapToGrid);
    }

    if (edgeStyleSwitchEl) {
      edgeStyleSwitchEl.querySelectorAll("[data-edge-style]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.edgeStyle === config.edgeStyle);
      });
    }
  }

  async function updateConfig(patch) {
    config = { ...config, ...patch };
    writeLocalConfig(config);
    applyThemeAccent(config.accent);
    renderControls();

    if (onConfigChange) onConfigChange(config);

    if (currentUid) {
      try {
        const ref = doc(db, "users", currentUid, "meta", "config");
        await setDoc(ref, { ...config, updatedAt: Date.now() }, { merge: true });
      } catch (err) {
        console.error("Ошибка сохранения настроек:", err);
      }
    }
  }

  // Экспорт всей базы (карты с правками + инбокс + настройки) в файл JSON
  function exportBackup() {
    const { nodes, inbox } = getState();
    const preparedNodes = (nodes || []).map((n) => ({
      ...n,
      revisions: getNodeRevisions(n)
    }));

    const payload = {
      app: "prompt-manager",
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      config,
      nodes: preparedNodes,
      inbox: inbox || []
    };

    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);

    const dateStamp = new Date().toISOString().slice(0, 10);
    const link = document.createElement("a");
    link.href = url;
    link.download = `prompt-manager-backup-${dateStamp}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    onToast(`Бэкап сохранён: ${payload.nodes.length} карт, ${payload.inbox.length} в Инбоксе`);
  }

  // Импорт бэкапа JSON (безопасное слияние)
  async function handleImportFile(file) {
    if (!file || !currentUid) return;

    let parsed;
    try {
      const text = await file.text();
      parsed = JSON.parse(text);
    } catch {
      onToast("Файл повреждён или не является JSON");
      return;
    }

    const rawNodes = Array.isArray(parsed?.nodes) ? parsed.nodes : [];
    const rawInbox = Array.isArray(parsed?.inbox) ? parsed.inbox : [];

    if (rawNodes.length === 0 && rawInbox.length === 0) {
      onToast("В выбранном файле нет карт или заметок Инбокса");
      return;
    }

    const ok = window.confirm(
      `Импортировать ${rawNodes.length} карт и ${rawInbox.length} заметок Инбокса?\n\nКарты с совпадающими ID обновятся, остальные твои данные останутся нетронутыми.`
    );
    if (!ok) return;

    try {
      btnImportEl.disabled = true;
      onToast("Импортируем данные в облако...");

      const normalizedNodes = rawNodes.map(normalizeImportedNode);
      const normalizedInbox = rawInbox.map(normalizeImportedInbox);

      const allWrites = [
        ...normalizedNodes.map((n) => () => saveNodeDoc(currentUid, n)),
        ...normalizedInbox.map((i) => () => saveInboxDoc(currentUid, i))
      ];

      const CHUNK = 15;
      for (let i = 0; i < allWrites.length; i += CHUNK) {
        await Promise.all(allWrites.slice(i, i + CHUNK).map((fn) => fn()));
      }

      if (parsed.config && typeof parsed.config === "object") {
        await updateConfig({
          accent: parsed.config.accent || config.accent,
          snapToGrid:
            typeof parsed.config.snapToGrid === "boolean"
              ? parsed.config.snapToGrid
              : config.snapToGrid,
          edgeStyle: parsed.config.edgeStyle === "solid" ? "solid" : "dashed"
        });
      }

      onToast(`Импорт готов: ${normalizedNodes.length} карт и ${normalizedInbox.length} в Инбоксе`);
    } catch (err) {
      console.error("Ошибка импорта JSON:", err);
      onToast("Ошибка при импорте бэкапа");
    } finally {
      btnImportEl.disabled = false;
      fileImportInputEl.value = "";
    }
  }

  if (accentPickerEl) {
    accentPickerEl.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-accent-hex]");
      if (!btn) return;
      updateConfig({ accent: btn.dataset.accentHex });
      onToast("Акцентный цвет обновлён");
    });
  }

  if (snapToggleEl) {
    snapToggleEl.addEventListener("change", () => {
      updateConfig({ snapToGrid: snapToggleEl.checked });
      onToast(snapToggleEl.checked ? "Привязка к сетке включена" : "Свободное перемещение карт");
    });
  }

  if (edgeStyleSwitchEl) {
    edgeStyleSwitchEl.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-edge-style]");
      if (!btn) return;
      updateConfig({ edgeStyle: btn.dataset.edgeStyle });
    });
  }

  if (btnExportEl) {
    btnExportEl.addEventListener("click", exportBackup);
  }

  if (btnImportEl && fileImportInputEl) {
    btnImportEl.addEventListener("click", () => fileImportInputEl.click());
    fileImportInputEl.addEventListener("change", () => {
      const file = fileImportInputEl.files?.[0];
      if (file) handleImportFile(file);
    });
  }

  renderControls();

  return {
    getConfig() {
      return config;
    },

    startSync(uid) {
      this.stopSync();
      currentUid = uid;
      const ref = doc(db, "users", uid, "meta", "config");

      unsubConfig = onSnapshot(
        ref,
        (snap) => {
          if (!snap.exists()) return;
          const remote = snap.data();
          config = {
            ...DEFAULT_CONFIG,
            accent: remote.accent || config.accent,
            snapToGrid:
              typeof remote.snapToGrid === "boolean" ? remote.snapToGrid : config.snapToGrid,
            edgeStyle: remote.edgeStyle === "solid" ? "solid" : "dashed"
          };
          writeLocalConfig(config);
          applyThemeAccent(config.accent);
          renderControls();
          if (onConfigChange) onConfigChange(config);
        },
        (err) => {
          console.error("Ошибка подписки на meta/config:", err);
        }
      );
    },

    stopSync() {
      if (unsubConfig) {
        unsubConfig();
        unsubConfig = null;
      }
      currentUid = null;
    }
  };
}
