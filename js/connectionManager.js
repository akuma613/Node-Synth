// js/connectionManager.js

import { getBezierPath, findNodeById } from './utils.js';
import { workspaceContainer, connectionsSvg } from './main.js'; // Assuming these are correctly exported from main.js
import { triggerEvaluation } from './evaluationEngine.js';
import { DATA_TYPE_BOOLEAN, DATA_TYPE_FLOAT, DATA_TYPE_SIGNAL, DATA_TYPE_GENERIC } from './config.js';
// getAudioContext is not directly used here, but node instances might use it.

export let connections = [];
let pendingConnection = null;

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
    tempPath.setAttribute('d', getBezierPath(x1, y1, x1, y1));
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
    pendingConnection.tempPathElem.setAttribute('d', getBezierPath(x1, y1, x2, y2));
}

export function finaliseConnection(targetElement) {
    if (!pendingConnection) return;
    if (pendingConnection.tempPathElem?.parentNode) {
        pendingConnection.tempPathElem.remove();
    }
    const fromH_obj = pendingConnection.fromHandle;
    pendingConnection = null; // Clear pending state immediately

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

                if (outputH_obj && inputH_obj && outputH_obj.nodeId !== inputH_obj.nodeId) {
                    const existingConnectionToInput = connections.find(c => c.toHandle === inputH_obj.id);
                    if (!inputH_obj.acceptsMultiple && existingConnectionToInput) {
                        console.warn(`Input ${inputH_obj.id} on node ${inputH_obj.nodeId} (${toNode_inst.type}) already connected and does not accept multiple connections.`);
                        triggerEvaluation(); return;
                    }
                    if (connections.find(c => c.fromHandle === outputH_obj.id && c.toHandle === inputH_obj.id)) {
                        console.warn(`Connection from ${outputH_obj.id} to ${inputH_obj.id} already exists.`);
                        triggerEvaluation(); return;
                    }
                    createConnection(outputH_obj, inputH_obj);
                } else if (outputH_obj && inputH_obj && outputH_obj.nodeId === inputH_obj.nodeId) {
                    console.warn("Cannot connect a node to itself through its own handles.");
                    triggerEvaluation();
                } else {
                    // console.warn("Invalid handle types for connection (e.g. input to input).");
                    triggerEvaluation();
                }
            } else { triggerEvaluation(); /* Target handle not found on node instance */ }
        } else { triggerEvaluation(); /* Target node not found */ }
    } else { triggerEvaluation(); /* Target element is not a handle */ }
}

export function cancelPendingConnection() {
    if (pendingConnection?.tempPathElem?.parentNode) {
        pendingConnection.tempPathElem.remove();
    }
    pendingConnection = null;
}

