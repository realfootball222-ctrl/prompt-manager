// Движок бесконечной нодовой доски: панорамирование, зум (мышь + мультитач),
// перетаскивание нод, пунктирные кривые Безье, сворачивание веток и автовыравнивание

const NODE_WIDTH = 228;
const NODE_HEIGHT_EST = 112;
const MIN_ZOOM = 0.3;
const MAX_ZOOM = 2.0;

function escapeHtml(str = "") {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// Проверяет, подходит ли карта под фильтр подсветки (Все | С промтами | С заметками)
function matchesBoardFilter(node, filter) {
  if (filter === "prompts") {
    return Array.isArray(node.prompts) && node.prompts.length > 0;
  }
  if (filter === "notes") {
    const hasStatus = Boolean((node.statusNote || "").trim());
    const hasChecklist = Array.isArray(node.checklist) && node.checklist.length > 0;
    const hasNotes = Array.isArray(node.notes) && node.notes.length > 0;
    return hasStatus || hasChecklist || hasNotes;
  }
  return true;
}

// Проверяет, подходит ли карта под строку поиска
function matchesSearch(node, query) {
  if (!query) return true;
  if ((node.title || "").toLowerCase().includes(query)) return true;
  if ((node.statusNote || "").toLowerCase().includes(query)) return true;
  if (Array.isArray(node.tags) && node.tags.some((t) => t.toLowerCase().includes(query))) return true;
  if (Array.isArray(node.prompts) && node.prompts.some((p) => (p.title + " " + p.body).toLowerCase().includes(query))) return true;
  if (Array.isArray(node.notes) && node.notes.some((n) => (n.title + " " + n.body).toLowerCase().includes(query))) return true;
  return false;
}

export function createBoardCanvas({
  viewport,
  world,
  edgesSvg,
  nodesLayer,
  emptyOverlay,
  zoomLabel,
  onSelectNode,
  onAddChild,
  onToggleFavorite,
  onToggleCollapse,
  onDeleteNode,
  onMoveNodeEnd,
  onAutoLayout
}) {
  // Состояние камеры
  const camera = { x: 80, y: 60, zoom: 1 };

  // Последнее состояние данных для перерисовки
  let currentNodes = [];
  let currentFilter = "all";
  let currentSearch = "";
  let selectedId = null;

  // Хранилище DOM-элементов нод и скрытых ID
  const nodeEls = new Map();
  let visibleNodeIds = new Set();
  let hasInitialFit = false;

  // Состояние жестов мыши / тача
  const activePointers = new Map();
  let dragState = null; // { type: 'pan' | 'node', ... }
  let pinchState = null; // { startDist, startZoom, startCamX, startCamY, midX, midY }

  // Применить текущую позицию и масштаб камеры к DOM и фоновой сетке
  function applyCamera() {
    world.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`;

    const gridStep = 24 * camera.zoom;
    viewport.style.backgroundSize = `${gridStep}px ${gridStep}px`;
    viewport.style.backgroundPosition = `${camera.x}px ${camera.y}px`;

    if (zoomLabel) {
      zoomLabel.textContent = `${Math.round(camera.zoom * 100)}%`;
    }
  }

  // Плавный зум вокруг конкретной точки экрана (курсор мыши или центр вьюпорта)
  function zoomAt(targetZoom, screenX, screenY) {
    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, targetZoom));
    const rect = viewport.getBoundingClientRect();
    const px = screenX - rect.left;
    const py = screenY - rect.top;

    // Сохраняем мировую точку под курсором неподвижной
    const worldX = (px - camera.x) / camera.zoom;
    const worldY = (py - camera.y) / camera.zoom;

    camera.zoom = clamped;
    camera.x = px - worldX * camera.zoom;
    camera.y = py - worldY * camera.zoom;
    applyCamera();
  }

  // Построение карты детей и списка скрытых узлов (если родитель свёрнут)
  function analyzeHierarchy(nodes) {
    const map = new Map(nodes.map((n) => [n.id, n]));
    const childrenMap = new Map();

    for (const node of nodes) {
      const pid = node.parentId && map.has(node.parentId) ? node.parentId : null;
      if (!childrenMap.has(pid)) childrenMap.set(pid, []);
      childrenMap.get(pid).push(node);
    }

    // Сортируем детей внутри каждого уровня по порядку создания (старые слева)
    for (const list of childrenMap.values()) {
      list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    }

    // Считаем общее число потомков для бейджа на кнопке сворачивания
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

    // Вычисляем скрытые узлы (любой потомок свёрнутого узла)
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

  // Отрисовка пунктирных кривых Безье между всеми видимыми картами
  function renderEdges() {
    const nodesMap = new Map(currentNodes.map((n) => [n.id, n]));
    const paths = [];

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

      // Выход из нижнего порта родителя -> вход в верхний порт потомка
      const x1 = px + pw / 2;
      const y1 = py + ph;
      const x2 = cx + cw / 2;
      const y2 = cy;

      const curveOffset = Math.max(46, Math.abs(y2 - y1) * 0.5);
      const d = `M ${x1} ${y1} C ${x1} ${y1 + curveOffset}, ${x2} ${y2 - curveOffset}, ${x2} ${y2}`;

      const isDimmed =
        parentEl.classList.contains("is-dimmed") || childEl.classList.contains("is-dimmed");
      const strokeColor = child.color || "#f59e0b";

      paths.push(
        `<path class="board-edge-path ${isDimmed ? "is-dimmed" : ""}" d="${d}" stroke="${escapeHtml(
          strokeColor
        )}" stroke-opacity="0.72" />`
      );
    }

    edgesSvg.innerHTML = paths.join("");
  }

  // Полная перерисовка карточек и связей на доске
  function render({ nodes, boardFilter, searchQuery, selectedNodeId }) {
    currentNodes = nodes;
    currentFilter = boardFilter || "all";
    currentSearch = searchQuery || "";
    selectedId = selectedNodeId || null;

    // Не мешаем плавному перетаскиванию, если пользователь прямо сейчас двигает ноду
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

      const promptsCount = Array.isArray(node.prompts) ? node.prompts.length : 0;
      const checklist = Array.isArray(node.checklist) ? node.checklist : [];
      const doneCount = checklist.filter((item) => item.done).length;
      const notesCount = Array.isArray(node.notes) ? node.notes.length : 0;

      const isFilterMatch = matchesBoardFilter(node, currentFilter);
      const isSearchMatch = matchesSearch(node, currentSearch);
      const isDimmed = !isFilterMatch || !isSearchMatch;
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
          <span class="mini-badge mini-badge-prompt">&lt;/&gt; ${promptsCount}</span>
          <span class="mini-badge mini-badge-note">${doneCount}/${checklist.length}</span>
          ${notesCount > 0 ? `<span class="mini-badge">Зам: ${notesCount}</span>` : ""}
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

    // Рисуем связи после вставки карточек в DOM, чтобы взять их реальную высоту
    renderEdges();

    // При первом открытии непустой доски автоматически центрируем камеру на дереве
    if (!hasInitialFit && viewport.clientWidth > 0) {
      hasInitialFit = true;
      fitToView();
    }
  }

  // Поместить все видимые карты в центр экрана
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

    const nextZoom = Math.min(1.08, Math.max(MIN_ZOOM, Math.min(availW / contentW, availH / contentH)));

    camera.zoom = nextZoom;
    camera.x = (rect.width - contentW * nextZoom) / 2 - minX * nextZoom;
    camera.y = padTop + (availH - contentH * nextZoom) / 2 - minY * nextZoom;
    applyCamera();
  }

  // Алгоритм автоматического выравнивания всего дерева без наложений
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
      const x = leftX + (width - NODE_WIDTH) / 2;
      const y = 80 + depth * (NODE_HEIGHT_EST + V_GAP);
      positions.set(nodeId, { x, y });

      const kids = childrenMap.get(nodeId) || [];
      let cursor = leftX;
      for (const kid of kids) {
        const kw = subtreeWidth.get(kid.id) || NODE_WIDTH + H_GAP;
        place(kid.id, cursor, depth + 1, visited);
        cursor += kw;
      }
    }

    let rootCursor = 80;
    for (const root of roots) {
      const rw = subtreeWidth.get(root.id) || NODE_WIDTH + H_GAP;
      place(root.id, rootCursor, 0);
      rootCursor += rw + ROOT_GAP;
    }

    return positions;
  }

  // =========================================================
  // Обработка событий мыши и тача (Pointer Events)
  // =========================================================
  viewport.addEventListener("pointerdown", (e) => {
    // Кнопки внутри ноды или на оверлее обрабатываем обычным кликом
    if (e.target.closest("button") || e.target.closest(".board-overlay-top") || e.target.closest(".board-overlay-bottom-left") || e.target.closest(".board-overlay-bottom-right") || e.target.closest(".board-empty")) {
      return;
    }

    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    // Если коснулись двумя пальцами на телефоне — включаем pinch-to-zoom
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

    // Средняя кнопка мыши всегда двигает камеру, даже поверх карточки
    if (nodeEl && e.button !== 1) {
      const nodeId = nodeEl.dataset.nodeId;
      dragState = {
        type: "node",
        pointerId: e.pointerId,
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
        startClientX: e.clientX,
        startClientY: e.clientY,
        startCamX: camera.x,
        startCamY: camera.y
      };
      viewport.classList.add("is-panning");
    }
  });

  window.addEventListener("pointermove", (e) => {
    if (!activePointers.has(e.pointerId)) return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    // Обработка щипка двумя пальцами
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
      camera.x = dragState.startCamX + dx;
      camera.y = dragState.startCamY + dy;
      applyCamera();
    } else if (dragState.type === "node") {
      if (!dragState.moved && Math.hypot(dx, dy) > 5) {
        dragState.moved = true;
        dragState.nodeEl.classList.add("is-dragging");
      }

      if (dragState.moved) {
        const nextX = dragState.startNodeX + dx / camera.zoom;
        const nextY = dragState.startNodeY + dy / camera.zoom;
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
      viewport.classList.remove("is-panning");
      dragState = null;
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

  // Зум колёсиком мыши на ноутбуке
  viewport.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      zoomAt(camera.zoom * factor, e.clientX, e.clientY);
    },
    { passive: false }
  );

  // Клики по кнопкам внутри карточек (+, избранное, удаление, сворачивание ветки)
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

  // Инициализация стартового положения камеры
  applyCamera();

  return {
    render,
    fitToView,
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

      // Мгновенно переставляем на экране, чтобы отклик был моментальным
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
      // Пересчитываем связи и центрируем при первом показе доски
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
