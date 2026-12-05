import { MIN_SCALE, MAX_SCALE, ZOOM_SENSITIVITY, DRAG_THRESHOLD, GRID_DOT_COLOR, GRID_DOT_SIZE, BASE_GRID_SPACING } from './config.js';
import { workspaceContainer, workspace, connectionsSvg } from './main.js';
import { addNodeToWorkspace, updateMovedNode, getAllNodes } from './nodeManager.js';
import { updateAllConnectionPaths, updatePendingConnectionPath, finaliseConnection, cancelPendingConnection } from './connectionManager.js';
import { clearSelection, selectedNodeIds, getPrimarySelectedNode } from './selectionManager.js'; // Assuming selectedNodeIds is imported if needed
import { hideTooltip } from './tooltipManager.js';
import * as zipTies from './zipTies.js';
import { beginDragSnap, snapDrag, endDragSnap } from './alignment.js';

let scale = 1.0;
let translateX = 0;
let translateY = 0;
let isPanning = false;
let panStart = { x: 0, y: 0 };
let initialTranslate = { x: 0, y: 0 };

let potentiallyDraggingNodeInstance = null;
let activeDragData = null;
let dragStartCoords = { mouseScreenX: 0, mouseScreenY: 0 };

export let lastMousePositionInWorkspace = { x: 0, y: 0 };

export function initWorkspaceInteractions() {
    if (!workspaceContainer || !workspace || !connectionsSvg) {
        console.error("Workspace DOM elements not found for initWorkspaceInteractions!");
        return;
    }
    workspaceContainer.addEventListener('dragover', handleDragOver);
    workspaceContainer.addEventListener('drop', handleDrop);
    workspaceContainer.addEventListener('mousedown', handleWorkspaceMouseDown);
    workspaceContainer.addEventListener('wheel', handleWheelZoom, { passive: false });

    document.addEventListener('mousemove', handleDocumentMouseMove);
    document.addEventListener('mouseup', handleDocumentMouseUp);

    resetWorkspaceView();
}

function handleDragOver(e) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
}

function handleDrop(e) {
    e.preventDefault();
    const type = e.dataTransfer.getData('text/plain');
    if (!type) return;

    window.appModules?.audioManager?.resumeAudioContext(); // a drop is a user gesture: audio may start


    const rect = workspaceContainer.getBoundingClientRect();
    const mouseXInContainer = e.clientX - rect.left;
    const mouseYInContainer = e.clientY - rect.top;
    const dropX = (mouseXInContainer - translateX) / scale;
    const dropY = (mouseYInContainer - translateY) / scale;

    let approxNodeWidth = 150;
    let approxNodeHeight = 100;
    // Potentially get size from nodeDefinition if available
    const nodeDef = window.appModules?.nodeDefinitions?.getNodeDefinition(type);
    if(nodeDef?.defaultSize) {
        approxNodeWidth = nodeDef.defaultSize.width || 150;
        approxNodeHeight = nodeDef.defaultSize.height || 100;
    }


    const newNode = addNodeToWorkspace(type, dropX - (approxNodeWidth / 2), dropY - (approxNodeHeight / 2));
    if (newNode) {
        const selectionModule = window.appModules.selectionManager;
        if (selectionModule) selectionModule.updateSelectionOnNodeClick(newNode.id, false);
    }
}

function handleWorkspaceMouseDown(e) {
    if (e.target === workspaceContainer || e.target === connectionsSvg || e.target === workspace || e.target.classList.contains('sequencer-grid-container')) {
        if (e.target.classList.contains('sequencer-cell') || e.target.classList.contains('filter-graph-canvas') || e.target.closest('.node')) return;

        if (e.shiftKey) { beginBoxSelect(e); e.preventDefault(); return; } // Shift+drag: box select (adds)
        clearSelection();
        isPanning = true;
        workspaceContainer.classList.add('panning');
        document.body.classList.add('no-select');
        panStart = { x: e.clientX, y: e.clientY };
        initialTranslate = { x: translateX, y: translateY };
        e.preventDefault();
    }
}

