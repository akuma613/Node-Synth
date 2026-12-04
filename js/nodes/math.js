// js/nodes/math.js — arithmetic, mapping, quantising and logic. These work on any signal: control
// values, gates, or audio (e.g. Math MUL is a ring modulator, Math ADD a two-input mixer).
import { NODE_CATEGORIES, MONOKAI } from '../config.js';
import { SCALE_INTERVALS } from '../dsp/engine.worklet.js';
import { defineNode, makeReadout, fmt, out, noteName } from './kit.js';

const CAT = NODE_CATEGORIES.MATH;
const readout = (label) => ({
    build(node, el) { node.internalElements.readout = makeReadout(el); },
    display(node) { const r = node.internalElements.readout; if (r) r.textContent = `${label} ${fmt(out(node, 'out'), 4)}`; },
});

const OPS = { ADD: 'A + B', SUB: 'A − B', MUL: 'A × B', DIV: 'A ÷ B', MOD: 'A mod B', MIN: 'min', MAX: 'max', POW: 'A ^ B', LT: 'A < B', GT: 'A > B', EQ: 'A = B', ABS: '|A|' };
export const math_op = defineNode({
    title: (s) => `Math · ${OPS[s.operation] || s.operation}`,
    palette: 'Math',
    category: CAT,
    description: 'A ⊕ B per sample. Works on audio too: MUL is a ring modulator / VCA, ADD mixes. Comparisons output 1 or 0.',
    outputs: [{ key: 'out', name: 'Out', type: 'float' }],
    options: [{ key: 'operation', label: 'Op', kind: 'select', options: Object.keys(OPS), labels: OPS, default: 'ADD' }],
    params: [
        { key: 'a', label: 'A', min: -1e6, max: 1e6, default: 0, precision: 3, step: 0.01 },
        { key: 'b', label: 'B', min: -1e6, max: 1e6, default: 0, precision: 3, step: 0.01, visible: (s) => s.operation !== 'ABS' },
    ],
    ...readout('='),
});

export const map_range = defineNode({
    title: 'Map Range',
    palette: 'Map Range',
    category: CAT,
    description: 'Linearly maps In from [In Min, In Max] to [Out Min, Out Max] (e.g. an LFO 0..1 to a cutoff 300..3000 Hz).',
    outputs: [{ key: 'out', name: 'Out', type: 'float' }],
    options: [{ key: 'clampOut', label: 'Clamp to range', kind: 'toggle', default: false }],
    params: [
        { key: 'in', label: 'In', min: -1e6, max: 1e6, default: 0, precision: 3, step: 0.01 },
        { key: 'inMin', label: 'In min', min: -1e6, max: 1e6, default: 0, precision: 3, step: 0.01 },
        { key: 'inMax', label: 'In max', min: -1e6, max: 1e6, default: 1, precision: 3, step: 0.01 },
        { key: 'outMin', label: 'Out min', min: -1e6, max: 1e6, default: 0, precision: 3, step: 0.01 },
        { key: 'outMax', label: 'Out max', min: -1e6, max: 1e6, default: 1, precision: 3, step: 0.01 },
    ],
    ...readout('Out'),
});

export const quantize = defineNode({
    title: (s) => `Quantize · ${s.mode === 'SCALE' ? 'scale' : 'step'}`,
    palette: 'Quantize (step / scale)',
    category: CAT,
    description: 'STEP rounds to a multiple of Step. SCALE snaps a frequency (Hz) to the nearest note of a scale on Tonic.',
    outputs: [{ key: 'out', name: 'Out', type: 'float' }],
    options: [
        { key: 'enabled', label: 'Enabled', kind: 'toggle', default: true },
        { key: 'mode', label: 'Mode', kind: 'select', options: ['FLOAT', 'SCALE'], labels: { FLOAT: 'Step', SCALE: 'Musical scale' }, default: 'SCALE' },
        { key: 'scaleType', label: 'Scale', kind: 'select', options: Object.keys(SCALE_INTERVALS), default: 'MAJOR', visible: (s) => s.mode === 'SCALE' },
    ],
    params: [
        { key: 'in', label: 'In', min: -1e6, max: 1e6, default: 440, precision: 2 },
        { key: 'amount', label: 'Step / Tonic Hz', port: 'Step or Tonic', min: 0, max: 20000, default: 261.63, precision: 2 },
    ],
    build(node, el) { node.internalElements.readout = makeReadout(el); },
    display(node) {
        const r = node.internalElements.readout, v = out(node, 'out');
        if (!r) return;
        r.textContent = node.state.mode === 'SCALE' && v > 0 ? `${noteName(69 + 12 * Math.log2(v / 440))} · ${fmt(v, 5)} Hz` : `Out ${fmt(v, 4)}`;
    },
});

