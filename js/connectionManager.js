// js/connectionManager.js

import { getBezierPath, findNodeById } from './utils.js';
import { workspaceContainer, connectionsSvg } from './main.js'; // Assuming these are correctly exported from main.js
import { scheduleGraphSync } from './engineClient.js';
import { DATA_TYPE_BOOLEAN, DATA_TYPE_GENERIC } from './config.js';
import { notifyUserEdit } from './editEvents.js';
import * as zipTies from './zipTies.js';

export let connections = [];
let pendingConnection = null;
let selectedConnectionId = null;

// --- Wire selection: hover highlights, click selects, Delete/Backspace removes (see selectionManager) ---
export function getSelectedConnectionId() { return selectedConnectionId; }

export function selectConnection(connId) {
    const prev = selectedConnectionId;
    selectedConnectionId = connId;
    [prev, connId].forEach(id => { const c = connections.find(x => x.id === id); if (c) updateConnectionStyle(c); });
}

export function clearConnectionSelection() {
    if (!selectedConnectionId) return;
    const c = connections.find(x => x.id === selectedConnectionId);
    selectedConnectionId = null;
    if (c) updateConnectionStyle(c);
}

export function deleteSelectedConnection() {
    if (!selectedConnectionId) return false;
    removeConnectionById(selectedConnectionId);
    selectedConnectionId = null;
    return true;
}

export function isConnectionPending() { return !!pendingConnection; }

export function startConnectionDrawing(fromHandleObj) {
    // If connecting from an input that doesn't accept multiple, remove existing connection first
    if (fromHandleObj.type === 'input' && !fromHandleObj.acceptsMultiple) {
        const existingConnection = connections.find(c => c.toHandle === fromHandleObj.id);
        if (existingConnection) {
            removeConnectionById(existingConnection.id);
            // Don't return; allow starting a new connection immediately
        }
    }
    if (!fromHandleObj.element) {
        console.error("Attempted to start connection from handle with no element:", fromHandleObj);
        return;
    }

    const r1 = fromHandleObj.element.getBoundingClientRect();
    const rC = workspaceContainer?.getBoundingClientRect();
    if (!rC) {
        console.error("Workspace container not ready for connection drawing.");
        return;
    }
    const x1 = r1.left + r1.width / 2 - rC.left;
    const y1 = r1.top + r1.height / 2 - rC.top;
    const tempPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    tempPath.setAttribute('d', getBezierPath(x1, y1, x1, y1, window.appModules?.workspaceManager?.getScale?.() || 1));
    tempPath.classList.add('temp-line');
    if (connectionsSvg) connectionsSvg.appendChild(tempPath);
    pendingConnection = { fromHandle: fromHandleObj, tempPathElem: tempPath };
}

export function updatePendingConnectionPath(mouseX_page, mouseY_page) {
    if (!pendingConnection?.fromHandle?.element || !pendingConnection.tempPathElem) return;

    const fromRect = pendingConnection.fromHandle.element.getBoundingClientRect();
    const containerRect = workspaceContainer?.getBoundingClientRect();
    if (!containerRect) return;

    const x1 = fromRect.left + fromRect.width / 2 - containerRect.left;
    const y1 = fromRect.top + fromRect.height / 2 - containerRect.top;
    const x2 = mouseX_page - containerRect.left;
    const y2 = mouseY_page - containerRect.top;
    pendingConnection.tempPathElem.setAttribute('d', getBezierPath(x1, y1, x2, y2, window.appModules?.workspaceManager?.getScale?.() || 1));
}

