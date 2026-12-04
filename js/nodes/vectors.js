// js/nodes/vectors.js — vectors: a list of floats (up to 32) carried by one wire.
// Float → Vector packs inputs into a vector; Vector → Float unpacks one (its outputs follow the length of
// the vector it receives); Vector → Colour shows the first three items as a colour swatch.
import { NODE_CATEGORIES, DATA_TYPE_FLOAT, DATA_TYPE_VECTOR, DATA_TYPE_GENERIC } from '../config.js';
import { createSelect } from '../uiBuilder.js';
import * as engine from '../engineClient.js';
import { countStepper } from './control.js';
import { makeReadout, fmt } from './kit.js';

const fmtVec = (v) => (v ? `[${v.slice(0, 8).map((x) => fmt(x, 3)).join(', ')}${v.length > 8 ? ', …' : ''}]` : '—');

/** Keeps `count` dynamic handles (keys prefix0..) of the given type. */
function syncDynamic(node, type, prefix, label, count, dataType) {
    const list = () => (type === 'input' ? node.inputs : node.outputs).filter((h) => h.dynamic);
    const cm = window.appModules?.connectionManager;
    const cur = list();
    for (let i = cur.length - 1; i >= count; i--) cm?.disconnectAndRemoveHandle(node, cur[i].id);
    for (let i = list().length; i < count; i++) node._addHandle(type, { name: `${label} ${i + 1}`, dataType, key: `${prefix}${i}`, dynamic: true }, 100 + i);
    cm?.updateConnectionsForNodeMovement(node.id);
}

// ---------------------------------------------------------------------------------------------------
export const float_to_vector = {
    title: (s) => `Float → Vector · ${s.count}`,
    paletteLabel: 'Float → Vector',
    category: NODE_CATEGORIES.MATH,
    description: 'Packs its inputs into one vector (a list of floats in a single wire). Unwired inputs are 0.',
    defaultState: { count: 3 },
    handles: { inputs: [], outputs: [{ name: 'Vector', dataType: DATA_TYPE_VECTOR, key: 'out' }] },
    buildUI(node, el) {
        countStepper(node, el, 'count', 1, 16, 'Items');
        node.internalElements.readout = makeReadout(el);
    },
    onCreate(node) { syncDynamic(node, 'input', 'in', 'In', node.state.count, DATA_TYPE_FLOAT); },
    onStateUpdate(node, o, n) { if (o.count !== n.count) syncDynamic(node, 'input', 'in', 'In', n.count, DATA_TYPE_FLOAT); },
    updateDisplay(node) {
        const ie = node.internalElements;
        if (ie.countCount) ie.countCount.textContent = node.state.count;
        if (ie.readout) ie.readout.textContent = fmtVec(engine.getVector(node.id, 'out'));
    },
};

// ---------------------------------------------------------------------------------------------------
export const vector_split = {
    title: 'Vector → Float',
    paletteLabel: 'Vector → Float',
    category: NODE_CATEGORIES.MATH,
    description: 'Unpacks a vector into one output per item. The outputs follow the length of the vector it receives; Length outputs the item count.',
    defaultState: { count: 0 },
    handles: {
        inputs: [{ name: 'Vector', dataType: DATA_TYPE_VECTOR, key: 'in' }],
        outputs: [{ name: 'Length', dataType: DATA_TYPE_FLOAT, key: 'len' }],
    },
    buildUI(node, el) { node.internalElements.hint = makeReadout(el); },
    onCreate(node) { syncDynamic(node, 'output', 'out', 'Item', node.state.count, DATA_TYPE_FLOAT); },
    onStateUpdate(node, o, n) { if (o.count !== n.count) syncDynamic(node, 'output', 'out', 'Item', n.count, DATA_TYPE_FLOAT); },
    onTelemetry(node) {
        // Match the outputs to the incoming vector's length (kept while unwired, so wires aren't lost).
        const h = node.inputs[0];
        const v = h && engine.isInputWired(h) ? engine.getInputVector(node, h) : undefined;
        if (v && v.length !== node.state.count) node.updateState({ count: Math.min(32, v.length) });
    },
    updateDisplay(node) {
        const hint = node.internalElements.hint;
        if (hint) hint.textContent = node.state.count ? '' : 'connect a vector';
    },
};

