// js/nodes/control.js — modulation and timing: envelope, step sequencer, random walk, loop recorder,
// sample & hold, glide, envelope follower, change -> gate.
import { NODE_CATEGORIES, MONOKAI, DATA_TYPE_FLOAT, DATA_TYPE_BOOLEAN } from '../config.js';
import { createButton, createParamHandle, createPillSlider, createParamPillRow } from '../uiBuilder.js';
import { notifyUserEdit } from '../editEvents.js';
import * as engine from '../engineClient.js';
import { defineNode, fitCanvas, makeCanvas, makeReadout, fmt, out, eff } from './kit.js';

const CAT = NODE_CATEGORIES.CONTROL;

// ---------------------------------------------------------------------------------------------------
// ADSR envelope with a live picture of its shape.
function envShape(curve, x) {
    if (curve === 'LINEAR') return x;
    if (curve === 'SMOOTH') return x * x * (3 - 2 * x);
    return (1 - Math.exp(-5 * x)) / (1 - Math.exp(-5));
}
function drawEnvelope(node) {
    const f = fitCanvas(node.internalElements.canvas);
    if (!f) return;
    const { ctx, w, h } = f;
    const A = Math.max(0, eff(node, 'attack')), D = Math.max(0, eff(node, 'decay')), S = Math.max(0, Math.min(1, eff(node, 'sustain'))), R = Math.max(0, eff(node, 'release'));
    const H = node.state.mode === 'TRIGGER' ? Math.max(0, eff(node, 'hold')) : Math.max(0.15, (A + D + R) * 0.35);
    const total = A + D + H + R || 1, pad = 4, pw = w - pad * 2, ph = h - pad * 2;
    const X = (t) => pad + (t / total) * pw, Y = (v) => pad + (1 - v) * ph;
    ctx.fillStyle = MONOKAI.BG_DARKER; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = MONOKAI.YELLOW; ctx.lineWidth = 1.75; ctx.beginPath();
    const seg = (t0, dur, from, to) => { for (let k = 0; k <= 24; k++) { const x = k / 24; ctx.lineTo(X(t0 + x * dur), Y(from + (to - from) * envShape(node.state.curve, x))); } };
    ctx.moveTo(X(0), Y(0));
    seg(0, A, 0, 1); seg(A, D, 1, S); ctx.lineTo(X(A + D + H), Y(S)); seg(A + D + H, R, S, 0);
    ctx.stroke();
    const lv = out(node, 'out');
    if (typeof lv === 'number') { // current level as a bar on the right edge
        ctx.fillStyle = MONOKAI.ACCENT; ctx.globalAlpha = 0.85;
        ctx.fillRect(w - 5, Y(lv), 3, h - pad - Y(lv)); ctx.globalAlpha = 1;
    }
}
export const envelope = defineNode({
    title: (s) => `Envelope · ${s.mode === 'TRIGGER' ? 'trigger' : 'gate'}`,
    palette: 'Envelope (ADSR)',
    category: CAT,
    description: 'ADSR envelope (0..1). GATE: sustains while the gate is high. TRIGGER: each rising edge plays the whole envelope, sustaining for Hold. Retriggers start from the current level (no clicks).',
    outputs: [{ key: 'out', name: 'Out', type: 'float' }],
    options: [
        { key: 'mode', label: 'Mode', kind: 'select', options: ['GATE', 'TRIGGER'], default: 'GATE' },
        { key: 'curve', label: 'Curve', kind: 'select', options: ['EXP', 'LINEAR', 'SMOOTH'], default: 'EXP', labels: { EXP: 'Exponential (analog)', LINEAR: 'Linear', SMOOTH: 'Smoothstep' } },
    ],
    params: [
        { key: 'attack', label: 'Attack', unit: 's', min: 0.0005, max: 10, default: 0.01, log: true, precision: 3 },
        { key: 'decay', label: 'Decay', unit: 's', min: 0.0005, max: 10, default: 0.2, log: true, precision: 3 },
        { key: 'sustain', label: 'Sustain', min: 0, max: 1, default: 0.6, precision: 2 },
        { key: 'release', label: 'Release', unit: 's', min: 0.0005, max: 20, default: 0.4, log: true, precision: 3 },
        { key: 'hold', label: 'Hold', unit: 's', min: 0, max: 10, default: 0.25, precision: 2, visible: (s) => s.mode === 'TRIGGER' },
    ],
    inputs: [{ key: 'gate', name: 'Gate', type: 'boolean' }],
    header(node, el) { node.internalElements.canvas = makeCanvas(el, 'env-canvas', 54); },
    onCreate(node) { requestAnimationFrame(() => drawEnvelope(node)); },
    onState(node) { drawEnvelope(node); },
    onTelemetry(node) { drawEnvelope(node); },
    onTheme(node) { drawEnvelope(node); },
});

