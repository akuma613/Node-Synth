// js/nodes/flow.js — routing helpers for big patches: wireless Send/Receive, Selector (N → 1),
// Router (1 → N). They carry any signal, audio included.
import { NODE_CATEGORIES, DATA_TYPE_GENERIC, DATA_TYPE_FLOAT } from '../config.js';
import { createTextInput, createControlRow, createParamPillRow } from '../uiBuilder.js';
import * as engine from '../engineClient.js';
import { countStepper } from './control.js';

const CAT = NODE_CATEGORIES.FLOW;
const normChannel = (c) => String(c ?? '').trim().toUpperCase();
const liveNodes = () => (window.appModules?.nodeManager?.nodes || []).filter((n) => !n._removed);

/** Refresh channel suggestions and every Send/Receive status line. */
function syncWireless() {
    const all = liveNodes();
    const sends = all.filter((n) => n.type === 'send'), recvs = all.filter((n) => n.type === 'receive');
    for (const s of sends) {
        const ch = normChannel(s.state.channel);
        const n = recvs.filter((r) => normChannel(r.state.channel) === ch).length;
        const dup = sends.filter((o) => o !== s && normChannel(o.state.channel) === ch).length;
        setStatus(s, dup ? `another Send uses ${ch}` : n ? `→ ${n} receiver${n > 1 ? 's' : ''}` : 'no receivers yet', dup ? 'warn' : n ? 'ok' : '');
    }
    for (const r of recvs) {
        const n = sends.filter((s) => normChannel(s.state.channel) === normChannel(r.state.channel)).length;
        setStatus(r, n === 0 ? `no Send on ${normChannel(r.state.channel) || '—'}` : n > 1 ? `${n} Sends on this channel (using the first)` : '← connected', n === 1 ? 'ok' : 'warn');
    }
    let dl = document.getElementById('wireless-channels');
    if (!dl) { dl = document.createElement('datalist'); dl.id = 'wireless-channels'; document.body.appendChild(dl); }
    const chans = [...new Set(sends.map((n) => normChannel(n.state.channel)).filter(Boolean))].sort();
    dl.innerHTML = chans.map((c) => `<option value="${c.replace(/"/g, '&quot;')}">`).join('');
}
function setStatus(node, text, cls) {
    const el = node.internalElements.statusEl;
    if (!el) return;
    el.textContent = text;
    el.className = `flow-status ${cls || ''}`;
}
function buildChannelUI(node, contentEl, placeholder) {
    const input = createTextInput(node.state.channel, (e) => node.updateState({ channel: normChannel(e.target.value) || '' }));
    input.classList.add('channel-input');
    input.setAttribute('list', 'wireless-channels');
    input.placeholder = placeholder;
    input.maxLength = 24;
    input.addEventListener('blur', () => { input.value = node.state.channel; });
    node.internalElements.channelInput = input;
    createControlRow(contentEl, 'Channel', input);
    node.internalElements.statusEl = document.createElement('div');
    node.internalElements.statusEl.className = 'flow-status';
    contentEl.appendChild(node.internalElements.statusEl);
}
const wirelessCommon = {
    category: CAT,
    defaultState: { channel: 'A' },
    onCreate() { requestAnimationFrame(syncWireless); },
    onStateUpdate(node, o, n) {
        if (o.channel === n.channel) return;
        if (node.internalElements.channelInput && document.activeElement !== node.internalElements.channelInput) node.internalElements.channelInput.value = n.channel;
        syncWireless();
    },
    onRemove(node) { node._removed = true; syncWireless(); },
};

export const send = {
    ...wirelessCommon,
    title: (s) => `Send · ${normChannel(s.channel) || '—'}`,
    paletteLabel: 'Send (wireless)',
    handles: { inputs: [{ name: 'In', dataType: DATA_TYPE_GENERIC, key: 'in', acceptsMultiple: true }], outputs: [] },
    buildUI: (node, el) => { node.element.title = 'Sends its input to every Receive on the same channel — no wire needed. Works for audio too.'; buildChannelUI(node, el, 'e.g. A, LFO1'); },
};
export const receive = {
    ...wirelessCommon,
    title: (s) => `Receive · ${normChannel(s.channel) || '—'}`,
    paletteLabel: 'Receive (wireless)',
    handles: { outputs: [{ name: 'Out', dataType: DATA_TYPE_GENERIC, key: 'out' }] },
    buildUI: (node, el) => { node.element.title = 'Outputs whatever the Send on its channel receives.'; buildChannelUI(node, el, 'channel to listen to'); },
};

