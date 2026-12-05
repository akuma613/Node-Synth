// js/nodes/mix.js — levels, mixing, panning and the places signals end up: Audio Out (speakers),
// value display, and the Graph Plotter.
import { NODE_CATEGORIES, MONOKAI, DATA_TYPE_GENERIC, DATA_TYPE_BOOLEAN } from '../config.js';
import { createButton, createPillSlider } from '../uiBuilder.js';
import * as engine from '../engineClient.js';
import { getSimTime, getLiveTime, isRecording } from '../transport.js';
import { defineNode, fitCanvas, makeCanvas, makeReadout, fmt, out } from './kit.js';
import { renderSegments, segmentsWanted } from '../sevenSegment.js';

const CAT = NODE_CATEGORIES.MIX;

export const amplifier = defineNode({
    title: 'VCA',
    palette: 'VCA / Amplifier',
    category: CAT,
    description: 'Multiplies the input by Gain, and by CV when CV is wired (e.g. an envelope: the classic VCA).',
    outputs: [{ key: 'out', name: 'Out', type: 'signal' }],
    params: [{ key: 'gain', label: 'Gain', min: 0, max: 10, default: 1, precision: 2 }],
    inputs: [{ key: 'in', name: 'In', type: 'signal', multi: true }, { key: 'cv', name: 'CV', type: 'float' }],
});

export const mixer = defineNode({
    title: 'Mixer',
    palette: 'Mixer (4 ch)',
    category: CAT,
    description: 'Four channels with levels and a master level. Each input also accepts several wires (they are summed).',
    outputs: [{ key: 'out', name: 'Out', type: 'signal' }],
    params: [
        ...[1, 2, 3, 4].map((k) => ({ key: `lvl${k}`, label: `Level ${k}`, min: 0, max: 2, default: 1, precision: 2 })),
        { key: 'master', label: 'Master', min: 0, max: 2, default: 1, precision: 2 },
    ],
    inputs: [1, 2, 3, 4].map((k) => ({ key: `in${k}`, name: `In ${k}`, type: 'signal', multi: true })),
});

export const panner = defineNode({
    title: 'Panner',
    palette: 'Panner (mono → stereo)',
    category: CAT,
    description: 'Equal-power pan: -1 = left, 0 = centre, +1 = right.',
    outputs: [{ key: 'out', name: 'Out L', type: 'signal' }, { key: 'outR', name: 'Out R', type: 'signal' }],
    params: [{ key: 'pan', label: 'Pan', min: -1, max: 1, default: 0, precision: 2 }],
    inputs: [{ key: 'in', name: 'In', type: 'signal', multi: true }],
});