export function finaliseConnection(targetElement) {
    if (!pendingConnection) return;
    if (pendingConnection.tempPathElem?.parentNode) {
        pendingConnection.tempPathElem.remove();
    }
    const fromH_obj = pendingConnection.fromHandle;
    pendingConnection = null; // Clear pending state immediately
    const collapsedTarget = !targetElement?.classList?.contains('handle') && targetElement?.closest?.('.node.collapsed');
    if (collapsedTarget) {
        const h = portOnCollapsedNode(collapsedTarget, fromH_obj);
        if (h) targetElement = h.element;
    }

    if (targetElement?.classList.contains('handle')) {
        const toNodeId = targetElement.dataset.nodeId;
        const toHandleId = targetElement.dataset.handleId;
        const toNode_inst = findNodeById(toNodeId);

        if (toNode_inst) {
            const toH_obj = toNode_inst.inputs.find(h => h.id === toHandleId) || toNode_inst.outputs.find(h => h.id === toHandleId);
            if (toH_obj) {
                let outputH_obj, inputH_obj;
                if (fromH_obj.type === 'output' && toH_obj.type === 'input') {
                    outputH_obj = fromH_obj; inputH_obj = toH_obj;
                } else if (fromH_obj.type === 'input' && toH_obj.type === 'output') {
                    outputH_obj = toH_obj; inputH_obj = fromH_obj;
                }

                if (outputH_obj && inputH_obj) { // a node may feed itself: loops read the previous sample
                    // A Group Input/Output's empty socket becomes a new group socket (js/groups.js).
                    const swap = window.appModules?.groups?.interceptConnection?.(outputH_obj, inputH_obj);
                    if (swap === false) return;
                    if (swap) [outputH_obj, inputH_obj] = swap;
                    if (connections.find(c => c.fromHandle === outputH_obj.id && c.toHandle === inputH_obj.id)) {
                        return; // exactly this wire already exists: nothing to do
                    }
                    // Dropping onto an input that already has a wire replaces it (unless the input
                    // accepts several wires, e.g. Mixer inputs; they are summed). Outputs can always feed many inputs.
                    if (!inputH_obj.acceptsMultiple) {
                        connections.filter(c => c.toHandle === inputH_obj.id).forEach(c => removeConnectionById(c.id));
                    }
                    createConnection(outputH_obj, inputH_obj);
                } // input-to-input or output-to-output: ignore
            }
        }
    }
}

/** Wire an output handle to an input handle (as if dragged): replaces an existing wire on the input unless it accepts several. */
export function connectHandles(outputH, inputH) {
    if (!outputH || !inputH || outputH.type !== 'output' || inputH.type !== 'input') return null;
    if (connections.find(c => c.fromHandle === outputH.id && c.toHandle === inputH.id)) return null;
    if (!inputH.acceptsMultiple) connections.filter(c => c.toHandle === inputH.id).forEach(c => removeConnectionById(c.id));
    return createConnection(outputH, inputH);
}

// ---------------------------------------------------------------------------
// Drop a node onto a wire to insert it: A -> B becomes A -> node -> B
// ---------------------------------------------------------------------------
const bez = ([p0, c1, c2, p3], t) => {
    const m = 1 - t;
    return { x: m * m * m * p0.x + 3 * m * m * t * c1.x + 3 * m * t * t * c2.x + t * t * t * p3.x,
             y: m * m * m * p0.y + 3 * m * m * t * c1.y + 3 * m * t * t * c2.y + t * t * t * p3.y };
};
const PORT_RANK = { signal: 0, float: 1, boolean: 2, vector: 3, generic: 4 };
/** The node's ports to use for an insert: input matching the wire's source, output matching its target. */
function insertPorts(node, fromH, toH) {
    const score = (h, want, isInput) => (h.dataType === want ? 0 : 10) + (isInput && h.paramKey ? 5 : 0) + (h.key === 'in' || h.key === 'out' ? -1 : 0)
        + (PORT_RANK[h.dataType] ?? 5) * 0.01 + (h.positionIndex || 0) * 0.001;
    const ins = node.inputs.filter(h => h.element?.isConnected && h.element.offsetParent !== null);
    const outs = node.outputs.filter(h => h.element?.isConnected && h.element.offsetParent !== null);
    if (!ins.length || !outs.length) return null;
    const inH = [...ins].sort((a, b) => score(a, fromH.dataType, true) - score(b, fromH.dataType, true))[0];
    const outH = [...outs].sort((a, b) => score(a, toH.dataType, false) - score(b, toH.dataType, false))[0];
    return { inH, outH };
}

/** The wire a dragged node is over (its curve passes under the node's body), or null. Only for unconnected nodes. */
export function findInsertTarget(node) {
    if (!node || connections.some(c => c.fromNode === node.id || c.toNode === node.id)) return null;
    if (!node.inputs.length || !node.outputs.length || !workspaceContainer) return null;
    const cr = workspaceContainer.getBoundingClientRect(), nr = node.element.getBoundingClientRect();
    const pad = 6, r = { x0: nr.left - cr.left + pad, y0: nr.top - cr.top + pad, x1: nr.right - cr.left - pad, y1: nr.bottom - cr.top - pad };
    const cx = (r.x0 + r.x1) / 2, cy = (r.y0 + r.y1) / 2;
    let best = null, bestD = Infinity;
    for (const c of connections) {
        for (const seg of c.segments || []) {
            for (let k = 0; k <= 24; k++) {
                const p = bez(seg, k / 24);
                if (p.x < r.x0 || p.x > r.x1 || p.y < r.y0 || p.y > r.y1) continue;
                const d = Math.hypot(p.x - cx, p.y - cy);
                if (d < bestD) { bestD = d; best = c; }
            }
        }
    }
    return best;
}

