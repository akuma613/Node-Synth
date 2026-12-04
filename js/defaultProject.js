// js/defaultProject.js — the starter patch every new project opens with.
//
//   Keyboard ──freq──▶ Oscillator ─▶ Filter ─▶ VCA ─▶ Audio Out
//       └──────gate──▶ Envelope ───────────────┘ (CV)
//
// Edit DEFAULT_PATCH to change it: nodes are [type, x, y, state], wires are [from, outKey, to, inKey]
// by node index and port key (a parameter's input uses the parameter key, e.g. 'freq').
import * as nodeManager from './nodeManager.js';
import * as connectionManager from './connectionManager.js';
import { setView } from './workspaceManager.js';

export const DEFAULT_PATCH = {
    nodes: [
        ['keyboard_input', 40, 60, {}],                                  // 0
        ['oscillator', 400, 40, { wave: 'sawtooth', level: 0.8 }],      // 1
        ['envelope', 680, 400, {}],                                     // 2
        ['filter', 680, 40, { mode: 'LP', cutoff: 1800, q: 1.4 }],      // 3
        ['amplifier', 1000, 40, {}],                                    // 4
        ['audio_out', 1000, 240, { gain: 0.4 }],                        // 5
    ],
    wires: [
        [0, 'freq', 1, 'freq'],
        [0, 'gate', 2, 'gate'],
        [1, 'out', 3, 'in'],
        [3, 'out', 4, 'in'],
        [2, 'out', 4, 'cv'],
        [4, 'out', 5, 'l'],
    ],
};

/** Add the starter patch to the (empty) workspace. */
export function buildDefaultPatch(patch = DEFAULT_PATCH) {
    const defs = window.appModules.nodeDefinitions;
    const made = patch.nodes.map(([type, x, y, state]) => {
        if (!defs.getNodeDefinition(type)) return null;
        const n = nodeManager.addNodeToWorkspace(type, x, y);
        if (n && state && Object.keys(state).length) n.updateState(state);
        return n;
    });
    for (const [a, ak, b, bk] of patch.wires) {
        const oh = made[a]?.outputs.find((h) => h.key === ak), ih = made[b]?.inputs.find((h) => h.key === bk);
        if (oh && ih) connectionManager.connectHandles(oh, ih);
    }
    frame(made.filter(Boolean));
    return made.filter(Boolean);
}

/** Centre the view on the patch, zooming out (never in) if it doesn't fit. */
function frame(nodes) {
    const box = document.getElementById('workspace-container');
    if (!box || !nodes.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of nodes) {
        x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y);
        x1 = Math.max(x1, n.x + n.element.offsetWidth); y1 = Math.max(y1, n.y + n.element.offsetHeight);
    }
    const pad = 48, w = box.clientWidth, h = box.clientHeight;
    const sc = Math.max(0.4, Math.min(1, (w - 2 * pad) / (x1 - x0), (h - 2 * pad) / (y1 - y0)));
    setView((w - (x1 - x0) * sc) / 2 - x0 * sc, (h - (y1 - y0) * sc) / 2 - y0 * sc, sc);
}
