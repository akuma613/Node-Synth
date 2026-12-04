// js/nodes/sources.js — things that make a signal: toggle, number, oscillator, noise, harmonic synth,
// LFO, computer keyboard.
import { NODE_CATEGORIES, MONOKAI } from '../config.js';
import { createButton, createTextInput, createCurveEditor, createControlRow } from '../uiBuilder.js';
import { noteToFrequency } from '../utils.js';
import { notifyUserEdit } from '../editEvents.js';
import { defineNode, fitCanvas, makeCanvas, makeReadout, fmt, out, eff, noteName } from './kit.js';

const CAT = NODE_CATEGORIES.SOURCE;

// ---------------------------------------------------------------------------------------------------
export const input = defineNode({
    title: 'Toggle',
    palette: 'Toggle / Button (0/1)',
    category: CAT,
    description: 'A switch (click to toggle) or, in Momentary mode, a button that is 1 while held.',
    outputs: [{ key: 'out', name: 'Out', type: 'boolean' }],
    options: [{ key: 'momentary', label: 'Momentary', kind: 'toggle', default: false, title: 'Output 1 only while the button is held' }],
    state: { value: 0 },
    build(node, el) {
        const btn = createButton('0', () => { if (!node.state.momentary) node.updateState({ value: node.state.value ? 0 : 1 }); });
        btn.className = 'node-toggle-display-button';
        const down = () => { if (node.state.momentary) { notifyUserEdit('button'); node.updateState({ value: 1 }); } };
        const up = () => { if (node.state.momentary && node.state.value) node.updateState({ value: 0 }); };
        btn.addEventListener('pointerdown', down);
        btn.addEventListener('pointerup', up);
        btn.addEventListener('pointerleave', up);
        const row = document.createElement('div');
        row.className = 'inline-controls centered-row';
        row.appendChild(btn);
        el.appendChild(row);
        node.internalElements.btn = btn;
    },
    onState(node, o, n) { if (o.momentary !== n.momentary && n.value) node.updateState({ value: 0 }); },
    display(node) {
        const b = node.internalElements.btn;
        if (!b) return;
        b.textContent = node.state.momentary ? (node.state.value ? 'HELD · 1' : 'PRESS') : String(node.state.value ? 1 : 0);
        b.classList.toggle('active-toggle', !!node.state.value);
    },
});

// ---------------------------------------------------------------------------------------------------
export const float_input = defineNode({
    title: 'Number',
    palette: 'Number / Note',
    category: CAT,
    description: 'A constant. Type a number or a note name (A4, C#3, Eb5) for its frequency in Hz.',
    outputs: [{ key: 'out', name: 'Out', type: 'float' }],
    state: { value: 0, text: '0' },
    build(node, el) {
        const input = createTextInput(node.state.text ?? String(node.state.value), (e) => {
            const text = e.target.value.trim();
            let v = parseFloat(text);
            if (!Number.isFinite(v) || !/^[-+]?[\d.]/.test(text)) { const f = noteToFrequency(text); v = f ?? NaN; }
            if (Number.isFinite(v)) node.updateState({ value: v, text });
            input.classList.toggle('invalid', !Number.isFinite(v) && text !== '');
        });
        input.className = 'number-input';
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
        createControlRow(el, null, input, false);
        node.internalElements.hint = makeReadout(el, 'float-input-display');
        node.internalElements.input = input;
    },
    onState(node, o, n) { if (n.text !== o.text && document.activeElement !== node.internalElements.input) node.internalElements.input.value = n.text; },
    display(node) {
        const n = node.internalElements.hint;
        if (!n) return;
        const isNote = noteToFrequency(node.state.text || '') !== null && !/^[-+]?[\d.]/.test(node.state.text || '');
        n.textContent = isNote ? `${fmt(node.state.value, 5)} Hz` : '';
    },
});

