// js/main.js
import { initAudioContext, resumeAudioContextOnGesture, getAudioContext } from './audioManager.js';
import { nodeDefinitions as allNodeDefs, getNodeDefinition } from './nodeDefinitions.js';
import { addNodeToWorkspace, clearAllNodes } from './nodeManager.js';
import { resetWorkspaceView, initWorkspaceInteractions, zoomAtPoint, getScale } from './workspaceManager.js';
import { startAnimationLoop, stopAnimationLoop } from './animationEngine.js';
import { initializeTooltip } from './tooltipManager.js';
import { initSelectionHotkeys, clearSelection } from './selectionManager.js';
import { updateAllConnectionPaths, clearAllConnections as clearAllConnManagerConnections } from './connectionManager.js';
import { triggerEvaluation } from './evaluationEngine.js';
import { NODE_CATEGORIES } from './config.js';

// --- DOM Elements (re-queried in DOMContentLoaded for safety) ---
export let palette;
export let workspaceContainer;
export let workspace;
export let connectionsSvg;
let tooltipElement; // Not exported, initialized locally

// Expose modules globally
window.appModules = {
   // Populated by initializeAppModules
};

async function initializeAppModules() {
   // Dynamically import all modules and store them in window.appModules
   window.appModules.audioManager = await import('./audioManager.js');
   window.appModules.nodeManager = await import('./nodeManager.js');
   window.appModules.connectionManager = await import('./connectionManager.js');
   window.appModules.workspaceManager = await import('./workspaceManager.js');
   window.appModules.selectionManager = await import('./selectionManager.js');
   window.appModules.evaluationEngine = await import('./evaluationEngine.js');
   window.appModules.animationEngine = await import('./animationEngine.js');
   window.appModules.tooltipManager = await import('./tooltipManager.js');
   window.appModules.uiBuilder = await import('./uiBuilder.js');
   window.appModules.nodeDefinitions = await import('./nodeDefinitions.js');
   window.appModules.nodeFactory = await import('./nodeFactory.js');
   const NodeModule = await import('./Node.js');
   window.appModules.Node = NodeModule.Node;
   window.appModules.config = await import('./config.js');
   window.appModules.utils = await import('./utils.js');
}

function populatePalette() {
   if (!palette) {
       console.error("Palette element not found for populatePalette!");
       return;
   }
   palette.innerHTML = '<h2>Nodes</h2>'; // Clear existing palette items

   const categories = {};
   const loadedNodeDefinitions = window.appModules.nodeDefinitions?.nodeDefinitions || allNodeDefs;

   for (const type in loadedNodeDefinitions) {
       const def = loadedNodeDefinitions[type];
       if (!def.category) {
           def.category = NODE_CATEGORIES.GENERAL || "Uncategorized";
       }
       if (!categories[def.category]) {
           categories[def.category] = [];
       }
       categories[def.category].push({ type, definition: def });
   }

   const categoryOrder = [NODE_CATEGORIES.GENERAL, NODE_CATEGORIES.FLOAT, NODE_CATEGORIES.SIGNAL];
   const sortedCategoryNames = Object.keys(categories).sort((a, b) => {
       let indexA = categoryOrder.indexOf(a);
       let indexB = categoryOrder.indexOf(b);
       if (indexA === -1) indexA = categoryOrder.length;
       if (indexB === -1) indexB = categoryOrder.length;
       return indexA - indexB;
   });

   for (const categoryName of sortedCategoryNames) {
       if (!categories[categoryName]) continue;

       const categoryTitle = document.createElement('h3');
       if (categoryName === NODE_CATEGORIES.GENERAL) categoryTitle.style.color = 'var(--monokai-green)';
       else if (categoryName === NODE_CATEGORIES.FLOAT) categoryTitle.style.color = 'var(--monokai-purple)';
       else if (categoryName === NODE_CATEGORIES.SIGNAL) categoryTitle.style.color = 'var(--monokai-orange)';
       else categoryTitle.style.color = 'var(--monokai-yellow)';

       categoryTitle.style.textAlign = 'center';
       categoryTitle.style.marginBottom = '5px';
       categoryTitle.textContent = categoryName;
       palette.appendChild(categoryTitle);

       categories[categoryName].forEach(item => {
           const paletteNode = document.createElement('div');
           paletteNode.className = 'palette-node';
           paletteNode.draggable = true;
           paletteNode.dataset.type = item.type;

           let paletteText = item.definition.paletteLabel;
           if (!paletteText) {
                paletteText = typeof item.definition.title === 'function'
                   ? item.definition.title(item.definition.defaultState || {})
                   : item.definition.title;
           }
           paletteNode.textContent = paletteText;

           palette.appendChild(paletteNode);

           paletteNode.addEventListener('dragstart', (e) => {
               e.dataTransfer.setData('text/plain', item.type);
               e.dataTransfer.effectAllowed = 'copy';
           });
       });

       if (sortedCategoryNames.indexOf(categoryName) < sortedCategoryNames.length - 1) {
           const hr = document.createElement('hr');
           hr.style.borderColor = 'var(--monokai-comment)';
           hr.style.margin = '10px 0';
           palette.appendChild(hr);
       }
   }

   const zoomControlsDiv = document.createElement('div');
   zoomControlsDiv.className = 'zoom-controls';
   zoomControlsDiv.innerHTML = `
       <button id="zoomInBtnMainPalette">+</button>
       <button id="zoomOutBtnMainPalette">-</button>
       <button id="resetViewBtnMainPalette">Reset</button>
   `;
   palette.appendChild(zoomControlsDiv);

   const clearButtonElement = document.createElement('button');
   clearButtonElement.id = 'clearWorkspaceMainPalette';
   clearButtonElement.textContent = 'Clear Workspace';
   palette.appendChild(clearButtonElement);

   document.getElementById('zoomInBtnMainPalette').addEventListener('click', () => zoomAtPoint(workspaceContainer.clientWidth / 2, workspaceContainer.clientHeight / 2, 1.2));
   document.getElementById('zoomOutBtnMainPalette').addEventListener('click', () => zoomAtPoint(workspaceContainer.clientWidth / 2, workspaceContainer.clientHeight / 2, 1 / 1.2));
   document.getElementById('resetViewBtnMainPalette').addEventListener('click', resetWorkspaceView);
   document.getElementById('clearWorkspaceMainPalette').addEventListener('click', handleClearWorkspace);
}

