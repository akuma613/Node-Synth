// js/nodes/control.js — modulation and timing: envelope, step sequencer, random walk, loop recorder,
// sample & hold, glide, envelope follower, change -> gate.
import { NODE_CATEGORIES, MONOKAI, DATA_TYPE_FLOAT, DATA_TYPE_BOOLEAN } from '../config.js';
import { createButton, createParamHandle, createPillSlider, createParamPillRow } from '../uiBuilder.js';
import { notifyUserEdit } from '../editEvents.js';
import * as engine from '../engineClient.js';
import { renderSegments, segmentsWanted } from '../sevenSegment.js';
import { defineNode, fitCanvas, makeCanvas, makeReadout, fmt, out, eff } from './kit.js';

const CAT = NODE_CATEGORIES.CONTROL;

// ---------------------------------------------------------------------------------------------------
// ADSR envelope: a large editable graph. The width is split into four lanes (Attack, Decay, Sustain/Hold,
// Release); within its lane each time is drawn on a log scale (0.5 ms … 10 s), so short and long settings
// are both easy to grab. Drag the points: peak = attack, knee = decay (sideways) + sustain (up/down),
// end = release; in TRIGGER mode the end of the sustain lane = hold.
function envShape(curve, x) {
    if (curve === 'LINEAR') return x;
    if (curve === 'SMOOTH') return x * x * (3 - 2 * x);
    return (1 - Math.exp(-5 * x)) / (1 - Math.exp(-5));
}
const ENV_TMIN = 0.0005, ENV_TMAX = 10;
const tToF = (t) => (t <= ENV_TMIN ? 0 : Math.min(1, Math.log(t / ENV_TMIN) / Math.log(ENV_TMAX / ENV_TMIN)));
const fToT = (f) => (f <= 0.002 ? 0 : ENV_TMIN * Math.pow(ENV_TMAX / ENV_TMIN, Math.min(1, f)));
const fmtTime = (t) => (t < 1 ? `${Math.round(t * 1000 * (t < 0.01 ? 10 : 1)) / (t < 0.01 ? 10 : 1)} ms` : `${t.toFixed(2)} s`);
const ENV_PAD = { l: 8, r: 8, t: 10, b: 16 };

