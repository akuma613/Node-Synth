import { nodes } from './nodeManager.js';
import { evaluateCircuitIfDirty } from './evaluationEngine.js'; // Evaluate if state changed by animation


let animationFrameId = null;


function animationLoop(timestamp) {
   const timeSeconds = timestamp / 1000.0;
   let needsEvaluationAfterAnimation = false;


   nodes.forEach(node => {
       if (node.definition.onAnimate) { // Check if the definition has an animate method
           const stateChangedByAnimation = node.definition.onAnimate(node, timeSeconds); // Pass the node instance
           if (stateChangedByAnimation) {
               needsEvaluationAfterAnimation = true;
           }
       }
   });


   if (needsEvaluationAfterAnimation) {
       // The node's onAnimate should have called node.updateState() or similar,
       // which would then call triggerEvaluation().
       // So, evaluateCircuitIfDirty will pick it up.
   }
  
   // Ensure any pending evaluations (triggered by user actions or animations) are processed.
   evaluateCircuitIfDirty();




   animationFrameId = requestAnimationFrame(animationLoop);
}


export function startAnimationLoop() {
   if (animationFrameId) {
       cancelAnimationFrame(animationFrameId);
   }
   animationFrameId = requestAnimationFrame(animationLoop);
}


export function stopAnimationLoop() {
   if (animationFrameId) {
       cancelAnimationFrame(animationFrameId);
       animationFrameId = null;
   }
}
