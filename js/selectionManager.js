import { removeNode, addNodeToWorkspace, getAllNodes } from './nodeManager.js'; // addNodeToWorkspace is now correctly imported
import { cancelPendingConnection, clearConnectionSelection, deleteSelectedConnection, getSelectedConnectionId } from './connectionManager.js';
import { triggerEvaluation } from './evaluationEngine.js';
import { lastMousePositionInWorkspace, getScale } from './workspaceManager.js';
import * as zipTies from './zipTies.js';

export let selectedNodeIds = [];
let clipboardNodeData = [];

// Set when the user presses on a node that is already part of a multi-selection: the group is kept so
// it can be dragged together; if the press ends without a drag it becomes a plain click on that node.
let pendingSingleSelectId = null;

/**
 * Selection on mousedown on a node.
 *   toggle (Shift / Ctrl / Cmd): add or remove the node.
 *   plain press on an unselected node: select only it.
 *   plain press on an already-selected node in a group: keep the group (to drag it together);
 *     resolvePendingNodeClick(false) on mouseup without a drag then selects only that node.
 */
export function updateSelectionOnNodeClick(nodeIdToUpdate, isToggleKey) {
    const node = getAllNodes().find(n => n.id === nodeIdToUpdate);
    if (!node) return;
    clearConnectionSelection();
    pendingSingleSelectId = null;

    const currentlySelected = selectedNodeIds.includes(nodeIdToUpdate);

    if (isToggleKey) {
        if (currentlySelected) {
            selectedNodeIds = selectedNodeIds.filter(id => id !== nodeIdToUpdate);
            node.element.classList.remove('selected');
        } else {
            selectedNodeIds.push(nodeIdToUpdate);
            node.element.classList.add('selected');
        }
    } else if (currentlySelected && selectedNodeIds.length > 1) {
        pendingSingleSelectId = nodeIdToUpdate;
    } else if (!currentlySelected) {
        clearAllSelectionsExcept(nodeIdToUpdate);
        selectedNodeIds = [nodeIdToUpdate];
        node.element.classList.add('selected');
    }
}

/** Called on mouseup after a node press: a press that didn't turn into a drag selects only that node. */
export function resolvePendingNodeClick(didDrag) {
    const id = pendingSingleSelectId;
    pendingSingleSelectId = null;
    if (!id || didDrag) return;
    const node = getAllNodes().find(n => n.id === id);
    if (!node) return;
    clearAllSelectionsExcept(id);
    selectedNodeIds = [id];
    node.element.classList.add('selected');
}

function clearAllSelectionsExcept(excludeNodeId = null) {
    selectedNodeIds.forEach(id => {
        if (id !== excludeNodeId) {
            const node = getAllNodes().find(n => n.id === id);
            if (node) node.element.classList.remove('selected');
        }
    });
    // Update selectedNodeIds after removing classes
    if (excludeNodeId) {
        selectedNodeIds = [excludeNodeId];
    } else {
        selectedNodeIds = [];
    }
}

export function clearSelection() {
    clearConnectionSelection();
    zipTies.clearTieSelection();
    selectedNodeIds.forEach(id => {
        const node = getAllNodes().find(n => n.id === id);
        if (node) node.element.classList.remove('selected');
    });
    selectedNodeIds = [];
}

export function getPrimarySelectedNode() {
    if (selectedNodeIds.length > 0) {
        return getAllNodes().find(n => n.id === selectedNodeIds[selectedNodeIds.length - 1]);
    }
    return null;
}

export function deleteSelectedNodes() {
    if (selectedNodeIds.length === 0) return;
    [...selectedNodeIds].forEach(nodeId => {
        removeNode(nodeId);
    });
    selectedNodeIds = [];
    clipboardNodeData = [];
    triggerEvaluation(); // This is correctly placed
}

export function copySelectedNodes() {
    if (selectedNodeIds.length > 0) {
        clipboardNodeData = selectedNodeIds.map(id => {
            const nodeToCopy = getAllNodes().find(n => n.id === id);
            if (nodeToCopy && typeof nodeToCopy.serialize === 'function') {
                return nodeToCopy.serialize();
            }
            return null;
        }).filter(Boolean);
        // console.log("Nodes copied to clipboard:", clipboardNodeData);
    } else {
        clipboardNodeData = [];
    }
}

