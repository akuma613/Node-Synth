// js/groups.js — node groups, after Blender's (docs.blender.org: Interface › Nodes › Node Groups).
//
// A node group is a reusable custom node built from other nodes. Its definition (kept in a library, shared by every
// project in the projects folder) holds an interface — input and output sockets — and the nodes inside. A Group
// node is one use of a definition: change what's inside and every Group node using it changes.
//
//   Ctrl+G         Make Group: selected nodes go inside a new group; wires crossing the selection become sockets
//   Ctrl+Alt+G     Ungroup: put a Group node's contents back in place of it
//   Tab            Edit Group (enter the selected Group node) / back to the parent; Ctrl+Tab always goes back
//   Breadcrumbs    where you are (Project › Group › Group …); click one to go back up
//   Group Input / Group Output nodes inside: drag a wire to their hollow socket to add a socket
//   Group panel    name, description and the sockets (rename, type, default / min / max, reorder, remove)
//   Group node ⋯   edit, rename, make single-user copy, ungroup, or switch it to another group
//   Groups can contain groups, but never themselves.
//
// The audio engine sees the project flattened: every group node becomes a copy of its contents with ids prefixed
// by the group node's id ("node-7/node-3"), and wires are traced through the sockets. While you edit a group, the
// nodes on screen show the values of the copy you entered.
//
// Storage: each definition is a file "Groups/<name>.nsgroup" in the projects folder (plain JSON), so every project
// there can use it; a project file also embeds the definitions it uses (a fallback for sharing a single file).
import * as nodeManager from './nodeManager.js';
import * as connectionManager from './connectionManager.js';
import * as selectionManager from './selectionManager.js';
import * as zipTies from './zipTies.js';
import * as transport from './transport.js';
import * as engine from './engineClient.js';
import { getNodeDefinition, registerDynamicDefinition, unregisterDynamicDefinition } from './nodeDefinitions.js';
import { getScale, getTranslateX, getTranslateY, setView } from './workspaceManager.js';
import { defineNode } from './nodes/kit.js';
import { NODE_CATEGORIES } from './config.js';

export const EXT = '.nsgroup';
const NEW = '__new__';                       // key of the hollow "add a socket" handle
const NO_CONST = new Set(['signal', 'vector']); // socket types with no value field (unwired = silence)
export const SOCKET_TYPES = ['float', 'signal', 'boolean', 'vector', 'generic'];

export const library = new Map();            // id -> definition
const stack = [];                            // groups being edited: { defId, instanceId, snapshot }
const listeners = new Set();
const emit = () => listeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

const gType = (id) => `group:${id}`, inType = (id) => `group_input:${id}`, outType = (id) => `group_output:${id}`;
export const isGroupType = (t) => typeof t === 'string' && t.startsWith('group:');
const isInType = (t) => typeof t === 'string' && t.startsWith('group_input:');
const isOutType = (t) => typeof t === 'string' && t.startsWith('group_output:');
const isIO = (t) => isInType(t) || isOutType(t);
const idOf = (t) => t.slice(t.indexOf(':') + 1);
const uid = (p) => `${p}${Date.now().toString(36).slice(-4)}${Math.random().toString(36).slice(2, 7)}`;
const clone = (o) => JSON.parse(JSON.stringify(o));
const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d);

// ---------------------------------------------------------------------------------------------------
// Levels: what's on screen, as data (same shape as a project's root, node ids kept)
// ---------------------------------------------------------------------------------------------------
/** The workspace as data: { view, nodes: [{ id, type, x, y, ...state }], connections, ties }. */
export function captureLevel() {
    const nodes = nodeManager.nodes.filter((n) => !n._removed);
    const index = new Map(nodes.map((n, i) => [n.id, i]));
    const conns = connectionManager.connections.filter((c) => index.has(c.fromNode) && index.has(c.toNode));
    const tieIndex = new Map([...zipTies.ties.values()].map((t, i) => [t.id, i]));
    return {
        view: { tx: getTranslateX(), ty: getTranslateY(), scale: getScale() },
        nodes: nodes.map((n) => n.serialize()),
        connections: conns.map((c) => {
            const from = nodes[index.get(c.fromNode)], to = nodes[index.get(c.toNode)];
            return {
                from: [index.get(c.fromNode), from.outputs.find((h) => h.id === c.fromHandle)?.key],
                to: [index.get(c.toNode), to.inputs.find((h) => h.id === c.toHandle)?.key],
                route: (c.route || []).map((t) => tieIndex.get(t)).filter((i) => i !== undefined),
            };
        }),
        ties: zipTies.exportTies(conns),
    };
}

/** Put a level on screen (replacing what's there). Unknown node types are skipped and returned. */
export function loadLevel(data, { resetTransport = false, frame = false } = {}) {
    if (resetTransport) transport.reset();
    selectionManager.clearSelection();
    zipTies.clearAll();
    nodeManager.clearAllNodes();
    const skipped = [];
    const made = (data?.nodes || []).map((d) => {
        if (!getNodeDefinition(d.type)) { skipped.push(d.type); return null; }
        return nodeManager.addNodeToWorkspace(d.type, d.x, d.y, d, d.id || null);
    });
    const conns = (data?.connections || []).map((c) => {
        const from = made[c.from?.[0]], to = made[c.to?.[0]];
        const oh = from?.outputs.find((h) => h.key === c.from[1]), ih = to?.inputs.find((h) => h.key === c.to[1]);
        return oh && ih ? connectionManager.connectHandles(oh, ih) : null;
    });
    zipTies.importTies(data?.ties, conns, (data?.connections || []).map((c) => c.route || []));
    if (data?.view && !frame) setView(data.view.tx, data.view.ty, data.view.scale);
    else frameNodes(made.filter(Boolean));
    return { skipped, made };
}

function frameNodes(nodes) {
    const box = document.getElementById('workspace-container');
    if (!box || !nodes.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of nodes) {
        x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y);
        x1 = Math.max(x1, n.x + n.element.offsetWidth); y1 = Math.max(y1, n.y + n.element.offsetHeight);
    }
    const pad = 60, right = stack.length && !panelCollapsed ? 290 : 0; // keep clear of the Group panel
    const w = box.clientWidth - right, h = box.clientHeight;
    const sc = Math.max(0.35, Math.min(1, (w - 2 * pad) / (x1 - x0), (h - 2 * pad) / (y1 - y0)));
    setView((w - (x1 - x0) * sc) / 2 - x0 * sc, (h - (y1 - y0) * sc) / 2 - y0 * sc, sc);
}

// ---------------------------------------------------------------------------------------------------
// Where we are
// ---------------------------------------------------------------------------------------------------
export const isEditing = () => stack.length > 0;
export const currentGroupId = () => stack.at(-1)?.defId || null;
const currentKey = () => currentGroupId() || 'root';
const editPrefix = () => stack.map((s) => `${s.instanceId}/`).join('');
export function getPath() { return stack.map((s) => ({ id: s.defId, name: library.get(s.defId)?.name || '?' })); }