// ---------------------------------------------------------------------------------------------------
// Beat Sequencer: grid-first layout. One line per row = [value input] [row value] [steps ...] [row output].
let seqPaint = null; // { node, value } while click-dragging across cells
document.addEventListener('mouseup', () => { if (seqPaint) { document.body.classList.remove('no-select'); seqPaint = null; } });

function seqSetCell(node, r, c, value) {
    if (!!node.state.gridData[r]?.[c] === value) return;
    const grid = node.state.gridData.map((row) => [...row]);
    grid[r][c] = value;
    node.updateState({ gridData: grid });
}
function seqRefreshRows(node) {
    const cm = window.appModules?.connectionManager;
    (node.internalElements.rowLines || []).forEach((line, i) => {
        const visible = i < node.state.rows;
        line.style.display = visible ? 'flex' : 'none';
        if (!visible) {
            const hs = [node.inputs.find((h) => h.key === `rowVal_${i}`), node.outputs.find((h) => h.key === `row${i}`)];
            hs.forEach((h) => { if (h) cm?.removeConnectionsForHandle(h.id); });
        }
    });
    cm?.updateConnectionsForNodeMovement(node.id);
}
function seqRebuildGrid(node) {
    const el = node.internalElements;
    if (!el.rowLines) return;
    const steps = node.state.steps;
    const cols = `repeat(${steps}, minmax(0, 1fr))`;
    node.element.style.width = `${Math.max(280, Math.min(900, 104 + steps * 22))}px`;
    el.header.style.gridTemplateColumns = cols;
    el.header.innerHTML = '';
    el.headerCells = [];
    for (let c = 0; c < steps; c++) {
        const h = document.createElement('div');
        h.className = 'seq-step-label';
        h.textContent = c % 4 === 0 ? String(c + 1) : '';
        el.header.appendChild(h); el.headerCells.push(h);
    }
    el.gridCells = [];
    el.rowLines.forEach((line, r) => {
        const cellsEl = line.querySelector('.seq-cells');
        cellsEl.style.gridTemplateColumns = cols;
        cellsEl.innerHTML = '';
        el.gridCells[r] = [];
        for (let c = 0; c < steps; c++) {
            const cell = document.createElement('div');
            cell.className = 'sequencer-cell' + (Math.floor(c / 4) % 2 ? ' alt-beat' : '');
            cell.addEventListener('mousedown', (e) => {
                if (e.button !== 0) return;
                e.stopPropagation(); e.preventDefault();
                notifyUserEdit('sequencer-cell');
                seqPaint = { node, value: !node.state.gridData[r]?.[c] };
                document.body.classList.add('no-select');
                seqSetCell(node, r, c, seqPaint.value);
            });
            cell.addEventListener('mouseenter', () => { if (seqPaint?.node === node) seqSetCell(node, r, c, seqPaint.value); });
            cellsEl.appendChild(cell); el.gridCells[r].push(cell);
        }
    });
    node.updateDisplay();
    window.appModules?.connectionManager?.updateConnectionsForNodeMovement(node.id);
}
function countStepper(node, container, key, min, max, label) {
    const row = document.createElement('div');
    row.className = 'inline-controls count-row';
    const l = document.createElement('span'); l.className = 'count-label'; l.textContent = label;
    const stepper = document.createElement('div'); stepper.className = 'plotter-stepper';
    const minus = createButton('−', () => node.updateState({ [key]: Math.max(min, node.state[key] - 1) }));
    const count = document.createElement('span'); count.className = 'plotter-count'; count.textContent = node.state[key];
    const plus = createButton('+', () => node.updateState({ [key]: Math.min(max, node.state[key] + 1) }));
    stepper.append(minus, count, plus); row.append(l, stepper); container.appendChild(row);
    node.internalElements[`${key}Count`] = count;
}
export { countStepper };

