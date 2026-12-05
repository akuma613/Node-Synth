// js/nodes/kit.js — a small declarative way to define nodes.
//
// A node is DSP (a kernel in js/dsp/engine.worklet.js, matched by `dsp` or the node's type) plus UI.
// defineNode(spec) turns a short description into the definition object Node.js expects:
//
//   defineNode({
//     title: 'Delay', palette: 'Delay (stereo)', category: NODE_CATEGORIES.EFFECT, dsp: 'delay',
//     outputs: [{ key: 'out', name: 'Out L', type: 'signal' }],          // port keys = kernel `outs`
//     inputs:  [{ key: 'in', name: 'In', type: 'signal', multi: true }],  // ports without a control
//     params:  [{ key: 'time', label: 'Time', unit: 'ms', min: 1, max: 2000, default: 350, log: true }],
//                                                                         // slider + input port (kernel `ins`)
//     options: [{ key: 'pingpong', label: 'Ping-pong', kind: 'toggle', default: false },
//               { key: 'mode', label: 'Mode', kind: 'select', options: ['A', 'B'], default: 'A' }],
//     state: { ... },                 // extra state (saved with the node, sent to the engine if the kernel uses it)
//     header(node, el), build(node, el), onCreate, onState(node, old, new), display(node),
//     onTelemetry(node, tels), onAnimate(node, t, dt), onTheme(node), onRemove(node), onReset(node),
//   })
//
// Sliders show the value arriving on their wire when the input is connected ("driven"); the slider's own
// value is used when it isn't. Every port carries the same kind of value — type only picks the colour:
// 'signal' (audio), 'float' (control), 'boolean' (gate/trigger), 'vector' (a list of floats), 'generic'.
import { createParamPillRow, createPillSlider, createSelect, createControlRow, createButton } from '../uiBuilder.js';
import { DATA_TYPE_BOOLEAN, DATA_TYPE_FLOAT, DATA_TYPE_SIGNAL, DATA_TYPE_GENERIC, DATA_TYPE_VECTOR } from '../config.js';
import * as engine from '../engineClient.js';

const TYPES = { signal: DATA_TYPE_SIGNAL, float: DATA_TYPE_FLOAT, boolean: DATA_TYPE_BOOLEAN, generic: DATA_TYPE_GENERIC, vector: DATA_TYPE_VECTOR };
const dt = (t) => TYPES[t] || t || DATA_TYPE_FLOAT;

export function defineNode(spec) {
    const params = spec.params || [], options = spec.options || [], inputs = spec.inputs || [], outputs = spec.outputs || [];
    const defaultState = {};
    for (const o of options) defaultState[o.key] = o.default;
    for (const p of params) defaultState[p.key] = p.default;
    Object.assign(defaultState, typeof spec.state === 'function' ? spec.state() : spec.state || {});

    const def = {
        title: spec.title,
        paletteLabel: spec.palette || (typeof spec.title === 'string' ? spec.title : undefined),
        category: spec.category,
        dsp: spec.dsp,
        description: spec.description,
        paramSpecs: params, // slider ranges, used when a group socket copies a parameter
        defaultState,
        handles: {
            inputs: [
                ...params.filter((p) => !p.noPort).map((p) => ({ name: p.port || p.label, dataType: dt(p.type), paramKey: p.key, key: p.key })),
                ...inputs.map((i) => ({ name: i.name, dataType: dt(i.type), key: i.key, _internalId: i.key, acceptsMultiple: !!i.multi })),
            ],
            outputs: outputs.map((o) => ({ name: o.name, dataType: dt(o.type), key: o.key, _internalId: o.key })),
        },
        buildUI(node, el) {
            const ie = node.internalElements;
            ie.pills = {}; ie.options = {}; ie.paramRows = {};
            if (spec.width) node.element.style.width = `${spec.width}px`;
            if (spec.description) node.element.title = spec.description;
            for (const o of options) buildOption(node, el, o);
            spec.header?.(node, el);
            for (const p of params) {
                const label = p.label + (p.unit ? ` (${p.unit})` : '');
                let pill;
                if (p.noPort) { // a setting with no input port (e.g. a start offset)
                    const commit = (v) => node.updateState({ [p.key]: v });
                    pill = createPillSlider({ labelText: label, initialValue: node.state[p.key], min: p.min, max: p.max,
                        step: p.step ?? stepFor(p), valuePrecision: p.precision ?? precisionFor(p), log: !!p.log, onChange: commit, onInput: commit });
                    const row = document.createElement('div');
                    row.className = 'inline-controls pill-slider-container-row no-port';
                    row.appendChild(pill); el.appendChild(row);
                } else {
                    pill = createParamPillRow(node, el, label, p.key, node.state[p.key],
                        p.min, p.max, p.step ?? stepFor(p), p.precision ?? precisionFor(p), null, { log: !!p.log });
                }
                ie.pills[p.key] = pill;
                ie.paramRows[p.key] = pill.parentElement;
                if (p.title) pill.title = p.title;
            }
            spec.build?.(node, el);
        },
        onCreate(node, src) {
            refreshVisibility(node);
            spec.onCreate?.(node, src);
        },
        onStateUpdate(node, oldState, newState) {
            const ie = node.internalElements;
            for (const p of params) if (newState[p.key] !== oldState[p.key]) ie.pills[p.key]?.updatePillValue(newState[p.key]);
            for (const o of options) if (newState[o.key] !== oldState[o.key]) ie.options[o.key]?.sync(newState[o.key]);
            refreshVisibility(node);
            spec.onState?.(node, oldState, newState);
        },
        onTelemetry(node, tels) {
            const ie = node.internalElements;
            for (const p of params) {
                const pill = ie.pills?.[p.key];
                if (!pill || p.noPort) continue;
                const h = node.inputs.find((x) => x.key === p.key);
                pill.setDriven(h && engine.isInputWired(h) ? engine.getInputValue(node, h) : null);
            }
            spec.onTelemetry?.(node, tels);
        },
        updateDisplay: spec.display,
        onAnimate: spec.onAnimate,
        onThemeChange: spec.onTheme,
        onRemove: spec.onRemove,
        onTransportReset: spec.onReset,
    };

    function refreshVisibility(node) {
        for (const o of options) {
            if (!o.visible) continue;
            const row = node.internalElements.options?.[o.key]?.el?.parentElement;
            if (row) row.style.display = o.visible(node.state) ? '' : 'none';
        }
        for (const p of params) {
            if (!p.visible) continue;
            const row = node.internalElements.paramRows?.[p.key];
            const show = !!p.visible(node.state);
            if (!row || (row.style.display !== 'none') === show) continue;
            row.style.display = show ? '' : 'none';
            if (!show) { // a hidden control can't stay wired
                const h = node.inputs.find((x) => x.key === p.key);
                if (h) window.appModules?.connectionManager?.removeConnectionsForHandle(h.id);
            }
            window.appModules?.connectionManager?.updateConnectionsForNodeMovement(node.id);
        }
    }
    return def;
}

