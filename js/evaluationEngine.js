import { nodes, getNodeById } from './nodeManager.js';
import { connections, updateConnectionStyle } from './connectionManager.js';
import { DATA_TYPE_BOOLEAN, DATA_TYPE_FLOAT, DATA_TYPE_SIGNAL } from './config.js';


let evaluationNeeded = false;
let evaluationInProgress = false;


export function triggerEvaluation() {
   evaluationNeeded = true;
   // console.log("Evaluation triggered");
   // The actual call to evaluateCircuit will happen in the main loop or animation frame
   // to batch evaluations and avoid re-entrancy.
}


// This is the main evaluation function, called from animationLoop or main event loop
export function evaluateCircuitIfDirty() {
   if (evaluationNeeded && !evaluationInProgress) {
       // console.log("Evaluating circuit...");
       evaluationInProgress = true;
       try {
           _evaluateCircuit();
       } catch (e) {
           console.error("Error during circuit evaluation:", e);
       }
       evaluationInProgress = false;
       evaluationNeeded = false; // Reset flag after evaluation
   }
}




function _evaluateCircuit() {
   if (!nodes || nodes.length === 0) {
       // Update all connection styles even if no nodes (e.g. to clear them)
       connections.forEach(conn => updateConnectionStyle(conn));
       return;
   }
  
   const MAX_ITERATIONS = nodes.length * nodes.length + 20; // Safety for complex loops
   let iterations = 0;
   let changedInIteration;


   // Phase 1: Clear all input handle values (unless they are parameter inputs with defaults)
   // and reset output values that are not directly from state (like LFO which is time-based)
   nodes.forEach(node => {
       node.inputs.forEach(inputHandle => {
           // Don't clear if it's a parameter input that might have a UI-set value
           // The propagation loop will override if connected.
           // For now, let's clear all and let propagation fill them.
           inputHandle.value = undefined;
       });
       // For some nodes, output values are calculated in their 'evaluateSelf' or come from state.
       // LFOs update in animation loop. Input nodes have state.
       // Gate/MathOp outputs are calculated.
   });




   do {
       changedInIteration = false;
       iterations++;


       // Phase 2: Propagate connection values
       // This ensures all direct connections transmit their source's current output value
       // to the target input handle.
       connections.forEach(conn => {
           const fromNode = getNodeById(conn.fromNode);
           const toNode = getNodeById(conn.toNode);
           if (!fromNode || !toNode) return;


           const fromHandle = fromNode.outputs.find(h => h.id === conn.fromHandle);
           const toHandle = toNode.inputs.find(h => h.id === conn.toHandle);
           if (!fromHandle || !toHandle) return;


           let sourceValue = fromNode.getOutputValue(fromHandle.id); // Get current value based on fromNode's state


           // Type coercion based on target handle's dataType
           let valueForTarget = sourceValue;
           if (sourceValue !== undefined) {
               if (toHandle.dataType === DATA_TYPE_BOOLEAN) {
                   valueForTarget = (parseFloat(sourceValue) >= 0.5 && sourceValue !== undefined) ? 1 : 0;
               } else if (toHandle.dataType === DATA_TYPE_FLOAT || toHandle.dataType === DATA_TYPE_SIGNAL) {
                   valueForTarget = parseFloat(sourceValue);
                   if (isNaN(valueForTarget)) valueForTarget = 0; // Default for invalid float/signal
               }
           }
          
           if (toHandle.value !== valueForTarget) {
               toHandle.value = valueForTarget;
               changedInIteration = true;
                // Update toNode's parameter if this input handle controls one
               if (toHandle.paramKey && toNode.state[toHandle.paramKey] !== valueForTarget) {
                   let update = {}; update[toHandle.paramKey] = valueForTarget;
                   toNode.updateState(update, { evaluate: false }); // Update state, but don't trigger full re-eval yet
               }
           }
       });




       // Phase 3: Evaluate each node based on its current input handle values
       // Nodes' `evaluateSelf` might update their internal state, which in turn affects their `getOutputValue`.
       nodes.forEach(node => {
           const inputValuesMap = {};
           node.inputs.forEach(h => inputValuesMap[h.id] = h.value);
          
           // Node's internal evaluation logic (e.g. for Gate, MathOp)
           // This might call node.updateState({ someCalculatedValue: result })
           const previousOutputValues = {};
           node.outputs.forEach(outH => previousOutputValues[outH.id] = node.getOutputValue(outH.id));


           // definition.evaluate may return true to say "something I expose changed" (e.g. a Send node whose
           // value is read by Receive nodes without a wire), forcing another propagation pass.
           if (node.evaluateSelf(inputValuesMap) === true) changedInIteration = true;


           // Check if any output values changed due to this evaluation
           node.outputs.forEach(outH => {
               if (previousOutputValues[outH.id] !== node.getOutputValue(outH.id)) {
                   changedInIteration = true;
               }
           });
       });
      
       // Phase 4: Update visual styles of connections based on new source handle values
       // Also update handle boolean styles
       connections.forEach(conn => updateConnectionStyle(conn));
       nodes.forEach(node => {
           node.inputs.forEach(h => node.updateHandleBooleanStyle(h));
           node.outputs.forEach(h => {
               h.value = node.getOutputValue(h.id); // Ensure handle.value is current for tooltip
               node.updateHandleBooleanStyle(h);
           });
       });




   } while (changedInIteration && iterations < MAX_ITERATIONS);


   if (iterations >= MAX_ITERATIONS) {
       console.warn("Max evaluation iterations reached. Possible unstable circuit or bug.");
   }


   // Final Phase: Update all node displays (like Output node value, Input node toggle state display)
   nodes.forEach(node => node.updateDisplay());
   // console.log("Evaluation finished.");
}
