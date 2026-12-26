// Движок бесконечной нодовой доски: панорамирование, зум (мышь + мультитач),
// перетаскивание нод с привязкой к сетке 24px, пунктирные/сплошные связи Безье,
// сворачивание веток, автовыравнивание, фокус камеры и режимы бейджей (включая «Правки»)

import { getNodeRevisions, getRevisionStats } from "./store.js";

const NODE_WIDTH = 228;
const NODE_HEIGHT_EST = 112;
const GRID_STEP = 24;
const MIN_ZOOM = 0.3;
const MAX_ZOOM = 2.0;

function escapeHtml(str = "") {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function matchesSearch(node, query) {
  if (!query) return true;
  if ((node.title || "").toLowerCase().includes(query)) return true;
  if ((node.statusNote || "").toLowerCase().includes(query)) return true;
  if (Array.isArray(node.tags) && node.tags.some((t) => t.toLowerCase().includes(query))) return true;
  if (Array.isArray(node.prompts) && node.prompts.some((p) => `${p.title} ${p.body}`.toLowerCase().includes(query))) return true;
  if (Array.isArray(node.notes) && node.notes.some((n) => `${n.title} ${n.body}`.toLowerCase().includes(query))) return true;
  const revisions = getNodeRevisions(node);
  if (revisions.some((r) => `${r.text} ${r.details}`.toLowerCase().includes(query))) return true;
  return false;
}

// Формирует чистый набор бейджей на ноде в зависимости от режима доски (Все | Промты | Заметки | Правки)
function renderNodeBadges(node, mode) {
  const promptsCount = Array.isArray(node.prompts) ? node.prompts.length : 0;
  const notesCount = Array.isArray(node.notes) ? node.notes.length : 0;
  const hasStatus = Boolean((node.statusNote || "").trim());
  const revStats = getRevisionStats(node);

  if (mode === "prompts") {
    return `
      <span class="mini-badge ${promptsCount > 0 ? "mini-badge-prompt" : "mini-badge-zero"}">
        &lt;/&gt; Промты: ${promptsCount}
      </span>
    `;
  }

  if (mode === "notes") {
    return `
      <span class="mini-badge ${notesCount > 0 ? "mini-badge-note" : "mini-badge-zero"}">
        Заметки: ${notesCount}
      </span>
      ${hasStatus ? `<span class="mini-badge mini-badge-status">Статус</span>` : ""}
    `;
  }

  if (mode === "revisions") {
    if (revStats.total === 0) {
      return `<span class="mini-badge mini-badge-zero">Правки: 0</span>`;
    }
    if (revStats.open === 0) {
      return `<span class="mini-badge mini-badge-rev-done">Правки: ${revStats.done}/${revStats.total} ✓</span>`;
    }
    if (revStats.urgentOpen > 0) {
      return `
        <span class="mini-badge mini-badge-rev-urgent">! Срочно: ${revStats.urgentOpen}</span>
        <span class="mini-badge mini-badge-rev">Откр: ${revStats.open}/${revStats.total}</span>
      `;
    }
    return `
      <span class="mini-badge mini-badge-rev">Правки: ${revStats.done}/${revStats.total}</span>
    `;
  }

  // Режим «Все»: компактная сводка по промтам, правкам и заметкам
  let revBadge = `<span class="mini-badge mini-badge-zero">Пр: 0</span>`;
  if (revStats.total > 0) {
    if (revStats.open === 0) {
      revBadge = `<span class="mini-badge mini-badge-rev-done">Пр: ${revStats.done}/${revStats.total} ✓</span>`;
    } else if (revStats.urgentOpen > 0) {
      revBadge = `<span class="mini-badge mini-badge-rev-urgent">! Пр: ${revStats.done}/${revStats.total}</span>`;
    } else {
      revBadge = `<span class="mini-badge mini-badge-rev">Пр: ${revStats.done}/${revStats.total}</span>`;
    }
  }

  return `
    <span class="mini-badge ${promptsCount > 0 ? "mini-badge-prompt" : "mini-badge-zero"}">&lt;/&gt; ${promptsCount}</span>
    ${revBadge}
    ${notesCount > 0 ? `<span class="mini-badge mini-badge-note">Зам: ${notesCount}</span>` : ""}
  `;
}

export function createBoardCanvas({
  viewport,
  world,
  edgesSvg,
  nodesLayer,
  emptyOverlay,
  zoomLabel,
  onSelectNode,
  onCanvasClick,
  onAddChild,
  onToggleFavorite,
  onToggleCollapse,
  onDeleteNode,
  onMoveNodeEnd,
  onAutoLayout
}) {
  const camera = { x: 80, y: 60, zoom: 1 };

  // Настройки поведения доски из модуля Настроек
  let snapToGrid = true;
  let edgeStyle = "dashed"; // dashed | solid

  let currentNodes = [];
  let currentFilter = "all";
  let currentSearch = "";
  let selectedId = null;

  const nodeEls = new Map();
  let visibleNodeIds = new Set();
  let hasInitialFit = false;

  const activePointers = new Map();
  let dragState = null;
  let pinchState = null;

  function applyCamera() {
    world.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`;

    const gridStep = GRID_STEP * camera.zoom;
    viewport.style.backgroundSize = `${gridStep}px ${gridStep}px`;
    viewport.style.backgroundPosition = `${camera.x}px ${camera.y}px`;

    if (zoomLabel) {
      zoomLabel.textContent = `${Math.round(camera.zoom * 100)}%`;
    }
  }

  function zoomAt(targetZoom, screenX, screenY) {
    world.classList.remove("is-smooth-cam");
    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, targetZoom));
    const rect = viewport.getBoundingClientRect();
    const px = screenX - rect.left;
    const py = screenY - rect.top;

    const worldX = (px - camera.x) / camera.zoom;
    const worldY = (py - camera.y) / camera.zoom;

    camera.zoom = clamped;
    camera.x = px - worldX * camera.zoom;
    camera.y = py - worldY * camera.zoom;
    applyCamera();
  }

  function analyzeHierarchy(nodes) {
    const map = new Map(nodes.map((n) => [n.id, n]));
    const childrenMap = new Map();

    for (const node of nodes) {
      const pid = node.parentId && map.has(node.parentId) ? node.parentId : null;
      if (!childrenMap.has(pid)) childrenMap.set(pid, []);
      childrenMap.get(pid).push(node);
    }

    for (const list of childrenMap.values()) {
      list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    }

    const descendantsCount = new Map();
    function countDesc(nodeId, visited = new Set()) {
      if (visited.has(nodeId)) return 0;
      visited.add(nodeId);
      const kids = childrenMap.get(nodeId) || [];
      let total = kids.length;
      for (const kid of kids) {
        total += countDesc(kid.id, visited);
      }
      descendantsCount.set(nodeId, total);
      return total;
    }
    for (const node of nodes) {
      if (!descendantsCount.has(node.id)) countDesc(node.id);
    }

    const hiddenIds = new Set();
    function markHidden(nodeId, visited = new Set()) {
      if (visited.has(nodeId)) return;
      visited.add(nodeId);
      const kids = childrenMap.get(nodeId) || [];
      for (const kid of kids) {
        hiddenIds.add(kid.id);
        markHidden(kid.id, visited);
      }
    }
    for (const node of nodes) {
      if (node.isCollapsed) markHidden(node.id);
    }

    return { map, childrenMap, descendantsCount, hiddenIds };
  }

  function renderEdges() {
    const nodesMap = new Map(currentNodes.map((n) => [n.id, n]));
    const paths = [];
    const solidClass = edgeStyle === "solid" ? "is-solid" : "";

    for (const child of currentNodes) {
      if (!visibleNodeIds.has(child.id)) continue;
      if (!child.parentId || !visibleNodeIds.has(child.parentId)) continue;

      const parent = nodesMap.get(child.parentId);
      if (!parent) continue;

      const parentEl = nodeEls.get(parent.id);
      const childEl = nodeEls.get(child.id);
      if (!parentEl || !childEl) continue;

      const px = parseFloat(parentEl.style.left) || 0;
      const py = parseFloat(parentEl.style.top) || 0;
      const pw = parentEl.offsetWidth || NODE_WIDTH;
      const ph = parentEl.offsetHeight || NODE_HEIGHT_EST;

      const cx = parseFloat(childEl.style.left) || 0;
      const cy = parseFloat(childEl.style.top) || 0;
      const cw = childEl.offsetWidth || NODE_WIDTH;

      const x1 = px + pw / 2;
      const y1 = py + ph;
      const x2 = cx + cw / 2;
      const y2 = cy;

      const curveOffset = Math.max(46, Math.abs(y2 - y1) * 0.5);
      const d = `M ${x1} ${y1} C ${x1} ${y1 + curveOffset}, ${x2} ${y2 - curveOffset}, ${x2} ${y2}`;

      const isDimmed =
        parentEl.classList.contains("is-dimmed") && childEl.classList.contains("is-dimmed");
      const strokeColor = child.color || "#f59e0b";

      paths.push(
        `<path class="board-edge-path ${solidClass} ${isDimmed ? "is-dimmed" : ""}" d="${d}" stroke="${escapeHtml(
          strokeColor
        )}" stroke-opacity="0.74" />`
      );
    }

    edgesSvg.innerHTML = paths.join("");
  }

  function render({ nodes, boardFilter, searchQuery, selectedNodeId }) {
    currentNodes = nodes;
    currentFilter = boardFilter || "all";
    currentSearch = searchQuery || "";
    selectedId = selectedNodeId || null;

    if (dragState && dragState.type === "node") return;

    const hasNodes = nodes.length > 0;
    emptyOverlay.classList.toggle("hidden", hasNodes);

    if (!hasNodes) {
      nodesLayer.innerHTML = "";
      edgesSvg.innerHTML = "";
      nodeEls.clear();
      visibleNodeIds.clear();
      return;
    }

    const { map, childrenMap, descendantsCount, hiddenIds } = analyzeHierarchy(nodes);
    visibleNodeIds = new Set();

    const fragment = document.createDocumentFragment();
    nodeEls.clear();

    for (const node of nodes) {
      if (hiddenIds.has(node.id)) continue;
      visibleNodeIds.add(node.id);

      const hasParent = Boolean(node.parentId && map.has(node.parentId));
      const directChildren = childrenMap.get(node.id) || [];
      const totalDesc = descendantsCount.get(node.id) || 0;

      // Приглушаем карты ТОЛЬКО при активном текстовом поиске
      const isSearchMatch = matchesSearch(node, currentSearch);
      const isDimmed = Boolean(currentSearch) && !isSearchMatch;
      const isHighlighted =
        (Boolean(currentSearch) && isSearchMatch) || (selectedId && node.id === selectedId);

      const el = document.createElement("div");
      el.className = "canvas-node";
      if (isDimmed) el.classList.add("is-dimmed");
      if (isHighlighted) el.classList.add("is-highlighted");

      el.dataset.nodeId = node.id;
      el.style.setProperty("--node-color", node.color || "#f59e0b");
      el.style.left = `${node.position?.x ?? 180}px`;
      el.style.top = `${node.position?.y ?? 100}px`;

      el.innerHTML = `
        ${hasParent ? '<span class="node-port node-port-in"></span>' : ""}
        ${directChildren.length > 0 && !node.isCollapsed ? '<span class="node-port node-port-out"></span>' : ""}

        <div class="canvas-node-head">
          <div class="canvas-node-title">${escapeHtml(node.title)}</div>
          <div class="canvas-node-tools">
            <button class="node-mini-btn add-child-btn" type="button" data-node-action="add-child" title="Добавить дочернюю карту">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4">
                <line x1="12" y1="5" x2="12" y2="19"/>
                <line x1="5" y1="12" x2="19" y2="12"/>
              </svg>
            </button>
            <button class="node-mini-btn ${node.isFavorite ? "fav-active" : ""}" type="button" data-node-action="favorite" title="В избранное">
              <svg viewBox="0 0 24 24" fill="${node.isFavorite ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2">
                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>
              </svg>
            </button>
            <button class="node-mini-btn danger-hover" type="button" data-node-action="delete" title="Удалить карту">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polyline points="3 6 5 6 21 6"/>
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
              </svg>
            </button>
          </div>
        </div>

        <div class="canvas-node-badges">
          ${renderNodeBadges(node, currentFilter)}
        </div>

        ${
          totalDesc > 0
            ? `<button class="collapse-pill ${node.isCollapsed ? "is-collapsed" : ""}" type="button" data-node-action="collapse" title="${
                node.isCollapsed ? "Развернуть ветку" : "Свернуть ветку"
              }">${node.isCollapsed ? `+${totalDesc}` : `▾ ${totalDesc}`}</button>`
            : ""
        }
      `;

      nodeEls.set(node.id, el);
      fragment.appendChild(el);
    }

    nodesLayer.innerHTML = "";
    nodesLayer.appendChild(fragment);

    renderEdges();

    if (!hasInitialFit && viewport.clientWidth > 0) {
      hasInitialFit = true;
      fitToView();
    }
  }

  function fitToView() {
    if (nodeEls.size === 0) {
      camera.x = 80;
      camera.y = 60;
      camera.zoom = 1;
      applyCamera();
      return;
    }

    const rect = viewport.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const el of nodeEls.values()) {
      const x = parseFloat(el.style.left) || 0;
      const y = parseFloat(el.style.top) || 0;
      const w = el.offsetWidth || NODE_WIDTH;
      const h = el.offsetHeight || NODE_HEIGHT_EST;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + w);
      maxY = Math.max(maxY, y + h);
    }

    const padX = 70;
    const padTop = 86;
    const padBottom = window.innerWidth <= 768 ? 140 : 90;

    const contentW = Math.max(1, maxX - minX);
    const contentH = Math.max(1, maxY - minY);
    const availW = Math.max(120, rect.width - padX * 2);
    const availH = Math.max(120, rect.height - padTop - padBottom);

    const nextZoom = Math.min(
      1.08,
      Math.max(MIN_ZOOM, Math.min(availW / contentW, availH / contentH))
    );

    camera.zoom = nextZoom;
    camera.x = (rect.width - contentW * nextZoom) / 2 - minX * nextZoom;
    camera.y = padTop + (availH - contentH * nextZoom) / 2 - minY * nextZoom;
    applyCamera();
  }

  function focusNode(nodeId, accountForInspector = false) {
    const el = nodeEls.get(nodeId);
    if (!el) return false;

    const rect = viewport.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;

    const x = parseFloat(el.style.left) || 0;
    const y = parseFloat(el.style.top) || 0;
    const w = el.offsetWidth || NODE_WIDTH;
    const h = el.offsetHeight || NODE_HEIGHT_EST;

    const targetZoom = window.innerWidth <= 768 ? 0.92 : 1.0;
    const rightReserve = window.innerWidth > 768 && accountForInspector ? 440 : 0;

    camera.zoom = targetZoom;
    camera.x = (rect.width - rightReserve) / 2 - (x + w / 2) * targetZoom;
    camera.y = rect.height / 2 - (y + h / 2) * targetZoom;

    world.classList.add("is-smooth-cam");
    applyCamera();
    setTimeout(() => world.classList.remove("is-smooth-cam"), 340);

    el.classList.remove("is-pulse");
    void el.offsetWidth;
    el.classList.add("is-pulse");
    setTimeout(() => el.classList.remove("is-pulse"), 1550);
    return true;
  }

  function computeAutoLayout() {
    if (currentNodes.length === 0) return new Map();

    const { childrenMap } = analyzeHierarchy(currentNodes);
    const roots = childrenMap.get(null) || [];
    const H_GAP = 42;
    const V_GAP = 86;
    const ROOT_GAP = 84;

    const subtreeWidth = new Map();
    function measure(nodeId, visited = new Set()) {
      if (visited.has(nodeId)) return NODE_WIDTH + H_GAP;
      visited.add(nodeId);

      const kids = childrenMap.get(nodeId) || [];
      if (kids.length === 0) {
        const w = NODE_WIDTH + H_GAP;
        subtreeWidth.set(nodeId, w);
        return w;
      }

      let sum = 0;
      for (const kid of kids) {
        sum += measure(kid.id, visited);
      }
      const w = Math.max(NODE_WIDTH + H_GAP, sum);
      subtreeWidth.set(nodeId, w);
      return w;
    }

    for (const root of roots) measure(root.id);

    const positions = new Map();
    function place(nodeId, leftX, depth, visited = new Set()) {
      if (visited.has(nodeId)) return;
      visited.add(nodeId);

      const width = subtreeWidth.get(nodeId) || NODE_WIDTH + H_GAP;
      let x = leftX + (width - NODE_WIDTH) / 2;
      let y = 72 + depth * (NODE_HEIGHT_EST + V_GAP);

      if (snapToGrid) {
        x = Math.round(x / GRID_STEP) * GRID_STEP;
        y = Math.round(y / GRID_STEP) * GRID_STEP;
      }

      positions.set(nodeId, { x, y });

      const kids = childrenMap.get(nodeId) || [];
      let cursor = leftX;
      for (const kid of kids) {
        const kw = subtreeWidth.get(kid.id) || NODE_WIDTH + H_GAP;
        place(kid.id, cursor, depth + 1, visited);
        cursor += kw;
      }
    }

    let rootCursor = 72;
    for (const root of roots) {
      const rw = subtreeWidth.get(root.id) || NODE_WIDTH + H_GAP;
      place(root.id, rootCursor, 0);
      rootCursor += rw + ROOT_GAP;
    }

    return positions;
  }

  // =========================================================
  // Обработка событий мыши и тача
  // =========================================================
  viewport.addEventListener("pointerdown", (e) => {
    if (
      e.target.closest("button") ||
      e.target.closest(".board-overlay-top") ||
      e.target.closest(".board-overlay-bottom-left") ||
      e.target.closest(".board-overlay-bottom-right") ||
      e.target.closest(".board-empty")
    ) {
      return;
    }

    world.classList.remove("is-smooth-cam");
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size === 2) {
      const pts = Array.from(activePointers.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;

      dragState = null;
      viewport.classList.remove("is-panning");
      pinchState = {
        startDist: Math.max(1, dist),
        startZoom: camera.zoom,
        startCamX: camera.x,
        startCamY: camera.y,
        midX,
        midY
      };
      return;
    }

    if (activePointers.size > 2) return;

    const nodeEl = e.target.closest(".canvas-node");

    if (nodeEl && e.button !== 1) {
      const nodeId = nodeEl.dataset.nodeId;
      dragState = {
        type: "node",
        pointerId: e.pointerId,
        button: e.button,
        nodeId,
        nodeEl,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startNodeX: parseFloat(nodeEl.style.left) || 0,
        startNodeY: parseFloat(nodeEl.style.top) || 0,
        moved: false
      };
    } else {
      dragState = {
        type: "pan",
        pointerId: e.pointerId,
        button: e.button,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startCamX: camera.x,
        startCamY: camera.y,
        moved: false
      };
      viewport.classList.add("is-panning");
    }
  });

  window.addEventListener("pointermove", (e) => {
    if (!activePointers.has(e.pointerId)) return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pinchState && activePointers.size === 2) {
      const pts = Array.from(activePointers.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;

      const rect = viewport.getBoundingClientRect();
      const scaleFactor = dist / pinchState.startDist;
      const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, pinchState.startZoom * scaleFactor));

      const worldMidX = (pinchState.midX - rect.left - pinchState.startCamX) / pinchState.startZoom;
      const worldMidY = (pinchState.midY - rect.top - pinchState.startCamY) / pinchState.startZoom;

      camera.zoom = nextZoom;
      camera.x = midX - rect.left - worldMidX * nextZoom;
      camera.y = midY - rect.top - worldMidY * nextZoom;
      applyCamera();
      return;
    }

    if (!dragState || dragState.pointerId !== e.pointerId) return;

    const dx = e.clientX - dragState.startClientX;
    const dy = e.clientY - dragState.startClientY;

    if (dragState.type === "pan") {
      if (!dragState.moved && Math.hypot(dx, dy) > 5) {
        dragState.moved = true;
      }
      camera.x = dragState.startCamX + dx;
      camera.y = dragState.startCamY + dy;
      applyCamera();
    } else if (dragState.type === "node") {
      if (!dragState.moved && Math.hypot(dx, dy) > 5) {
        dragState.moved = true;
        dragState.nodeEl.classList.add("is-dragging");
      }

      if (dragState.moved) {
        const rawX = dragState.startNodeX + dx / camera.zoom;
        const rawY = dragState.startNodeY + dy / camera.zoom;
        const nextX = snapToGrid ? Math.round(rawX / GRID_STEP) * GRID_STEP : rawX;
        const nextY = snapToGrid ? Math.round(rawY / GRID_STEP) * GRID_STEP : rawY;

        dragState.nodeEl.style.left = `${nextX}px`;
        dragState.nodeEl.style.top = `${nextY}px`;
        renderEdges();
      }
    }
  });

  function finishPointer(e) {
    activePointers.delete(e.pointerId);

    if (activePointers.size < 2) {
      pinchState = null;
    }

    if (!dragState || dragState.pointerId !== e.pointerId) return;

    if (dragState.type === "pan") {
      const wasMoved = dragState.moved;
      const button = dragState.button;
      viewport.classList.remove("is-panning");
      dragState = null;

      if (!wasMoved && button === 0 && onCanvasClick) {
        onCanvasClick();
      }
      return;
    }

    if (dragState.type === "node") {
      const { nodeId, nodeEl, moved } = dragState;
      nodeEl.classList.remove("is-dragging");
      dragState = null;

      if (moved) {
        const x = parseFloat(nodeEl.style.left) || 0;
        const y = parseFloat(nodeEl.style.top) || 0;
        if (onMoveNodeEnd) onMoveNodeEnd(nodeId, { x, y });
      } else {
        if (onSelectNode) onSelectNode(nodeId);
      }
    }
  }

  window.addEventListener("pointerup", finishPointer);
  window.addEventListener("pointercancel", finishPointer);

  viewport.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      zoomAt(camera.zoom * factor, e.clientX, e.clientY);
    },
    { passive: false }
  );

  nodesLayer.addEventListener("click", (e) => {
    const actionBtn = e.target.closest("[data-node-action]");
    if (!actionBtn) return;

    e.stopPropagation();
    const nodeEl = actionBtn.closest(".canvas-node");
    if (!nodeEl) return;

    const nodeId = nodeEl.dataset.nodeId;
    const action = actionBtn.dataset.nodeAction;

    if (action === "add-child" && onAddChild) onAddChild(nodeId);
    if (action === "favorite" && onToggleFavorite) onToggleFavorite(nodeId);
    if (action === "collapse" && onToggleCollapse) onToggleCollapse(nodeId);
    if (action === "delete" && onDeleteNode) onDeleteNode(nodeId);
  });

  applyCamera();

  return {
    render,
    fitToView,
    focusNode,
    setOptions(opts = {}) {
      if (typeof opts.snapToGrid === "boolean") snapToGrid = opts.snapToGrid;
      if (opts.edgeStyle === "solid" || opts.edgeStyle === "dashed") {
        edgeStyle = opts.edgeStyle;
        renderEdges();
      }
    },
    zoomIn() {
      const rect = viewport.getBoundingClientRect();
      zoomAt(camera.zoom * 1.18, rect.left + rect.width / 2, rect.top + rect.height / 2);
    },
    zoomOut() {
      const rect = viewport.getBoundingClientRect();
      zoomAt(camera.zoom / 1.18, rect.left + rect.width / 2, rect.top + rect.height / 2);
    },
    async runAutoLayout() {
      const positions = computeAutoLayout();
      if (positions.size === 0) return;

      for (const [id, pos] of positions.entries()) {
        const el = nodeEls.get(id);
        if (el) {
          el.style.left = `${pos.x}px`;
          el.style.top = `${pos.y}px`;
        }
      }
      renderEdges();
      fitToView();

      if (onAutoLayout) {
        await onAutoLayout(positions);
      }
    },
    onShowBoard() {
      requestAnimationFrame(() => {
        renderEdges();
        if (!hasInitialFit && nodeEls.size > 0) {
          hasInitialFit = true;
          fitToView();
        }
      });
    }
  };
}