/** Store the group being edited back into its definition. */
export function commitLive() {
    const id = currentGroupId();
    if (!id || !library.has(id)) return;
    library.get(id).level = captureLevel();
}

/** The project's top level as data (live, or kept aside while a group is being edited). */
export function rootLevel() {
    if (!stack.length) return captureLevel();
    commitLive();
    return stack[0].snapshot;
}

/** Definitions used by a level, including groups inside groups. */
export function usedDefinitions(level) {
    const seen = new Map();
    const walk = (lv) => {
        for (const n of lv?.nodes || []) {
            if (!isGroupType(n.type)) continue;
            const d = library.get(idOf(n.type));
            if (d && !seen.has(d.id)) { seen.set(d.id, d); walk(d.level); }
        }
    };
    walk(level);
    return [...seen.values()].map(serializeDef);
}

/** Leave group editing without restoring anything (a project is being replaced). */
export function resetEditing() { commitLive(); stack.length = 0; renderChrome(); }

// ---------------------------------------------------------------------------------------------------
// Definitions
// ---------------------------------------------------------------------------------------------------
function blankLevel() { return { view: null, nodes: [], connections: [], ties: [] }; }
export function serializeDef(d) {
    return { format: 'node-synth-group', version: 1, id: d.id, name: d.name, description: d.description || '',
        inputs: clone(d.inputs), outputs: clone(d.outputs), level: clone(d.level || blankLevel()) };
}
function normalizeDef(raw) {
    if (!raw || typeof raw.id !== 'string' || !raw.id) return null;
    const sock = (s) => ({ id: String(s.id), name: String(s.name ?? 'Value'), type: SOCKET_TYPES.includes(s.type) ? s.type : 'float',
        ...(s.type === 'float' || !s.type ? { default: num(s.default), min: num(s.min, -1e6), max: num(s.max, 1e6), precision: num(s.precision, 3), log: !!s.log } : {}),
        ...(s.type === 'boolean' ? { default: num(s.default) } : {}) });
    return { id: raw.id, name: String(raw.name || 'NodeGroup'), description: String(raw.description || ''),
        inputs: (raw.inputs || []).map(sock), outputs: (raw.outputs || []).map((s) => ({ id: String(s.id), name: String(s.name ?? 'Value'), type: SOCKET_TYPES.includes(s.type) ? s.type : 'float' })),
        level: raw.level && Array.isArray(raw.level.nodes) ? raw.level : blankLevel() };
}

/** A name not used by another group: "NodeGroup", "NodeGroup.001", … (case-insensitive, like file names). */
export function uniqueName(base, exceptId = null) {
    base = String(base || 'NodeGroup').replace(/\.\d{3}$/, '').trim() || 'NodeGroup';
    const taken = new Set([...library.values()].filter((d) => d.id !== exceptId).map((d) => d.name.toLowerCase()));
    if (!taken.has(base.toLowerCase())) return base;
    for (let i = 1; ; i++) { const n = `${base}.${String(i).padStart(3, '0')}`; if (!taken.has(n.toLowerCase())) return n; }
}

/** (Re)make the three node types of a definition: the Group node, its Group Input and Group Output. */
function registerDefinition(d) {
    const floats = d.inputs.filter((s) => s.type === 'float');
    registerDynamicDefinition(gType(d.id), defineNode({
        title: d.name, palette: d.name, category: NODE_CATEGORIES.GROUP,
        description: (d.description ? `${d.description}\n\n` : '') + `Node group “${d.name}”. Tab (or ⤵) to edit what's inside.`,
        params: floats.map((s) => ({ key: s.id, label: s.name, min: s.min, max: s.max, default: s.default, precision: s.precision, log: !!s.log && s.min > 0 })),
        inputs: d.inputs.filter((s) => s.type !== 'float').map((s) => ({ key: s.id, name: s.name, type: s.type })),
        outputs: d.outputs.map((s) => ({ key: s.id, name: s.name, type: s.type })),
        onCreate(node) { decorateGroupNode(node); },
    }));
    const ioCommon = { category: NODE_CATEGORIES.GROUP, onCreate(node) { decorateIONode(node); } };
    registerDynamicDefinition(inType(d.id), defineNode({ ...ioCommon, title: 'Group Input',
        description: 'Inside a group: what arrives at the Group node\'s inputs. Drag from the hollow socket to add an input.',
        outputs: [...d.inputs.map((s) => ({ key: s.id, name: s.name, type: s.type })), { key: NEW, name: ' ', type: 'generic' }] }));
    registerDynamicDefinition(outType(d.id), defineNode({ ...ioCommon, title: 'Group Output',
        description: 'Inside a group: what the Group node outputs. Drag a wire to the hollow socket to add an output.',
        inputs: [...d.outputs.map((s) => ({ key: s.id, name: s.name, type: s.type })), { key: NEW, name: ' ', type: 'generic' }] }));
}
function unregisterDefinition(id) { [gType(id), inType(id), outType(id)].forEach(unregisterDynamicDefinition); }

/** Add or replace definitions (from the folder or a project file). The folder's copy wins over an embedded one. */
export function addDefinitions(raws, { preferExisting = true } = {}) {
    for (const raw of raws || []) {
        const d = normalizeDef(raw);
        if (!d || (preferExisting && library.has(d.id))) continue;
        d.name = uniqueName(d.name, d.id);
        library.set(d.id, d);
        registerDefinition(d);
    }
    emit();
}

/** After a definition changes: re-register it and rebuild its nodes on screen, keeping their wires by socket. */
function definitionChanged(d) {
    registerDefinition(d);
    rebuildNodes((n) => n.type === gType(d.id) || n.type === inType(d.id) || n.type === outType(d.id));
    engine.scheduleGraphSync();
    renderChrome();
    emit();
}

function rebuildNodes(pred) {
    const victims = nodeManager.nodes.filter(pred);
    if (!victims.length) return;
    const ids = new Set(victims.map((n) => n.id));
    const byId = (id) => nodeManager.getNodeById(id);
    const wires = connectionManager.connections.filter((c) => ids.has(c.fromNode) || ids.has(c.toNode)).map((c) => ({
        f: c.fromNode, fk: byId(c.fromNode)?.outputs.find((h) => h.id === c.fromHandle)?.key,
        t: c.toNode, tk: byId(c.toNode)?.inputs.find((h) => h.id === c.toHandle)?.key }));
    const sel = new Set(selectionManager.selectedNodeIds);
    const saved = victims.map((n) => ({ type: n.type, x: n.x, y: n.y, data: n.serialize(), id: n.id }));
    victims.forEach((n) => nodeManager.removeNode(n.id));
    for (const s of saved) {
        const m = nodeManager.addNodeToWorkspace(s.type, s.x, s.y, s.data, s.id);
        if (m && sel.has(s.id)) { m.element.classList.add('selected'); }
    }
    for (const w of wires) {
        const oh = byId(w.f)?.outputs.find((h) => h.key === w.fk), ih = byId(w.t)?.inputs.find((h) => h.key === w.tk);
        if (oh && ih) connectionManager.connectHandles(oh, ih);
    }
}