/** Highlight the wire a dropped node would be inserted into (null clears). */
export function setInsertTarget(conn) {
    for (const c of connections) {
        const want = c === conn;
        if (!!c.insertTarget !== want) { c.insertTarget = want; updateConnectionStyle(c); }
    }
}

/** Replace the wire A -> B with A -> node -> B. Returns true if inserted. */
export function insertNodeIntoWire(node, conn) {
    const from = findNodeById(conn.fromNode), to = findNodeById(conn.toNode);
    const fromH = from?.outputs.find(h => h.id === conn.fromHandle), toH = to?.inputs.find(h => h.id === conn.toHandle);
    if (!fromH || !toH || from === node || to === node) return false;
    const ports = insertPorts(node, fromH, toH);
    if (!ports) return false;
    notifyUserEdit('insert-node');
    removeConnectionById(conn.id);
    connectHandles(fromH, ports.inH);
    connectHandles(ports.outH, toH);
    return true;
}

export function cancelPendingConnection() {
    if (pendingConnection?.tempPathElem?.parentNode) {
        pendingConnection.tempPathElem.remove();
    }
    pendingConnection = null;
}

/** Ports with a wire carry the class "connected" (collapsed nodes show only those). */
function markConnected(h) {
    if (!h?.element) return;
    h.element.classList.toggle('connected', connections.some(c => c.fromHandle === h.id || c.toHandle === h.id));
}

/** A wire dropped on a collapsed node's body goes to its best free port: same type first, then any free one. */
function portOnCollapsedNode(nodeEl, fromH) {
    const node = findNodeById(nodeEl.id);
    if (!node || node.id === fromH.nodeId) return null;
    const pool = fromH.type === 'output' ? node.inputs : node.outputs;
    const visible = pool.filter(h => h.element?.isConnected && h.key !== '__new__');
    const free = visible.filter(h => fromH.type === 'input' || h.acceptsMultiple || !connections.some(c => c.toHandle === h.id));
    return free.find(h => h.dataType === fromH.dataType) || free[0] || visible[0] || null;
}

function createConnection(outputHandleObj, inputHandleObj) {
    const connId = `conn-${outputHandleObj.id}-${inputHandleObj.id}`;
    let connectionDataType = outputHandleObj.dataType;

    // Every wire carries the same thing (a number per audio sample), so any output connects to any
    // input. The type only picks the wire's colour: the source's kind, else the target's.
    if (outputHandleObj.dataType === DATA_TYPE_GENERIC && inputHandleObj.dataType !== DATA_TYPE_GENERIC) {
        connectionDataType = inputHandleObj.dataType;
    }

    notifyUserEdit('connect');
    const connection = {
        id: connId,
        fromNode: outputHandleObj.nodeId, fromHandle: outputHandleObj.id,
        toNode: inputHandleObj.nodeId, toHandle: inputHandleObj.id,
        pathElement: document.createElementNS('http://www.w3.org/2000/svg', 'path'),
        dataType: connectionDataType
    };
    connection.pathElement.id = connId;
    connection.pathElement.dataset.connId = connId;
    connection.pathElement.classList.add(`connection-${connection.dataType || DATA_TYPE_GENERIC}`);
    // Wide, invisible twin path that receives the mouse, so thin wires are easy to hover/click.
    connection.hitElement = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    connection.hitElement.classList.add('connection-hit');
    connection.hitElement.dataset.connId = connId;
    connection.route = []; // zip ties this wire passes through, source -> target (see zipTies.js)
    if (connectionsSvg) { connectionsSvg.appendChild(connection.pathElement); connectionsSvg.appendChild(connection.hitElement); zipTies.bringToFront(); }
    connections.push(connection);
    markConnected(outputHandleObj); markConnected(inputHandleObj);

    updateConnectionPath(connection);
    updateConnectionStyle(connection);
    const hit = connection.hitElement;
    hit.addEventListener('mouseenter', () => { connection.hovered = true; updateConnectionStyle(connection); });
    hit.addEventListener('mouseleave', () => { connection.hovered = false; updateConnectionStyle(connection); });
    hit.addEventListener('mousedown', (e) => e.stopPropagation()); // don't start a workspace pan
    hit.addEventListener('click', (e) => {
        e.stopPropagation();
        window.appModules?.selectionManager?.clearSelection(); // so Delete removes only the wire
        selectConnection(connection.id);
    });
    scheduleGraphSync();
    return connection;
}