export function pasteNodes() {
    if (clipboardNodeData && clipboardNodeData.length > 0) {
        clearSelection();

        const currentScale = getScale(); // Get current scale for offset adjustment
        const PASTE_OFFSET_X = 30 / currentScale;
        const PASTE_OFFSET_Y = 30 / currentScale;

        let basePasteX = lastMousePositionInWorkspace.x;
        let basePasteY = lastMousePositionInWorkspace.y;
        
        let offsetXFromAnchor = 0;
        let offsetYFromAnchor = 0;

        if (clipboardNodeData.length > 0 && clipboardNodeData[0] && clipboardNodeData[0].x !== undefined) {
            offsetXFromAnchor = basePasteX - clipboardNodeData[0].x;
            offsetYFromAnchor = basePasteY - clipboardNodeData[0].y;
        }

        const newPastedNodesIds = [];
        clipboardNodeData.forEach((nodeData, index) => {
            let pasteX, pasteY;
            if (clipboardNodeData.length === 1) {
                 pasteX = basePasteX + (index * PASTE_OFFSET_X * 0.2); 
                 pasteY = basePasteY + (index * PASTE_OFFSET_Y * 0.2);
            } else {
                pasteX = nodeData.x + offsetXFromAnchor + (index * PASTE_OFFSET_X * 0.1);
                pasteY = nodeData.y + offsetYFromAnchor + (index * PASTE_OFFSET_Y * 0.1);
            }
            
            const newNode = addNodeToWorkspace(nodeData.type, pasteX, pasteY, nodeData); // << Uses imported addNodeToWorkspace
            if (newNode) {
                newPastedNodesIds.push(newNode.id);
            }
        });

        newPastedNodesIds.forEach(id => {
            const node = getAllNodes().find(n => n.id === id);
            if (node) {
                selectedNodeIds.push(id); // Add to current selection array
                node.element.classList.add('selected');
            }
        });
        triggerEvaluation(); // This is correctly placed
    }
}

export function initSelectionHotkeys() {
    document.addEventListener('keydown', (e) => {
        const activeEl = document.activeElement;
        const isInputFocused = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'SELECT' || activeEl.tagName === 'TEXTAREA');

        if (e.key === "Escape") {
            e.preventDefault();
            const connManager = window.appModules && window.appModules.connectionManager;
            if (connManager && connManager.isConnectionPending && connManager.isConnectionPending()) { // Check function exists
                cancelPendingConnection();
            } else if (getSelectedConnectionId()) {
                clearConnectionSelection();
            } else if (zipTies.hasSelection()) {
                zipTies.clearTieSelection();
            } else if (selectedNodeIds.length > 0) {
                clearSelection();
            }
            return;
        }

        if (isInputFocused && !(e.ctrlKey || e.metaKey)) {
            if ((e.key === "Delete" || e.key === "Backspace") && (activeEl.tagName === 'INPUT' && (activeEl.type === 'text' || activeEl.type === 'number'))) {
                 return;
            } else if (e.key === "Delete" || e.key === "Backspace") {
                // Allow node deletion if not in specific input types
            }
            else { return; }
        }

        if (e.key === "Delete" || e.key === "Backspace") {
            // Check again for input focus to be absolutely sure, as some elements might not be strictly INPUT/TEXTAREA
            const targetTagName = document.activeElement?.tagName.toLowerCase();
            if (targetTagName !== 'input' && targetTagName !== 'textarea' && targetTagName !== 'select') {
                 e.preventDefault();
                 if (deleteSelectedConnection()) return; // a selected wire takes priority
                 zipTies.deleteSelectedTies();           // selected ties and nodes go together
                 deleteSelectedNodes();
            }
        } else if (e.ctrlKey || e.metaKey) {
            if (e.key.toLowerCase() === 'c') {
                if (!isInputFocused) { e.preventDefault(); copySelectedNodes(); }
            } else if (e.key.toLowerCase() === 'v') {
                 if (!isInputFocused) { e.preventDefault(); pasteNodes(); }
            } else if (e.key.toLowerCase() === 'a') {
                 if (!isInputFocused) {
                    e.preventDefault();
                    selectAllNodes();
                 }
            }
        }
    });
}

export function selectAllNodes() {
    clearSelection();
    getAllNodes().forEach(node => {
        selectedNodeIds.push(node.id);
        node.element.classList.add('selected');
    });
}