function handleDocumentMouseMove(e) {
    const rect = workspaceContainer.getBoundingClientRect();
    if (!rect) return; // Guard against rect not being available yet

    lastMousePositionInWorkspace = {
        x: (e.clientX - rect.left - translateX) / scale,
        y: (e.clientY - rect.top - translateY) / scale
    };

    updatePendingConnectionPath(e.clientX, e.clientY);

    if (potentiallyDraggingNodeInstance && !activeDragData) {
        const dxScreen = e.clientX - dragStartCoords.mouseScreenX;
        const dyScreen = e.clientY - dragStartCoords.mouseScreenY;
        if (Math.sqrt(dxScreen * dxScreen + dyScreen * dyScreen) > DRAG_THRESHOLD) {
            activeDragData = {
                primaryNodeId: potentiallyDraggingNodeInstance.id,
                dragOffsets: new Map(),
                initialPrimaryNodeX: potentiallyDraggingNodeInstance.x,
                initialPrimaryNodeY: potentiallyDraggingNodeInstance.y
            };
            let currentSelectedNodeIds = window.appModules.selectionManager.selectedNodeIds || [];
            if (!currentSelectedNodeIds.includes(potentiallyDraggingNodeInstance.id)) currentSelectedNodeIds = [potentiallyDraggingNodeInstance.id];
            // Movement limits for the whole group, so it keeps its shape at the workspace edges.
            activeDragData.minDx = -Infinity; activeDragData.maxDx = Infinity;
            activeDragData.minDy = -Infinity; activeDragData.maxDy = Infinity;
            activeDragData.nodeIds = [];
            currentSelectedNodeIds.forEach(id => {
                const node = getAllNodes().find(n => n.id === id);
                if (node) {
                    node.element.style.zIndex = 20;
                    activeDragData.nodeIds.push(id);
                    activeDragData.dragOffsets.set(id, {
                        dx: node.x - activeDragData.initialPrimaryNodeX,
                        dy: node.y - activeDragData.initialPrimaryNodeY
                    });
                    activeDragData.minDx = Math.max(activeDragData.minDx, -node.x);
                    activeDragData.maxDx = Math.min(activeDragData.maxDx, workspace.offsetWidth - node.element.offsetWidth - node.x);
                    activeDragData.minDy = Math.max(activeDragData.minDy, -node.y);
                    activeDragData.maxDy = Math.min(activeDragData.maxDy, workspace.offsetHeight - node.element.offsetHeight - node.y);
                }
            });
            // Zip ties whose wires all belong to the dragged nodes travel with them, and so do selected ties.
            activeDragData.moveTies = zipTies.beginMove([...new Set([...zipTies.tiesFullyWithin(activeDragData.nodeIds), ...zipTies.getSelectedTieIds()])]);
            activeDragData.snap = beginDragSnap(activeDragData.nodeIds); // snap guides to other nodes
            document.body.classList.add('no-select');
        }
    }

    if (boxSel) { updateBoxSelect(e); return; }

    if (activeDragData) {
        const dxScreen = e.clientX - dragStartCoords.mouseScreenX;
        const dyScreen = e.clientY - dragStartCoords.mouseScreenY;
        const primaryDxWorkspace = dxScreen / scale;
        const primaryDyWorkspace = dyScreen / scale;

        // One delta for the whole selection: snapped to other nodes' edges/centres (Alt: free), then clamped
        // so every node stays inside the workspace.
        const snapped = snapDrag(activeDragData.snap, primaryDxWorkspace, primaryDyWorkspace, e.altKey);
        const dx = Math.max(activeDragData.minDx, Math.min(activeDragData.maxDx, snapped.dx));
        const dy = Math.max(activeDragData.minDy, Math.min(activeDragData.maxDy, snapped.dy));
        const primaryNodeNewX = activeDragData.initialPrimaryNodeX + dx;
        const primaryNodeNewY = activeDragData.initialPrimaryNodeY + dy;
        activeDragData.nodeIds.forEach(id => {
            const offset = activeDragData.dragOffsets.get(id);
            if (offset) updateMovedNode(id, primaryNodeNewX + offset.dx, primaryNodeNewY + offset.dy);
        });
        activeDragData.moveTies(dx, dy);
        // Dragging one unconnected node over a wire: highlight it; dropping inserts the node (Alt: off).
        if (activeDragData.nodeIds.length === 1) {
            const node = getAllNodes().find(n => n.id === activeDragData.nodeIds[0]);
            activeDragData.insertTarget = e.altKey ? null : connMgr()?.findInsertTarget(node);
            connMgr()?.setInsertTarget(activeDragData.insertTarget);
        }
    } else if (isPanning) {
        const dx = e.clientX - panStart.x;
        const dy = e.clientY - panStart.y;
        translateX = initialTranslate.x + dx;
        translateY = initialTranslate.y + dy;
        applyTransformAndGrid();
        updateAllConnectionPaths();
    }
}

function handleDocumentMouseUp(e) {
    if (boxSel) { endBoxSelect(); return; }
    finaliseConnection(e.target);

    if (potentiallyDraggingNodeInstance) {
        window.appModules.selectionManager.resolvePendingNodeClick(!!activeDragData);
    }
    if (activeDragData) {
        if (activeDragData.insertTarget) {
            const node = getAllNodes().find(n => n.id === activeDragData.nodeIds[0]);
            connMgr()?.setInsertTarget(null);
            if (node) connMgr()?.insertNodeIntoWire(node, activeDragData.insertTarget);
        }
        activeDragData.nodeIds.forEach(id => {
            const node = getAllNodes().find(n => n.id === id);
            if (node) node.element.style.zIndex = '';
        });
        activeDragData = null;
        endDragSnap();
        document.body.classList.remove('no-select');
    }
    potentiallyDraggingNodeInstance = null;

    if (isPanning) {
        isPanning = false;
        workspaceContainer.classList.remove('panning');
        document.body.classList.remove('no-select');
    }
}