// ---------------------------------------------------------------------------------------------------
// Audio Out: scope + spectrum of what it sends to the speakers.
function fftMag(x) { // radix-2 real FFT magnitude (Hann window); x.length is a power of two
    const N = x.length, re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = x[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
    for (let i = 1, j = 0; i < N; i++) {
        let bit = N >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) { [re[i], re[j]] = [re[j], re[i]]; }
    }
    for (let len = 2; len <= N; len <<= 1) {
        const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
        for (let i = 0; i < N; i += len) {
            let cr = 1, ci = 0;
            for (let k = 0; k < len / 2; k++) {
                const a = i + k, b = a + len / 2;
                const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
                re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
                const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
            }
        }
    }
    const mag = new Float64Array(N / 2);
    for (let i = 0; i < N / 2; i++) mag[i] = (Math.sqrt(re[i] * re[i] + im[i] * im[i]) * 4) / N;
    return mag;
}
function drawScope(node) {
    const ie = node.internalElements, buf = ie.scope;
    const a = fitCanvas(ie.wave), b = fitCanvas(ie.spec);
    if (a) {
        const { ctx, w, h } = a;
        ctx.fillStyle = MONOKAI.BG_DARKER; ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = MONOKAI.BORDER; ctx.beginPath(); ctx.moveTo(0, h / 2 + 0.5); ctx.lineTo(w, h / 2 + 0.5); ctx.stroke();
        if (buf) {
            const n = 1024; // show 1024 samples starting at a rising zero crossing, so periodic waves stand still
            let s0 = 0;
            for (let i = 1; i < buf.length - n; i++) if (buf[i - 1] <= 0 && buf[i] > 0) { s0 = i; break; }
            ctx.strokeStyle = MONOKAI.GREEN; ctx.lineWidth = 1.25; ctx.beginPath();
            for (let x = 0; x < w; x++) {
                const v = buf[s0 + Math.floor((x / w) * n)] || 0, y = h / 2 - Math.max(-1, Math.min(1, v)) * (h / 2 - 2);
                x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
            }
            ctx.stroke();
        }
    }
    if (b) {
        const { ctx, w, h } = b;
        ctx.fillStyle = MONOKAI.BG_DARKER; ctx.fillRect(0, 0, w, h);
        if (buf) {
            const mag = fftMag(buf), rate = engine.getLatest()?.sr || 48000, N = buf.length;
            ctx.fillStyle = MONOKAI.PURPLE; ctx.globalAlpha = 0.85;
            for (let x = 0; x < w; x++) { // log-frequency bars, max over the bins in each column
                const f0 = 20 * Math.pow(1000, x / w), f1 = 20 * Math.pow(1000, (x + 1) / w);
                const k0 = Math.max(1, Math.floor((f0 * N) / rate)), k1 = Math.max(k0 + 1, Math.ceil((f1 * N) / rate));
                let m = 0;
                for (let k = k0; k < k1 && k < mag.length; k++) m = Math.max(m, mag[k]);
                const db = 20 * Math.log10(m + 1e-9), y = Math.max(0, Math.min(1, (db + 90) / 90));
                ctx.fillRect(x, h - y * h, 1, y * h);
            }
            ctx.globalAlpha = 1;
        }
    }
}
export const audio_out = defineNode({
    title: 'Audio Out',
    palette: 'Audio Out (speakers)',
    category: CAT,
    description: 'Sends L and R to the speakers (R follows L when unwired). Anything can go here — oscillators, LFOs, sequencer gates. The master bus removes DC and soft-limits above -1 dB.',
    width: 240,
    params: [{ key: 'gain', label: 'Volume', min: 0, max: 1, default: 0.5, precision: 2 }],
    inputs: [{ key: 'l', name: 'L (mono)', type: 'signal', multi: true }, { key: 'r', name: 'R', type: 'signal', multi: true }],
    header(node, el) {
        const ie = node.internalElements;
        ie.wave = makeCanvas(el, 'audio-visualizer-canvas', 60);
        ie.spec = makeCanvas(el, 'audio-visualizer-canvas', 44);
        ie.meter = makeCanvas(el, 'level-meter', 6);
    },
    onTelemetry(node, tels) {
        for (const t of tels) { const r = t.reports?.[engine.engineId(node.id)]; if (r) { node.internalElements.scope = r.scope; node.internalElements.peak = r.peak; } }
        drawScope(node);
    },
    display(node) {
        const f = fitCanvas(node.internalElements.meter);
        if (!f) return;
        const pk = node.internalElements.peak || 0, db = 20 * Math.log10(pk + 1e-9), x = Math.max(0, Math.min(1, (db + 60) / 60));
        f.ctx.fillStyle = MONOKAI.BG_DARKER; f.ctx.fillRect(0, 0, f.w, f.h);
        f.ctx.fillStyle = pk > 0.89 ? MONOKAI.PINK : MONOKAI.GREEN; f.ctx.fillRect(0, 0, x * f.w, f.h);
    },
    onTheme: drawScope,
});

// ---------------------------------------------------------------------------------------------------
export const output = defineNode({
    title: 'Value',
    palette: 'Value Display',
    category: CAT,
    description: 'Shows the value arriving at its input (gate inputs show 1 / 0 in colour, vectors show their items).',
    inputs: [{ key: 'in', name: 'In', type: 'generic' }],
    build(node, el) { node.internalElements.value = makeReadout(el, 'node-value'); },
    display(node) {
        const d = node.internalElements.value;
        if (!d) return;
        // Studio: a seven-segment read-out (white on black) unless Numbers › Sans; Classic: coloured mono text
        const seg = segmentsWanted();
        const show = (text, color, kind) => {
            d.dataset.kind = kind;
            d.classList.toggle('seg', seg && kind !== 'vector');
            if (seg && kind !== 'vector') { d.style.color = ''; renderSegments(d, kind === 'none' ? '----' : text); }
            else { d._segText = null; d.textContent = text; d.style.color = color; }
        };
        const h = node.inputs[0];
        if (!h || !engine.isInputWired(h)) { show('—', MONOKAI.TEXT_DIM, 'none'); return; }
        const vec = engine.getVector(node.id, 'vv');
        if (vec && vec.length > 1) { // a vector: show its items
            d.classList.add('vector');
            show(`[${vec.slice(0, 8).map((x) => fmt(x, 3)).join(', ')}${vec.length > 8 ? ', …' : ''}]`, MONOKAI.VECTOR, 'vector');
            return;
        }
        d.classList.remove('vector');
        const v = out(node, 'v');
        const conn = window.appModules?.connectionManager?.connections.find((c) => c.toHandle === h.id);
        const src = conn && window.appModules?.nodeManager?.getNodeById(conn.fromNode)?.outputs.find((x) => x.id === conn.fromHandle);
        if (src?.dataType === DATA_TYPE_BOOLEAN) show(v >= 0.5 ? '1' : '0', v >= 0.5 ? MONOKAI.GREEN : MONOKAI.PINK, v >= 0.5 ? 'on' : 'off');
        else show(fmt(v, 4), MONOKAI.PURPLE, 'number');
    },
    onTheme(node) { const d = node.internalElements.value; if (d) d._segText = null; node.updateDisplay?.(); },
});

