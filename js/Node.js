// js/Node.js
import { DATA_TYPE_BOOLEAN, DATA_TYPE_FLOAT, DATA_TYPE_SIGNAL, DATA_TYPE_GENERIC, MONOKAI, categorySlug } from './config.js';
import { triggerEvaluation } from './evaluationEngine.js';


let nextHandleIdCounter = 0;


export class Node {
   constructor(id, type, x, y, definition, sourceNodeData = null) {
       this.id = id;
       this.type = type;
       this.x = x;
       this.y = y;
       this.definition = definition;


       this.element = document.createElement('div');
       this.element.id = this.id;
       this.element.className = 'node';
       this.element.dataset.type = this.type;
       this.element.dataset.category = categorySlug(definition.category); // drives the header stripe colour
       this.element.style.left = `${this.x}px`;
       this.element.style.top = `${this.y}px`;


       this.titleEl = document.createElement('div');
       this.titleEl.className = 'node-title';
       this.titleEl.textContent = typeof definition.title === 'function'
           ? definition.title(sourceNodeData || definition.defaultState || {})
           : definition.title;
       this.element.appendChild(this.titleEl);


       this.mainContentEl = document.createElement('div');
       this.mainContentEl.className = 'node-main-content';
       this.element.appendChild(this.mainContentEl);


       this.outputsContainer = document.createElement('div');
       this.outputsContainer.className = 'node-outputs-container io-container';


       this.nodeSpecificContentEl = document.createElement('div');
       this.nodeSpecificContentEl.className = 'node-specific-content';


       this.inputsContainer = document.createElement('div'); // For standalone input handles
       this.inputsContainer.className = 'node-inputs-container io-container';


       this.mainContentEl.appendChild(this.outputsContainer);
       this.mainContentEl.appendChild(this.nodeSpecificContentEl);
       this.mainContentEl.appendChild(this.inputsContainer); // Standalone inputs appear last


       this.inputs = [];
       this.outputs = [];
       this.internalElements = {};


       this.state = JSON.parse(JSON.stringify(definition.defaultState || {}));
       // ... (state merging logic) ...
       if (sourceNodeData) {
           for (const key in this.state) {
               if (sourceNodeData[key] !== undefined) {
                   if (Array.isArray(sourceNodeData[key]) || (typeof sourceNodeData[key] === 'object' && sourceNodeData[key] !== null)) {
                       this.state[key] = JSON.parse(JSON.stringify(sourceNodeData[key]));
                   } else {
                       this.state[key] = sourceNodeData[key];
                   }
               }
           }
           if ((this.type === 'input' || this.type === 'float_input') && sourceNodeData.value !== undefined) this.state.value = sourceNodeData.value;
           if (this.type === 'float_input' && sourceNodeData.floatInputText !== undefined) this.state.floatInputText = sourceNodeData.floatInputText;
       }




       // buildUI IS NOW RESPONSIBLE FOR CREATING THE HANDLE CIRCLE for inputs with UI
       if (this.definition.buildUI) {
           this.definition.buildUI(this, this.nodeSpecificContentEl, sourceNodeData);
       }


       if (this.definition.handles) {
           (this.definition.handles.outputs || []).forEach((outputDef, index) => {
               this._addHandle('output', outputDef, index); // Outputs always get full wrapper
           });
           (this.definition.handles.inputs || []).forEach((inputDef, index) => {
               this._addHandle('input', inputDef, index); // _addHandle will check if UI already created the circle
           });
       }
      
       this.refreshDynamicHandles = () => {
           if (this.definition.refreshDynamicHandles) {
               this.definition.refreshDynamicHandles(this);
           }
       };


       // ... (event listener, onCreate, updateDisplay calls same) ...
       this.element.addEventListener('mousedown', (e) => {
           const target = e.target;
           const noDragTags = ['INPUT', 'SELECT', 'BUTTON', 'TEXTAREA'];
           const noDragClasses = ['handle']; // Only the handle circle itself
           // Remove 'handle-label' if labels are part of non-draggable UI rows
           const noDragParents = ['.filter-graph-canvas', '.audio-visualizer-canvas', '.plotter-canvas'];


           if (noDragTags.includes(target.tagName) ||
               noDragClasses.some(cls => target.classList.contains(cls)) ||
               noDragParents.some(selector => target.closest(selector))) {
               return;
           }
           const selectionManager = window.appModules?.selectionManager;
           if (selectionManager?.updateSelectionOnNodeClick) {
               selectionManager.updateSelectionOnNodeClick(this.id, e.shiftKey || e.ctrlKey || e.metaKey);
           }
           const workspaceModule = window.appModules?.workspaceManager;
           if (workspaceModule?.setPotentiallyDraggingNode) {
                workspaceModule.setPotentiallyDraggingNode(this, e);
           }
           e.stopPropagation();
       });


       if (this.definition.onCreate) this.definition.onCreate(this, sourceNodeData);
       this.refreshDynamicHandles();
       this.updateDisplay();
   }