export const key88 = defineNode({
    title: 'Piano Key → Freq',
    palette: 'Piano Key (1-88) → Freq',
    category: CAT,
    description: 'Piano key number (1 = A0 … 49 = A4 … 88 = C8) to MIDI note and frequency.',
    outputs: [{ key: 'freq', name: 'Freq', type: 'float' }, { key: 'midi', name: 'MIDI', type: 'float' }, { key: 'index', name: 'Key', type: 'float' }],
    params: [{ key: 'index', label: 'Key', min: 1, max: 88, default: 49, step: 1, precision: 0 }],
    build(node, el) { node.internalElements.readout = makeReadout(el); },
    display(node) {
        const r = node.internalElements.readout, m = out(node, 'midi'), f = out(node, 'freq');
        if (r) r.textContent = typeof m === 'number' ? `${noteName(m)} · ${fmt(f, 5)} Hz` : '–';
    },
});

// ---- Logic ----------------------------------------------------------------------------------------
export const gate = defineNode({
    title: (s) => `${s.gateType || 'AND'} gate`,
    palette: 'Logic Gate',
    category: CAT,
    description: 'Inputs are high when ≥ 0.5. NOT uses input B.',
    outputs: [{ key: 'out', name: 'Out', type: 'boolean' }],
    options: [{ key: 'gateType', label: 'Type', kind: 'select', options: ['AND', 'OR', 'XOR', 'NAND', 'NOR', 'NOT'], default: 'AND' }],
    inputs: [{ key: 'a', name: 'A', type: 'boolean' }, { key: 'b', name: 'B', type: 'boolean' }],
    onCreate(node) { syncGateInputs(node); },
    onState(node, o, n) { if (o.gateType !== n.gateType) syncGateInputs(node); },
});
function syncGateInputs(node) {
    const a = node.inputs.find((h) => h.key === 'a');
    if (!a) return;
    const hide = node.state.gateType === 'NOT';
    if (hide) window.appModules?.connectionManager?.removeConnectionsForHandle(a.id);
    if (a.wrapperElement) a.wrapperElement.style.display = hide ? 'none' : '';
    window.appModules?.connectionManager?.updateConnectionsForNodeMovement(node.id);
}

export const latch = defineNode({
    title: 'Latch',
    palette: 'Latch (D)',
    category: CAT,
    description: 'While Set is high, Q follows D; otherwise Q holds its last value.',
    outputs: [{ key: 'q', name: 'Q', type: 'boolean' }],
    inputs: [{ key: 'd', name: 'D', type: 'boolean' }, { key: 's', name: 'Set', type: 'boolean' }],
});

export const switch_ = defineNode({
    title: 'Switch',
    palette: 'Switch (A / B)',
    category: CAT,
    description: 'Outputs A while Switch is low, B while it is high.',
    outputs: [{ key: 'out', name: 'Out', type: 'float' }],
    params: [
        { key: 'a', label: 'A', min: -1e6, max: 1e6, default: 0, precision: 3, step: 0.01 },
        { key: 'b', label: 'B', min: -1e6, max: 1e6, default: 1, precision: 3, step: 0.01 },
    ],
    inputs: [{ key: 'sw', name: 'Switch', type: 'boolean' }],
    build(node, el) { node.internalElements.readout = makeReadout(el); },
    display(node) {
        const r = node.internalElements.readout, h = node.inputs.find((x) => x.key === 'sw');
        if (!r) return;
        const onB = (h?.value ?? 0) >= 0.5;
        r.textContent = `${onB ? 'B' : 'A'} → ${fmt(out(node, 'out'), 4)}`;
        r.style.color = onB ? MONOKAI.GREEN : '';
    },
});
