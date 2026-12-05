// js/main.js — entry point: wires up modules, builds the palette, starts the loops.
import * as audioManager from './audioManager.js';
import * as nodeManager from './nodeManager.js';
import * as connectionManager from './connectionManager.js';
import * as workspaceManager from './workspaceManager.js';
import * as selectionManager from './selectionManager.js';
import * as engineClient from './engineClient.js';
import * as animationEngine from './animationEngine.js';
import * as tooltipManager from './tooltipManager.js';
import * as uiBuilder from './uiBuilder.js';
import * as nodeDefinitionsModule from './nodeDefinitions.js';
import * as nodeFactory from './nodeFactory.js';
import * as config from './config.js';
import * as utils from './utils.js';
import { Node } from './Node.js';
import * as transport from './transport.js';
import * as transportBar from './transportBar.js';
import { NODE_CATEGORIES, CATEGORY_ORDER, categorySlug } from './config.js';
import * as theme from './theme.js';
import * as zipTies from './zipTies.js';
import * as alignment from './alignment.js';
import * as projects from './projects.js';
import * as groups from './groups.js';
import { initProjectBar } from './projectBar.js';

const { resetWorkspaceView, zoomAtPoint } = workspaceManager;

// --- DOM elements (assigned on DOMContentLoaded; other modules import these live bindings) ---
export let palette;
export let workspaceContainer;
export let workspace;
export let connectionsSvg;

// Some modules look each other up through window.appModules (to avoid circular imports),
// and it's handy from the browser console. These are the same instances as the imports above.
window.appModules = {
    audioManager, engineClient, nodeManager, connectionManager, workspaceManager, selectionManager,
    animationEngine, tooltipManager, uiBuilder, transport, transportBar, theme, zipTies, alignment, projects, groups,
    nodeDefinitions: nodeDefinitionsModule, nodeFactory, Node, config, utils,
};

/** Palette footer: Design (Studio / Classic) and its options — Studio: body, accent, numerals; Classic: theme. */
function renderDesignPicker(footer) {
   const seg = (name, items, current, on) => {
       const row = document.createElement('div'); row.className = 'dp-row';
       row.innerHTML = `<span class="dp-label">${name}</span><div class="dp-seg"></div>`;
       for (const it of items) {
           const b = document.createElement('button'); b.type = 'button'; b.textContent = it.label; b.dataset.value = it.id;
           b.classList.toggle('on', it.id === current);
           b.addEventListener('click', () => { on(it.id); b.blur(); });
           row.lastChild.appendChild(b);
       }
       footer.appendChild(row);
       return row;
   };
   footer.innerHTML = '';
   const studio = theme.getSkin() === 'studio';
   seg('Design', [{ id: 'studio', label: 'Studio' }, { id: 'classic', label: 'Classic' }], theme.getSkin(), theme.setSkin).classList.add('dp-design');
   if (studio) {
       seg('Body', theme.STUDIO_VARIANTS, theme.getStudioVariant(), theme.setTheme);
       const row = document.createElement('div'); row.className = 'dp-row';
       row.innerHTML = '<span class="dp-label">Accent</span><div class="dp-swatches"></div>';
       for (const a of theme.ACCENTS) {
           const b = document.createElement('button'); b.type = 'button'; b.className = 'dp-swatch'; b.title = a.label; b.dataset.value = a.id;
           b.style.setProperty('--sw', a.color); b.classList.toggle('on', a.id === theme.getAccent());
           b.addEventListener('click', () => theme.setAccent(a.id));
           row.lastChild.appendChild(b);
       }
       footer.appendChild(row);
       seg('Numbers', theme.NUMERALS, theme.getNumerals(), theme.setNumerals);
   } else {
       const row = document.createElement('div'); row.className = 'dp-row';
       row.innerHTML = `<label class="dp-label" for="theme-select">Theme</label><select id="theme-select">${
           theme.THEMES.map(t => `<option value="${t.id}">${t.label}</option>`).join('')}</select>`;
       footer.appendChild(row);
       const sel = row.querySelector('select');
       sel.value = theme.getClassicTheme();
       sel.addEventListener('change', () => { theme.setTheme(sel.value); sel.blur(); });
   }
}