// ---------------------------------------------------------------------------------------------------
const WAVES = ['sine', 'triangle', 'sawtooth', 'square'];
function drawWaveIcon(canvas, wave) {
    const f = fitCanvas(canvas);
    if (!f) return;
    const { ctx, w, h } = f;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = MONOKAI.BLUE; ctx.lineWidth = 1.5; ctx.lineJoin = 'round';
    ctx.beginPath();
    const pad = 3, A = (h - pad * 2) / 2, cy = h / 2, P = w - pad * 2;
    for (let x = 0; x <= P; x++) {
        const t = (x / P) * 2 % 1; // two cycles
        let v;
        switch (wave.toLowerCase()) {
            case 'square': v = t < 0.5 ? 1 : -1; break;
            case 'sawtooth': v = 2 * t - 1; break;
            case 'ramp_down': v = 1 - 2 * t; break;
            case 'triangle': v = 1 - 4 * Math.abs(t - 0.5); break;
            case 'random': v = [0.6, -0.3, 0.9, -0.8][Math.floor((x / P) * 4) % 4]; break;
            default: v = Math.sin(2 * Math.PI * t);
        }
        const y = cy - v * A;
        x === 0 ? ctx.moveTo(pad + x, y) : ctx.lineTo(pad + x, y);
    }
    ctx.stroke();
}

export const oscillator = defineNode({
    title: (s) => `Oscillator · ${s.wave || 'sine'}`,
    palette: 'Oscillator',
    category: CAT,
    description: 'Band-limited oscillator (PolyBLEP). Frequency in Hz (type a note name too), FM adds Hz, Sync restarts the cycle.',
    outputs: [{ key: 'out', name: 'Out', type: 'signal' }],
    options: [{ key: 'wave', label: 'Wave', kind: 'select', options: WAVES, default: 'sawtooth' }],
    params: [
        { key: 'freq', label: 'Freq', unit: 'Hz', min: 1, max: 20000, default: 220, log: true, precision: 2 },
        { key: 'fm', label: 'FM', unit: 'Hz', min: -5000, max: 5000, default: 0, precision: 1 },
        { key: 'pw', label: 'Pulse width', min: 0.02, max: 0.98, default: 0.5, visible: (s) => s.wave === 'square' },
        { key: 'level', label: 'Level', min: 0, max: 1, default: 0.8, precision: 2 },
    ],
    inputs: [{ key: 'sync', name: 'Sync', type: 'boolean' }],
    header(node, el) { node.internalElements.icon = makeCanvas(el, 'wave-icon', 22); },
    onCreate(node) { requestAnimationFrame(() => drawWaveIcon(node.internalElements.icon, node.state.wave)); },
    onState(node, o, n) { if (o.wave !== n.wave) drawWaveIcon(node.internalElements.icon, n.wave); },
    onTheme(node) { drawWaveIcon(node.internalElements.icon, node.state.wave); },
});

// ---------------------------------------------------------------------------------------------------
export const noise = defineNode({
    title: (s) => `Noise · ${s.color || 'white'}`,
    palette: 'Noise',
    category: CAT,
    description: 'White (flat), pink (-3 dB/oct) or brown (-6 dB/oct) noise. Shape it further with a Filter.',
    outputs: [{ key: 'out', name: 'Out', type: 'signal' }],
    options: [{ key: 'color', label: 'Colour', kind: 'select', options: ['white', 'pink', 'brown'], default: 'white' }],
    params: [{ key: 'level', label: 'Level', min: 0, max: 1, default: 0.3, precision: 2 }],
});