/** Does definition `a` contain `b` (directly or deeper)? */
function contains(aId, bId, seen = new Set()) {
    if (aId === bId) return true;
    if (seen.has(aId)) return false;
    seen.add(aId);
    const d = library.get(aId);
    return !!d?.level?.nodes?.some((n) => isGroupType(n.type) && contains(idOf(n.type), bId, seen));
}

/** Refuse node types that can't go here: a group inside itself, or another group's Group Input/Output. */
export function blocksType(type) {
    const cur = currentGroupId();
    if (isIO(type)) return idOf(type) !== cur;
    if (!isGroupType(type) || !cur) return false;
    if (contains(idOf(type), cur)) { toast('A group can\'t contain itself'); return true; }
    return false;
}

// ---------------------------------------------------------------------------------------------------
// Engine: flatten the project through every group
// ---------------------------------------------------------------------------------------------------
let levelPrefixes = new Map();   // level key ('root' or group id) -> prefixes of every copy, from the last flatten
let resolved = new Map();        // node id on screen -> Map(output key -> [engine id, key]) for Group / Group Input nodes

function indexLevel(level) {
    const nodes = level?.nodes || [];
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const into = new Map(); // `${id}|${key}` -> [{ from, fromKey }]
    const conns = [];
    for (const c of level?.connections || []) {
        const f = nodes[c.from?.[0]], t = nodes[c.to?.[0]];
        if (!f || !t) continue;
        const e = { from: f.id, fromKey: c.from[1], to: t.id, toKey: c.to[1] };
        conns.push(e);
        const k = `${e.to}|${e.toKey}`;
        if (!into.has(k)) into.set(k, []);
        into.get(k).push(e);
    }
    return { nodes, byId, conns, into: (id, key) => into.get(`${id}|${key}`) || [] };
}

function flatten() {
    const live = captureLevel();
    const cur = currentKey(), prefixNow = editPrefix();
    const levelData = (key) => (key === cur ? live : key === 'root' ? stack[0].snapshot : library.get(key)?.level);
    const cache = new Map();
    const idx = (key) => { if (!cache.has(key)) cache.set(key, indexLevel(levelData(key))); return cache.get(key); };
    const nodes = [], wires = [], states = [];
    const prefixes = new Map();
    let curCtx = null;

    const childCtx = (ctx, inst) => {
        const gid = idOf(inst.type);
        if (!library.has(gid) || ctx.chain.includes(gid) || ctx.chain.length > 16) return null;
        return { key: gid, prefix: `${ctx.prefix}${inst.id}/`, L: idx(gid), parent: { ctx, inst }, chain: [...ctx.chain, gid] };
    };
    const resolve = (ctx, nodeId, key, depth = 0) => {
        if (depth > 64) return [];
        const n = ctx.L.byId.get(nodeId);
        if (!n) return [];
        if (isGroupType(n.type)) {
            const child = childCtx(ctx, n);
            if (!child) return [];
            const out = [];
            for (const o of child.L.nodes) if (isOutType(o.type)) for (const c of child.L.into(o.id, key)) out.push(...resolve(child, c.from, c.fromKey, depth + 1));
            return out;
        }
        if (isInType(n.type)) {
            const par = ctx.parent;
            if (!par) return [];
            const ins = par.ctx.L.into(par.inst.id, key);
            if (ins.length) return ins.flatMap((c) => resolve(par.ctx, c.from, c.fromKey, depth + 1));
            const s = library.get(ctx.key)?.inputs.find((x) => x.id === key);
            return s && !NO_CONST.has(s.type) ? [[`${par.ctx.prefix}${par.inst.id}#${key}`, 'out']] : [];
        }
        if (isOutType(n.type)) return [];
        return [[ctx.prefix + n.id, key]];
    };
    const visit = (ctx) => {
        if (!prefixes.has(ctx.key)) prefixes.set(ctx.key, []);
        prefixes.get(ctx.key).push(ctx.prefix);
        if (ctx.key === cur && ctx.prefix === prefixNow) curCtx = ctx;
        for (const n of ctx.L.nodes) {
            if (isIO(n.type)) continue;
            if (isGroupType(n.type)) {
                const d = library.get(idOf(n.type));
                if (!d) continue;
                for (const s of d.inputs) if (!NO_CONST.has(s.type)) nodes.push({ id: `${ctx.prefix}${n.id}#${s.id}`, type: 'float_input', p: { value: num(n[s.id] ?? s.default) } });
                const child = childCtx(ctx, n);
                if (child) visit(child);
                continue;
            }
            const def = getNodeDefinition(n.type);
            if (!def) continue;
            const kType = def.dsp || n.type;
            nodes.push({ id: ctx.prefix + n.id, type: kType, p: engine.engineParamsFor(kType, n) });
            if (kType === 'send' || kType === 'receive') states.push({ id: ctx.prefix + n.id, kType, channel: String(n.channel ?? '').trim().toUpperCase() });
        }
        for (const c of ctx.L.conns) {
            const to = ctx.L.byId.get(c.to);
            if (!to || isIO(to.type) || isGroupType(to.type) || !getNodeDefinition(to.type)) continue;
            for (const [f, fo] of resolve(ctx, c.from, c.fromKey)) wires.push({ f, fo, t: ctx.prefix + c.to, ti: c.toKey });
        }
    };
    visit({ key: 'root', prefix: '', L: idx('root'), parent: null, chain: [] });

    // Wireless Send -> Receive (a Receive listens to the first Send on its channel), across groups too.
    const sends = states.filter((s) => s.kType === 'send');
    for (const r of states.filter((s) => s.kType === 'receive')) {
        const s = sends.find((x) => x.channel === r.channel);
        if (s) wires.push({ f: s.id, fo: 'tx', t: r.id, ti: 'rx' });
    }

    // What the Group / Group Input nodes on screen output (for their displays and wired sliders).
    resolved = new Map();
    if (curCtx) {
        for (const n of curCtx.L.nodes) {
            if (!isGroupType(n.type) && !isInType(n.type)) continue;
            const m = new Map();
            const live = nodeManager.getNodeById(n.id);
            for (const h of live?.outputs || []) { const r = resolve(curCtx, n.id, h.key)[0]; if (r) m.set(h.key, r); }
            resolved.set(n.id, m);
        }
    }
    levelPrefixes = prefixes;
    queueBadges();
    return { nodes, wires };
}

function installEngineHooks() {
    engine.setGroupHooks({
        graph: flatten,
        resolve(nodeId, key) {
            const m = resolved.get(nodeId);
            if (m) return m.get(key) || null;
            return [editPrefix() + nodeId, key];
        },
        reportId: (nodeId) => editPrefix() + nodeId,
        paramTargets(node, key, value) {
            if (isIO(node.type)) return [];
            const prefixesHere = levelPrefixes.get(currentKey()) || [editPrefix()];
            if (isGroupType(node.type)) {
                const s = library.get(idOf(node.type))?.inputs.find((x) => x.id === key);
                if (!s || NO_CONST.has(s.type)) return [];
                return prefixesHere.map((p) => [`${p}${node.id}#${key}`, 'value', num(value)]);
            }
            if (!stack.length) return null; // top level: the engine client's usual path
            const kType = node.definition.dsp || node.type;
            if ((kType === 'send' || kType === 'receive') && key === 'channel') return 'graph';
            if (!engine.kernelUses(kType, key)) return [];
            return prefixesHere.map((p) => [p + node.id, key, value]);
        },
    });
}