export function removeConnectionById(connId) {
    const index = connections.findIndex(c => c.id === connId);
    if (index > -1) {
        notifyUserEdit('disconnect');
        const conn = connections[index];
        if (conn.pathElement?.parentNode) conn.pathElement.remove();
        if (conn.hitElement?.parentNode) conn.hitElement.remove();
        if (selectedConnectionId === connId) selectedConnectionId = null;

        const toNodeInstance = findNodeById(conn.toNode);
        const toHandleObj = toNodeInstance?.inputs.find(h => h.id === conn.toHandle);
        if (toHandleObj) { toHandleObj.value = undefined; toNodeInstance.updateHandleBooleanStyle?.(toHandleObj); }

        connections.splice(index, 1);
        const fromHandleObj = findNodeById(conn.fromNode)?.outputs.find(h => h.id === conn.fromHandle);
        markConnected(fromHandleObj); markConnected(toHandleObj);
        if (findNodeById(conn.fromNode)?.collapsed || toNodeInstance?.collapsed) { // a collapsed node's port rail changed
            requestAnimationFrame(() => { updateConnectionsForNodeMovement(conn.fromNode); updateConnectionsForNodeMovement(conn.toNode); });
        }
        zipTies.onConnectionRemoved(connId);
        scheduleGraphSync();
    }
}

export function removeConnectionsForNode(nodeId) {
    const connsForNode = connections.filter(c => c.fromNode === nodeId || c.toNode === nodeId);
    // Iterate on a copy because removeConnectionById modifies the connections array
    [...connsForNode].forEach(c => removeConnectionById(c.id));
}

export function removeConnectionsForHandle(handleId) {
    const toRemove = connections.filter(c => c.fromHandle === handleId || c.toHandle === handleId);
    [...toRemove].forEach(conn => removeConnectionById(conn.id));
}

// This function is more for dynamic handle removal FROM THE NODE'S UI,
// ensuring connections are cleaned up first.
export function disconnectAndRemoveHandle(node, handleId) {
    // This function assumes `node` is the node instance, and `handleId` is the logical ID of the handle
    const handleToRemove = node.inputs.find(h => h.id === handleId) || node.outputs.find(h => h.id === handleId);
    if (!handleToRemove) {
        console.warn(`Attempted to disconnect/remove non-existent handle ${handleId} from node ${node.id}`);
        return;
    }
    removeConnectionsForHandle(handleId);

    // Remove the handle's UI element (wrapper) from the DOM
    if (handleToRemove.wrapperElement?.parentNode) {
        handleToRemove.wrapperElement.remove();
    }
    // Also remove the handle object from the node's internal inputs/outputs array
    if (handleToRemove.type === 'input') {
        node.inputs = node.inputs.filter(h => h.id !== handleId);
    } else {
        node.outputs = node.outputs.filter(h => h.id !== handleId);
    }
}