// ---------------------------------------------------------------------------------------------------
// Harmonic synth: draw the harmonic spectrum (16 partials) with a curve.
const N_HARM = 16;
function sampleCurve(points, n, tension = 0.5) {
    const pts = [...(points || [])].sort((a, b) => a.x - b.x);
    if (!pts.length) return Array(n).fill(0);
    if (pts.length === 1) return Array(n).fill(Math.max(0, Math.min(1, pts[0].y)));
    const res = [];
    for (let i = 0; i < n; i++) {
        const x = n === 1 ? 0.5 : i / (n - 1);
        let y;
        if (x <= pts[0].x) y = pts[0].y;
        else if (x >= pts[pts.length - 1].x) y = pts[pts.length - 1].y;
        else {
            let j = 0;
            while (j < pts.length - 2 && pts[j + 1].x < x) j++;
            const p0 = pts[Math.max(0, j - 1)], p1 = pts[j], p2 = pts[j + 1], p3 = pts[Math.min(pts.length - 1, j + 2)];
            const t = p2.x - p1.x < 1e-6 ? 0 : (x - p1.x) / (p2.x - p1.x), t2 = t * t, t3 = t2 * t, s = tension;
            y = (-s * t3 + 2 * s * t2 - s * t) * p0.y + ((2 - s) * t3 + (s - 3) * t2 + 1) * p1.y
              + ((s - 2) * t3 + (3 - 2 * s) * t2 + s * t) * p2.y + (s * t3 - s * t2) * p3.y;
        }
        res.push(Math.max(0, Math.min(1, y)));
    }
    return res;
}
export const harmonic_synth = defineNode({
    title: 'Harmonic Synth',
    palette: 'Harmonic Synth (additive)',
    category: CAT,
    description: 'Additive synthesis: the curve sets the level of the first 16 harmonics (left = fundamental).',
    outputs: [{ key: 'out', name: 'Out', type: 'signal' }],
    params: [
        { key: 'freq', label: 'Freq', unit: 'Hz', min: 1, max: 10000, default: 220, log: true, precision: 2 },
        { key: 'level', label: 'Level', min: 0, max: 1, default: 0.8, precision: 2 },
    ],
    state: () => ({ curvePoints: [{ x: 0, y: 0.9 }, { x: 0.12, y: 0.5 }, { x: 0.35, y: 0.15 }, { x: 1, y: 0 }], gains: sampleCurve([{ x: 0, y: 0.9 }, { x: 0.12, y: 0.5 }, { x: 0.35, y: 0.15 }, { x: 1, y: 0 }], N_HARM) }),
    build(node, el) {
        node.internalElements.curve = createCurveEditor({
            parentElement: el, initialPoints: node.state.curvePoints, height: '80px', numDiscreteMarkers: N_HARM, tension: 0.5,
            onPointsChange: (pts) => node.updateState({ curvePoints: pts, gains: sampleCurve(pts, N_HARM) }),
            onInteractionStart: () => document.body.classList.add('no-select'),
            onInteractionEnd: () => document.body.classList.remove('no-select'),
        });
    },
    onCreate(node) { node.updateState({ gains: sampleCurve(node.state.curvePoints, N_HARM) }); },
});

// ---------------------------------------------------------------------------------------------------
const LFO_WAVES = ['SINE', 'TRIANGLE', 'SAWTOOTH', 'RAMP_DOWN', 'SQUARE', 'RANDOM'];
export const lfo = defineNode({
    title: (s) => `LFO · ${(s.wave || 'SINE').toLowerCase().replace('_', ' ')}`,
    palette: 'LFO',
    category: CAT,
    description: 'Low-frequency oscillator. Out is 0..1, Bipolar is -1..1. Fast settings reach audio rate. Offset shifts the phase (cycles); Reset restarts it.',
    outputs: [{ key: 'out', name: 'Out 0..1', type: 'float' }, { key: 'bi', name: 'Bipolar', type: 'float' }],
    options: [{ key: 'wave', label: 'Wave', kind: 'select', options: LFO_WAVES, default: 'SINE', labels: { RAMP_DOWN: 'RAMP DOWN', RANDOM: 'RANDOM (S&H)' } }],
    params: [
        { key: 'freq', label: 'Rate', unit: 'Hz', min: 0.01, max: 2000, default: 1, log: true, precision: 2 },
        { key: 'offset', label: 'Phase offset', unit: 'cycles', min: 0, max: 1, default: 0, precision: 2 },
    ],
    inputs: [{ key: 'reset', name: 'Reset', type: 'boolean' }],
    header(node, el) { node.internalElements.icon = makeCanvas(el, 'wave-icon', 22); },
    onCreate(node) { requestAnimationFrame(() => drawWaveIcon(node.internalElements.icon, node.state.wave)); },
    onState(node, o, n) { if (o.wave !== n.wave) drawWaveIcon(node.internalElements.icon, n.wave); },
    onTheme(node) { drawWaveIcon(node.internalElements.icon, node.state.wave); },
});