const connMgr = () => window.appModules?.connectionManager;

// ---------------------------------------------------------------------------
// Box select: Shift+drag on empty space. Nodes the box touches and zip ties it touches join the selection;
// dragging any selected node (or tie) then moves them all.
// ---------------------------------------------------------------------------
let boxSel = null;
function beginBoxSelect(e) {
    const rect = workspaceContainer.getBoundingClientRect();
    const el = document.createElement('div');
    el.id = 'select-box';
    workspaceContainer.appendChild(el);
    const sm = window.appModules.selectionManager;
    boxSel = { el, x0: e.clientX - rect.left, y0: e.clientY - rect.top, baseNodes: [...sm.selectedNodeIds], baseTies: zipTies.getSelectedTieIds() };
    document.body.classList.add('no-select');
    updateBoxSelect(e);
}
function updateBoxSelect(e) {
    const rect = workspaceContainer.getBoundingClientRect();
    const x1 = e.clientX - rect.left, y1 = e.clientY - rect.top;
    const l = Math.min(boxSel.x0, x1), t = Math.min(boxSel.y0, y1), w = Math.abs(x1 - boxSel.x0), h = Math.abs(y1 - boxSel.y0);
    Object.assign(boxSel.el.style, { left: `${l}px`, top: `${t}px`, width: `${w}px`, height: `${h}px` });
    if (w < 3 && h < 3) return;
    // workspace coordinates of the box
    const wx0 = (l - translateX) / scale, wy0 = (t - translateY) / scale, wx1 = (l + w - translateX) / scale, wy1 = (t + h - translateY) / scale;
    const hitNodes = getAllNodes().filter(n => n.x <= wx1 && n.x + n.element.offsetWidth >= wx0 && n.y <= wy1 && n.y + n.element.offsetHeight >= wy0).map(n => n.id);
    window.appModules.selectionManager.setNodeSelection([...new Set([...boxSel.baseNodes, ...hitNodes])]);
    zipTies.setTieSelection([...new Set([...boxSel.baseTies, ...zipTies.tiesInRect(wx0, wy0, wx1, wy1)])]);
}
function endBoxSelect() {
    boxSel.el.remove();
    boxSel = null;
    document.body.classList.remove('no-select');
}

export function setPotentiallyDraggingNode(nodeInstance, event) {
    potentiallyDraggingNodeInstance = nodeInstance;
    dragStartCoords = { mouseScreenX: event.clientX, mouseScreenY: event.clientY };
}

function handleWheelZoom(e) {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -1 : 1;
    const factor = 1 + delta * ZOOM_SENSITIVITY;
    const rect = workspaceContainer.getBoundingClientRect();
    zoomAtPoint(e.clientX - rect.left, e.clientY - rect.top, factor);
}

export function zoomAtPoint(mouseX_container, mouseY_container, factor) {
    const newScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale * factor));
    if (newScale === scale) return;

    const worldX = (mouseX_container - translateX) / scale;
    const worldY = (mouseY_container - translateY) / scale;
    scale = newScale;
    translateX = mouseX_container - worldX * scale;
    translateY = mouseY_container - worldY * scale;

    applyTransformAndGrid();
    updateAllConnectionPaths();
}

export function applyTransformAndGrid() {
    if (!workspace || !workspaceContainer) return; // Guard
    workspace.style.transform = `translate(${translateX}px, ${translateY}px) scale(${scale})`;
    connectionsSvg?.style.setProperty('--zoom', scale); // wires and zip ties scale with the nodes (style.css)
    
    const currentGridSpacing = BASE_GRID_SPACING * scale;
    const currentDotSize = Math.max(1, GRID_DOT_SIZE * (scale > 0.5 ? 1 : scale * 2));

    workspaceContainer.style.backgroundImage = `radial-gradient(${GRID_DOT_COLOR} ${currentDotSize}px, transparent ${currentDotSize}px)`;
    workspaceContainer.style.backgroundSize = `${currentGridSpacing}px ${currentGridSpacing}px`;
    workspaceContainer.style.backgroundPosition = `${translateX % currentGridSpacing}px ${translateY % currentGridSpacing}px`;
}

export function resetWorkspaceView() {
    scale = 1.0;
    if (workspaceContainer && workspace) { // Check if elements exist
        translateX = (workspaceContainer.clientWidth - workspace.offsetWidth * scale) / 2 + 50;
        translateY = (workspaceContainer.clientHeight - workspace.offsetHeight * scale) / 2 + 50;
    } else {
        translateX = 50; // Fallback
        translateY = 50;
    }
    applyTransformAndGrid();
    updateAllConnectionPaths();
}

/** Set pan/zoom directly (project files restore the view). */
export function setView(tx, ty, sc) {
    if ([tx, ty, sc].every(Number.isFinite)) { translateX = tx; translateY = ty; scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, sc)); applyTransformAndGrid(); updateAllConnectionPaths(); }
}
export function getScale() { return scale; }
export function getTranslateX() { return translateX; }
export function getTranslateY() { return translateY; }