// ---------------------------------------------------------------------------------------------------
// Make Group / Ungroup
// ---------------------------------------------------------------------------------------------------
const handleOf = (node, id, kind) => (kind === 'out' ? node?.outputs : node?.inputs)?.find((h) => h.id === id);

/** A socket that copies the input it feeds (a slider's range and value), or the output it comes from. */
function socketFor(node, handle, otherNode, otherHandle, isInput) {
    let type = handle.dataType === 'generic' && otherHandle ? otherHandle.dataType : handle.dataType;
    if (!SOCKET_TYPES.includes(type)) type = 'float';
    const s = { id: uid('s'), name: (handle.name || otherHandle?.name || 'Value').trim(), type };
    if (isInput && type === 'float') {
        const spec = handle.paramKey ? node.definition.paramSpecs?.find((p) => p.key === handle.paramKey) : null;
        Object.assign(s, { default: num(spec ? node.state[handle.paramKey] : 0), min: num(spec?.min, -1e6), max: num(spec?.max, 1e6),
            precision: num(spec?.precision, spec ? 2 : 3), log: !!spec?.log });
        if (spec?.label) s.name = spec.label + (spec.unit ? ` (${spec.unit})` : '');
    }
    if (isInput && type === 'boolean') s.default = 0;
    return s;
}

/** Ctrl+G: the selected nodes become a new group, used by one Group node in their place. */
export function makeGroup() {
    const sel = selectionManager.selectedNodeIds.map((id) => nodeManager.getNodeById(id)).filter((n) => n && !isIO(n.type));
    if (!sel.length) { toast('Select the nodes to group first'); return null; }
    commitLive();
    const S = new Set(sel.map((n) => n.id));
    const edges = connectionManager.connections.map((c) => {
        const from = nodeManager.getNodeById(c.fromNode), to = nodeManager.getNodeById(c.toNode);
        return { from, to, fh: handleOf(from, c.fromHandle, 'out'), th: handleOf(to, c.toHandle, 'in') };
    }).filter((e) => e.from && e.to && e.fh && e.th);
    const incoming = edges.filter((e) => !S.has(e.from.id) && S.has(e.to.id));
    const outgoing = edges.filter((e) => S.has(e.from.id) && !S.has(e.to.id));
    const internal = edges.filter((e) => S.has(e.from.id) && S.has(e.to.id));

    const inputs = [], outputs = [], inBySrc = new Map(), outBySrc = new Map();
    for (const e of incoming) { // one input per distinct outside source
        const k = `${e.from.id}|${e.fh.key}`;
        if (!inBySrc.has(k)) { const s = socketFor(e.to, e.th, e.from, e.fh, true); inputs.push(s); inBySrc.set(k, s); }
    }
    for (const e of outgoing) { // one output per distinct inside source
        const k = `${e.from.id}|${e.fh.key}`;
        if (!outBySrc.has(k)) { const s = socketFor(e.from, e.fh, e.to, e.th, false); outputs.push(s); outBySrc.set(k, s); }
    }

    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of sel) { x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x + n.element.offsetWidth); y1 = Math.max(y1, n.y + n.element.offsetHeight); }
    const d = { id: uid('g'), name: uniqueName('NodeGroup'), description: '', inputs, outputs, level: null };

    // inside: the selected nodes, a Group Input on the left and a Group Output on the right
    const innerNodes = sel.map((n) => n.serialize());
    const cy = (y0 + y1) / 2 - 60;
    const gi = { id: 'group-input', type: inType(d.id), x: x0 - 260, y: cy }, go = { id: 'group-output', type: outType(d.id), x: x1 + 80, y: cy };
    innerNodes.push(gi, go);
    const at = new Map(innerNodes.map((n, i) => [n.id, i]));
    const connections = [
        ...internal.map((e) => ({ from: [at.get(e.from.id), e.fh.key], to: [at.get(e.to.id), e.th.key], route: [] })),
        ...incoming.map((e) => ({ from: [at.get(gi.id), inBySrc.get(`${e.from.id}|${e.fh.key}`).id], to: [at.get(e.to.id), e.th.key], route: [] })),
        ...outgoing.filter((e, i, a) => a.findIndex((x) => x.from.id === e.from.id && x.fh.key === e.fh.key) === i)
            .map((e) => ({ from: [at.get(e.from.id), e.fh.key], to: [at.get(go.id), outBySrc.get(`${e.from.id}|${e.fh.key}`).id], route: [] })),
    ];
    d.level = { view: null, nodes: innerNodes, connections, ties: [] };
    library.set(d.id, d);
    registerDefinition(d);

    // outside: one Group node replaces the selection, wired to the same places
    const outerIn = incoming.map((e) => ({ src: e.fh, key: inBySrc.get(`${e.from.id}|${e.fh.key}`).id }));
    const outerOut = outgoing.map((e) => ({ dst: e.th, dstNode: e.to.id, key: outBySrc.get(`${e.from.id}|${e.fh.key}`).id }));
    sel.forEach((n) => nodeManager.removeNode(n.id));
    const inst = nodeManager.addNodeToWorkspace(gType(d.id), Math.round((x0 + x1) / 2 - 110), Math.round(y0), null);
    for (const w of outerIn) connectionManager.connectHandles(w.src, inst.inputs.find((h) => h.key === w.key));
    for (const w of outerOut) {
        const dst = nodeManager.getNodeById(w.dstNode)?.inputs.find((h) => h.id === w.dst.id);
        connectionManager.connectHandles(inst.outputs.find((h) => h.key === w.key), dst);
    }
    selectionManager.clearSelection();
    selectionManager.updateSelectionOnNodeClick(inst.id, false);
    emit();
    return inst;
}

/** Ctrl+Alt+G: replace selected Group nodes with their contents. */
export function ungroupSelected() {
    const insts = selectionManager.selectedNodeIds.map((id) => nodeManager.getNodeById(id)).filter((n) => n && isGroupType(n.type));
    if (!insts.length) { toast('Select a group node to ungroup'); return []; }
    const made = insts.flatMap((g) => ungroup(g));
    selectionManager.clearSelection();
    made.forEach((n) => selectionManager.updateSelectionOnNodeClick(n.id, true));
    return made;
}