function envGeom(node) {
    const c = node.internalElements.canvas, w = c.clientWidth, h = c.clientHeight;
    const pw = w - ENV_PAD.l - ENV_PAD.r, ph = h - ENV_PAD.t - ENV_PAD.b, lane = pw / 4;
    const A = Math.max(0, eff(node, 'attack')), D = Math.max(0, eff(node, 'decay')), S = Math.max(0, Math.min(1, eff(node, 'sustain')));
    const R = Math.max(0, eff(node, 'release')), H = Math.max(0, eff(node, 'hold'));
    const trig = node.state.mode === 'TRIGGER';
    const X0 = ENV_PAD.l, xA = X0 + tToF(A) * lane, xD = X0 + lane + tToF(D) * lane;
    const xH = trig ? X0 + 2 * lane + tToF(H) * lane : X0 + 3 * lane, xR = X0 + 3 * lane + tToF(R) * lane;
    const Y = (v) => ENV_PAD.t + (1 - v) * ph;
    return { w, h, pw, ph, lane, A, D, S, R, H, trig, X0, xA, xD, xH, xR, Y };
}
function drawEnvelope(node) {
    const ie = node.internalElements, f = fitCanvas(ie.canvas);
    if (!f) return;
    const { ctx, w, h } = f, g = envGeom(node), curve = node.state.curve;
    ctx.fillStyle = MONOKAI.BG_DARKER; ctx.fillRect(0, 0, w, h);
    // lanes + labels
    const stage = ie.stage ?? 0, active = { 1: 0, 2: 1, 3: 2, 4: 3 }[stage];
    ['A', 'D', g.trig ? 'S · hold' : 'S', 'R'].forEach((lab, k) => {
        const x = g.X0 + k * g.lane;
        if (k === active) { ctx.fillStyle = MONOKAI.YELLOW; ctx.globalAlpha = 0.07; ctx.fillRect(x, 0, g.lane, h); ctx.globalAlpha = 1; }
        if (k) { ctx.strokeStyle = MONOKAI.BORDER; ctx.globalAlpha = 0.5; ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, ENV_PAD.t - 4); ctx.lineTo(Math.round(x) + 0.5, h - ENV_PAD.b + 2); ctx.stroke(); ctx.globalAlpha = 1; }
        ctx.fillStyle = k === active ? MONOKAI.YELLOW : MONOKAI.TEXT_DIM; ctx.font = '600 9px ui-monospace, Menlo, monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        ctx.fillText(lab, x + g.lane / 2, h - 3);
    });
    // curve (filled)
    const pts = [];
    const seg = (x0, x1, from, to) => { for (let k = 0; k <= 32; k++) { const t = k / 32; pts.push([x0 + (x1 - x0) * t, g.Y(from + (to - from) * envShape(curve, t))]); } };
    pts.push([g.X0, g.Y(0)]);
    seg(g.X0, g.xA, 0, 1);
    seg(g.X0 + g.lane, g.xD, 1, g.S); pts.splice(pts.length - 33, 0, [g.X0 + g.lane, g.Y(1)]); // hold peak to the decay lane
    pts.push([g.xH, g.Y(g.S)]);
    seg(g.X0 + 3 * g.lane, g.xR, g.S, 0); pts.splice(pts.length - 33, 0, [g.X0 + 3 * g.lane, g.Y(g.S)]);
    pts.push([g.w - ENV_PAD.r, g.Y(0)]);
    ctx.beginPath(); pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.strokeStyle = MONOKAI.YELLOW; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.stroke();
    ctx.lineTo(g.w - ENV_PAD.r, g.Y(0)); ctx.lineTo(g.X0, g.Y(0)); ctx.closePath();
    ctx.globalAlpha = 0.12; ctx.fillStyle = MONOKAI.YELLOW; ctx.fill(); ctx.globalAlpha = 1;
    // live level: dot on the curve in the active stage
    const lv = out(node, 'out');
    if (typeof lv === 'number' && stage) {
        const inv = (from, to) => { let lo = 0, hi = 1; for (let i = 0; i < 20; i++) { const m = (lo + hi) / 2, v = from + (to - from) * envShape(curve, m); ((to > from) ? v < lv : v > lv) ? (lo = m) : (hi = m); } return lo; };
        let x;
        if (stage === 1) x = g.X0 + inv(0, 1) * (g.xA - g.X0);
        else if (stage === 2) x = g.X0 + g.lane + inv(1, g.S) * (g.xD - g.X0 - g.lane);
        else if (stage === 3) x = g.X0 + 2 * g.lane + g.lane / 2;
        else x = g.X0 + 3 * g.lane + inv(g.S, 0) * (g.xR - g.X0 - 3 * g.lane);
        ctx.strokeStyle = MONOKAI.ACCENT; ctx.globalAlpha = 0.35; ctx.setLineDash([2, 3]);
        ctx.beginPath(); ctx.moveTo(g.X0, g.Y(lv)); ctx.lineTo(g.w - ENV_PAD.r, g.Y(lv)); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
        ctx.fillStyle = MONOKAI.ACCENT; ctx.beginPath(); ctx.arc(x, g.Y(lv), 3.5, 0, Math.PI * 2); ctx.fill();
    }
    // handles
    for (const hd of envHandles(node, g)) {
        const hot = ie.hot === hd.id || ie.drag?.id === hd.id;
        ctx.fillStyle = hot ? MONOKAI.ACCENT : MONOKAI.BG_DARKER; ctx.strokeStyle = hot ? MONOKAI.ACCENT : MONOKAI.YELLOW; ctx.lineWidth = 1.75;
        ctx.beginPath(); ctx.arc(hd.x, hd.y, hot ? 5 : 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    // tooltip-style value while hovering / dragging
    const show = envHandles(node, g).find((hd) => hd.id === (ie.drag?.id || ie.hot));
    if (show) {
        ctx.font = '600 10px ui-monospace, Menlo, monospace'; ctx.textBaseline = 'top';
        const tw = ctx.measureText(show.label).width + 8, tx = Math.max(2, Math.min(w - tw - 2, show.x - tw / 2)), ty = Math.max(1, show.y - 22);
        ctx.fillStyle = MONOKAI.SURFACE; ctx.fillRect(tx, ty, tw, 15); ctx.fillStyle = MONOKAI.TEXT; ctx.textAlign = 'left'; ctx.fillText(show.label, tx + 4, ty + 2);
    }
}
function envHandles(node, g) {
    const hs = [
        { id: 'attack', x: g.xA, y: g.Y(1), label: `A ${fmtTime(g.A)}` },
        { id: 'decay', x: g.xD, y: g.Y(g.S), label: `D ${fmtTime(g.D)} · S ${g.S.toFixed(2)}` },
        { id: 'release', x: g.xR, y: g.Y(0), label: `R ${fmtTime(g.R)}` },
    ];
    if (g.trig) hs.push({ id: 'hold', x: g.xH, y: g.Y(g.S), label: `hold ${fmtTime(g.H)}` });
    return hs;
}
function initEnvelopeEditor(node) {
    const ie = node.internalElements, c = ie.canvas;
    c.dataset.nodrag = '1';
    const local = (e) => { const r = c.getBoundingClientRect(); return { x: (e.clientX - r.left) * (c.clientWidth / r.width), y: (e.clientY - r.top) * (c.clientHeight / r.height) }; };
    const pick = (p) => { const g = envGeom(node); let best = null, bd = 12; for (const hd of envHandles(node, g)) { const d = Math.hypot(hd.x - p.x, hd.y - p.y); if (d < bd) { bd = d; best = hd; } } return best; };
    c.addEventListener('pointermove', (e) => {
        if (ie.drag) return;
        const hd = pick(local(e));
        if ((hd?.id || null) !== (ie.hot || null)) { ie.hot = hd?.id || null; c.style.cursor = hd ? (hd.id === 'decay' ? 'move' : 'ew-resize') : 'default'; drawEnvelope(node); }
    });
    c.addEventListener('pointerleave', () => { if (!ie.drag && ie.hot) { ie.hot = null; drawEnvelope(node); } });
    c.addEventListener('pointerdown', (e) => {
        const hd = pick(local(e));
        if (!hd || e.button !== 0) return;
        e.stopPropagation(); e.preventDefault();
        notifyUserEdit('envelope-drag');
        ie.drag = hd;
        c.setPointerCapture?.(e.pointerId);
        document.body.classList.add('no-select');
        const move = (ev) => {
            const p = local(ev), g = envGeom(node), fIn = (lane) => (p.x - (g.X0 + lane * g.lane)) / g.lane;
            const upd = {};
            const wired = (key) => { const h = node.inputs.find((x) => x.key === key); return h && engine.isInputWired(h); };
            const setT = (key, f, max) => { if (!wired(key)) upd[key] = +Math.min(max, fToT(Math.max(0, f))).toPrecision(3); };
            if (hd.id === 'attack') setT('attack', fIn(0), 10);
            else if (hd.id === 'decay') { setT('decay', fIn(1), 10); if (!wired('sustain')) upd.sustain = +Math.max(0, Math.min(1, 1 - (p.y - ENV_PAD.t) / g.ph)).toFixed(3); }
            else if (hd.id === 'release') setT('release', fIn(3), 20);
            else if (hd.id === 'hold') setT('hold', fIn(2), 10);
            if (Object.keys(upd).length) node.updateState(upd);
        };
        const up = () => { c.removeEventListener('pointermove', move); c.removeEventListener('pointerup', up); c.removeEventListener('pointercancel', up); ie.drag = null; document.body.classList.remove('no-select'); drawEnvelope(node); };
        c.addEventListener('pointermove', move); c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    });
}
/** Segmented buttons [A|B|C] writing state[key]. */
function segmented(node, el, key, items, title) {
    const g = document.createElement('div');
    g.className = 'segmented'; g.title = title || '';
    const btns = items.map(([value, label, tip]) => {
        const b = createButton(label, () => node.updateState({ [key]: value }));
        b.dataset.value = value; if (tip) b.title = tip;
        g.appendChild(b); return b;
    });
    el.appendChild(g);
    const sync = (v) => btns.forEach((b) => b.classList.toggle('on', b.dataset.value === v));
    sync(node.state[key]);
    return sync;
}

export const envelope = defineNode({
    title: (s) => `Envelope · ${s.mode === 'TRIGGER' ? 'trigger' : 'gate'}`,
    palette: 'Envelope (ADSR)',
    category: CAT,
    description: 'ADSR envelope (0..1). Drag the points on the graph: peak = attack, knee = decay + sustain, end = release (TRIGGER: the sustain end = hold). GATE sustains while the gate is high; TRIGGER plays the whole envelope on each rising edge. Retriggers start from the current level (no clicks).',
    width: 270,
    outputs: [{ key: 'out', name: 'Out', type: 'float' }],
    state: { mode: 'GATE', curve: 'EXP' },
    params: [
        { key: 'attack', label: 'A', port: 'Attack', unit: 's', min: 0.0005, max: 10, default: 0.01, log: true, precision: 3 },
        { key: 'decay', label: 'D', port: 'Decay', unit: 's', min: 0.0005, max: 10, default: 0.2, log: true, precision: 3 },
        { key: 'sustain', label: 'S', port: 'Sustain', min: 0, max: 1, default: 0.6, precision: 2 },
        { key: 'release', label: 'R', port: 'Release', unit: 's', min: 0.0005, max: 20, default: 0.4, log: true, precision: 3 },
        { key: 'hold', label: 'Hold', unit: 's', min: 0, max: 10, default: 0.25, precision: 2, visible: (s) => s.mode === 'TRIGGER' },
    ],
    inputs: [{ key: 'gate', name: 'Gate', type: 'boolean' }],
    header(node, el) {
        const ie = node.internalElements;
        node.element.classList.add('env-node');
        ie.canvas = makeCanvas(el, 'env-editor', 104);
        const row = document.createElement('div'); row.className = 'inline-controls env-modes';
        ie.syncMode = segmented(node, row, 'mode', [['GATE', 'Gate', 'Sustain while the gate is high'], ['TRIGGER', 'Trig', 'Each rising edge plays the whole envelope (sustain for Hold)']]);
        ie.syncCurve = segmented(node, row, 'curve', [['EXP', 'Exp', 'Analog-style exponential segments'], ['LINEAR', 'Lin', 'Straight lines'], ['SMOOTH', 'S', 'Smoothstep']]);
        el.appendChild(row);
    },
    onCreate(node) { initEnvelopeEditor(node); requestAnimationFrame(() => drawEnvelope(node)); },
    onState(node, o, n) {
        const ie = node.internalElements;
        if (o.mode !== n.mode) ie.syncMode(n.mode);
        if (o.curve !== n.curve) ie.syncCurve(n.curve);
        drawEnvelope(node);
    },
    onTelemetry(node, tels) {
        for (const t of tels) { const r = t.reports?.[engine.engineId(node.id)]; if (r) node.internalElements.stage = r.stage; }
        drawEnvelope(node);
    },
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
        const reels = document.createElement('div'); reels.className = 'tape-reels'; reels.innerHTML = '<i></i><i></i>'; // Studio: a cassette
        node.internalElements.canvas.parentElement.appendChild(reels);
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
        for (const t of tels) { const r = t.reports?.[engine.engineId(node.id)]; if (r) { node.internalElements.report = r; if (r.overview) node.internalElements.overview = r.overview; } }
        drawLoop(node);
    },
    onState(node) { drawLoop(node); },
    display(node) {
        const ie = node.internalElements, r = ie.report || {};
        ie.recBtn?.classList.toggle('rec-active', !!r.rec || !!node.state.rec);
        ie.playBtn?.classList.toggle('active-toggle', !!r.play || !!node.state.play);
        node.element.classList.toggle('tape-rolling', !!(r.rec || r.play || node.state.rec || node.state.play));
        node.element.classList.toggle('tape-recording', !!(r.rec || node.state.rec));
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

export const counter = defineNode({
    title: 'Counter',
    palette: 'Counter',
    category: CAT,
    description: 'Counts how many times Gate has gone high (each rising edge adds 1). Reset sets it back to 0 (and holds it there while high). Wrap > 0 counts 0 … Wrap−1 and starts over, for step sequencing; 0 counts forever.',
    outputs: [{ key: 'out', name: 'Count', type: 'float' }],
    params: [{ key: 'wrap', label: 'Wrap', min: 0, max: 1024, default: 0, precision: 0, step: 1 }],
    inputs: [{ key: 'gate', name: 'Gate', type: 'boolean' }, { key: 'reset', name: 'Reset', type: 'boolean' }],
    build(node, el) { node.internalElements.readout = makeReadout(el); node.internalElements.readout.classList.add('counter-readout'); },
    display(node) {
        const r = node.internalElements.readout;
        if (!r) return;
        const text = String(Math.round(out(node, 'out') || 0));
        const seg = segmentsWanted(); // Studio: seven-segment read-out; otherwise plain text
        r.classList.toggle('seg', seg);
        if (seg) renderSegments(r, text); else if (r.textContent !== text || r.firstElementChild) { r._segText = null; r.textContent = text; }
    },
    onTheme(node) { const r = node.internalElements.readout; if (r) r._segText = null; node.updateDisplay?.(); },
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