function populatePalette() {
   if (!palette) {
       console.error("Palette element not found for populatePalette!");
       return;
   }
   palette.innerHTML = '<h2>Nodes</h2>'; // Clear existing palette items
   initProjectBar(palette); // project name, folder and save state (kept across rebuilds)

   const categories = {};
   const loadedNodeDefinitions = nodeDefinitionsModule.nodeDefinitions;

   for (const type in loadedNodeDefinitions) {
       const def = loadedNodeDefinitions[type];
       if (!def.category) def.category = NODE_CATEGORIES.MATH;
       if (!categories[def.category]) {
           categories[def.category] = [];
       }
       categories[def.category].push({ type, definition: def });
   }

   const categoryOrder = CATEGORY_ORDER;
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
       categoryTitle.dataset.category = categorySlug(categoryName);
       categoryTitle.textContent = categoryName;
       palette.appendChild(categoryTitle);

       categories[categoryName].forEach(item => {
           const paletteNode = document.createElement('div');
           paletteNode.className = 'palette-node';
           paletteNode.draggable = true;
           paletteNode.dataset.type = item.type;
           paletteNode.dataset.category = categorySlug(item.definition.category);

           let paletteText = item.definition.paletteLabel;
           if (!paletteText) {
                paletteText = typeof item.definition.title === 'function'
                   ? item.definition.title(item.definition.defaultState || {})
                   : item.definition.title;
           }
           paletteNode.textContent = paletteText;
           if (item.definition.description) paletteNode.title = item.definition.description;

           palette.appendChild(paletteNode);

           paletteNode.addEventListener('dragstart', (e) => {
               e.dataTransfer.setData('text/plain', item.type);
               e.dataTransfer.effectAllowed = 'copy';
           });
       });

   }

   groups.renderPaletteSection(palette); // the node groups in the library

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

   const footer = document.createElement('div');
   footer.className = 'palette-footer design-picker';
   palette.appendChild(footer);
   renderDesignPicker(footer);
   theme.onThemeChange(() => renderDesignPicker(footer));

   const buildTag = document.createElement('div');
   buildTag.className = 'build-tag';
   buildTag.textContent = `build ${document.documentElement.dataset.build || 'dev'}`;
   palette.appendChild(buildTag);

   document.getElementById('zoomInBtnMainPalette').addEventListener('click', () => zoomAtPoint(workspaceContainer.clientWidth / 2, workspaceContainer.clientHeight / 2, 1.2));
   document.getElementById('zoomOutBtnMainPalette').addEventListener('click', () => zoomAtPoint(workspaceContainer.clientWidth / 2, workspaceContainer.clientHeight / 2, 1 / 1.2));
   document.getElementById('resetViewBtnMainPalette').addEventListener('click', resetWorkspaceView);
   document.getElementById('clearWorkspaceMainPalette').addEventListener('click', handleClearWorkspace);
}

function handleClearWorkspace() {
    // Empties the canvas as a fresh Untitled patch: an open project's file is left as it was (autosave won't empty it).
    if (projects.wouldLoseWork() && !confirm('Discard the current untitled patch?')) return;
    animationEngine.stopAnimationLoop();
    projects.newProject({ blank: true });
    connectionManager.clearAllConnections();
    selectionManager.clearSelection();
    resetWorkspaceView();
    animationEngine.startAnimationLoop();
}

function showBanner(text, color) {
    const div = document.createElement('div');
    div.textContent = text;
    Object.assign(div.style, {
        backgroundColor: color, color: 'var(--on-accent)', padding: '10px', textAlign: 'center',
        position: 'fixed', bottom: '0', left: '0', width: '100%', zIndex: '1000',
    });
    document.body.appendChild(div);
}

document.addEventListener('DOMContentLoaded', async () => {
    palette = document.getElementById('palette');
    workspaceContainer = document.getElementById('workspace-container');
    workspace = document.getElementById('workspace');
    connectionsSvg = document.getElementById('connections-svg');
    const tooltipElement = document.getElementById('handle-tooltip');

    if (!palette || !workspaceContainer || !workspace || !connectionsSvg || !tooltipElement) {
        console.error("One or more critical DOM elements are missing!");
        return;
    }

    // The audio engine: one AudioWorklet that simulates every node, sample by sample.
    engineClient.setGraphSources(() => nodeManager.nodes, () => connectionManager.connections);
    const audioCtx = audioManager.initAudioContext();
    if (!audioCtx || !audioCtx.audioWorklet) {
        showBanner("This browser doesn't support AudioWorklet (Web Audio), which Node-Synth needs to run patches.", 'var(--c-red)');
    } else {
        try {
            await engineClient.initEngine(audioCtx);
        } catch (e) {
            console.error("Error starting the audio engine:", e);
            showBanner("The audio engine failed to start (see the console).", 'var(--c-red)');
        }
    }
    // Reset: nodes that keep their own history (Graph Plotter) clear it.
    transport.onTransportReset(() => {
        for (const node of nodeManager.nodes) { try { node.definition.onTransportReset?.(node); } catch (e) { console.error(e); } }
    });

    tooltipManager.initializeTooltip(tooltipElement);
    workspaceManager.initWorkspaceInteractions();
    zipTies.initZipTies();
    alignment.initAlignment();
    selectionManager.initSelectionHotkeys();
    populatePalette();
    // Repaint things drawn with theme colours (canvases, a few inline colours) when the theme changes.
    theme.onThemeChange(() => {
        for (const node of nodeManager.nodes) {
            try { node.definition.onThemeChange?.(node); node.updateDisplay(); } catch (e) { console.error(e); }
        }
        uiBuilder.redrawAllCurveEditors();
        connectionManager.updateAllConnectionPaths();
    });
    transportBar.initTransportBar(workspaceContainer);
    animationEngine.startAnimationLoop();
    groups.initGroups();
    await projects.init(); // remembered projects folder (+ reopen the last project if allowed)
    window.appModules.ready = true;
    console.log("Application initialized successfully.");
});