function stepFor(p) {
    const span = (p.max ?? 1) - (p.min ?? 0);
    return span >= 1000 ? 1 : span >= 100 ? 0.1 : span >= 10 ? 0.01 : 0.001;
}
function precisionFor(p) {
    const span = (p.max ?? 1) - (p.min ?? 0);
    return span >= 1000 ? 0 : span >= 100 ? 1 : span >= 10 ? 2 : 3;
}

function buildOption(node, el, o) {
    const ie = node.internalElements;
    if (o.kind === 'toggle') {
        const row = document.createElement('div');
        row.className = 'inline-controls non-handled-row';
        const btn = createButton(o.label, () => node.updateState({ [o.key]: !node.state[o.key] }));
        btn.className = 'option-toggle';
        if (o.title) btn.title = o.title;
        row.appendChild(btn);
        el.appendChild(row);
        const sync = (v) => btn.classList.toggle('active-toggle', !!v);
        sync(node.state[o.key]);
        ie.options[o.key] = { el: btn, sync };
        return;
    }
    const opts = o.options.map((x) => (typeof x === 'object' ? x : { value: x, label: o.labels?.[x] || x }));
    const sel = createSelect(opts, node.state[o.key], (e) => node.updateState({ [o.key]: e.target.value }));
    createControlRow(el, o.label, sel);
    ie.options[o.key] = { el: sel, sync: (v) => { sel.value = v; } };
}

// ---------------------------------------------------------------------------------------------------
// Small helpers shared by node modules
// ---------------------------------------------------------------------------------------------------

/** Size a canvas's backing store to its CSS size (device pixels) and return { ctx, w, h } or null. */
export function fitCanvas(canvas) {
    if (!canvas) return null;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return null;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
}

export function makeCanvas(el, className, height) {
    const c = document.createElement('canvas');
    c.className = className;
    if (height) c.style.height = `${height}px`;
    // The wrapper's inline-size containment keeps the canvas's pixel buffer out of the node's width calculation
    // (otherwise HiDPI screens, Safari and Firefox let each redraw widen the node).
    const wrap = document.createElement('div');
    wrap.className = 'canvas-fill';
    wrap.appendChild(c);
    el.appendChild(wrap);
    return c;
}

export function makeReadout(el, className = 'node-readout') {
    const d = document.createElement('div');
    d.className = className;
    el.appendChild(d);
    return d;
}

/** Compact number formatting for readouts. */
export function fmt(v, digits = 3) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return '–';
    const a = Math.abs(v);
    if (a >= 10000) return v.toFixed(0);
    if (a !== 0 && a < 0.001) return v.toExponential(1);
    return String(Number(v.toPrecision(digits)));
}

/** Value at a node's own output (by port key) from the latest telemetry. */
export const out = (node, key) => engine.getOutput(node.id, key);
/** Value arriving at a node's input (by port key), or undefined if unwired. */
export function inp(node, key) {
    const h = node.inputs.find((x) => x.key === key);
    return h ? engine.getInputValue(node, h) : undefined;
}
/** Effective value of a slider input: the wire's value if wired, else the slider's. */
export function eff(node, key) { const v = inp(node, key); return v === undefined ? node.state[key] : v; }

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export function noteName(midi) {
    const m = Math.round(midi);
    return `${NOTE_NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
}

/** Logarithmic frequency axis helpers for response graphs. */
export const logX = (f, w, fMin = 20, fMax = 20000) => (Math.log(f / fMin) / Math.log(fMax / fMin)) * w;
export const logF = (x, w, fMin = 20, fMax = 20000) => fMin * Math.pow(fMax / fMin, x / w);