export const beat_sequencer = {
    title: 'Beat Sequencer',
    paletteLabel: 'Beat Sequencer',
    category: CAT,
    defaultState: (() => {
        const s = { rows: 4, steps: 16, tempo: 120, run: 1, offset: 0, gridData: Array.from({ length: 16 }, () => Array(32).fill(false)) };
        for (let i = 0; i < 16; i++) s[`rowVal_${i}`] = 1;
        return s;
    })(),
    handles: {
        inputs: [
            { name: 'Tempo', dataType: DATA_TYPE_FLOAT, paramKey: 'tempo', key: 'tempo' },
            { name: 'Run', dataType: DATA_TYPE_BOOLEAN, paramKey: 'run', key: 'run' },
            ...Array.from({ length: 16 }, (_, i) => ({ name: `R${i + 1} Val`, dataType: DATA_TYPE_FLOAT, paramKey: `rowVal_${i}`, key: `rowVal_${i}` })),
        ],
        outputs: [
            { name: 'Step', dataType: DATA_TYPE_FLOAT, key: 'step' },
            { name: 'Active', dataType: DATA_TYPE_FLOAT, key: 'count' },
            ...Array.from({ length: 16 }, (_, i) => ({ name: `Row ${i + 1}`, dataType: DATA_TYPE_BOOLEAN, key: `row${i}` })),
        ],
    },
    buildUI(node, contentEl) {
        const el = node.internalElements;
        node.element.title = 'Step sequencer: 16th-note steps at Tempo (BPM). Each row outputs its value while its cell is lit. Click or drag across cells to paint.';
        const grid = document.createElement('div'); grid.className = 'seq-grid';
        el.header = document.createElement('div'); el.header.className = 'seq-header';
        const headerLine = document.createElement('div'); headerLine.className = 'seq-header-line';
        const spacer = document.createElement('div'); spacer.className = 'seq-val-spacer'; spacer.textContent = 'value';
        headerLine.append(spacer, el.header); grid.appendChild(headerLine);
        el.rowLines = []; el.rowPills = [];
        for (let i = 0; i < 16; i++) {
            const line = document.createElement('div'); line.className = 'inline-controls seq-row';
            line.appendChild(createParamHandle(node, `rowVal_${i}`));
            const commit = (v) => node.updateState({ [`rowVal_${i}`]: v });
            const pill = createPillSlider({ labelText: '', initialValue: node.state[`rowVal_${i}`], step: 0.1, valuePrecision: 2, onChange: commit, onInput: commit });
            pill.classList.add('seq-val'); pill.title = `Row ${i + 1} value (drag or click to type)`;
            line.appendChild(pill);
            const cells = document.createElement('div'); cells.className = 'seq-cells'; line.appendChild(cells);
            grid.appendChild(line); el.rowLines.push(line); el.rowPills.push(pill);
        }
        contentEl.appendChild(grid);
        el.runRow = document.createElement('div');
        el.runRow.className = 'inline-controls button-container-row';
        el.runRow.appendChild(createParamHandle(node, 'run'));
        el.runBtn = createButton('', () => node.updateState({ run: node.state.run ? 0 : 1 }));
        el.runBtn.classList.add('seq-play');
        el.runRow.appendChild(el.runBtn); contentEl.appendChild(el.runRow);
        el.tempoPill = createParamPillRow(node, contentEl, 'Tempo (BPM)', 'tempo', node.state.tempo, 10, 960, 1, 0);
        const commitOffset = (v) => node.updateState({ offset: Math.round(v) });
        el.offsetPill = createPillSlider({ labelText: 'Start step offset', initialValue: node.state.offset, min: 0, max: 31, step: 1, valuePrecision: 0, onChange: commitOffset, onInput: commitOffset });
        const offRow = document.createElement('div'); offRow.className = 'inline-controls pill-slider-container-row no-port';
        offRow.appendChild(el.offsetPill); contentEl.appendChild(offRow);
        const dims = document.createElement('div'); dims.className = 'seq-dims';
        countStepper(node, dims, 'rows', 1, 16, 'Rows');
        countStepper(node, dims, 'steps', 1, 32, 'Steps');
        contentEl.appendChild(dims);
    },
    onCreate(node, src) {
        const g = Array.from({ length: 16 }, () => Array(32).fill(false));
        (src?.gridData || node.state.gridData || []).forEach((row, r) => row?.forEach((v, c) => { if (g[r] && c < 32) g[r][c] = !!v; }));
        node.state.gridData = g;
        // each row's output dot sits at the right end of its grid line
        node.outputs.forEach((h) => {
            const m = /^row(\d+)$/.exec(h.key || '');
            if (!m) return;
            const line = node.internalElements.rowLines[+m[1]];
            h.element.classList.add('seq-row-out');
            h.wrapperElement?.remove();
            h.wrapperElement = line;
            line.appendChild(h.element);
        });
        seqRefreshRows(node);
        seqRebuildGrid(node);
    },
    onStateUpdate(node, o, n) {
        const el = node.internalElements;
        if (o.rows !== n.rows) seqRefreshRows(node);
        if (o.steps !== n.steps) seqRebuildGrid(node);
        for (let i = 0; i < 16; i++) { const k = `rowVal_${i}`; if (n[k] !== o[k]) el.rowPills?.[i]?.updatePillValue(n[k]); }
        if (n.tempo !== o.tempo) el.tempoPill?.updatePillValue(n.tempo);
        if (n.offset !== o.offset) el.offsetPill?.updatePillValue(n.offset);
    },
    onTelemetry(node) {
        const el = node.internalElements;
        node.inputs.forEach((h) => {
            const m = /^rowVal_(\d+)$/.exec(h.key);
            const pill = m ? el.rowPills[+m[1]] : h.key === 'tempo' ? el.tempoPill : null;
            if (pill) pill.setDriven(engine.isInputWired(h) ? engine.getInputValue(node, h) : null);
        });
    },
    updateDisplay(node) {
        const el = node.internalElements, st = node.state;
        const runH = node.inputs.find((h) => h.key === 'run');
        const running = runH && engine.isInputWired(runH) ? (engine.getInputValue(node, runH) ?? 0) >= 0.5 : !!st.run;
        if (el.runBtn) { el.runBtn.textContent = running ? '❚❚  Running' : '▶  Stopped'; el.runBtn.classList.toggle('active-toggle', running); }
        if (el.rowsCount) el.rowsCount.textContent = st.rows;
        if (el.stepsCount) el.stepsCount.textContent = st.steps;
        if (!el.gridCells) return;
        const s = out(node, 'step');
        const playhead = typeof s === 'number' ? Math.round(s) : -1;
        if (playhead === el.lastPlayhead && el.lastGrid === st.gridData && el.lastRows === st.rows) return;
        el.lastPlayhead = playhead; el.lastGrid = st.gridData; el.lastRows = st.rows;
        (el.headerCells || []).forEach((h, c) => h.classList.toggle('playhead', c === playhead));
        for (let r = 0; r < st.rows; r++) {
            const row = el.gridCells[r];
            if (!row) continue;
            for (let c = 0; c < st.steps; c++) {
                const cell = row[c];
                if (!cell) continue;
                const on = !!st.gridData[r]?.[c];
                cell.classList.toggle('on', on);
                cell.classList.toggle('playhead', c === playhead);
                cell.classList.toggle('firing', on && c === playhead);
            }
        }
    },
};