// ---------------------------------------------------------------------------------------------------
// Graph Plotter: up to 8 traces of any signals over simulation time. Keeps the whole run (10 min) at
// 240 Hz so scrubbing the timeline shows the window ending at the playhead. Audio-rate signals draw as
// min/max envelopes per pixel.
const PLOT_COLORS = ['GREEN', 'PINK', 'BLUE', 'ORANGE', 'YELLOW', 'PURPLE', 'FG', 'COMMENT'];
const plotColor = (i) => MONOKAI[PLOT_COLORS[i % PLOT_COLORS.length]];
const PLOT_MIN_W = 260, PLOT_MAX_W = 1400, PLOT_MIN_H = 80, PLOT_MAX_H = 900;
const PLOT_KEEP_SECONDS = 610;

class Trace { // append-mostly time series in typed arrays
    constructor() { this.t = new Float64Array(4096); this.v = new Float32Array(4096); this.s = 0; this.n = 0; }
    clear() { this.s = 0; this.n = 0; }
    get length() { return this.n - this.s; }
    lastTime() { return this.n > this.s ? this.t[this.n - 1] : -Infinity; }
    indexAtOrBefore(time) { // absolute index, or s - 1
        let lo = this.s, hi = this.n - 1, ans = this.s - 1;
        while (lo <= hi) { const m = (lo + hi) >> 1; if (this.t[m] <= time) { ans = m; lo = m + 1; } else hi = m - 1; }
        return ans;
    }
    push(time, v) {
        if (this.n > this.s && time <= this.t[this.n - 1] + 1e-9) {
            // Replaying time we already have: identical values (deterministic re-simulation) keep the
            // history; a different value means the patch changed, so the old future is dropped.
            const j = this.indexAtOrBefore(time + 1e-9);
            if (j >= this.s && Math.abs(this.t[j] - time) < 1e-9 && Math.fround(v) === this.v[j]) return;
            this.n = Math.max(this.s, this.indexAtOrBefore(time - 1e-9) + 1);
        }
        if (this.n === this.t.length) {
            if (this.s > this.t.length / 2) { this.t.copyWithin(0, this.s, this.n); this.v.copyWithin(0, this.s, this.n); this.n -= this.s; this.s = 0; }
            else { const t = new Float64Array(this.t.length * 2), vv = new Float32Array(this.t.length * 2); t.set(this.t); vv.set(this.v); this.t = t; this.v = vv; }
        }
        this.t[this.n] = time; this.v[this.n] = v; this.n++;
        while (this.s < this.n && this.t[this.s] < time - PLOT_KEEP_SECONDS) this.s++;
    }
}

function niceStep(raw) {
    if (!(raw > 0) || !isFinite(raw)) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}