function createConnection(outputHandleObj, inputHandleObj) {
    const connId = `conn-${outputHandleObj.id}-${inputHandleObj.id}`;
    let connectionDataType = outputHandleObj.dataType;

    // Determine connection data type, promoting generic if one handle is specific
    if (outputHandleObj.dataType === DATA_TYPE_GENERIC && inputHandleObj.dataType !== DATA_TYPE_GENERIC) {
        connectionDataType = inputHandleObj.dataType;
    } else if (inputHandleObj.dataType === DATA_TYPE_GENERIC && outputHandleObj.dataType !== DATA_TYPE_GENERIC) {
        connectionDataType = outputHandleObj.dataType;
    } else if (outputHandleObj.dataType === DATA_TYPE_GENERIC && inputHandleObj.dataType === DATA_TYPE_GENERIC) {
        connectionDataType = DATA_TYPE_BOOLEAN; // Default for generic-to-generic
    }
    // If data types are compatible but different (e.g. float to boolean), evaluation engine handles coercion.

    const connection = {
        id: connId,
        fromNode: outputHandleObj.nodeId, fromHandle: outputHandleObj.id,
        toNode: inputHandleObj.nodeId, toHandle: inputHandleObj.id,
        pathElement: document.createElementNS('http://www.w3.org/2000/svg', 'path'),
        dataType: connectionDataType
    };
    connection.pathElement.id = connId;
    connection.pathElement.dataset.connId = connId; // For easier selection/deletion
    connection.pathElement.classList.add(`connection-${connection.dataType || DATA_TYPE_GENERIC}`);
    if (connectionsSvg) connectionsSvg.appendChild(connection.pathElement);
    connections.push(connection);

    const fromNodeInstance = findNodeById(outputHandleObj.nodeId);
    const toNodeInstance = findNodeById(inputHandleObj.nodeId);

    // Handle Web Audio API connections for SIGNAL types
    if (fromNodeInstance?.audioNode && toNodeInstance && outputHandleObj.dataType === DATA_TYPE_SIGNAL) {
        const sourceAudioInterface = fromNodeInstance.audioNode; // The main audio output of the source node
        let targetAudioInterface = null;

        if (inputHandleObj.dataType === DATA_TYPE_SIGNAL) {
            const toNodeInternalId = inputHandleObj._internalId; // The definition's _internalId for the input handle
            // console.log(`[ConnDebug] Create: Connecting to ${toNodeInstance.type}, Handle Name: ${inputHandleObj.name}, Handle _internalId: ${toNodeInternalId}`);

            // Determine the specific AudioNode target within the 'toNodeInstance'
            if (toNodeInstance.type === 'audio_out' && toNodeInternalId === 'audio_out_signal_in' && toNodeInstance.gainNode) {
                targetAudioInterface = toNodeInstance.gainNode;
            } else if (toNodeInstance.type === 'lowpass_filter' && toNodeInternalId === 'lowpass_filter_signal_in' && toNodeInstance.audioProcessingNode) {
                targetAudioInterface = toNodeInstance.audioProcessingNode;
            } else if (toNodeInstance.type === 'signal_adder' && toNodeInternalId === 'signal_adder_signal_in' && toNodeInstance.audioNode) {
                targetAudioInterface = toNodeInstance.audioNode; // Adder's audioNode is its input summing GainNode
            } else if (toNodeInstance.type === 'amplifier' && toNodeInternalId === 'amplifier_signal_in' && toNodeInstance.audioNode) {
                targetAudioInterface = toNodeInstance.audioNode; // Amplifier's audioNode is its GainNode
            } else if (toNodeInstance.type === 'graphical_eq' && toNodeInternalId === 'eq_signal_in' && toNodeInstance.inputGain) {
                targetAudioInterface = toNodeInstance.inputGain;
            } else if (toNodeInstance.type === 'reverb' && toNodeInternalId === 'reverb_signal_in' && toNodeInstance.audioProcessingNode) {
                targetAudioInterface = toNodeInstance.audioProcessingNode; // Convolver reverb's inputGainNode
            } else if (toNodeInstance.type === 'algorithmic_reverb' && toNodeInternalId === 'alg_reverb_signal_in' && toNodeInstance.audioProcessingNode) {
                targetAudioInterface = toNodeInstance.audioProcessingNode; // Algo reverb's worklet node
            }
            // Add more `else if` blocks here for other audio nodes that have specific input AudioNodes
            // associated with their 'Signal In' handles via `audioProcessingNode` or other uniquely named properties.
        }

        if (sourceAudioInterface && targetAudioInterface) {
            try {
                // console.log(`CONNECTING Web Audio: ${fromNodeInstance.type}.${outputHandleObj.name} -> ${toNodeInstance.type}.${inputHandleObj.name}`);
                sourceAudioInterface.connect(targetAudioInterface);
            } catch (e) {
                console.error("Web Audio connection error:", e, {
                    from: `${fromNodeInstance.type}.${outputHandleObj.name}`, to: `${toNodeInstance.type}.${inputHandleObj.name}`,
                    sourceAudioInterface, targetAudioInterface
                });
            }
        } else if (outputHandleObj.dataType === DATA_TYPE_SIGNAL && inputHandleObj.dataType === DATA_TYPE_SIGNAL) {
            console.warn("Web Audio signal connection: Source or Target Audio Interface not identified.", {
                fromNode: fromNodeInstance.type, toNode: toNodeInstance.type,
                fromHandle: outputHandleObj.name, toHandle: inputHandleObj.name,
                sourceAudioNode: sourceAudioInterface, resolvedTargetAudioInterface: targetAudioInterface,
                inputHandleInternalId: inputHandleObj._internalId
            });
        }
    }

    updateConnectionPath(connection);
    updateConnectionStyle(connection);
    connection.pathElement.addEventListener('click', (e) => {
        e.stopPropagation(); // Prevent node selection or workspace pan
        removeConnectionById(connection.id);
    });
    triggerEvaluation(); // Evaluate after new connection
}

