// js/engineClient.js — the main thread's side of the audio engine (js/dsp/engine.worklet.js).
//
// The engine simulates every node, sample by sample, inside an AudioWorklet. This module:
//   * sends it the patch: nodes (type + the settings its kernel uses) and wires, batched per task;
//   * sends setting changes as they happen (Node.updateState calls paramChanged);
//   * receives telemetry ~60x a second: every output's current value, a 240 Hz series for plots,
//     per-node reports (scope buffers, recorder overviews, ...) and the transport state.
// UI code reads values with getOutput(nodeId, key) / getInputValue(node, handle).
import { KERNELS } from './dsp/engine.worklet.js';

let audioNode = null;
let ready = false;
const outbox = [];               // messages queued before the worklet is ready
let graphDirty = false;
let flushScheduled = false;
let paramQueue = [];
let layout = { lv: 0, nodes: {} };
let pendingLayouts = new Map();  // lv -> layout (telemetry may reference a layout we just received)
let latest = null;               // latest telemetry message
let frameTels = [];              // telemetry received since the UI last consumed it
const telListeners = new Set();
let lastError = null;

const deps = { nodes: () => [], connections: () => [] }; // injected by main.js (avoids import cycles)
export function setGraphSources(getNodes, getConnections) { deps.nodes = getNodes; deps.connections = getConnections; }

/** Port key of a handle: the name the engine's kernel uses for it. */
export function portKey(h) { return h?.key || h?.paramKey || h?._internalId || h?.name; }

/** Kernel type the engine runs for a node. */
export function kernelType(node) { return node.definition.dsp || node.type; }

function engineParams(node) { return engineParamsFor(kernelType(node), node.state); }
/** The settings a kernel uses, picked from a node's state. */
export function engineParamsFor(kType, state) {
    const k = KERNELS[kType];
    const p = {};
    if (!k) return p;
    for (const key of [...(k.params || []), ...(k.ins || [])]) {
        const v = state[key];
        if (v !== undefined) p[key] = v;
    }
    return p;
}
/** Does this kernel use this setting? */
export function kernelUses(kType, key) { const k = KERNELS[kType]; return !!(k && (k.params?.includes(key) || k.ins?.includes(key))); }

// Node groups (js/groups.js) install hooks: the engine graph is the project flattened through every group, ids of
// nodes inside groups are prefixed with their group node's id, and a settings change may go to several copies.
const hooks = { graph: null, resolve: null, paramTargets: null, reportId: null };
export function setGroupHooks(h) { Object.assign(hooks, h); }
const resolveOut = (nodeId, key) => (hooks.resolve ? hooks.resolve(nodeId, key) : [nodeId, key]);

export async function initEngine(audioCtx) {
    const url = typeof import.meta.resolve === 'function'
        ? import.meta.resolve('./dsp/engine.worklet.js')
        : new URL('./dsp/engine.worklet.js', import.meta.url).href;
    await audioCtx.audioWorklet.addModule(url);
    audioNode = new AudioWorkletNode(audioCtx, 'node-synth-engine', {
        numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
    });
    audioNode.connect(audioCtx.destination);
    audioNode.port.onmessage = (e) => onMessage(e.data);
    ready = true;
    for (const m of outbox.splice(0)) audioNode.port.postMessage(m);
    scheduleGraphSync();
}
export function isReady() { return ready; }
export function getLastError() { return lastError; }

function post(msg) {
    if (ready) audioNode.port.postMessage(msg);
    else outbox.push(msg);
}

function scheduleFlush() {
    if (flushScheduled) return;
    flushScheduled = true;
    queueMicrotask(flush);
}
function flush() {
    flushScheduled = false;
    if (graphDirty) {
        graphDirty = false;
        paramQueue = []; // the graph message carries every setting
        post(buildGraph());
    } else if (paramQueue.length) {
        post({ t: 'params', list: paramQueue });
        paramQueue = [];
    }
}

/** The patch changed (node added/removed, wire added/removed, wireless channel changed). */
export function scheduleGraphSync() { graphDirty = true; scheduleFlush(); }

/** A node's state key changed. Only settings the node's kernel uses are sent. */
export function paramChanged(node, key, value) {
    const targets = hooks.paramTargets?.(node, key, value);
    if (targets) { if (targets === 'graph') scheduleGraphSync(); else if (targets.length) { paramQueue.push(...targets); scheduleFlush(); } return; }
    const k = KERNELS[kernelType(node)];
    if (!k) return;
    if ((node.type === 'send' || node.type === 'receive') && key === 'channel') { scheduleGraphSync(); return; }
    if (!(k.params?.includes(key) || k.ins?.includes(key))) return;
    paramQueue.push([node.id, key, value]);
    scheduleFlush();
}

const normChannel = (c) => String(c ?? '').trim().toUpperCase();

function buildGraph() {
    if (hooks.graph) return { t: 'graph', ...hooks.graph() };
    const nodes = deps.nodes().filter((n) => !n._removed);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const wires = [];
    for (const c of deps.connections()) {
        const from = byId.get(c.fromNode), to = byId.get(c.toNode);
        const fh = from?.outputs.find((h) => h.id === c.fromHandle), th = to?.inputs.find((h) => h.id === c.toHandle);
        if (!fh || !th) continue;
        wires.push({ f: from.id, fo: portKey(fh), t: to.id, ti: portKey(th) });
    }
    // Wireless Send -> Receive: a Receive listens to the first Send on its channel.
    const sends = nodes.filter((n) => n.type === 'send');
    for (const r of nodes.filter((n) => n.type === 'receive')) {
        const s = sends.find((x) => normChannel(x.state.channel) === normChannel(r.state.channel));
        if (s) wires.push({ f: s.id, fo: 'tx', t: r.id, ti: 'rx' });
    }
    return { t: 'graph', nodes: nodes.map((n) => ({ id: n.id, type: kernelType(n), p: engineParams(n) })), wires };
}