// ---------------------------------------------------------------------------------------------------
export const random_value = defineNode({
    title: (s) => `Random · ${(s.interp || 'STEP').toLowerCase()}`,
    palette: 'Random Walk',
    category: CAT,
    description: 'On every beat (Tempo, BPM) picks a new value within [current ± step] inside [Min, Max]; holds for Hold % of the beat, then glides there. Same run, same values; Reset rolls new ones.',
    outputs: [{ key: 'out', name: 'Out', type: 'float' }],
    options: [
        { key: 'interp', label: 'Glide', kind: 'select', options: ['STEP', 'LINEAR', 'SMOOTHSTEP', 'COSINE'], default: 'LINEAR' },
        { key: 'quantize', label: 'Quantize', kind: 'toggle', default: false, title: 'Round values to a multiple of Quant' },
    ],
    params: [
        { key: 'min', label: 'Min', min: -1000, max: 1000, default: 0, precision: 2 },
        { key: 'max', label: 'Max', min: -1000, max: 1000, default: 1, precision: 2 },
        { key: 'tempo', label: 'Tempo', unit: 'BPM', min: 1, max: 960, default: 120, precision: 0 },
        { key: 'hold', label: 'Hold', unit: '%', min: 0, max: 100, default: 0, precision: 0 },
        { key: 'minStep', label: 'Min step', min: 0, max: 1000, default: 0, precision: 2 },
        { key: 'maxStep', label: 'Max step', min: 0, max: 1000, default: 1, precision: 2 },
        { key: 'quant', label: 'Quant', min: 0.001, max: 100, default: 0.1, precision: 3, visible: (s) => !!s.quantize },
        { key: 'offset', label: 'Start offset', unit: 'beats', min: 0, max: 1, default: 0, precision: 2, noPort: true },
    ],
    inputs: [{ key: 'run', name: 'Run', type: 'boolean' }],
    build(node, el) { node.internalElements.readout = makeReadout(el); },
    display(node) { const r = node.internalElements.readout; if (r) r.textContent = `Out ${fmt(out(node, 'out'))}`; },
});

