import { Node } from './Node.js';
import { getNodeDefinition } from './nodeDefinitions.js';


let nextNodeId = 0;


export function createNodeInstance(type, x, y, sourceNodeData = null) {
   const definition = getNodeDefinition(type);
   if (!definition) {
       console.error(`No definition found for node type: ${type}`);
       return null;
   }
   const nodeId = `node-${nextNodeId++}`;
   const nodeInstance = new Node(nodeId, type, x, y, definition, sourceNodeData);
   return nodeInstance;
}


export function resetNodeIdCounter() { // Useful for clearWorkspace
   nextNodeId = 0;
}