   // Helper to generate a consistent ID for handle circles created by buildUI
   static getDomHandleId(nodeId, type, handleNameOrIndex) {
       return `dom-handle-${nodeId}-${type}-${String(handleNameOrIndex).replace(/\s+/g, '')}`;
   }


   _addHandle(type, handleDef, positionIndex) {
       const uniqueHandleLogicId = `handle_${this.id}_${type}_${(handleDef.name || 'h').replace(/\s+/g, '')}_${positionIndex}_${nextHandleIdCounter++}`;
       const dataType = typeof handleDef.dataType === 'function' ? handleDef.dataType(this.state) : handleDef.dataType;


       let handleElement;
       let handleWrapper = null; // Will only be created for outputs or standalone inputs
       let labelElement = null;  // Only for outputs or standalone inputs


       // For Inputs with paramKey, buildUI is expected to have created the .handle element
       // as part of the .inline-controls row.
       if (type === 'input' && handleDef.paramKey) {
           // Try to find the pre-rendered handle circle
           const domHandleId = Node.getDomHandleId(this.id, 'input', handleDef.paramKey || handleDef.name || positionIndex);
           handleElement = this.nodeSpecificContentEl.querySelector(`#${domHandleId}`);
          
           if (!handleElement) {
               console.warn(`Node ${this.id}: Pre-rendered handle circle not found for input ${handleDef.name || handleDef.paramKey}. Falling back to standalone.`);
               // Fallback: create it as a standalone handle if not found (shouldn't happen with correct buildUI)
               // This indicates an issue in the respective buildUI method.
               // To ensure functionality, we'll create a full wrapper.
               // This part of the fallback is removed to enforce the new pattern.
               // If buildUI doesn't create it, connection won't work for this handle.
               // It's better to see the error than have a wrongly positioned handle.
                console.error(`FATAL: Handle element for ${handleDef.name} (paramKey: ${handleDef.paramKey}) not created by buildUI in node ${this.type}. This handle will not be interactive.`);
                return null; // Or throw error
           }
           // The wrapper and label are part of the inline-controls div created in buildUI
           handleWrapper = handleElement.closest('.inline-controls'); // The row is its "wrapper"
           // The label is also part of inline-controls, not managed here.
       } else {
           // For Outputs, or Inputs WITHOUT paramKey (standalone inputs)
           handleWrapper = document.createElement('div');
           handleWrapper.className = `handle-wrapper handle-wrapper-${type}`;
           if (type === 'input') handleWrapper.classList.add('standalone-handle'); // For specific CSS
           handleWrapper.dataset.handleId = uniqueHandleLogicId;


           labelElement = document.createElement('div');
           labelElement.className = 'handle-label';
           labelElement.textContent = handleDef.name || handleDef.dataType;
           labelElement.addEventListener('mousedown', (e) => e.stopPropagation());
           handleWrapper.appendChild(labelElement);


           handleElement = document.createElement('div');
           const domHandleId = Node.getDomHandleId(this.id, type, handleDef.name || positionIndex);
           handleElement.id = domHandleId; // Assign ID for potential querying
           handleWrapper.appendChild(handleElement);


           if (type === 'input') this.inputsContainer.appendChild(handleWrapper);
           else this.outputsContainer.appendChild(handleWrapper);
       }


       // Common setup for all handleElement instances (pre-created or new)
       handleElement.className = `handle handle-${type} ${dataType || DATA_TYPE_GENERIC}`;
       if (handleDef.className) {
           handleDef.className.split(' ').forEach(cls => handleElement.classList.add(cls));
       }
       handleElement.dataset.nodeId = this.id;
       handleElement.dataset.handleId = uniqueHandleLogicId; // Use the logic ID for connections
       handleElement.dataset.type = type;
       handleElement.dataset.dataType = dataType;
       if (handleDef.name) handleElement.dataset.name = handleDef.name;
       if (handleDef.acceptsMultiple) handleElement.dataset.acceptsMultiple = "true";




       const handleObj = {
           id: uniqueHandleLogicId, // This ID is for logic and connections
           nodeId: this.id,
           type: type,
           value: undefined,
           dataType: dataType,
           element: handleElement, // The clickable circle
           wrapperElement: handleWrapper, // Might be the .inline-controls row or a dedicated wrapper
           labelElement: labelElement, // Only for outputs/standalone inputs
           positionIndex: positionIndex,
           name: handleDef.name,
           _internalId: handleDef._internalId || null,
           // For SIGNAL inputs: name of the property on the node instance holding the Web Audio
           // node that incoming signals connect to (e.g. 'gainNode', 'audioProcessingNode').
           audioTarget: type === 'input' ? (handleDef.audioTarget || null) : undefined,
           getValueFn: type === 'output' ? handleDef.getValue : undefined,
           paramKey: type === 'input' ? handleDef.paramKey : undefined,
           acceptsMultiple: handleDef.acceptsMultiple || false,
           dynamic: handleDef.dynamic || false,
           hasUIControl: !!(type === 'input' && handleDef.paramKey) // Flag for UI pairing
       };


       if (type === 'input') this.inputs.push(handleObj);
       else this.outputs.push(handleObj);
      
       // Attach event listeners
       const connectionManager = window.appModules?.connectionManager;
       const tooltipManager = window.appModules?.tooltipManager;


       handleElement.addEventListener('mousedown', (e) => {
           e.stopPropagation();
           if (connectionManager?.startConnectionDrawing) {
                connectionManager.startConnectionDrawing(handleObj);
           }
       });
       // ... (tooltip listeners same)
        handleElement.addEventListener('mouseenter', (e) => {
           if (tooltipManager?.showTooltip) {
               tooltipManager.showTooltip(handleObj, e.clientX, e.clientY);
           }
       });
       handleElement.addEventListener('mousemove', (e) => {
            if (tooltipManager?.updateTooltipPosition) {
               tooltipManager.updateTooltipPosition(e.clientX, e.clientY, handleObj.id);
           }
       });
       handleElement.addEventListener('mouseleave', () => {
            if (tooltipManager?.hideTooltip) {
               tooltipManager.hideTooltip();
           }
       });


       return handleObj;
   }