// ---------------------------------------------------------------------------------------------------
function drawLoop(node) {
    const f = fitCanvas(node.internalElements.canvas);
    if (!f) return;
    const { ctx, w, h } = f;
    const ov = node.internalElements.overview, rep = node.internalElements.report || {};
    ctx.fillStyle = MONOKAI.BG_DARKER; ctx.fillRect(0, 0, w, h);
    const a = Math.min(eff(node, 'clipMin'), eff(node, 'clipMax')), b = Math.max(eff(node, 'clipMin'), eff(node, 'clipMax'));
    ctx.fillStyle = MONOKAI.SURFACE; ctx.fillRect(a * w, 0, (b - a) * w, h);
    if (ov && ov.length) {
        let pk = 1e-9;
        for (const v of ov) pk = Math.max(pk, Math.abs(v));
        const bins = ov.length / 2;
        ctx.fillStyle = MONOKAI.PURPLE;
        for (let i = 0; i < bins; i++) {
            const x = (i / bins) * w, y0 = h / 2 - (ov[i * 2 + 1] / pk) * (h / 2 - 2), y1 = h / 2 - (ov[i * 2] / pk) * (h / 2 - 2);
            ctx.fillRect(x, y0, Math.max(1, w / bins), Math.max(1, y1 - y0));
        }
    } else {
        ctx.fillStyle = MONOKAI.TEXT_DIM; ctx.font = '10px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(rep.rec ? 'recording…' : 'Record (input high) to capture a take', w / 2, h / 2);
    }
    const pos = rep.play ? rep.pos : a + Math.max(0, Math.min(1, eff(node, 'scrub'))) * (b - a);
    if (rep.len > 0) { ctx.fillStyle = rep.play ? MONOKAI.GREEN : MONOKAI.ACCENT; ctx.fillRect(Math.round(pos * w) - 1, 0, 2, h); }
}
export const loop_recorder = defineNode({
    title: 'Loop Recorder',
    palette: 'Loop Recorder',
    category: CAT,
    description: 'Records its input at full audio rate while Record is high (up to 60 s). While Play is high it loops the clip (Clip Min..Max) at Speed; otherwise it outputs the sample at Scrub.',
    width: 260,
    outputs: [{ key: 'out', name: 'Out', type: 'signal' }],
    params: [
        { key: 'scrub', label: 'Scrub', min: 0, max: 1, default: 0, precision: 3 },
        { key: 'clipMin', label: 'Clip min', min: 0, max: 1, default: 0, precision: 3 },
        { key: 'clipMax', label: 'Clip max', min: 0, max: 1, default: 1, precision: 3 },
        { key: 'speed', label: 'Speed', unit: '×', min: 0, max: 8, default: 1, precision: 2 },
    ],
    inputs: [
        { key: 'in', name: 'In', type: 'signal', multi: true },
        { key: 'rec', name: 'Record', type: 'boolean' },
        { key: 'play', name: 'Play', type: 'boolean' },
    ],
    state: { rec: 0, play: 0 },
    header(node, el) {
        node.internalElements.canvas = makeCanvas(el, 'loop-canvas', 56);
        const row = document.createElement('div'); row.className = 'inline-controls loop-buttons';
        node.internalElements.recBtn = createButton('● Rec', () => node.updateState({ rec: node.state.rec ? 0 : 1 }));
        node.internalElements.playBtn = createButton('▶ Play', () => node.updateState({ play: node.state.play ? 0 : 1 }));
        node.internalElements.recBtn.title = 'Record (used when the Record input is not wired)';
        node.internalElements.playBtn.title = 'Play (used when the Play input is not wired)';
        row.append(node.internalElements.recBtn, node.internalElements.playBtn);
        el.appendChild(row);
        node.internalElements.info = makeReadout(el);
    },
    onTelemetry(node, tels) {
        for (const t of tels) { const r = t.reports?.[node.id]; if (r) { node.internalElements.report = r; if (r.overview) node.internalElements.overview = r.overview; } }
        drawLoop(node);
    },
    onState(node) { drawLoop(node); },
    display(node) {
        const ie = node.internalElements, r = ie.report || {};
        ie.recBtn?.classList.toggle('rec-active', !!r.rec || !!node.state.rec);
        ie.playBtn?.classList.toggle('active-toggle', !!r.play || !!node.state.play);
        if (ie.info) ie.info.textContent = r.len ? `${r.len.toFixed(2)} s take${r.rec ? ' · REC' : r.play ? ' · playing' : ''}` : (r.rec ? 'REC' : 'empty');
    },
    onTheme(node) { drawLoop(node); },
});