export function ungroup(inst) {
    const d = library.get(idOf(inst.type));
    if (!d) return [];
    commitLive();
    const L = indexLevel(d.level);
    const inner = L.nodes.filter((n) => !isIO(n.type));
    if (!inner.length && !L.conns.length) { nodeManager.removeNode(inst.id); return []; }
    const minX = Math.min(...inner.map((n) => n.x)), minY = Math.min(...inner.map((n) => n.y));
    const made = new Map();
    for (const n of inner) {
        const { id, ...data } = n;
        const m = nodeManager.addNodeToWorkspace(n.type, Math.round(inst.x + n.x - minX), Math.round(inst.y + n.y - minY), data);
        if (m) made.set(id, m);
    }
    const sources = (key) => connectionManager.connections.filter((c) => c.toNode === inst.id && handleOf(inst, c.toHandle, 'in')?.key === key)
        .map((c) => handleOf(nodeManager.getNodeById(c.fromNode), c.fromHandle, 'out')).filter(Boolean);
    const targets = (key) => connectionManager.connections.filter((c) => c.fromNode === inst.id && handleOf(inst, c.fromHandle, 'out')?.key === key)
        .map((c) => handleOf(nodeManager.getNodeById(c.toNode), c.toHandle, 'in')).filter(Boolean);
    const plan = [];
    for (const c of L.conns) {
        const A = L.byId.get(c.from), B = L.byId.get(c.to);
        const a = made.get(c.from), b = made.get(c.to);
        const aOut = a?.outputs.find((h) => h.key === c.fromKey), bIn = b?.inputs.find((h) => h.key === c.toKey);
        if (a && b) plan.push([aOut, bIn]);
        else if (isInType(A?.type) && b) {
            const src = sources(c.fromKey);
            if (src.length) src.forEach((s) => plan.push([s, bIn]));
            else if (bIn?.paramKey && inst.state[c.fromKey] !== undefined) b.updateState({ [bIn.paramKey]: inst.state[c.fromKey] }); // keep the Group node's value
        } else if (a && isOutType(B?.type)) targets(c.toKey).forEach((t) => plan.push([aOut, t]));
        else if (isInType(A?.type) && isOutType(B?.type)) sources(c.fromKey).forEach((s) => targets(c.toKey).forEach((t) => plan.push([s, t])));
    }
    nodeManager.removeNode(inst.id);
    for (const [o, i] of plan) if (o && i && nodeManager.getNodeById(o.nodeId) && nodeManager.getNodeById(i.nodeId)) connectionManager.connectHandles(o, i);
    return [...made.values()];
}

// ---------------------------------------------------------------------------------------------------
// Edit Group (Tab) and back
// ---------------------------------------------------------------------------------------------------
export function enterGroup(inst) {
    if (!inst || !isGroupType(inst.type)) return false;
    const d = library.get(idOf(inst.type));
    if (!d) { toast('This group\'s definition is missing'); return false; }
    commitLive();
    stack.push({ defId: d.id, instanceId: inst.id, snapshot: captureLevel() });
    loadLevel(d.level, { frame: !d.level?.view });
    renderChrome();
    return true;
}

/** Go back up `levels` (Infinity = to the project's top level). */
export function exitGroup(levels = 1) {
    let lastInst = null;
    while (levels-- > 0 && stack.length) {
        commitLive();
        const top = stack.pop();
        loadLevel(top.snapshot);
        lastInst = top.instanceId;
    }
    if (lastInst && nodeManager.getNodeById(lastInst)) selectionManager.updateSelectionOnNodeClick(lastInst, false);
    renderChrome();
}

function toggleEdit() {
    const sel = selectionManager.selectedNodeIds.map((id) => nodeManager.getNodeById(id)).filter(Boolean);
    if (sel.length === 1 && isGroupType(sel[0].type)) enterGroup(sel[0]);
    else if (stack.length) exitGroup(1);
}

// ---------------------------------------------------------------------------------------------------
// Sockets (the group's interface)
// ---------------------------------------------------------------------------------------------------
/** Called by the connection manager: a wire dropped on a Group Input/Output's hollow socket makes a new socket. */
export function interceptConnection(outH, inH) {
    const newOut = outH.key === NEW, newIn = inH.key === NEW;
    if (!newOut && !newIn) return null;
    if (newOut && newIn) return false;
    const d = library.get(currentGroupId());
    if (!d) return false;
    if (newOut) { // Group Input's hollow socket -> an inside input: a new group input
        const target = nodeManager.getNodeById(inH.nodeId), ioId = outH.nodeId;
        const s = socketFor(target, inH, null, null, true);
        d.inputs.push(s);
        definitionChanged(d);
        const io = nodeManager.getNodeById(ioId), t = nodeManager.getNodeById(target.id);
        return [io.outputs.find((h) => h.key === s.id), t.inputs.find((h) => h.id === inH.id)];
    }
    const src = nodeManager.getNodeById(outH.nodeId), ioId = inH.nodeId;
    const s = socketFor(src, outH, null, null, false);
    d.outputs.push(s);
    definitionChanged(d);
    const io = nodeManager.getNodeById(ioId), from = nodeManager.getNodeById(src.id);
    return [from.outputs.find((h) => h.id === outH.id), io.inputs.find((h) => h.key === s.id)];
}

export function addSocket(groupId, side, type = 'float') {
    const d = library.get(groupId);
    if (!d) return null;
    const s = { id: uid('s'), name: side === 'inputs' ? 'Input' : 'Output', type };
    if (side === 'inputs' && type === 'float') Object.assign(s, { default: 0, min: 0, max: 1, precision: 2, log: false });
    if (side === 'inputs' && type === 'boolean') s.default = 0;
    d[side].push(s);
    definitionChanged(d);
    return s;
}
export function updateSocket(groupId, side, socketId, patch) {
    const d = library.get(groupId), s = d?.[side].find((x) => x.id === socketId);
    if (!s) return;
    Object.assign(s, patch);
    if (side === 'inputs') {
        if (s.type === 'float') Object.assign(s, { default: num(s.default), min: num(s.min, 0), max: num(s.max, 1), precision: num(s.precision, 2) });
        else { delete s.min; delete s.max; delete s.precision; delete s.log; if (s.type !== 'boolean') delete s.default; }
    }
    definitionChanged(d);
}
export function removeSocket(groupId, side, socketId) {
    const d = library.get(groupId);
    if (!d) return;
    d[side] = d[side].filter((x) => x.id !== socketId);
    definitionChanged(d);
}
export function moveSocket(groupId, side, socketId, delta) {
    const d = library.get(groupId), a = d?.[side], i = a?.findIndex((x) => x.id === socketId);
    if (!a || i < 0 || i + delta < 0 || i + delta >= a.length) return;
    [a[i], a[i + delta]] = [a[i + delta], a[i]];
    definitionChanged(d);
}
export function renameGroup(groupId, name) {
    const d = library.get(groupId);
    if (!d) return;
    const clean = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().slice(0, 60);
    if (!clean || clean === d.name) return;
    d.name = uniqueName(clean, d.id);
    definitionChanged(d);
}
export function setDescription(groupId, text) {
    const d = library.get(groupId);
    if (!d) return;
    d.description = String(text || '').slice(0, 500);
    registerDefinition(d);
    emit();
}

/** Make Single User: give a Group node its own copy of the definition. */
export function makeSingleUser(inst) {
    const src = library.get(idOf(inst.type));
    if (!src) return null;
    commitLive();
    const d = { ...clone(serializeDef(src)), id: uid('g'), name: uniqueName(src.name) };
    delete d.format; delete d.version;
    // the copy's Group Input/Output nodes are the copy's own types
    for (const n of d.level.nodes) { if (n.type === inType(src.id)) n.type = inType(d.id); if (n.type === outType(src.id)) n.type = outType(d.id); }
    library.set(d.id, d);
    registerDefinition(d);
    return switchGroup(inst, d.id);
}