   // ... (updateState, getOutputValue, evaluateSelf, animate, updateDisplay, updateHandleBooleanStyle, destroy, serialize methods are mostly unchanged in their core logic, but their effects are now within the new layout)
   updateState(newStatePartial, options = { evaluate: true }) {
       const oldState = JSON.parse(JSON.stringify(this.state));
       let changed = false;
       for (const key in newStatePartial) {
           if (this.state.hasOwnProperty(key) || newStatePartial.hasOwnProperty(key)) {
               if (JSON.stringify(this.state[key]) !== JSON.stringify(newStatePartial[key])) {
                   if (Array.isArray(newStatePartial[key]) || (typeof newStatePartial[key] === 'object' && newStatePartial[key] !== null)) {
                       this.state[key] = JSON.parse(JSON.stringify(newStatePartial[key]));
                   } else {
                       this.state[key] = newStatePartial[key];
                   }
                   changed = true;
               }
           }
       }


       if (changed) {
           if (this.definition.onStateUpdate) {
               this.definition.onStateUpdate(this, oldState, this.state);
           }
           this.updateDisplay();


           if (typeof this.definition.title === 'function') {
               this.titleEl.textContent = this.definition.title(this.state);
           }
          
           this.outputs.forEach(outHandle => {
               const handleDef = this.definition.handles?.outputs?.find(
                   def => def._internalId === outHandle._internalId || def.name === outHandle.name || this.definition.handles.outputs.indexOf(def) === outHandle.positionIndex
               );
               if (handleDef && typeof handleDef.dataType === 'function') {
                   const newDataType = handleDef.dataType(this.state);
                   if (outHandle.dataType !== newDataType) {
                       outHandle.dataType = newDataType;
                       let classes = ['handle', 'output', newDataType];
                       const originalDefClassName = this.definition.handles?.outputs?.[outHandle.positionIndex]?.className;
                       if (originalDefClassName) {
                           originalDefClassName.split(' ').forEach(cls => classes.push(cls));
                       }
                       outHandle.element.className = classes.join(' ');
                      
                       const connMod = window.appModules?.connectionManager;
                       if (connMod?.updateConnectionsFromHandle) {
                            connMod.updateConnectionsFromHandle(outHandle.id);
                       }
                   }
               }
           });


           if (options.evaluate) {
               triggerEvaluation();
           }
       }
   }