export function transportCommand(cmd, v) { flush(); post({ t: 'transport', cmd, v }); }
export function setConfig(cfg) { post({ t: 'config', ...cfg }); }

function onMessage(m) {
    if (m.t === 'layout') {
        pendingLayouts.set(m.lv, m);
        layout = m;
    } else if (m.t === 'tel') {
        if (m.lv !== layout.lv) {
            const l = pendingLayouts.get(m.lv);
            if (!l) return; // stale
            layout = l;
        }
        for (const lv of pendingLayouts.keys()) if (lv < m.lv) pendingLayouts.delete(lv);
        m.layout = layout;
        latest = m;
        frameTels.push(m);
        if (frameTels.length > 120) frameTels.splice(0, frameTels.length - 120);
        telListeners.forEach((fn) => { try { fn(m); } catch (e) { console.error(e); } });
    } else if (m.t === 'error') {
        lastError = m.message;
        console.error('[engine]', m.message);
    }
}

/** Subscribe to every telemetry message (transport uses this). */
export function onTelemetry(fn) { telListeners.add(fn); return () => telListeners.delete(fn); }
/** Telemetry messages since the last call (the animation loop consumes these once per frame). */
export function takeFrameTelemetry() { const t = frameTels; frameTels = []; return t; }
export function getLatest() { return latest; }

/** Index of an output in a telemetry `vals` array, or -1. For a vector output: its first item. */
export function outIndex(nodeId, key, lay = latest?.layout || layout) {
    const L = lay.nodes?.[nodeId];
    if (!L) return -1;
    const j = L.outs.indexOf(key);
    if (j < 0) return -1;
    const at = L.idx ? L.idx[j] : L.base + j;
    return L.vec?.[j] ? at + 1 : at;
}
function vecIndex(nodeId, key, lay = latest?.layout || layout) { // index of a vector output's length slot, or -1
    const L = lay.nodes?.[nodeId];
    const j = L ? L.outs.indexOf(key) : -1;
    return j >= 0 && L.vec?.[j] ? L.idx[j] : -1;
}

/** Current value of a node output (by port key; a vector gives its first item), or undefined before the engine has reported. */
export function getOutput(nodeId, key) {
    if (!latest) return undefined;
    const r = resolveOut(nodeId, key);
    return r ? rawOutput(r[0], r[1]) : undefined;
}
function rawOutput(nodeId, key) {
    const idx = outIndex(nodeId, key);
    if (idx < 0) return undefined;
    const vi = vecIndex(nodeId, key);
    return vi >= 0 && !(latest.vals[vi] > 0) ? 0 : latest.vals[idx];
}

/** Current items of a vector output (array), a 1-item array for a scalar output, or undefined. */
export function getVector(nodeId, key) {
    if (!latest) return undefined;
    const r = resolveOut(nodeId, key);
    if (!r) return undefined;
    [nodeId, key] = r;
    const vi = vecIndex(nodeId, key);
    if (vi >= 0) { const n = latest.vals[vi] | 0; return Array.from(latest.vals.subarray(vi + 1, vi + 1 + n)); }
    const v = rawOutput(nodeId, key);
    return v === undefined ? undefined : [v];
}

/** Items arriving at a vector input (wires summed lane by lane; a scalar wire = 1 item), or undefined if unwired. */
export function getInputVector(node, handle) {
    let acc, any = false;
    for (const c of deps.connections()) {
        if (c.toHandle !== handle.id) continue;
        const from = deps.nodes().find((n) => n.id === c.fromNode);
        const fh = from?.outputs.find((h) => h.id === c.fromHandle);
        const v = fh ? getVector(from.id, portKey(fh)) : undefined;
        if (!v) continue;
        acc = acc || [];
        v.forEach((x, k) => { acc[k] = (acc[k] || 0) + x; });
        any = true;
    }
    return any ? acc : undefined;
}

/** Value arriving at an input handle (sum of its wires), or undefined if unwired. */
export function getInputValue(node, handle) {
    let sum, any = false;
    for (const c of deps.connections()) {
        if (c.toHandle !== handle.id) continue;
        const from = deps.nodes().find((n) => n.id === c.fromNode);
        const fh = from?.outputs.find((h) => h.id === c.fromHandle);
        const v = fh ? getOutput(from.id, portKey(fh)) : undefined;
        if (v === undefined) continue;
        sum = (any ? sum : 0) + v; any = true;
    }
    return any ? sum : undefined;
}
export function isInputWired(handle) { return deps.connections().some((c) => c.toHandle === handle.id); }

/** Per-node report from the latest telemetry (scope, recorder overview, ...). */
export function getReport(nodeId) { return latest?.reports?.[engineId(nodeId)]; }
/** The engine's id for a node on screen (inside a group being edited, ids carry the group path). */
export function engineId(nodeId) { return hooks.reportId ? hooks.reportId(nodeId) : nodeId; }