/** Point a Group node at another definition (sockets matched by name). */
export function switchGroup(inst, newId) {
    const from = library.get(idOf(inst.type)), to = library.get(newId);
    if (!to || to.id === from?.id) return inst;
    if (currentGroupId() && contains(newId, currentGroupId())) { toast('A group can\'t contain itself'); return inst; }
    const mapKey = (key, side) => { const s = from?.[side].find((x) => x.id === key); return s && (to[side].find((x) => x.id === key) || to[side].find((x) => x.name === s.name))?.id; };
    const wires = connectionManager.connections.filter((c) => c.toNode === inst.id || c.fromNode === inst.id).map((c) => (c.toNode === inst.id
        ? { src: handleOf(nodeManager.getNodeById(c.fromNode), c.fromHandle, 'out'), key: mapKey(handleOf(inst, c.toHandle, 'in')?.key, 'inputs'), dir: 'in' }
        : { dst: handleOf(nodeManager.getNodeById(c.toNode), c.toHandle, 'in'), key: mapKey(handleOf(inst, c.fromHandle, 'out')?.key, 'outputs'), dir: 'out' }));
    const values = {};
    for (const s of to.inputs) { const old = from?.inputs.find((x) => x.name === s.name); if (old && inst.state[old.id] !== undefined) values[s.id] = inst.state[old.id]; }
    const { x, y, id } = inst;
    nodeManager.removeNode(id);
    const m = nodeManager.addNodeToWorkspace(gType(to.id), x, y, values, id);
    for (const w of wires) {
        if (!w.key) continue;
        if (w.dir === 'in') connectionManager.connectHandles(w.src, m.inputs.find((h) => h.key === w.key));
        else connectionManager.connectHandles(m.outputs.find((h) => h.key === w.key), w.dst);
    }
    selectionManager.updateSelectionOnNodeClick(m.id, false);
    emit();
    return m;
}

/** Remove a definition from the library (refused while this project uses it). */
export function deleteGroup(groupId) {
    commitLive();
    const root = rootLevel();
    const used = usedDefinitions(root).some((d) => d.id === groupId) || stack.some((s) => s.defId === groupId)
        || [...library.values()].some((d) => d.id !== groupId && d.level?.nodes?.some((n) => n.type === gType(groupId)));
    if (used) { toast('This group is in use — remove its group nodes first'); return false; }
    library.delete(groupId);
    unregisterDefinition(groupId);
    emit();
    return true;
}

// ---------------------------------------------------------------------------------------------------
// Library files: <projects folder>/Groups/<name>.nsgroup
// ---------------------------------------------------------------------------------------------------
let dir = null;
const written = new Map(); // id -> { file, json } as last read from / written to the folder

/** Use a projects folder: read its Groups subfolder into the library. */
export async function setDirectory(handle) {
    dir = handle;
    written.clear();
    if (!dir) return;
    try {
        const g = await dir.getDirectoryHandle('Groups');
        const raws = [];
        for await (const [name, h] of g.entries()) {
            if (h.kind !== 'file' || !name.toLowerCase().endsWith(EXT)) continue;
            try {
                const raw = JSON.parse(await (await h.getFile()).text());
                const d = normalizeDef(raw);
                if (!d) continue;
                raws.push(raw);
                written.set(d.id, { file: name, json: JSON.stringify(serializeDef(d)) });
            } catch (e) { console.warn(`Skipping unreadable group file ${name}`, e); }
        }
        addDefinitions(raws, { preferExisting: false });
        for (const d of library.values()) if (written.has(d.id)) written.get(d.id).json = JSON.stringify(serializeDef(d));
    } catch (e) { if (e?.name !== 'NotFoundError') console.warn('Could not read the Groups folder', e); }
    emit();
}

let saving = null; // the save in progress (a new call waits for it, then saves again)
/** Write changed definitions to the folder (and remove files of deleted ones). Returns the number of writes. */
export async function saveLibrary() {
    while (saving) await saving.catch(() => {});
    if (!dir) return 0;
    let done;
    saving = new Promise((r) => { done = r; });
    let n = 0;
    try {
        commitLive();
        const g = await dir.getDirectoryHandle('Groups', { create: true });
        for (const d of library.values()) {
            const json = JSON.stringify(serializeDef(d));
            const file = fileNameFor(d);
            const w = written.get(d.id);
            if (w && w.json === json && w.file === file) continue;
            const fh = await g.getFileHandle(file, { create: true });
            const ws = await fh.createWritable();
            await ws.write(JSON.stringify(serializeDef(d), null, 1));
            await ws.close();
            if (w && w.file !== file) { try { await g.removeEntry(w.file); } catch (_) { /* gone already */ } }
            written.set(d.id, { file, json });
            n++;
        }
        for (const [id, w] of [...written]) {
            if (library.has(id)) continue;
            try { await g.removeEntry(w.file); } catch (_) { /* gone already */ }
            written.delete(id);
            n++;
        }
    } catch (e) { console.error('Saving the group library failed', e); }
    finally { const p = saving; saving = null; done(); void p; }
    return n;
}
const fileNameFor = (d) => `${d.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim() || d.id}${EXT}`;

// ---------------------------------------------------------------------------------------------------
// UI: Group node decorations, breadcrumbs, the Group panel, palette section
// ---------------------------------------------------------------------------------------------------
function decorateGroupNode(node) {
    node.element.classList.add('group-node');
    const bar = document.createElement('span');
    bar.className = 'group-title-actions';
    const enter = document.createElement('button');
    enter.className = 'group-title-btn'; enter.textContent = '⤵'; enter.title = 'Edit group (Tab)';
    enter.addEventListener('mousedown', (e) => e.stopPropagation());
    enter.addEventListener('click', (e) => { e.stopPropagation(); enterGroup(node); });
    const more = document.createElement('button');
    more.className = 'group-title-btn'; more.textContent = '⋯'; more.title = 'Group options';
    more.addEventListener('mousedown', (e) => e.stopPropagation());
    more.addEventListener('click', (e) => { e.stopPropagation(); groupMenu(node, more); });
    bar.append(enter, more);
    node.titleEl.appendChild(bar);
    node.titleEl.addEventListener('dblclick', (e) => { e.stopPropagation(); enterGroup(node); });
    refreshBadge(node);
}
/** The number on a Group node's title: how many group nodes share its definition (shown when more than one). */
function refreshBadge(node) {
    let u = node.titleEl.querySelector('.group-users');
    const users = countUsers(idOf(node.type));
    if (users < 2) { u?.remove(); return; }
    if (!u) { u = document.createElement('span'); u.className = 'group-users'; node.titleEl.appendChild(u); }
    u.textContent = users; u.title = `${users} group nodes use this group — edit one and they all change`;
}
let badgeQueued = false;
function queueBadges() {
    if (badgeQueued) return;
    badgeQueued = true;
    requestAnimationFrame(() => { badgeQueued = false; nodeManager.nodes.filter((n) => isGroupType(n.type)).forEach(refreshBadge); });
}
function decorateIONode(node) {
    node.element.classList.add('group-io-node');
    for (const h of [...node.inputs, ...node.outputs]) {
        if (h.key !== NEW) continue;
        h.element.classList.add('socket-new');
        h.element.title = 'Drag a wire here to add a socket';
        if (h.labelElement) h.labelElement.textContent = '';
    }
}
function countUsers(id) {
    const t = gType(id);
    let n = 0;
    const lv = (level) => { for (const x of level?.nodes || []) if (x.type === t) n++; };
    if (stack.length) lv(stack[0].snapshot); else nodeManager.nodes.forEach((x) => { if (x.type === t) n++; });
    for (const d of library.values()) if (d.id !== currentGroupId()) lv(d.level);
    if (stack.length) nodeManager.nodes.forEach((x) => { if (x.type === t) n++; });
    return n;
}