function handleClearWorkspace() {
   stopAnimationLoop();

   const nodeMgr = window.appModules.nodeManager || { clearAllNodes };
   const connMgr = window.appModules.connectionManager || { clearAllConnections: clearAllConnManagerConnections };
   const selMgr = window.appModules.selectionManager || { clearSelection };
   const wsMgr = window.appModules.workspaceManager || { resetWorkspaceView };
   const evalEng = window.appModules.evaluationEngine || { triggerEvaluation };
   const animEng = window.appModules.animationEngine || { startAnimationLoop };

   nodeMgr.clearAllNodes();

   if (connMgr && typeof connMgr.clearAllConnections === "function") {
       connMgr.clearAllConnections();
   } else if (connectionsSvg) {
       connectionsSvg.innerHTML = '';
   }

   selMgr.clearSelection();
   wsMgr.resetWorkspaceView();
   evalEng.triggerEvaluation();
   animEng.startAnimationLoop();
}

document.addEventListener('DOMContentLoaded', async () => {
   palette = document.getElementById('palette');
   workspaceContainer = document.getElementById('workspace-container');
   workspace = document.getElementById('workspace');
   connectionsSvg = document.getElementById('connections-svg');
   tooltipElement = document.getElementById('handle-tooltip');

   if (!palette || !workspaceContainer || !workspace || !connectionsSvg || !tooltipElement) {
       console.error("One or more critical DOM elements are missing!");
       return;
   }

   await initializeAppModules();

   const mainAudioManager = window.appModules.audioManager || { initAudioContext, resumeAudioContextOnGesture, getAudioContext };
   const mainTooltipManager = window.appModules.tooltipManager || { initializeTooltip };
   const mainWorkspaceManager = window.appModules.workspaceManager || { initWorkspaceInteractions };
   const mainSelectionManager = window.appModules.selectionManager || { initSelectionHotkeys };
   const mainAnimationEngine = window.appModules.animationEngine || { startAnimationLoop };

   // Initialize AudioContext FIRST
   const audioCtx = mainAudioManager.initAudioContext(); // Initialize and get context

   // THEN, if AudioWorklet is supported, add the module(s)
   if (audioCtx && audioCtx.audioWorklet) {
       try {
           // Load the consolidated file for all audio worklet processors
           await audioCtx.audioWorklet.addModule('js/audio-worklet-processors.js');
           console.log("AudioWorklet processors registered from 'audio-worklet-processors.js'.");
       } catch (e) {
           console.error("Error registering AudioWorklet processors:", e);
           // You might want to display a more user-friendly error or disable nodes that depend on this
       }
   } else if (audioCtx && !audioCtx.audioWorklet) {
       console.warn("AudioWorklet API not supported. Some audio nodes may not function correctly.");
       // Display a persistent warning to the user if critical features depend on AudioWorklet
       const warningDiv = document.createElement('div');
       warningDiv.textContent = "Warning: AudioWorklet API not supported. Advanced audio features may be limited.";
       warningDiv.style.backgroundColor = "var(--monokai-orange)";
       warningDiv.style.color = "var(--monokai-bg)";
       warningDiv.style.padding = "10px";
       warningDiv.style.textAlign = "center";
       warningDiv.style.position = "fixed";
       warningDiv.style.bottom = "0";
       warningDiv.style.left = "0";
       warningDiv.style.width = "100%";
       warningDiv.style.zIndex = "1000";
       document.body.appendChild(warningDiv);
   } else if (!audioCtx) {
       console.error("AudioContext could not be initialized. Audio features will be disabled.");
       // Display a persistent error to the user
       const errorDiv = document.createElement('div');
       errorDiv.textContent = "Error: Web Audio API could not be initialized. Audio features are disabled.";
       errorDiv.style.backgroundColor = "var(--monokai-pink)";
       // ... (similar styling as warningDiv) ...
       document.body.appendChild(errorDiv);
   }

   // Initialize other managers
   mainTooltipManager.initializeTooltip(tooltipElement);
   mainWorkspaceManager.initWorkspaceInteractions();
   mainSelectionManager.initSelectionHotkeys();

   populatePalette();

   const originalClearButton = document.getElementById('clearWorkspace');
   const originalZoomControls = document.querySelector('#palette .zoom-controls'); // More specific selector

   if(originalClearButton && originalClearButton.id !== 'clearWorkspaceMainPalette') originalClearButton.remove();
   if(originalZoomControls && !originalZoomControls.querySelector('#zoomInBtnMainPalette')) originalZoomControls.remove();


   mainAnimationEngine.startAnimationLoop();

   console.log("Application initialized successfully.");

   if (workspaceContainer && mainAudioManager.resumeAudioContextOnGesture) {
       workspaceContainer.addEventListener('click', mainAudioManager.resumeAudioContextOnGesture, { once: true });
       workspaceContainer.addEventListener('touchend', mainAudioManager.resumeAudioContextOnGesture, { once: true });
   }
});