export function removeConnectionById(connId) {
    const index = connections.findIndex(c => c.id === connId);
    if (index > -1) {
        const conn = connections[index];
        if (conn.pathElement?.parentNode) {
            conn.pathElement.remove();
        }

        const fromNodeInstance = findNodeById(conn.fromNode);
        const toNodeInstance = findNodeById(conn.toNode);
        const fromHandleObj = fromNodeInstance?.outputs.find(h => h.id === conn.fromHandle);
        const toHandleObj = toNodeInstance?.inputs.find(h => h.id === conn.toHandle);

        // Handle Web Audio API disconnections
        if (fromNodeInstance?.audioNode && toNodeInstance && fromHandleObj?.dataType === DATA_TYPE_SIGNAL && toHandleObj) {
            const sourceAudioInterface = fromNodeInstance.audioNode;
            let targetAudioInterface = null;

            if (toHandleObj.dataType === DATA_TYPE_SIGNAL) {
                const toNodeInternalId = toHandleObj._internalId;
                // console.log(`[ConnDebug] Remove: Disconnecting from ${toNodeInstance.type}, Handle Name: ${toHandleObj.name}, Handle _internalId: ${toNodeInternalId}`);

                if (toNodeInstance.type === 'audio_out' && toNodeInternalId === 'audio_out_signal_in' && toNodeInstance.gainNode) {
                    targetAudioInterface = toNodeInstance.gainNode;
                } else if (toNodeInstance.type === 'lowpass_filter' && toNodeInternalId === 'lowpass_filter_signal_in' && toNodeInstance.audioProcessingNode) {
                    targetAudioInterface = toNodeInstance.audioProcessingNode;
                } else if (toNodeInstance.type === 'signal_adder' && toNodeInternalId === 'signal_adder_signal_in' && toNodeInstance.audioNode) {
                    targetAudioInterface = toNodeInstance.audioNode;
                } else if (toNodeInstance.type === 'amplifier' && toNodeInternalId === 'amplifier_signal_in' && toNodeInstance.audioNode) {
                    targetAudioInterface = toNodeInstance.audioNode;
                } else if (toNodeInstance.type === 'graphical_eq' && toNodeInternalId === 'eq_signal_in' && toNodeInstance.inputGain) {
                    targetAudioInterface = toNodeInstance.inputGain;
                } else if (toNodeInstance.type === 'reverb' && toNodeInternalId === 'reverb_signal_in' && toNodeInstance.audioProcessingNode) {
                    targetAudioInterface = toNodeInstance.audioProcessingNode;
                } else if (toNodeInstance.type === 'algorithmic_reverb' && toNodeInternalId === 'alg_reverb_signal_in' && toNodeInstance.audioProcessingNode) {
                    targetAudioInterface = toNodeInstance.audioProcessingNode;
                }
                // Add more `else if` blocks for other audio nodes
            }

            if (sourceAudioInterface && targetAudioInterface) {
                try {
                    // console.log(`DISCONNECTING Web Audio: ${fromNodeInstance.type}.${fromHandleObj.name} from ${toNodeInstance.type}.${toHandleObj.name}`);
                    sourceAudioInterface.disconnect(targetAudioInterface);
                } catch (e) {
                    // This error can often be ignored if the connection was already severed or didn't fully form.
                    // console.warn("Web Audio disconnection error (might be benign):", e, {from: fromNodeInstance.type, to: toNodeInstance.type});
                }
            } else if (fromHandleObj.dataType === DATA_TYPE_SIGNAL && toHandleObj?.dataType === DATA_TYPE_SIGNAL) {
                // If a specific target wasn't found, log a warning.
                // A general `sourceAudioInterface.disconnect()` could be called, but it might break other valid connections from the same source.
                console.warn("Web Audio signal disconnection: Target Audio Interface not identified for precise disconnect.", {
                    fromNode: fromNodeInstance.type, toNode: toNodeInstance.type,
                    fromHandle: fromHandleObj.name, toHandle: toHandleObj?.name,
                    sourceAudioNode: sourceAudioInterface, resolvedTargetAudioInterface: targetAudioInterface,
                    inputHandleInternalId: toHandleObj?._internalId
                });
            }
        }

        // Reset value of the input handle that was disconnected (if not a signal)
        if (toNodeInstance && toHandleObj && toHandleObj.dataType !== DATA_TYPE_SIGNAL) {
            toHandleObj.value = undefined;
            // Update visual style if applicable (e.g., boolean handle color)
            if (typeof toNodeInstance.updateHandleBooleanStyle === 'function') {
                toNodeInstance.updateHandleBooleanStyle(toHandleObj);
            }
        }

        connections.splice(index, 1);
        triggerEvaluation(); // Re-evaluate after connection removal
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
    removeConnectionsForHandle(handleId); // Clean up logical connections and Web Audio connections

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

    connection.pathElement.setAttribute('d', getBezierPath(x1, y1, x2, y2));
}

export function updateAllConnectionPaths() {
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
    if (connection.dataType !== fromHandle.dataType) {
        connection.dataType = fromHandle.dataType;
    }

    // Reset classes and re-apply based on current data type
    connection.pathElement.className.baseVal = ''; // Clear all SVG classes
    connection.pathElement.classList.add(`connection-${connection.dataType || DATA_TYPE_GENERIC}`);

    // Special styling for boolean connections based on source value
    if (connection.dataType === DATA_TYPE_BOOLEAN) {
        const sourceValue = fromNode.getOutputValue(fromHandle.id); // Get current value
        if (sourceValue === 1 || sourceValue === true) {
            connection.pathElement.classList.add('connection-true');
        } else if (sourceValue === 0 || sourceValue === false) {
            connection.pathElement.classList.add('connection-false');
        }
    }
    // Could add similar logic for other data types if needed (e.g., signal active/inactive based on worklet state)
}

export function clearAllConnections() {
    // Must iterate on a copy, as removeConnectionById modifies the connections array
    [...connections].forEach(conn => removeConnectionById(conn.id));
    if (connectionsSvg) {
        connectionsSvg.innerHTML = ''; // Clear any remaining SVG content (like temp lines)
    }
    // connections array should be empty now.
}