// ---------------------------------------------------------------------------------------------------
// Computer keyboard (A..' white keys, W E T Y U O P black keys; Z / X shift octave).
const KEYMAP = { a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12, o: 13, l: 14, p: 15, ';': 16, "'": 17 };
const KEY_ORDER = ['a', 'w', 's', 'e', 'd', 'f', 't', 'g', 'y', 'h', 'u', 'j', 'k', 'o', 'l', 'p', ';', "'"];
const BLACK = new Set([1, 3, 6, 8, 10, 13, 15]);
const kbNodes = new Set();
// Text fields keep their keys; a focused dropdown or button does not (focus stays on a select after you
// change a setting, and its type-ahead would otherwise swallow the notes).
const isTyping = (e) => ['INPUT', 'TEXTAREA'].includes(e.target?.tagName) || e.target?.isContentEditable;
function kbKey(e, down) {
    if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey || !kbNodes.size) return;
    const k = e.key.toLowerCase();
    if (down && (k === 'z' || k === 'x')) {
        for (const n of kbNodes) n.updateState({ octave: Math.max(-3, Math.min(3, (n.state.octave || 0) + (k === 'z' ? -1 : 1))) });
        return;
    }
    if (!(k in KEYMAP)) return;
    e.preventDefault();
    if (['SELECT', 'BUTTON'].includes(document.activeElement?.tagName)) document.activeElement.blur();
    if (down && e.repeat) return;
    for (const n of kbNodes) {
        const semis = KEYMAP[k] + 12 * (n.state.octave || 0);
        const held = (n.state.held || []).filter((x) => x !== semis);
        if (down) { notifyUserEdit('keyboard'); held.push(semis); }
        n.internalElements.keys?.[k]?.classList.toggle('pressed', down);
        n.updateState({ held });
    }
}
document.addEventListener('keydown', (e) => kbKey(e, true));
document.addEventListener('keyup', (e) => kbKey(e, false));
window.addEventListener('blur', () => { for (const n of kbNodes) { n.updateState({ held: [] }); Object.values(n.internalElements.keys || {}).forEach((k) => k.classList.remove('pressed')); } });

export const keyboard_input = defineNode({
    title: 'Keyboard',
    palette: 'Keyboard (computer keys)',
    category: CAT,
    description: 'Play with the computer keyboard: A S D F G H J K L ; \' are white keys, W E T Y U O P black keys, Z / X change octave. Keys is a vector with one item per key (18, from A upward): that key\'s frequency while held, else 0. Freq follows the last key held; Gate is 1 while any key is held.',
    width: 300,
    outputs: [{ key: 'keys', name: 'Keys (vector)', type: 'vector' }, { key: 'freq', name: 'Freq (last key)', type: 'float' }, { key: 'gate', name: 'Gate', type: 'boolean' }],
    params: [{ key: 'tonic', label: 'Tonic (A key)', unit: 'Hz', min: 20, max: 5000, default: 261.63, log: true, precision: 2 }],
    state: { held: [], octave: 0 },
    build(node, el) {
        const kb = document.createElement('div');
        kb.className = 'visual-keyboard';
        node.internalElements.keys = {};
        for (const k of KEY_ORDER) {
            const d = document.createElement('div');
            d.className = `visual-key ${BLACK.has(KEYMAP[k]) ? 'black' : 'white'}`;
            d.textContent = k.toUpperCase();
            const press = (down) => kbKey({ key: k, target: null, preventDefault() {}, repeat: false }, down);
            d.addEventListener('pointerdown', (e) => { e.stopPropagation(); press(true); });
            d.addEventListener('pointerup', () => press(false));
            d.addEventListener('pointerleave', (e) => { if (e.buttons) press(false); });
            kb.appendChild(d);
            node.internalElements.keys[k] = d;
        }
        el.appendChild(kb);
        node.internalElements.info = makeReadout(el);
    },
    onCreate(node) { kbNodes.add(node); node.updateState({ held: [] }); },
    onRemove(node) { kbNodes.delete(node); },
    display(node) {
        const f = out(node, 'freq'), g = out(node, 'gate');
        const info = node.internalElements.info;
        if (!info) return;
        const oct = node.state.octave || 0;
        info.textContent = `${g >= 0.5 && f > 0 ? `${noteName(69 + 12 * Math.log2(f / 440))} · ${fmt(f, 5)} Hz` : 'press A–L keys'}${oct ? ` · oct ${oct > 0 ? '+' : ''}${oct}` : ''}`;
    },
});
