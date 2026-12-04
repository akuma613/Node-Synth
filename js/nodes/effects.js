// js/nodes/effects.js — filters and effects. Every effect is a kernel in the engine; stereo effects
// take In (L) and optional In R (R follows L when unwired) and give Out L / Out R.
import { NODE_CATEGORIES, MONOKAI } from '../config.js';
import { svfMagnitude, biquadCoeffs, biquadMagnitude } from '../dsp/engine.worklet.js';
import * as engine from '../engineClient.js';
import { defineNode, fitCanvas, makeCanvas, makeReadout, fmt, out, eff, logX, logF } from './kit.js';

const CAT = NODE_CATEGORIES.EFFECT;
const sr = () => engine.getLatest()?.sr || 48000;
const stereoIO = {
    inputs: [{ key: 'in', name: 'In L', type: 'signal', multi: true }, { key: 'inR', name: 'In R', type: 'signal', multi: true }],
    outputs: [{ key: 'out', name: 'Out L', type: 'signal' }, { key: 'outR', name: 'Out R', type: 'signal' }],
};
const monoIO = {
    inputs: [{ key: 'in', name: 'In', type: 'signal', multi: true }],
    outputs: [{ key: 'out', name: 'Out', type: 'signal' }],
};

// Draws a frequency response (dB vs log frequency) with grid, from magnitude(f).
function drawResponse(canvas, magnitude, { minDb = -36, maxDb = 18, marks = [] } = {}) {
    const f = fitCanvas(canvas);
    if (!f) return;
    const { ctx, w, h } = f;
    ctx.fillStyle = MONOKAI.BG_DARKER; ctx.fillRect(0, 0, w, h);
    const Y = (db) => h - ((Math.max(minDb, Math.min(maxDb, db)) - minDb) / (maxDb - minDb)) * h;
    ctx.strokeStyle = MONOKAI.BORDER; ctx.lineWidth = 1; ctx.globalAlpha = 0.6;
    for (const fr of [100, 1000, 10000]) { const x = Math.round(logX(fr, w)) + 0.5; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
    const y0 = Math.round(Y(0)) + 0.5; ctx.beginPath(); ctx.moveTo(0, y0); ctx.lineTo(w, y0); ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = MONOKAI.TEXT_DIM; ctx.font = '8px ui-monospace, Menlo, monospace'; ctx.textBaseline = 'bottom';
    ctx.fillText('100', logX(100, w) + 2, h - 1); ctx.fillText('1k', logX(1000, w) + 2, h - 1); ctx.fillText('10k', logX(10000, w) + 2, h - 1);
    ctx.strokeStyle = MONOKAI.PURPLE; ctx.lineWidth = 1.75; ctx.beginPath();
    for (let x = 0; x <= w; x++) {
        const db = 20 * Math.log10(Math.max(1e-6, magnitude(logF(x, w))));
        x === 0 ? ctx.moveTo(x, Y(db)) : ctx.lineTo(x, Y(db));
    }
    ctx.stroke();
    ctx.lineTo(w, h); ctx.lineTo(0, h); ctx.closePath(); ctx.globalAlpha = 0.12; ctx.fillStyle = MONOKAI.PURPLE; ctx.fill(); ctx.globalAlpha = 1;
    for (const m of marks) { ctx.fillStyle = MONOKAI.ACCENT; ctx.fillRect(Math.round(logX(m, w)) - 1, 0, 2, 4); }
}
// Redraw a response graph only when the inputs that shape it change.
function respondTo(keys, draw) {
    return (node) => {
        const sig = keys.map((k) => eff(node, k)).concat(keys.includes('mode') ? [] : [node.state.mode]).join('|');
        if (sig === node.internalElements.respSig) return;
        node.internalElements.respSig = sig;
        draw(node);
    };
}

// ---------------------------------------------------------------------------------------------------
const drawFilter = (node) => {
    const fc = eff(node, 'cutoff'), q = eff(node, 'q'), mode = node.state.mode, rate = sr();
    drawResponse(node.internalElements.canvas, (f) => svfMagnitude(mode, fc, q, f, rate), { marks: [fc] });
};
const filterUpdate = respondTo(['cutoff', 'q'], drawFilter);
export const filter = defineNode({
    title: (s) => `Filter · ${({ LP: 'low-pass', HP: 'high-pass', BP: 'band-pass', NOTCH: 'notch' })[s.mode] || s.mode}`,
    palette: 'Filter (state-variable)',
    category: CAT,
    description: 'Zero-delay-feedback state-variable filter (TPT): stays stable and in tune under fast modulation. Q is resonance (0.707 = flat); Drive saturates the input.',
    ...monoIO,
    options: [{ key: 'mode', label: 'Type', kind: 'select', options: ['LP', 'HP', 'BP', 'NOTCH'], labels: { LP: 'Low-pass', HP: 'High-pass', BP: 'Band-pass', NOTCH: 'Notch' }, default: 'LP' }],
    params: [
        { key: 'cutoff', label: 'Cutoff', unit: 'Hz', min: 20, max: 20000, default: 1200, log: true, precision: 0 },
        { key: 'q', label: 'Resonance Q', min: 0.3, max: 25, default: 0.707, log: true, precision: 3 },
        { key: 'drive', label: 'Drive', min: 1, max: 10, default: 1, precision: 2 },
    ],
    header(node, el) { node.internalElements.canvas = makeCanvas(el, 'response-canvas', 64); },
    onCreate(node) { requestAnimationFrame(() => drawFilter(node)); },
    onState(node) { node.internalElements.respSig = null; filterUpdate(node); },
    onTelemetry: filterUpdate,
    onTheme: drawFilter,
});

// ---------------------------------------------------------------------------------------------------
const eqBands = (node, rate) => [
    biquadCoeffs('lowshelf', eff(node, 'lowFreq'), eff(node, 'lowGain'), 0.707, rate),
    biquadCoeffs('peak', eff(node, 'midFreq'), eff(node, 'midGain'), eff(node, 'midQ'), rate),
    biquadCoeffs('highshelf', eff(node, 'highFreq'), eff(node, 'highGain'), 0.707, rate)];
const drawEq = (node) => {
    const rate = sr(), bands = eqBands(node, rate);
    drawResponse(node.internalElements.canvas, (f) => bands.reduce((m, b) => m * biquadMagnitude(b, f, rate), 1),
        { minDb: -20, maxDb: 20, marks: [eff(node, 'lowFreq'), eff(node, 'midFreq'), eff(node, 'highFreq')] });
};
const eqKeys = ['lowGain', 'midGain', 'highGain', 'lowFreq', 'midFreq', 'midQ', 'highFreq'];
const eqUpdate = respondTo(eqKeys, drawEq);
export const eq3 = defineNode({
    title: '3-Band EQ',
    palette: 'EQ (3-band)',
    category: CAT,
    description: 'Low shelf, peaking mid and high shelf (RBJ cookbook biquads), stereo.',
    ...stereoIO,
    params: [
        { key: 'lowGain', label: 'Low', unit: 'dB', min: -18, max: 18, default: 0, precision: 1 },
        { key: 'lowFreq', label: 'Low freq', unit: 'Hz', min: 20, max: 1000, default: 150, log: true, precision: 0 },
        { key: 'midGain', label: 'Mid', unit: 'dB', min: -18, max: 18, default: 0, precision: 1 },
        { key: 'midFreq', label: 'Mid freq', unit: 'Hz', min: 100, max: 10000, default: 1000, log: true, precision: 0 },
        { key: 'midQ', label: 'Mid Q', min: 0.2, max: 10, default: 0.9, log: true, precision: 2 },
        { key: 'highGain', label: 'High', unit: 'dB', min: -18, max: 18, default: 0, precision: 1 },
        { key: 'highFreq', label: 'High freq', unit: 'Hz', min: 1000, max: 20000, default: 5000, log: true, precision: 0 },
    ],
    header(node, el) { node.internalElements.canvas = makeCanvas(el, 'response-canvas', 64); },
    onCreate(node) { requestAnimationFrame(() => drawEq(node)); },
    onState(node) { node.internalElements.respSig = null; eqUpdate(node); },
    onTelemetry: eqUpdate,
    onTheme: drawEq,
});

// ---------------------------------------------------------------------------------------------------
export const delay = defineNode({
    title: (s) => `Delay${s.pingpong ? ' · ping-pong' : ''}`,
    palette: 'Delay (stereo)',
    category: CAT,
    description: 'Stereo delay up to 2 s. Interpolated, so changing Time bends pitch like tape. Damping darkens each repeat; feedback saturates instead of exploding.',
    ...stereoIO,
    options: [{ key: 'pingpong', label: 'Ping-pong', kind: 'toggle', default: false, title: 'Repeats bounce between left and right' }],
    params: [
        { key: 'time', label: 'Time', unit: 'ms', min: 1, max: 2000, default: 375, log: true, precision: 1 },
        { key: 'feedback', label: 'Feedback', min: 0, max: 1.1, default: 0.45, precision: 2 },
        { key: 'damp', label: 'Damping', unit: 'Hz', min: 200, max: 20000, default: 5000, log: true, precision: 0 },
        { key: 'mix', label: 'Mix', min: 0, max: 1, default: 0.35, precision: 2 },
    ],
});

export const reverb = defineNode({
    title: 'Reverb',
    palette: 'Reverb (plate)',
    category: CAT,
    description: 'Dattorro plate reverb: input diffusion into a modulated figure-eight tank, decorrelated stereo taps. Feed L and R (or just L) and take both outputs for width.',
    ...stereoIO,
    params: [
        { key: 'predelay', label: 'Pre-delay', unit: 'ms', min: 0, max: 500, default: 20, precision: 0 },
        { key: 'decay', label: 'Decay', min: 0, max: 0.99, default: 0.75, precision: 2 },
        { key: 'size', label: 'Size', min: 0.25, max: 2, default: 1, precision: 2 },
        { key: 'damping', label: 'Damping', min: 0, max: 1, default: 0.3, precision: 2 },
        { key: 'mod', label: 'Modulation', min: 0, max: 2, default: 0.5, precision: 2 },
        { key: 'mix', label: 'Mix', min: 0, max: 1, default: 0.3, precision: 2 },
    ],
});

export const chorus = defineNode({
    title: (s) => (s.mode === 'FLANGER' ? 'Flanger' : 'Chorus'),
    palette: 'Chorus / Flanger',
    category: CAT,
    description: 'Modulated delay lines with quadrature LFOs for stereo width. Chorus: two voices around 16 ms. Flanger: a short sweep with feedback (negative for a hollow sound).',
    ...stereoIO,
    options: [{ key: 'mode', label: 'Type', kind: 'select', options: ['CHORUS', 'FLANGER'], labels: { CHORUS: 'Chorus', FLANGER: 'Flanger' }, default: 'CHORUS' }],
    params: [
        { key: 'rate', label: 'Rate', unit: 'Hz', min: 0.01, max: 10, default: 0.8, log: true, precision: 2 },
        { key: 'depth', label: 'Depth', min: 0, max: 1, default: 0.5, precision: 2 },
        { key: 'feedback', label: 'Feedback', min: -0.95, max: 0.95, default: 0, precision: 2 },
        { key: 'mix', label: 'Mix', min: 0, max: 1, default: 0.5, precision: 2 },
    ],
});

// ---------------------------------------------------------------------------------------------------
const SHAPE_FN = {
    SOFT: Math.tanh, HARD: (x) => Math.max(-1, Math.min(1, x)), FOLD: Math.sin,
    TUBE: (x) => Math.tanh(x + 0.3) - Math.tanh(0.3),
};
function drawShape(node) {
    const f = fitCanvas(node.internalElements.canvas);
    if (!f) return;
    const { ctx, w, h } = f;
    const g = Math.pow(10, eff(node, 'drive') / 20), fn = SHAPE_FN[node.state.shape] || Math.tanh;
    ctx.fillStyle = MONOKAI.BG_DARKER; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = MONOKAI.BORDER; ctx.beginPath(); ctx.moveTo(w / 2 + 0.5, 0); ctx.lineTo(w / 2 + 0.5, h); ctx.moveTo(0, h / 2 + 0.5); ctx.lineTo(w, h / 2 + 0.5); ctx.stroke();
    ctx.strokeStyle = MONOKAI.ORANGE; ctx.lineWidth = 1.75; ctx.beginPath();
    for (let x = 0; x <= w; x++) {
        const v = fn(((x / w) * 2 - 1) * g), y = h / 2 - v * (h / 2 - 3);
        x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.stroke();
}
const shapeUpdate = respondTo(['drive', 'shape'], drawShape);
export const distortion = defineNode({
    title: (s) => `Distortion · ${(s.shape || 'SOFT').toLowerCase()}`,
    palette: 'Distortion / Saturation',
    category: CAT,
    description: 'Waveshaper with antiderivative anti-aliasing (much less harsh aliasing than plain clipping). Soft = tanh, Hard = clip, Fold = sine wavefolder, Tube = asymmetric (adds even harmonics). Tone is a post low-pass.',
    ...monoIO,
    options: [{ key: 'shape', label: 'Shape', kind: 'select', options: ['SOFT', 'HARD', 'FOLD', 'TUBE'], labels: { SOFT: 'Soft (tanh)', HARD: 'Hard clip', FOLD: 'Wavefolder', TUBE: 'Tube (asym.)' }, default: 'SOFT' }],
    params: [
        { key: 'drive', label: 'Drive', unit: 'dB', min: 0, max: 48, default: 18, precision: 1 },
        { key: 'tone', label: 'Tone', unit: 'Hz', min: 200, max: 20000, default: 9000, log: true, precision: 0 },
        { key: 'mix', label: 'Mix', min: 0, max: 1, default: 1, precision: 2 },
        { key: 'level', label: 'Output', unit: 'dB', min: -24, max: 12, default: -6, precision: 1 },
    ],
    header(node, el) { node.internalElements.canvas = makeCanvas(el, 'shape-canvas', 46); },
    onCreate(node) { requestAnimationFrame(() => drawShape(node)); },
    onState(node) { node.internalElements.respSig = null; shapeUpdate(node); },
    onTelemetry: shapeUpdate,
    onTheme: drawShape,
});

// ---------------------------------------------------------------------------------------------------
export const compressor = defineNode({
    title: 'Compressor',
    palette: 'Compressor',
    category: CAT,
    description: 'Feed-forward compressor with a soft knee (Giannoulis/Massberg/Reiss design), stereo-linked. Wire Sidechain to duck from another signal. GR outputs the gain reduction in dB.',
    inputs: [...stereoIO.inputs, { key: 'sc', name: 'Sidechain', type: 'signal', multi: true }],
    outputs: [...stereoIO.outputs, { key: 'gr', name: 'GR (dB)', type: 'float' }],
    params: [
        { key: 'threshold', label: 'Threshold', unit: 'dB', min: -60, max: 0, default: -18, precision: 1 },
        { key: 'ratio', label: 'Ratio', unit: ':1', min: 1, max: 20, default: 4, log: true, precision: 1 },
        { key: 'attack', label: 'Attack', unit: 's', min: 0.0001, max: 0.5, default: 0.01, log: true, precision: 4 },
        { key: 'release', label: 'Release', unit: 's', min: 0.005, max: 2, default: 0.15, log: true, precision: 3 },
        { key: 'knee', label: 'Knee', unit: 'dB', min: 0, max: 24, default: 6, precision: 1 },
        { key: 'makeup', label: 'Makeup', unit: 'dB', min: 0, max: 24, default: 0, precision: 1 },
    ],
    header(node, el) { node.internalElements.meter = makeCanvas(el, 'level-meter', 8); node.internalElements.readout = makeReadout(el); },
    display(node) {
        const gr = Math.max(0, out(node, 'gr') || 0), ie = node.internalElements;
        if (ie.readout) ie.readout.textContent = `GR ${gr.toFixed(1)} dB`;
        const f = fitCanvas(ie.meter);
        if (!f) return;
        f.ctx.fillStyle = MONOKAI.BG_DARKER; f.ctx.fillRect(0, 0, f.w, f.h);
        const wGr = Math.min(1, gr / 24) * f.w;
        f.ctx.fillStyle = MONOKAI.ORANGE; f.ctx.fillRect(f.w - wGr, 0, wGr, f.h); // gain reduction grows from the right
    },
});

export const bitcrusher = defineNode({
    title: 'Bitcrusher',
    palette: 'Bitcrusher',
    category: CAT,
    description: 'Lo-fi: reduces amplitude resolution to Bits and the sample rate by Downsample (holds each sample that many times).',
    ...monoIO,
    params: [
        { key: 'bits', label: 'Bits', min: 1, max: 16, default: 6, precision: 1 },
        { key: 'rate', label: 'Downsample', unit: '×', min: 1, max: 64, default: 4, log: true, precision: 1 },
        { key: 'mix', label: 'Mix', min: 0, max: 1, default: 1, precision: 2 },
    ],
});