// ---------------------------------------------------------------------------------------------------
export const sample_hold = defineNode({
    title: 'Sample & Hold',
    palette: 'Sample & Hold',
    category: CAT,
    description: 'On each rising edge of Trigger, captures the input and holds it. Noise into In + a clock into Trigger = classic random steps.',
    outputs: [{ key: 'out', name: 'Out', type: 'float' }],
    inputs: [{ key: 'in', name: 'In', type: 'generic', multi: true }, { key: 'trig', name: 'Trigger', type: 'boolean' }],
    build(node, el) { node.internalElements.readout = makeReadout(el); },
    display(node) { const r = node.internalElements.readout; if (r) r.textContent = `Held ${fmt(out(node, 'out'))}`; },
});

export const slew = defineNode({
    title: 'Glide',
    palette: 'Glide / Slew',
    category: CAT,
    description: 'Smooths jumps: the output moves toward the input over Rise (going up) or Fall (going down). Portamento for pitch, de-zippering for controls.',
    outputs: [{ key: 'out', name: 'Out', type: 'float' }],
    params: [
        { key: 'rise', label: 'Rise', unit: 's', min: 0, max: 5, default: 0.1, precision: 3 },
        { key: 'fall', label: 'Fall', unit: 's', min: 0, max: 5, default: 0.1, precision: 3 },
    ],
    inputs: [{ key: 'in', name: 'In', type: 'generic', multi: true }],
});

export const env_follower = defineNode({
    title: 'Envelope Follower',
    palette: 'Envelope Follower',
    category: CAT,
    description: 'Tracks the loudness of an audio signal as a control value (attack/release smoothing). Use it to duck, gate or modulate from audio.',
    outputs: [{ key: 'out', name: 'Out', type: 'float' }],
    params: [
        { key: 'attack', label: 'Attack', unit: 's', min: 0.0001, max: 1, default: 0.005, log: true, precision: 4 },
        { key: 'release', label: 'Release', unit: 's', min: 0.001, max: 5, default: 0.15, log: true, precision: 3 },
    ],
    inputs: [{ key: 'in', name: 'In', type: 'signal', multi: true }],
    build(node, el) { node.internalElements.meter = makeCanvas(el, 'level-meter', 8); },
    display(node) {
        const f = fitCanvas(node.internalElements.meter);
        if (!f) return;
        const v = Math.max(0, Math.min(1, out(node, 'out') || 0));
        f.ctx.fillStyle = MONOKAI.BG_DARKER; f.ctx.fillRect(0, 0, f.w, f.h);
        f.ctx.fillStyle = MONOKAI.YELLOW; f.ctx.fillRect(0, 0, v * f.w, f.h);
    },
});

export const float_to_gate = defineNode({
    title: 'Change → Gate',
    palette: 'Change → Gate',
    category: CAT,
    description: 'Outputs a gate pulse of Duration whenever its input value changes (e.g. a new sequencer step or random value).',
    outputs: [{ key: 'out', name: 'Gate', type: 'boolean' }],
    params: [{ key: 'dur', label: 'Duration', unit: 's', min: 0.001, max: 5, default: 0.1, log: true, precision: 3 }],
    inputs: [{ key: 'in', name: 'In', type: 'generic' }],
    build(node, el) { node.internalElements.readout = makeReadout(el); },
    display(node) {
        const r = node.internalElements.readout, v = out(node, 'out');
        if (!r) return;
        r.textContent = v >= 0.5 ? 'Gate: ON' : 'Gate: OFF';
        r.classList.toggle('on', v >= 0.5);
    },
});