// ---------------------------------------------------------------------------------------------------
// Vector → Colour: a big swatch; the controls appear on hover.
const COLOR_MODES = { RGB: 'RGB', RGB255: 'RGB 255', HSL: 'HSL', HSV: 'HSV', OKLCH: 'OKLCH', BW: 'B/W' };
const COLOR_MODE_HELP = 'How the 3 items are read. RGB: 0–1 each · RGB 255: 0–255 each · HSL / HSV: hue, saturation, lightness/value, all 0–1 (hue wraps) · OKLCH: L 0–1, chroma 0–0.4, hue 0–1 · B/W: one value (a plain float wire works), 0 = black, 1 = white';
const clamp01 = (x) => Math.max(0, Math.min(1, Number.isFinite(x) ? x : 0));
const wrap01 = (x) => (Number.isFinite(x) ? ((x % 1) + 1) % 1 : 0);
function hsvToRgb(h, s, v) {
    const i = Math.floor(h * 6), f = h * 6 - i, p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
    return [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][((i % 6) + 6) % 6];
}
/** CSS colour for channels [a, b, c] interpreted in `mode`. */
export function channelsToCss(mode, ch) {
    const [a = 0, b = 0, c = 0] = ch || [];
    const rgb = (r, g, bl) => `rgb(${Math.round(clamp01(r) * 255)} ${Math.round(clamp01(g) * 255)} ${Math.round(clamp01(bl) * 255)})`;
    switch (mode) {
        case 'BW': return rgb(a, a, a);
        case 'RGB255': return rgb(a / 255, b / 255, c / 255);
        case 'HSL': return `hsl(${(wrap01(a) * 360).toFixed(2)} ${(clamp01(b) * 100).toFixed(2)}% ${(clamp01(c) * 100).toFixed(2)}%)`;
        case 'HSV': return rgb(...hsvToRgb(wrap01(a), clamp01(b), clamp01(c)));
        case 'OKLCH': return `oklch(${clamp01(a).toFixed(4)} ${Math.max(0, Math.min(0.4, b || 0)).toFixed(4)} ${(wrap01(c) * 360).toFixed(2)})`;
        default: return rgb(a, b, c);
    }
}
const COLOR_MIN = 60, COLOR_MAX = 900;

export const vector_color = {
    title: 'Colour',
    paletteLabel: 'Vector → Colour',
    category: NODE_CATEGORIES.MIX,
    description: 'Shows the first three items of a vector as a colour, or one value as a grey (B/W mode, accepts a plain float). Pick how they are read (RGB, HSL, HSV, OKLCH, B/W) from the menu that appears on hover; drag the corner to resize.',
    defaultState: { mode: 'RGB', size: 200 },
    handles: { inputs: [{ name: 'Vector', dataType: DATA_TYPE_VECTOR, key: 'in' }], outputs: [] },
    buildUI(node, el) {
        const ie = node.internalElements;
        node.element.classList.add('color-node');
        node.element.title = vector_color.description;
        ie.swatch = document.createElement('div');
        ie.swatch.className = 'color-swatch';
        const bar = document.createElement('div');
        bar.className = 'color-overlay';
        ie.mode = createSelect(Object.entries(COLOR_MODES).map(([value, label]) => ({ value, label })), node.state.mode, (e) => node.updateState({ mode: e.target.value }));
        ie.mode.className = 'color-mode';
        ie.mode.title = COLOR_MODE_HELP;
        ie.value = document.createElement('span');
        ie.value.className = 'color-value';
        bar.append(ie.mode, ie.value);
        ie.swatch.appendChild(bar);
        el.appendChild(ie.swatch);
    },
    onCreate(node) {
        const ie = node.internalElements;
        // the input dot sits on the swatch's left edge instead of a labelled row
        const h = node.inputs[0];
        if (h) { h.wrapperElement?.remove(); h.wrapperElement = ie.swatch; h.element.classList.add('color-in'); ie.swatch.appendChild(h.element); }
        applySize(node);
        const grip = document.createElement('div');
        grip.className = 'node-resize-grip';
        grip.title = 'Drag to resize';
        node.element.appendChild(grip);
        grip.addEventListener('mousedown', (e) => {
            if (e.button !== 0) return;
            e.stopPropagation(); e.preventDefault();
            const scale = window.appModules?.workspaceManager?.getScale?.() || 1, sx = e.clientX, sy = e.clientY, s0 = node.state.size;
            document.body.classList.add('no-select');
            const move = (ev) => { node.state.size = Math.round(Math.max(COLOR_MIN, Math.min(COLOR_MAX, s0 + Math.max(ev.clientX - sx, ev.clientY - sy) / scale))); applySize(node); };
            const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); document.body.classList.remove('no-select'); };
            document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
        });
    },
    onStateUpdate(node, o, n) {
        if (o.mode !== n.mode) node.internalElements.mode.value = n.mode;
        if (o.size !== n.size) applySize(node);
        node.updateDisplay();
    },
    updateDisplay(node) {
        const ie = node.internalElements;
        if (!ie.swatch) return;
        const h = node.inputs[0];
        const v = h && engine.isInputWired(h) ? engine.getVector(node.id, 'v') : undefined;
        ie.swatch.classList.toggle('empty', !v);
        const css = v ? channelsToCss(node.state.mode, v) : '';
        if (ie.lastCss !== css) { ie.swatch.style.backgroundColor = css; ie.lastCss = css; }
        ie.value.textContent = v ? v.slice(0, node.state.mode === 'BW' ? 1 : 3).map((x) => fmt(x, 3)).join(' · ') : 'connect a vector';
    },
};
function applySize(node) {
    node.element.style.width = `${node.state.size}px`;
    window.appModules?.connectionManager?.updateConnectionsForNodeMovement(node.id);
}