function fmtAxis(v, step) {
    let d = 0;
    while (d < 6 && Math.abs(Math.round(step * 10 ** d) - step * 10 ** d) > 1e-6) d++;
    return v.toFixed(d);
}
function plotterSyncHandles(node) {
    const want = Math.max(1, Math.min(8, node.state.numInputs | 0 || 1));
    const cm = window.appModules?.connectionManager;
    for (let i = node.inputs.length - 1; i >= want; i--) cm?.disconnectAndRemoveHandle(node, node.inputs[i].id);
    for (let i = node.inputs.length; i < want; i++) {
        const h = node._addHandle('input', { name: `In ${i + 1}`, dataType: DATA_TYPE_GENERIC, key: `in${i}` }, i);
        if (h?.labelElement) {
            h.labelElement.classList.add('plot-legend');
            h.labelElement.innerHTML = `<span class="plot-swatch"></span><span class="plot-name">In ${i + 1}</span><span class="plot-value">–</span>`;
        }
    }
    for (const tr of [node.internalElements.traces, node.internalElements.liveTraces]) {
        while (tr.length < want) tr.push(new Trace());
        tr.length = want;
    }
    node.inputs.forEach((h, i) => { const sw = h.labelElement?.querySelector('.plot-swatch'); if (sw) sw.style.background = plotColor(i); });
    cm?.updateConnectionsForNodeMovement(node.id);
    engine.scheduleGraphSync();
}
function plotterApplySize(node) {
    const w = Math.max(PLOT_MIN_W, Math.min(PLOT_MAX_W, node.state.plotWidth || 320));
    const h = Math.max(PLOT_MIN_H, Math.min(PLOT_MAX_H, node.state.plotHeight || 170));
    node.element.style.width = `${w}px`;
    node.internalElements.canvas.style.height = `${h}px`;
}
function plotterDraw(node) {
    const f = fitCanvas(node.internalElements.canvas);
    if (!f) return;
    const { ctx, w: W, h: H } = f;
    // Record off: the live history (on the live clock) scrolls; Record on: the recorded run at the playhead.
    const live = !isRecording();
    const st = node.state, traces = live ? node.internalElements.liveTraces : node.internalElements.traces;
    const now = live ? getLiveTime() : getSimTime(), win = Math.max(0.05, st.timeWindow), t0 = now - win;
    const padT = 6, padB = 14, padL = 4, padR = 6, pw = W - padL - padR, ph = H - padT - padB;
    // y range
    let yMin = st.yMin, yMax = st.yMax;
    if (st.autoScaleY) {
        let lo = Infinity, hi = -Infinity;
        traces.forEach((tr, i) => {
            if (!engine.isInputWired(node.inputs[i] || {})) return;
            const a = Math.max(tr.s, tr.indexAtOrBefore(t0)), b = tr.indexAtOrBefore(now + 1e-9);
            for (let k = a; k <= b; k++) { const v = tr.v[k]; if (v < lo) lo = v; if (v > hi) hi = v; }
        });
        if (lo === Infinity) { yMin = 0; yMax = 1; }
        else if (lo === hi) { yMin = lo - 0.5; yMax = hi + 0.5; }
        else { const pad = (hi - lo) * 0.08; yMin = lo - pad; yMax = hi + pad; }
    }
    if (yMax === yMin) yMax = yMin + 1;
    const X = (t) => padL + ((t - t0) / win) * pw, Y = (v) => padT + (1 - (v - yMin) / (yMax - yMin)) * ph;
    ctx.fillStyle = MONOKAI.BG_DARKER; ctx.fillRect(0, 0, W, H);
    const mono = '9px ui-monospace, "SF Mono", Consolas, Menlo, monospace';
    const yStep = niceStep((yMax - yMin) / Math.max(2, Math.floor(ph / 32)));
    ctx.font = mono; ctx.textBaseline = 'bottom'; ctx.textAlign = 'left';
    for (let v = Math.ceil(yMin / yStep) * yStep; v <= yMax + 1e-9; v += yStep) {
        const y = Math.round(Y(v)) + 0.5, zero = Math.abs(v) < yStep * 1e-6;
        ctx.strokeStyle = zero ? MONOKAI.TEXT_DIM : MONOKAI.BORDER; ctx.globalAlpha = zero ? 0.6 : 0.5;
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke(); ctx.globalAlpha = 1;
        if (y - 10 > padT - 2) { ctx.fillStyle = MONOKAI.TEXT_DIM; ctx.fillText(fmtAxis(v, yStep), padL + 3, y - 1); }
    }
    const xStep = niceStep(win / Math.max(2, Math.floor(pw / 70)));
    ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'center';
    for (let t = Math.ceil(Math.max(0, t0) / xStep) * xStep; t <= now + 1e-9; t += xStep) {
        const x = Math.round(X(t)) + 0.5;
        ctx.strokeStyle = MONOKAI.BORDER; ctx.globalAlpha = 0.35; ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, H - padB); ctx.stroke(); ctx.globalAlpha = 1;
        ctx.fillStyle = MONOKAI.TEXT_DIM; ctx.fillText(`${fmtAxis(t, xStep)}s`, Math.min(W - 14, Math.max(12, x)), H - 3);
    }
    let any = false;
    ctx.save(); ctx.beginPath(); ctx.rect(padL, padT - 2, pw, ph + 4); ctx.clip();
    traces.forEach((tr, i) => {
        tr.lastValue = undefined;
        if (!engine.isInputWired(node.inputs[i] || {})) return;
        const end = tr.indexAtOrBefore(now + 1e-9);
        if (end < tr.s) return;
        const start = Math.max(tr.s, tr.indexAtOrBefore(t0));
        // the head of the trace is the exact value at the playhead (series points are 240 Hz)
        const cur = out(node, `v${i}`);
        const head = typeof cur === 'number' && now - tr.t[end] < 0.05 ? cur : tr.v[end];
        tr.lastValue = head;
        any = true;
        const color = plotColor(i);
        ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1.75; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
        const count = end - start + 1;
        if (count > pw * 2) { // dense (audio-rate): min/max per pixel column
            ctx.lineWidth = 1;
            let col = -1, mn = 0, mx = 0;
            ctx.beginPath();
            const flush = () => { if (col >= 0) { ctx.moveTo(col + 0.5, Y(mx)); ctx.lineTo(col + 0.5, Y(mn) + 0.5); } };
            for (let k = start; k <= end; k++) {
                const c = Math.floor(X(tr.t[k])), v = tr.v[k];
                if (c !== col) { flush(); col = c; mn = mx = v; } else { if (v < mn) mn = v; if (v > mx) mx = v; }
            }
            flush(); ctx.stroke();
        } else {
            ctx.beginPath();
            for (let k = start; k <= end; k++) { const x = X(tr.t[k]), y = Y(tr.v[k]); k === start ? ctx.moveTo(x, y) : ctx.lineTo(x, y); }
            ctx.lineTo(X(now), Y(head));
            ctx.stroke();
        }
        ctx.beginPath(); ctx.arc(X(now), Y(head), 2.75, 0, Math.PI * 2); ctx.fill();
    });
    ctx.restore();
    if (!any) {
        ctx.fillStyle = MONOKAI.TEXT_DIM; ctx.font = '11px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(node.inputs.some((h) => engine.isInputWired(h)) ? 'Press Play to plot' : 'Connect an input and press Play', W / 2, padT + ph / 2);
    }
}
function plotterInitResize(node) {
    const grip = document.createElement('div');
    grip.className = 'node-resize-grip';
    grip.title = 'Drag to resize the graph';
    node.element.appendChild(grip);
    grip.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        e.stopPropagation(); e.preventDefault();
        const scale = window.appModules?.workspaceManager?.getScale?.() || 1;
        const sx = e.clientX, sy = e.clientY, sw = node.element.offsetWidth, sh = node.internalElements.canvas.offsetHeight;
        document.body.classList.add('no-select'); document.body.style.cursor = 'nwse-resize';
        const move = (ev) => {
            node.state.plotWidth = Math.round(Math.max(PLOT_MIN_W, Math.min(PLOT_MAX_W, sw + (ev.clientX - sx) / scale)));
            node.state.plotHeight = Math.round(Math.max(PLOT_MIN_H, Math.min(PLOT_MAX_H, sh + (ev.clientY - sy) / scale)));
            plotterApplySize(node); plotterDraw(node);
            window.appModules?.connectionManager?.updateConnectionsForNodeMovement(node.id);
        };
        const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); document.body.classList.remove('no-select'); document.body.style.cursor = ''; };
        document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
    });
}

