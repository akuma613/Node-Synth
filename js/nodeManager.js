// js/nodeManager.js
import { createNodeInstance, resetNodeIdCounter as resetFactoryNodeIdCounter } from './nodeFactory.js';
import { workspace } from './main.js';
import { removeConnectionsForNode, updateConnectionsForNodeMovement } from './connectionManager.js';
import { initNodeForTransport } from './transport.js';
import { notifyUserEdit } from './editEvents.js';


export let nodes = [];


export function addNodeToWorkspace(type, x, y, sourceNodeData = null) {
   const newNodeInstance = createNodeInstance(type, x, y, sourceNodeData);
   if (newNodeInstance) {
       notifyUserEdit('add-node');
       nodes.push(newNodeInstance);
       if (workspace) {
           workspace.appendChild(newNodeInstance.element);
       } else {
           console.error("Workspace element not found in nodeManager.addNodeToWorkspace");
       }
       initNodeForTransport(newNodeInstance); // while stopped, start at its beginning values
       return newNodeInstance;
   }
   return null;
}


export function removeNode(nodeId) {
   const nodeIndex = nodes.findIndex(n => n.id === nodeId);
   if (nodeIndex > -1) {
       notifyUserEdit('remove-node');
       const nodeToRemove = nodes[nodeIndex];
       // Remove wires first, while the node's Web Audio objects still exist, so they can be
       // disconnected precisely. destroy() (onRemove) then releases those audio objects.
       removeConnectionsForNode(nodeId);
       nodeToRemove.destroy();
       nodes.splice(nodes.indexOf(nodeToRemove), 1);
   }
}


export function getNodeById(nodeId) {
   return nodes.find(n => n.id === nodeId);
}


export function getAllNodes() {
   return nodes;
}


export function clearAllNodes() {
   [...nodes].forEach(node => removeConnectionsForNode(node.id));
   [...nodes].forEach(node => node.destroy());
   nodes = [];
   if(workspace) workspace.innerHTML = '';
   resetFactoryNodeIdCounter();
}


export function updateMovedNode(nodeId, newX, newY) {
   const node = getNodeById(nodeId);
   if (node) {
       node.x = newX;
       node.y = newY;
       node.element.style.left = `${newX}px`;
       node.element.style.top = `${newY}px`;
       updateConnectionsForNodeMovement(nodeId);
   }
}