let menuEl = null;
function closeMenu() { menuEl?.remove(); menuEl = null; document.removeEventListener('pointerdown', menuOutside, true); }
function menuOutside(e) { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }
function popover(anchor, build) {
    closeMenu();
    menuEl = document.createElement('div');
    menuEl.className = 'node-popover group-menu';
    for (const evt of ['mousedown', 'wheel', 'keydown']) menuEl.addEventListener(evt, (e) => e.stopPropagation());
    build(menuEl);
    document.body.appendChild(menuEl);
    const r = anchor.getBoundingClientRect();
    menuEl.style.left = `${Math.min(window.innerWidth - menuEl.offsetWidth - 8, r.left)}px`;
    menuEl.style.top = `${Math.min(window.innerHeight - menuEl.offsetHeight - 8, r.bottom + 6)}px`;
    setTimeout(() => document.addEventListener('pointerdown', menuOutside, true), 0);
}
function menuItem(menu, label, fn, hint = '') {
    const b = document.createElement('button');
    b.className = 'group-menu-item';
    b.innerHTML = `<span></span><kbd></kbd>`;
    b.firstChild.textContent = label; b.lastChild.textContent = hint;
    b.addEventListener('click', () => { closeMenu(); fn(); });
    menu.appendChild(b);
    return b;
}
function groupMenu(node, anchor) {
    const d = library.get(idOf(node.type));
    popover(anchor, (m) => {
        const title = document.createElement('div'); title.className = 'np-title'; title.textContent = d?.name || 'Group';
        m.appendChild(title);
        const name = document.createElement('input');
        name.type = 'text'; name.className = 'group-menu-name'; name.value = d?.name || ''; name.placeholder = 'Group name';
        name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { renameGroup(d.id, name.value); closeMenu(); } if (e.key === 'Escape') closeMenu(); });
        name.addEventListener('change', () => renameGroup(d.id, name.value));
        m.appendChild(name);
        menuItem(m, 'Edit group', () => enterGroup(node), 'Tab');
        menuItem(m, 'Ungroup', () => { selectionManager.clearSelection(); selectionManager.updateSelectionOnNodeClick(node.id, false); ungroupSelected(); }, 'Ctrl+Alt+G');
        const users = countUsers(d.id);
        menuItem(m, users > 1 ? `Make single-user copy (${users} users)` : 'Duplicate group', () => makeSingleUser(node));
        const others = [...library.values()].filter((x) => x.id !== d?.id);
        if (others.length) {
            const lab = document.createElement('div'); lab.className = 'np-title'; lab.textContent = 'Use another group'; lab.style.marginTop = '4px';
            m.appendChild(lab);
            const sel = document.createElement('select');
            sel.className = 'group-menu-switch';
            sel.innerHTML = `<option value="">Choose…</option>` + others.map((x) => `<option></option>`).join('');
            others.forEach((x, i) => { sel.options[i + 1].value = x.id; sel.options[i + 1].textContent = x.name; });
            sel.addEventListener('change', () => { if (sel.value) { closeMenu(); switchGroup(node, sel.value); } });
            m.appendChild(sel);
        }
    });
}

let crumbs = null, panel = null, panelCollapsed = false;
function renderChrome() {
    const box = document.getElementById('workspace-container');
    if (!box) return;
    document.body.classList.toggle('editing-group', stack.length > 0);
    if (!crumbs) {
        crumbs = document.createElement('div'); crumbs.id = 'group-breadcrumbs';
        for (const evt of ['mousedown', 'wheel', 'dblclick']) crumbs.addEventListener(evt, (e) => e.stopPropagation());
        box.appendChild(crumbs);
    }
    if (!stack.length) { crumbs.classList.remove('visible'); crumbs.innerHTML = ''; panel?.remove(); panel = null; return; }
    crumbs.classList.add('visible');
    crumbs.innerHTML = '';
    const parts = [{ name: 'Project', up: stack.length }, ...stack.map((s, i) => ({ name: library.get(s.defId)?.name || '?', up: stack.length - 1 - i }))];
    parts.forEach((p, i) => {
        if (i) { const sep = document.createElement('span'); sep.className = 'gb-sep'; sep.textContent = '›'; crumbs.appendChild(sep); }
        const b = document.createElement('button');
        b.className = 'gb-crumb' + (p.up === 0 ? ' current' : '');
        b.textContent = p.name;
        if (p.up > 0) { b.title = 'Go back up (Ctrl+Tab)'; b.addEventListener('click', () => exitGroup(p.up)); } else b.disabled = true;
        crumbs.appendChild(b);
    });
    const exit = document.createElement('button');
    exit.className = 'gb-exit'; exit.textContent = '⤴ Exit group'; exit.title = 'Back to the parent (Tab / Ctrl+Tab)';
    exit.addEventListener('click', () => exitGroup(1));
    crumbs.appendChild(exit);
    renderPanel(box);
}