export const graph_plotter = {
    title: 'Graph Plotter',
    paletteLabel: 'Graph Plotter',
    category: CAT,
    defaultState: { numInputs: 1, timeWindow: 5, yMin: 0, yMax: 1, autoScaleY: true, plotWidth: 320, plotHeight: 170 },
    handles: { inputs: [], outputs: [] },
    buildUI(node, contentEl) {
        const el = node.internalElements;
        el.traces = []; el.liveTraces = [];
        el.canvas = document.createElement('canvas');
        el.canvas.className = 'plotter-canvas';
        contentEl.appendChild(el.canvas);
        const row = document.createElement('div'); row.className = 'inline-controls plotter-controls';
        const stepper = document.createElement('div'); stepper.className = 'plotter-stepper';
        const minus = createButton('−', () => node.updateState({ numInputs: Math.max(1, node.state.numInputs - 1) }));
        el.numInputsLabel = document.createElement('span'); el.numInputsLabel.className = 'plotter-count'; el.numInputsLabel.title = 'Number of inputs';
        const plus = createButton('+', () => node.updateState({ numInputs: Math.min(8, node.state.numInputs + 1) }));
        minus.title = 'Remove an input'; plus.title = 'Add an input';
        stepper.append(minus, el.numInputsLabel, plus);
        const commitWin = (v) => node.updateState({ timeWindow: v });
        el.windowPill = createPillSlider({ labelText: 'Window', initialValue: node.state.timeWindow, min: 0.01, max: 60, step: 0.01, valuePrecision: 2, log: true, onChange: commitWin, onInput: commitWin });
        el.windowPill.classList.add('plotter-window');
        el.autoBtn = createButton('Auto Y', () => node.updateState({ autoScaleY: !node.state.autoScaleY }));
        el.autoBtn.className = 'plotter-auto'; el.autoBtn.title = 'Fit the vertical axis to the data';
        row.append(stepper, el.windowPill, el.autoBtn);
        contentEl.appendChild(row);
        el.yRangeRow = document.createElement('div'); el.yRangeRow.className = 'inline-controls plotter-controls';
        el.yMinPill = createPillSlider({ labelText: 'Min', initialValue: node.state.yMin, step: 0.1, valuePrecision: 2, onChange: (v) => node.updateState({ yMin: v }) });
        el.yMaxPill = createPillSlider({ labelText: 'Max', initialValue: node.state.yMax, step: 0.1, valuePrecision: 2, onChange: (v) => node.updateState({ yMax: v }) });
        el.yRangeRow.append(el.yMinPill, el.yMaxPill);
        contentEl.appendChild(el.yRangeRow);
    },
    onCreate(node) {
        plotterApplySize(node);
        plotterInitResize(node);
        plotterSyncHandles(node);
        requestAnimationFrame(() => plotterDraw(node));
    },
    onTransportReset(node) { [...node.internalElements.traces, ...node.internalElements.liveTraces].forEach((t) => t.clear()); plotterDraw(node); },
    onThemeChange(node) {
        node.inputs.forEach((h, i) => { const sw = h.labelElement?.querySelector('.plot-swatch'); if (sw) sw.style.background = plotColor(i); });
        plotterDraw(node);
    },
    onStateUpdate(node, o, n) {
        const el = node.internalElements;
        if (o.numInputs !== n.numInputs) plotterSyncHandles(node);
        if (o.plotWidth !== n.plotWidth || o.plotHeight !== n.plotHeight) plotterApplySize(node);
        if (n.timeWindow !== o.timeWindow) el.windowPill?.updatePillValue(n.timeWindow);
        if (n.yMin !== o.yMin) el.yMinPill?.updatePillValue(n.yMin);
        if (n.yMax !== o.yMax) el.yMaxPill?.updatePillValue(n.yMax);
        plotterDraw(node);
    },
    onTelemetry(node, tels) {
        for (const tel of tels) {
            const s = tel.series;
            if (!s) continue;
            const traces = s.live ? node.internalElements.liveTraces : node.internalElements.traces;
            traces.forEach((tr, i) => {
                if (!engine.isInputWired(node.inputs[i] || {})) return;
                const idx = engine.outIndex(engine.engineId(node.id), `v${i}`, tel.layout);
                if (idx < 0) return;
                for (let k = 0; k < s.n.length; k++) tr.push(s.n[k] / tel.sr, s.data[k * s.nv + idx]);
            });
        }
        plotterDraw(node);
    },
    updateDisplay(node) {
        const el = node.internalElements;
        if (el.numInputsLabel) el.numInputsLabel.textContent = node.state.numInputs;
        if (el.yRangeRow) el.yRangeRow.style.display = node.state.autoScaleY ? 'none' : 'flex';
        el.autoBtn?.classList.toggle('active-toggle', !!node.state.autoScaleY);
        node.inputs.forEach((h, i) => {
            const valEl = h.labelElement?.querySelector('.plot-value');
            if (valEl) valEl.textContent = fmt((isRecording() ? el.traces : el.liveTraces)?.[i]?.lastValue, 3);
        });
    },
};