   getOutputValue(handleId) {
       const handle = this.outputs.find(h => h.id === handleId);
       if (handle?.getValueFn) {
           try {
               return handle.getValueFn(this.state, this);
           } catch (e) {
               console.error(`Error in getValueFn for handle ${handleId} on node ${this.id} (${this.type}):`, e);
               return undefined;
           }
       }
       return undefined;
   }


   evaluateSelf(inputValues) {
       if (this.definition.evaluate) {
           return this.definition.evaluate(this, inputValues);
       }
   }
  
   animate(timeSeconds) {
       if (this.definition.onAnimate) {
           this.definition.onAnimate(this, timeSeconds);
       }
   }


   updateDisplay() { // This will call the definition's updateDisplay
       if (this.definition.updateDisplay) {
           this.definition.updateDisplay(this);
       }
       // Update boolean styles on ALL handles (pre-created or standalone)
       this.outputs.forEach(outHandle => {
           const value = this.getOutputValue(outHandle.id);
           outHandle.value = value; // Store for tooltip
           this.updateHandleBooleanStyle(outHandle);
       });
       this.inputs.forEach(inHandle => { // Input handles also might show boolean state from propagated value
           // For inputs with UI controls, their 'value' is already on the handle object from evaluationEngine
           this.updateHandleBooleanStyle(inHandle);
       });
   }
  
   updateHandleBooleanStyle(handle) {
       if (!handle?.element) return;
       if (handle.dataType === DATA_TYPE_BOOLEAN) {
           handle.element.classList.remove('handle-state-true', 'handle-state-false');
           if (handle.value === 1 || handle.value === true) {
               handle.element.classList.add('handle-state-true');
           } else if (handle.value === 0 || handle.value === false) {
               handle.element.classList.add('handle-state-false');
           }
       }
   }


   destroy() {
       if (this.definition.onRemove) {
           this.definition.onRemove(this);
       }
       // Remove dedicated handle wrappers (outputs, standalone inputs)
       this.outputs.forEach(h => { if(h.wrapperElement && h.wrapperElement.classList.contains('handle-wrapper')) h.wrapperElement.remove(); });
       this.inputs.forEach(h => { if(h.wrapperElement && h.wrapperElement.classList.contains('handle-wrapper')) h.wrapperElement.remove(); });
       // Note: Input handles part of .inline-controls are removed when the node.element is removed or when their inline-controls row is removed by buildUI/refreshDynamicHandles.
       if(this.element) this.element.remove();
   }


   serialize() {
       const data = {
           id: this.id, type: this.type, x: this.x, y: this.y,
           ...JSON.parse(JSON.stringify(this.state))
       };
       return data;
   }
}