function renderPanel(box) {
    const d = library.get(currentGroupId());
    if (!d) return;
    if (!panel) {
        panel = document.createElement('div'); panel.id = 'group-panel';
        for (const evt of ['mousedown', 'wheel', 'keydown', 'dblclick']) panel.addEventListener(evt, (e) => e.stopPropagation());
        box.appendChild(panel);
    }
    const focusKey = document.activeElement?.dataset?.gpKey;
    panel.classList.toggle('collapsed', panelCollapsed);
    panel.innerHTML = '';
    const head = document.createElement('div'); head.className = 'gp-head';
    head.innerHTML = '<span>Group</span>';
    const tog = document.createElement('button'); tog.className = 'gp-toggle'; tog.textContent = panelCollapsed ? '▸' : '▾'; tog.title = panelCollapsed ? 'Show' : 'Hide';
    tog.addEventListener('click', () => { panelCollapsed = !panelCollapsed; renderPanel(box); });
    head.appendChild(tog); panel.appendChild(head);
    if (panelCollapsed) return;
    const field = (label, el) => { const r = document.createElement('label'); r.className = 'gp-field'; const s = document.createElement('span'); s.textContent = label; r.append(s, el); panel.appendChild(r); return el; };
    const name = document.createElement('input'); name.type = 'text'; name.value = d.name; name.dataset.gpKey = 'name';
    name.addEventListener('change', () => renameGroup(d.id, name.value));
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
    field('Name', name);
    const desc = document.createElement('textarea'); desc.rows = 2; desc.value = d.description || ''; desc.placeholder = 'Shown when hovering the group node'; desc.dataset.gpKey = 'desc';
    desc.addEventListener('change', () => setDescription(d.id, desc.value));
    field('Description', desc);
    for (const side of ['inputs', 'outputs']) {
        const sec = document.createElement('div'); sec.className = 'gp-section';
        const h = document.createElement('div'); h.className = 'gp-sec-head';
        h.innerHTML = `<span>${side === 'inputs' ? 'Inputs' : 'Outputs'}</span>`;
        const add = document.createElement('button'); add.className = 'gp-add'; add.textContent = '+'; add.title = `Add an ${side === 'inputs' ? 'input' : 'output'}`;
        add.addEventListener('click', () => addSocket(d.id, side));
        h.appendChild(add); sec.appendChild(h);
        if (!d[side].length) { const e = document.createElement('div'); e.className = 'gp-empty'; e.textContent = side === 'inputs' ? 'None — drag from the Group Input\'s hollow socket, or +' : 'None — drag to the Group Output\'s hollow socket, or +'; sec.appendChild(e); }
        d[side].forEach((s, i) => sec.appendChild(socketRow(d, side, s, i)));
        panel.appendChild(sec);
    }
    if (focusKey) panel.querySelector(`[data-gp-key="${focusKey}"]`)?.focus();
}

function socketRow(d, side, s, i) {
    const row = document.createElement('div'); row.className = 'gp-socket';
    const top = document.createElement('div'); top.className = 'gp-socket-top';
    const dot = document.createElement('span'); dot.className = `gp-dot ${s.type}`;
    const name = document.createElement('input'); name.type = 'text'; name.value = s.name; name.className = 'gp-sname'; name.dataset.gpKey = `${s.id}-name`;
    name.addEventListener('change', () => updateSocket(d.id, side, s.id, { name: name.value.trim() || s.name }));
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
    const type = document.createElement('select'); type.className = 'gp-stype'; type.dataset.gpKey = `${s.id}-type`;
    SOCKET_TYPES.forEach((t) => { const o = document.createElement('option'); o.value = t; o.textContent = t; type.appendChild(o); });
    type.value = s.type;
    type.addEventListener('change', () => updateSocket(d.id, side, s.id, { type: type.value, ...(type.value === 'float' && s.min === undefined ? { default: 0, min: 0, max: 1, precision: 2 } : {}) }));
    const btn = (txt, title, fn, dis) => { const b = document.createElement('button'); b.className = 'gp-mini'; b.textContent = txt; b.title = title; b.disabled = !!dis; b.addEventListener('click', fn); return b; };
    top.append(dot, name, type,
        btn('↑', 'Move up', () => moveSocket(d.id, side, s.id, -1), i === 0),
        btn('↓', 'Move down', () => moveSocket(d.id, side, s.id, 1), i === d[side].length - 1),
        btn('×', 'Remove', () => removeSocket(d.id, side, s.id)));
    row.appendChild(top);
    if (side === 'inputs' && (s.type === 'float' || s.type === 'boolean')) {
        const vals = document.createElement('div'); vals.className = 'gp-socket-vals';
        const numIn = (label, key) => {
            const w = document.createElement('label'); const t = document.createElement('span'); t.textContent = label;
            const inp = document.createElement('input'); inp.type = 'number'; inp.step = 'any'; inp.value = s[key] ?? 0; inp.dataset.gpKey = `${s.id}-${key}`;
            inp.addEventListener('change', () => { if (Number.isFinite(+inp.value)) updateSocket(d.id, side, s.id, { [key]: +inp.value }); });
            w.append(t, inp); vals.appendChild(w);
        };
        numIn('Default', 'default');
        if (s.type === 'float') { numIn('Min', 'min'); numIn('Max', 'max'); }
        row.appendChild(vals);
    }
    return row;
}

let paletteBox = null;
/** The palette's Groups section: the library's groups (drag one onto the workspace). */
export function renderPaletteSection(palette, before) {
    if (!paletteBox) { paletteBox = document.createElement('div'); paletteBox.id = 'palette-groups'; }
    palette.insertBefore(paletteBox, before || null);
    paletteBox.innerHTML = '';
    const h = document.createElement('h3'); h.dataset.category = 'group'; h.textContent = NODE_CATEGORIES.GROUP;
    paletteBox.appendChild(h);
    const defs = [...library.values()].sort((a, b) => a.name.localeCompare(b.name));
    if (!defs.length) {
        const e = document.createElement('div'); e.className = 'palette-empty';
        e.textContent = 'Select nodes and press Ctrl+G to make a group.';
        paletteBox.appendChild(e);
        return;
    }
    for (const d of defs) {
        const item = document.createElement('div');
        item.className = 'palette-node palette-group';
        item.draggable = true; item.dataset.type = gType(d.id); item.dataset.category = 'group';
        item.title = (d.description ? `${d.description}\n` : '') + `${d.inputs.length} in · ${d.outputs.length} out — drag onto the workspace`;
        const label = document.createElement('span'); label.textContent = d.name; label.className = 'pg-name';
        const del = document.createElement('button'); del.className = 'pg-del'; del.textContent = '×'; del.title = 'Delete this group from the library';
        del.addEventListener('mousedown', (e) => e.stopPropagation());
        del.addEventListener('click', (e) => { e.stopPropagation(); if (confirm(`Delete the group “${d.name}” from the library? Other projects keep their embedded copy.`)) deleteGroup(d.id); });
        item.append(label, del);
        item.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', gType(d.id)); e.dataTransfer.effectAllowed = 'copy'; });
        paletteBox.appendChild(item);
    }
}

let toastTimer = null;
export function toast(text) {
    const box = document.getElementById('workspace-container') || document.body;
    let t = document.getElementById('group-toast');
    if (!t) { t = document.createElement('div'); t.id = 'group-toast'; box.appendChild(t); }
    t.textContent = text;
    t.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('visible'), 2600);
}

// ---------------------------------------------------------------------------------------------------
export function initGroups() {
    installEngineHooks();
    onChange(() => { const p = document.getElementById('palette'); if (p && paletteBox?.parentNode) renderPaletteSection(p, paletteBox.nextSibling); });
    document.addEventListener('keydown', (e) => {
        const t = e.target;
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes(t?.tagName) || t?.isContentEditable) return;
        if (e.key === 'Tab') { e.preventDefault(); if (e.ctrlKey || e.metaKey) exitGroup(1); else toggleEdit(); return; }
        if ((e.ctrlKey || e.metaKey) && e.code === 'KeyG') {
            e.preventDefault();
            if (e.altKey) ungroupSelected(); else makeGroup();
        }
    }, true);
    renderChrome();
}