export function updateConnectionPath(connection) {
    const fromNode = findNodeById(connection.fromNode);
    const toNode = findNodeById(connection.toNode);
    if (!fromNode || !toNode) return;

    const fromH = fromNode.outputs.find(h => h.id === connection.fromHandle);
    const toH = toNode.inputs.find(h => h.id === connection.toHandle);
    if (!fromH?.element || !toH?.element) return;

    const rC = workspaceContainer?.getBoundingClientRect();
    if (!rC) return;

    const r1 = fromH.element.getBoundingClientRect();
    const r2 = toH.element.getBoundingClientRect();

    const x1 = r1.left + r1.width / 2 - rC.left;
    const y1 = r1.top + r1.height / 2 - rC.top;
    const x2 = r2.left + r2.width / 2 - rC.left;
    const y2 = r2.top + r2.height / 2 - rC.top;

    // Route through any zip ties: a chain of curves, each leaving/entering along the wire's direction.
    // Handles point right (+x); at a tie the wire crosses the strap along its normal, oriented forward.
    const pts = [{ x: x1, y: y1, dx: 1, dy: 0 }];
    for (const tieId of connection.route || []) {
        const s = zipTies.getSlot(tieId, connection.id);
        if (s) pts.push({ x: s.x, y: s.y, nx: s.nx, ny: s.ny });
    }
    pts.push({ x: x2, y: y2, dx: 1, dy: 0 });
    for (let i = 1; i < pts.length - 1; i++) {
        const prev = pts[i - 1], next = pts[i + 1], p = pts[i];
        const sign = Math.sign((next.x - prev.x) * p.nx + (next.y - prev.y) * p.ny) || 1;
        p.dx = p.nx * sign; p.dy = p.ny * sign;
    }
    let d;
    const segments = [];
    const z = window.appModules?.workspaceManager?.getScale?.() || 1;
    if (pts.length === 2) {
        d = getBezierPath(x1, y1, x2, y2, z);
        const off = Math.max(25 * z, Math.min(120 * z, Math.abs(x2 - x1) * 0.45));
        segments.push([{ x: x1, y: y1 }, { x: x1 + off, y: y1 }, { x: x2 - off, y: y2 }, { x: x2, y: y2 }]);
    } else {
        d = `M ${x1} ${y1}`;
        for (let i = 0; i < pts.length - 1; i++) {
            const a = pts[i], b = pts[i + 1];
            const L = Math.max(20 * z, Math.min(120 * z, Math.hypot(b.x - a.x, b.y - a.y) * 0.4));
            const c1 = { x: a.x + a.dx * L, y: a.y + a.dy * L }, c2 = { x: b.x - b.dx * L, y: b.y - b.dy * L };
            d += ` C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${b.x} ${b.y}`;
            segments.push([{ x: a.x, y: a.y }, c1, c2, { x: b.x, y: b.y }]);
        }
    }
    connection.segments = segments; // used to hit-test zip-tie cut lines
    connection.pathElement.setAttribute('d', d);
    connection.hitElement?.setAttribute('d', d);
}

export function updateAllConnectionPaths() {
    zipTies.renderAll();
    connections.forEach(updateConnectionPath);
}

export function updateConnectionsForNodeMovement(nodeId) {
    connections.forEach(conn => {
        if (conn.fromNode === nodeId || conn.toNode === nodeId) {
            updateConnectionPath(conn);
        }
    });
}

export function updateConnectionsFromHandle(handleId) { // Typically called when a handle's data type might change
    connections.filter(c => c.fromHandle === handleId || c.toHandle === handleId)
                 .forEach(updateConnectionStyle); // Just update style, path is likely fine
}

export function updateConnectionStyle(connection) {
    if (!connection?.pathElement) return;
    const fromNode = findNodeById(connection.fromNode);
    if (!fromNode) return;
    const fromHandle = fromNode.outputs.find(h => h.id === connection.fromHandle);
    if (!fromHandle) return;

    // Ensure connection.dataType reflects the source handle's current dataType
    // This is important if a handle's type can change dynamically.
    if (fromHandle.dataType !== DATA_TYPE_GENERIC && connection.dataType !== fromHandle.dataType) {
        connection.dataType = fromHandle.dataType;
    }

    // Reset classes and re-apply based on current data type
    connection.pathElement.className.baseVal = ''; // Clear all SVG classes
    connection.pathElement.classList.add(`connection-${connection.dataType || DATA_TYPE_GENERIC}`);
    if (connection.hovered) connection.pathElement.classList.add('connection-hover');
    if (connection.id === selectedConnectionId) connection.pathElement.classList.add('connection-selected');
    if (connection.insertTarget) connection.pathElement.classList.add('connection-insert');

    // Special styling for boolean connections based on source value
    if (connection.dataType === DATA_TYPE_BOOLEAN) {
        const v = fromNode.getOutputValue(fromHandle.id);
        if (typeof v === 'number') connection.pathElement.classList.add(v >= 0.5 ? 'connection-true' : 'connection-false');
    }
}

export function clearAllConnections() {
    // Must iterate on a copy, as removeConnectionById modifies the connections array
    [...connections].forEach(conn => removeConnectionById(conn.id));
    if (connectionsSvg) {
        connectionsSvg.innerHTML = ''; // Clear any remaining SVG content (like temp lines)
    }
    // connections array should be empty now.
}