// ---------------------------------------------------------------------------------------------------
/** Keeps `count` dynamic handles of the given type with keys prefix0..prefixN-1. */
function syncDynamic(node, type, prefix, label, count) {
    const list = () => (type === 'input' ? node.inputs : node.outputs).filter((h) => h.dynamic);
    const cm = window.appModules?.connectionManager;
    const cur = list();
    for (let i = cur.length - 1; i >= count; i--) cm?.disconnectAndRemoveHandle(node, cur[i].id);
    for (let i = list().length; i < count; i++) node._addHandle(type, { name: `${label} ${i + 1}`, dataType: DATA_TYPE_GENERIC, key: `${prefix}${i}`, dynamic: true, acceptsMultiple: type === 'input' }, 100 + i);
    cm?.updateConnectionsForNodeMovement(node.id);
}
const routeIndex = (node) => {
    const h = node.inputs.find((x) => x.key === 'index');
    const v = h && engine.isInputWired(h) ? engine.getInputValue(node, h) ?? 0 : node.state.index;
    return Math.max(0, Math.min(node.state.count - 1, Math.round(Number(v) || 0)));
};

export const selector = {
    title: 'Selector',
    paletteLabel: 'Selector (N → 1)',
    category: CAT,
    defaultState: { index: 0, count: 3 },
    handles: { inputs: [{ name: 'Index', dataType: DATA_TYPE_FLOAT, paramKey: 'index', key: 'index' }], outputs: [{ name: 'Out', dataType: DATA_TYPE_GENERIC, key: 'out' }] },
    buildUI(node, el) {
        node.element.title = 'Passes through the input chosen by Index (0-based).';
        node.internalElements.indexPill = createParamPillRow(node, el, 'Index', 'index', node.state.index, 0, 7, 1, 0);
        countStepper(node, el, 'count', 2, 8, 'Inputs');
    },
    onCreate(node) { syncDynamic(node, 'input', 'in', 'In', node.state.count); node.updateDisplay(); },
    onStateUpdate(node, o, n) {
        if (o.count !== n.count) syncDynamic(node, 'input', 'in', 'In', n.count);
        if (o.index !== n.index) node.internalElements.indexPill?.updatePillValue(n.index);
    },
    onTelemetry(node) { const h = node.inputs.find((x) => x.key === 'index'); node.internalElements.indexPill?.setDriven(h && engine.isInputWired(h) ? engine.getInputValue(node, h) : null); },
    updateDisplay(node) {
        if (node.internalElements.countCount) node.internalElements.countCount.textContent = node.state.count;
        const a = routeIndex(node);
        node.inputs.filter((h) => h.dynamic).forEach((h, i) => h.labelElement?.classList.toggle('flow-active', i === a));
    },
};

export const router = {
    title: 'Router',
    paletteLabel: 'Router (1 → N)',
    category: CAT,
    defaultState: { index: 0, count: 3 },
    handles: {
        inputs: [{ name: 'Index', dataType: DATA_TYPE_FLOAT, paramKey: 'index', key: 'index' }, { name: 'In', dataType: DATA_TYPE_GENERIC, key: 'in', acceptsMultiple: true }],
        outputs: [],
    },
    buildUI(node, el) {
        node.element.title = 'Sends the input to the output chosen by Index; the others output 0.';
        node.internalElements.indexPill = createParamPillRow(node, el, 'Index', 'index', node.state.index, 0, 7, 1, 0);
        countStepper(node, el, 'count', 2, 8, 'Outputs');
    },
    onCreate(node) { syncDynamic(node, 'output', 'out', 'Out', node.state.count); node.updateDisplay(); },
    onStateUpdate(node, o, n) {
        if (o.count !== n.count) syncDynamic(node, 'output', 'out', 'Out', n.count);
        if (o.index !== n.index) node.internalElements.indexPill?.updatePillValue(n.index);
    },
    onTelemetry: selector.onTelemetry,
    updateDisplay(node) {
        if (node.internalElements.countCount) node.internalElements.countCount.textContent = node.state.count;
        const a = routeIndex(node);
        node.outputs.filter((h) => h.dynamic).forEach((h, i) => h.labelElement?.classList.toggle('flow-active', i === a));
    },
};
