import { Node } from './Node.js';
import { getNodeDefinition } from './nodeDefinitions.js';


let nextNodeId = 0;


export function createNodeInstance(type, x, y, sourceNodeData = null, forcedId = null) {
   const definition = getNodeDefinition(type);
   if (!definition) {
       console.error(`No definition found for node type: ${type}`);
       return null;
   }
   // A saved id is kept (groups and project files refer to nodes by id; the engine keeps a node's state by id).
   let nodeId = forcedId;
   if (nodeId) { const m = /^node-(\d+)$/.exec(nodeId); if (m) nextNodeId = Math.max(nextNodeId, +m[1] + 1); }
   else nodeId = `node-${nextNodeId++}`;
   const nodeInstance = new Node(nodeId, type, x, y, definition, sourceNodeData);
   return nodeInstance;
}


export function resetNodeIdCounter() { // Useful for clearWorkspace
   nextNodeId = 0;
}
