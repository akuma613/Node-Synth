// js/zipTies.js — "zip ties": straps that bundle wires into tidy, movable routes
// (inspired by Node Zip Ties for Blender / ComfyUI Zip Ties).
//
//   Hold Z and drag across 2+ wires     -> creates a tie where you drew; the wires pass through it in order
//   Hold Z and drag across a strap      -> removes that tie (the wires go direct again)
//   Drag a strap                        -> moves it (and any other selected ties); snaps to nodes/ties (Alt: free)
//   2+ ties selected                    -> the align bar aligns / spaces them, like nodes (js/alignment.js)
//   Click / Shift- or Ctrl-click        -> select / toggle; Escape deselects
//   R / Shift+R                         -> rotate selected ties to the next / previous 15° (Alt: 5°)
//   Q / Shift+Q                         -> snap selected ties to the nearest 45° / 15°
//   Shift while drawing a tie           -> its angle snaps to 15° steps
//   Right-click menu                    -> horizontal / vertical / diagonal, or type an exact angle
//   S / Shift+S                         -> widen / narrow the wire spacing
//   X, Delete, Backspace, double-click  -> remove tie
//   Right-click                         -> name, colour, rotate, remove
// Ties whose wires all start and end inside a dragged node selection move with the selection.
//
// Model: a tie has a centre (workspace coords), a strap angle and a spacing, and an ordered list of
// wire ids (slot order along the strap). Each connection has `route`: the tie ids it passes through,
// from source to target. connectionManager draws a wire as a chain of curves through its ties' slots.
import { connections, updateConnectionPath } from './connectionManager.js';
import { getScale, getTranslateX, getTranslateY } from './workspaceManager.js';
import { workspaceContainer, connectionsSvg } from './main.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const DEFAULT_SPACING = 14;          // px between wires in a strap (workspace units)
const STRAP_PAD = 9;                 // strap overhang past the outer wires
export const TIE_COLORS = ['var(--text-dim)', 'var(--c-orange)', 'var(--c-yellow)', 'var(--c-green)', 'var(--c-blue)', 'var(--c-purple)', 'var(--c-red)'];

export const ties = new Map();       // id -> { id, x, y, angle, spacing, wireIds, name, color, el }
const selected = new Set();
let nextTieId = 1;
let zHeld = false;
let cut = null;                      // { x0, y0, x1, y1, lineEl } in container coords
let menuEl = null;

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------
const toScreen = (x, y) => ({ x: x * getScale() + getTranslateX(), y: y * getScale() + getTranslateY() });
const toWorkspace = (x, y) => ({ x: (x - getTranslateX()) / getScale(), y: (y - getTranslateY()) / getScale() });
const axisOf = (tie) => ({ x: Math.cos(tie.angle), y: Math.sin(tie.angle) });

/** Where a wire crosses a tie, in container coords, plus the strap's normal (the wire's direction there). */
export function getSlot(tieId, connId) {
    const tie = ties.get(tieId);
    if (!tie) return null;
    const i = tie.wireIds.indexOf(connId);
    if (i < 0) return null;
    const a = axisOf(tie);
    const off = (i - (tie.wireIds.length - 1) / 2) * tie.spacing;
    const p = toScreen(tie.x + a.x * off, tie.y + a.y * off);
    return { x: p.x, y: p.y, nx: -a.y, ny: a.x };
}

function strapEnds(tie) {
    const a = axisOf(tie);
    const half = ((tie.wireIds.length - 1) / 2) * tie.spacing + STRAP_PAD;
    return [toScreen(tie.x - a.x * half, tie.y - a.y * half), toScreen(tie.x + a.x * half, tie.y + a.y * half)];
}

function segIntersect(p1, p2, p3, p4) { // returns t along p1->p2, or null
    const d = (p2.x - p1.x) * (p4.y - p3.y) - (p2.y - p1.y) * (p4.x - p3.x);
    if (Math.abs(d) < 1e-9) return null;
    const t = ((p3.x - p1.x) * (p4.y - p3.y) - (p3.y - p1.y) * (p4.x - p3.x)) / d;
    const u = ((p3.x - p1.x) * (p2.y - p1.y) - (p3.y - p1.y) * (p2.x - p1.x)) / d;
    return (t >= 0 && t <= 1 && u >= 0 && u <= 1) ? t : null;
}
function cubicPoint([p0, c1, c2, p3], t) {
    const m = 1 - t;
    return { x: m * m * m * p0.x + 3 * m * m * t * c1.x + 3 * m * t * t * c2.x + t * t * t * p3.x,
             y: m * m * m * p0.y + 3 * m * m * t * c1.y + 3 * m * t * t * c2.y + t * t * t * p3.y };
}

/** Wires crossed by the line a->b: [{ conn, segment, point, t }] (first crossing per wire). */
function wiresCrossedBy(a, b) {
    const hits = [];
    for (const conn of connections) {
        const segs = conn.segments || [];
        let found = null;
        for (let k = 0; k < segs.length && !found; k++) {
            let prev = segs[k][0];
            for (let s = 1; s <= 32 && !found; s++) {
                const pt = cubicPoint(segs[k], s / 32);
                const t = segIntersect(a, b, prev, pt);
                if (t !== null) found = { conn, segment: k, point: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, t };
                prev = pt;
            }
        }
        if (found) hits.push(found);
    }
    return hits;
}

// ---------------------------------------------------------------------------
// Create / remove
// ---------------------------------------------------------------------------
/** Ties the wires crossed by a cut line (container coords). Returns the new tie or null (needs 2+ wires). */
export function createTieFromCut(a, b) {
    const hits = wiresCrossedBy(a, b).sort((h1, h2) => h1.t - h2.t);
    if (hits.length < 2) return null;
    const first = hits[0].point, last = hits[hits.length - 1].point;
    const centre = toWorkspace((first.x + last.x) / 2, (first.y + last.y) / 2);
    const tie = {
        id: `tie-${nextTieId++}`, x: centre.x, y: centre.y,
        angle: Math.atan2(b.y - a.y, b.x - a.x),       // the strap lies along the line you drew
        home: Math.atan2(b.y - a.y, b.x - a.x),        // drawn orientation (tie-break when snapping exactly 90° away)
        spacing: DEFAULT_SPACING, wireIds: hits.map(h => h.conn.id), name: '', color: TIE_COLORS[0], el: null,
    };
    ties.set(tie.id, tie);
    for (const h of hits) {
        if (!h.conn.route) h.conn.route = [];
        h.conn.route.splice(h.segment, 0, tie.id);   // segment k sits between the k-th and (k+1)-th route points
    }
    refreshTie(tie);
    return tie;
}

export function removeTie(id) {
    const tie = ties.get(id);
    if (!tie) return;
    ties.delete(id);
    selected.delete(id);
    tie.el?.remove();
    for (const connId of tie.wireIds) {
        const conn = connections.find(c => c.id === connId);
        if (!conn) continue;
        conn.route = (conn.route || []).filter(t => t !== id);
        updateConnectionPath(conn);
    }
}

/** Called by connectionManager when a wire is deleted. */
export function onConnectionRemoved(connId) {
    for (const tie of [...ties.values()]) {
        if (!tie.wireIds.includes(connId)) continue;
        tie.wireIds = tie.wireIds.filter(id => id !== connId);
        if (tie.wireIds.length === 0) removeTie(tie.id);
        else refreshTie(tie);
    }
}

/** Ties as plain data; wires are referenced by index in the given connection list (project files). */
export function exportTies(connList) {
    const idx = new Map(connList.map((c, i) => [c.id, i]));
    return [...ties.values()].map(t => ({ x: t.x, y: t.y, angle: t.angle, home: t.home ?? t.angle, spacing: t.spacing,
        name: t.name || '', color: t.color, wires: t.wireIds.map(id => idx.get(id)).filter(i => i !== undefined) }));
}
/** Recreate ties saved by exportTies; connList are the new connections, in the saved order. Wire routes
 *  (the order a wire passes through ties) come from each saved connection's `route` (tie indices). */
export function importTies(saved, connList, routes) {
    const made = (saved || []).map(d => {
        const tie = { id: `tie-${nextTieId++}`, x: d.x, y: d.y, angle: d.angle, home: d.home ?? d.angle, spacing: d.spacing || DEFAULT_SPACING,
            wireIds: (d.wires || []).map(i => connList[i]?.id).filter(Boolean), name: d.name || '', color: d.color || TIE_COLORS[0], el: null };
        ties.set(tie.id, tie);
        return tie;
    });
    connList.forEach((c, i) => { if (c) c.route = (routes[i] || []).map(k => made[k]?.id).filter(Boolean); });
    made.forEach(t => { if (t.wireIds.length) refreshTie(t); else removeTie(t.id); });
    connList.forEach(c => c && updateConnectionPath(c));
}

export function clearAll() {
    for (const id of [...ties.keys()]) removeTie(id);
}

export function deleteSelectedTies() {
    if (!selected.size) return false;
    [...selected].forEach(removeTie);
    return true;
}
export function hasSelection() { return selected.size > 0; }
export function getSelectedTieIds() { return [...selected].filter(id => ties.has(id)); }
/** Bounding box of a tie's strap in workspace coords { x0, y0, x1, y1 } (its centre is the tie centre). */
export function tieRect(tie) {
    const a = axisOf(tie), half = ((tie.wireIds.length - 1) / 2) * tie.spacing + STRAP_PAD;
    const xs = [tie.x - a.x * half, tie.x + a.x * half], ys = [tie.y - a.y * half, tie.y + a.y * half];
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}
export function moveTieBy(id, dx, dy) { const t = ties.get(id); if (t) { t.x += dx; t.y += dy; refreshTie(t); } }
/** Replace the tie selection (box select). */
export function setTieSelection(ids) {
    selected.clear();
    ids.forEach(id => { if (ties.has(id)) selected.add(id); });
    ties.forEach(renderTie);
}
/** Ties whose strap touches a workspace rectangle. */
export function tiesInRect(x0, y0, x1, y1) {
    return [...ties.values()].filter(t => {
        const r = tieRect(t);
        return r.x0 <= x1 && r.x1 >= x0 && r.y0 <= y1 && r.y1 >= y0;
    }).map(t => t.id);
}

export function clearTieSelection() {
    if (!selected.size) return;
    const ids = [...selected]; selected.clear();
    ids.forEach(id => { const t = ties.get(id); if (t) renderTie(t); });
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function layer() {
    let g = connectionsSvg.querySelector('#ties-layer');
    if (!g) { g = document.createElementNS(SVG_NS, 'g'); g.id = 'ties-layer'; connectionsSvg.appendChild(g); }
    return g;
}

/** Re-draw a tie and every wire through it. */
function refreshTie(tie) {
    renderTie(tie);
    for (const connId of tie.wireIds) {
        const conn = connections.find(c => c.id === connId);
        if (conn) updateConnectionPath(conn);
    }
}

function renderTie(tie) {
    if (!tie.el || !tie.el.isConnected) {
        tie.el = document.createElementNS(SVG_NS, 'g');
        tie.el.classList.add('zip-tie');
        tie.el.dataset.tieId = tie.id;
        tie.el.innerHTML = `<line class="zip-strap-outline"/><line class="zip-strap"/><line class="zip-strap-hit"/><text class="zip-label"></text>`;
        bindTieEvents(tie);
        layer().appendChild(tie.el);
    }
    const [p, q] = strapEnds(tie);
    const w = 6.5 * getScale(); // scales with the nodes, like the wires
    for (const cls of ['zip-strap-outline', 'zip-strap', 'zip-strap-hit']) {
        const ln = tie.el.querySelector(`.${cls}`);
        ln.setAttribute('x1', p.x); ln.setAttribute('y1', p.y); ln.setAttribute('x2', q.x); ln.setAttribute('y2', q.y);
    }
    tie.el.querySelector('.zip-strap').style.strokeWidth = w;
    tie.el.querySelector('.zip-strap').style.stroke = tie.color;
    tie.el.querySelector('.zip-strap-outline').style.strokeWidth = w + 3 * getScale();
    tie.el.classList.toggle('selected', selected.has(tie.id));
    const label = tie.el.querySelector('.zip-label');
    const sel = selected.has(tie.id);
    label.textContent = sel ? `${tie.name ? tie.name + ' · ' : ''}${displayAngle(tie)}°` : (tie.name || '');
    label.setAttribute('x', (p.x + q.x) / 2);
    label.setAttribute('y', Math.min(p.y, q.y) - 8);
}

/** Called after pan/zoom (with updateAllConnectionPaths). */
export function renderAll() { ties.forEach(renderTie); }

/** Keep the strap layer above wires added later. */
export function bringToFront() { const g = connectionsSvg.querySelector('#ties-layer'); if (g) connectionsSvg.appendChild(g); }

// ---------------------------------------------------------------------------
// Moving (also used for group drags with nodes)
// ---------------------------------------------------------------------------
/** Ties whose wires all start and end on nodes in `nodeIds` (they move with a dragged selection). */
export function tiesFullyWithin(nodeIds) {
    const set = new Set(nodeIds);
    return [...ties.values()].filter(t => t.wireIds.every(id => {
        const c = connections.find(x => x.id === id);
        return c && set.has(c.fromNode) && set.has(c.toNode);
    })).map(t => t.id);
}

/** Start moving ties; returns move(dxWorkspace, dyWorkspace) relative to the start positions. */
export function beginMove(ids) {
    const start = ids.map(id => { const t = ties.get(id); return t && { t, x: t.x, y: t.y }; }).filter(Boolean);
    return (dx, dy) => start.forEach(({ t, x, y }) => { t.x = x + dx; t.y = y + dy; refreshTie(t); });
}

// Angles: a strap at a+180° is the same line with the wire order reversed, so when setting an angle we pick
// whichever of the two is closer to the current one (wires never get crossed by a snap).
const DEG = Math.PI / 180;
const toDeg = (rad) => rad / DEG;
function nearestEquivalent(targetDeg, tie) {
    const cur = toDeg(tie.angle), home = toDeg(tie.home ?? tie.angle);
    const k = Math.floor((cur - targetDeg) / 180);
    const c1 = targetDeg + 180 * k, c2 = c1 + 180;
    const d1 = Math.abs(cur - c1), d2 = Math.abs(cur - c2);
    // exactly 90° away (e.g. horizontal -> vertical): keep the orientation the strap was drawn with
    const pick = Math.abs(d1 - d2) < 1e-6 ? (Math.abs(home - c1) <= Math.abs(home - c2) ? c1 : c2) : (d1 < d2 ? c1 : c2);
    return pick * DEG;
}
/** Angle a strap shows to the user: 0..179°, 0 = horizontal, 90 = vertical. */
export function displayAngle(tie) { return Math.round(((toDeg(tie.angle) % 180) + 180) % 180 * 10) / 10 % 180; }
function forSelected(fn) { selected.forEach(id => { const t = ties.get(id); if (t) { fn(t); refreshTie(t); } }); }
/** Rotate to the next multiple of |deg| in that direction (so angles stay exact). */
function rotateSelected(deg) {
    const step = Math.abs(deg);
    forSelected(t => { t.angle = Math.round((toDeg(t.angle) + deg) / step) * step * DEG; });
}
export function setAngleSelected(deg) { forSelected(t => { t.angle = nearestEquivalent(deg, t); }); }
export function snapSelected(stepDeg) { forSelected(t => { t.angle = Math.round(toDeg(t.angle) / stepDeg) * stepDeg * DEG; }); }
function scaleSelected(f) { selected.forEach(id => { const t = ties.get(id); if (t) { t.spacing = Math.max(4, Math.min(80, t.spacing * f)); refreshTie(t); } }); }

// ---------------------------------------------------------------------------
// Interaction
// ---------------------------------------------------------------------------
function select(id, toggle) {
    window.appModules?.connectionManager?.clearConnectionSelection();
    if (toggle) { selected.has(id) ? selected.delete(id) : selected.add(id); }
    else if (!selected.has(id)) {
        window.appModules?.selectionManager?.clearSelection(); // also clears other ties
        selected.add(id);
    }
    ties.forEach(renderTie);
}

function bindTieEvents(tie) {
    const hit = tie.el.querySelector('.zip-strap-hit');
    hit.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || zHeld) return;
        e.stopPropagation(); e.preventDefault();
        closeMenu();
        const toggle = e.shiftKey || e.ctrlKey || e.metaKey;
        const wasSelected = selected.has(tie.id);
        select(tie.id, toggle);
        if (toggle && !selected.has(tie.id)) return;
        const move = beginMove([...selected]);
        // selected nodes travel with the ties (a box-selected part of the network moves as one)
        const nm = window.appModules?.nodeManager;
        const nodeStarts = (window.appModules?.selectionManager?.selectedNodeIds || []).map(id => nm?.getNodeById(id)).filter(Boolean).map(n => ({ id: n.id, x: n.x, y: n.y }));
        const snap = nodeStarts.length ? null : window.appModules?.alignment?.beginTieDragSnap([...selected]);
        const sx = e.clientX, sy = e.clientY;
        let moved = false;
        document.body.classList.add('no-select');
        const onMove = (ev) => {
            const dx = (ev.clientX - sx) / getScale(), dy = (ev.clientY - sy) / getScale();
            if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return;
            moved = true;
            const sn = snap ? window.appModules.alignment.snapDrag(snap, dx, dy, ev.altKey) : { dx, dy }; // align to nodes / other ties (Alt: free)
            move(sn.dx, sn.dy);
            nodeStarts.forEach(s => nm.updateMovedNode(s.id, s.x + sn.dx, s.y + sn.dy));
        };
        const onUp = () => {
            document.removeEventListener('pointermove', onMove); document.removeEventListener('pointerup', onUp);
            document.body.classList.remove('no-select');
            window.appModules?.alignment?.endDragSnap();
            if (!moved && wasSelected && !toggle && selected.size > 1) { selected.clear(); selected.add(tie.id); ties.forEach(renderTie); }
        };
        document.addEventListener('pointermove', onMove); document.addEventListener('pointerup', onUp);
    });
    hit.addEventListener('mousedown', (e) => e.stopPropagation()); // no workspace pan / deselect
    hit.addEventListener('dblclick', (e) => { e.stopPropagation(); removeTie(tie.id); });
    hit.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); if (!selected.has(tie.id)) select(tie.id, false); openMenu(tie, e.clientX, e.clientY); });
}

const ANGLE_ICON = (deg) => `<svg viewBox="0 0 16 16" width="16" height="16"><line x1="${8 - 6 * Math.cos(deg * DEG)}" y1="${8 - 6 * Math.sin(deg * DEG)}" x2="${8 + 6 * Math.cos(deg * DEG)}" y2="${8 + 6 * Math.sin(deg * DEG)}" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>`;

function openMenu(tie, x, y) {
    closeMenu();
    menuEl = document.createElement('div');
    menuEl.className = 'zip-menu';
    menuEl.innerHTML = `
        <input class="zip-menu-name" type="text" placeholder="Name this tie" maxlength="40">
        <div class="zip-menu-colors">${TIE_COLORS.map((c, i) => `<button data-color="${i}" style="background:${c}" title="Colour"></button>`).join('')}</div>
        <div class="zip-menu-angle">
            <button data-angle="0" title="Horizontal">${ANGLE_ICON(0)}</button>
            <button data-angle="90" title="Vertical">${ANGLE_ICON(90)}</button>
            <button data-angle="45" title="Diagonal ↘ (45°)">${ANGLE_ICON(45)}</button>
            <button data-angle="135" title="Diagonal ↗ (135°)">${ANGLE_ICON(135)}</button>
            <label title="Exact angle in degrees (0 = horizontal, 90 = vertical)"><input class="zip-menu-deg" type="number" step="1">°</label>
        </div>
        <button data-act="snap45">Snap to 45° <span>Q</span></button>
        <button data-act="snap15">Snap to 15° <span>⇧Q</span></button>
        <button data-act="rotate">Rotate 90°</button>
        <button data-act="wider">Wider spacing <span>S</span></button>
        <button data-act="narrower">Narrower spacing <span>⇧S</span></button>
        <button data-act="remove" class="danger">Remove tie <span>X</span></button>`;
    document.body.appendChild(menuEl);
    const r = menuEl.getBoundingClientRect();
    menuEl.style.left = `${Math.min(x, window.innerWidth - r.width - 8)}px`;
    menuEl.style.top = `${Math.min(y, window.innerHeight - r.height - 8)}px`;
    const nameInput = menuEl.querySelector('.zip-menu-name');
    nameInput.value = tie.name;
    nameInput.addEventListener('input', () => { selected.forEach(id => { const t = ties.get(id); if (t) { t.name = nameInput.value; renderTie(t); } }); });
    nameInput.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') closeMenu(); });
    menuEl.querySelectorAll('[data-color]').forEach(b => b.addEventListener('click', () => {
        selected.forEach(id => { const t = ties.get(id); if (t) { t.color = TIE_COLORS[+b.dataset.color]; renderTie(t); } });
    }));
    const degInput = menuEl.querySelector('.zip-menu-deg');
    const syncDeg = () => { degInput.value = displayAngle(tie); };
    syncDeg();
    degInput.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') closeMenu(); });
    degInput.addEventListener('input', () => { const v = parseFloat(degInput.value); if (Number.isFinite(v)) setAngleSelected(v); });
    menuEl.querySelectorAll('[data-angle]').forEach(b => b.addEventListener('click', () => { setAngleSelected(+b.dataset.angle); syncDeg(); }));
    const acts = { snap45: () => { snapSelected(45); syncDeg(); }, snap15: () => { snapSelected(15); syncDeg(); },
                   rotate: () => { rotateSelected(90); syncDeg(); }, wider: () => scaleSelected(1.25), narrower: () => scaleSelected(0.8),
                   remove: () => { deleteSelectedTies(); closeMenu(); } };
    menuEl.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => acts[b.dataset.act]()));
    menuEl.addEventListener('mousedown', e => e.stopPropagation());
    // Capture phase, so clicks on elements that stop propagation (e.g. the timeline) still close it.
    setTimeout(() => document.addEventListener('pointerdown', onOutsidePointer, true), 0);
}
function onOutsidePointer(e) { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }
function closeMenu() {
    document.removeEventListener('pointerdown', onOutsidePointer, true);
    if (menuEl) { menuEl.remove(); menuEl = null; }
}

function isTyping() {
    const a = document.activeElement;
    return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable);
}

export function initZipTies() {
    const container = workspaceContainer;

    document.addEventListener('keydown', (e) => {
        if (isTyping() || e.ctrlKey || e.metaKey) return;
        if (e.code === 'KeyZ') { if (!zHeld) { zHeld = true; container.classList.add('zip-mode'); } e.preventDefault(); return; }
        if (!selected.size) return;
        const step = e.altKey ? 5 : 15;
        if (e.code === 'KeyR') { e.preventDefault(); rotateSelected(e.shiftKey ? -step : step); }
        else if (e.code === 'KeyQ') { e.preventDefault(); snapSelected(e.shiftKey ? 15 : 45); }
        else if (e.code === 'KeyS') { e.preventDefault(); scaleSelected(e.shiftKey ? 0.8 : 1.25); }
        else if (e.code === 'KeyX') { e.preventDefault(); deleteSelectedTies(); }
    });
    document.addEventListener('keyup', (e) => { if (e.code === 'KeyZ') { zHeld = false; container.classList.remove('zip-mode'); } });
    window.addEventListener('blur', () => { zHeld = false; container.classList.remove('zip-mode'); });

    // Z + drag: draw the cut line. Captured before nodes/workspace so nothing else starts.
    const startCut = (e) => {
        if (!zHeld || e.button !== 0) return;
        e.stopPropagation(); e.preventDefault();
        const r = container.getBoundingClientRect();
        const p = { x: e.clientX - r.left, y: e.clientY - r.top };
        const lineEl = document.createElementNS(SVG_NS, 'line');
        lineEl.classList.add('zip-cut-line');
        connectionsSvg.appendChild(lineEl);
        cut = { x0: p.x, y0: p.y, x1: p.x, y1: p.y, lineEl };
        const draw = () => { lineEl.setAttribute('x1', cut.x0); lineEl.setAttribute('y1', cut.y0); lineEl.setAttribute('x2', cut.x1); lineEl.setAttribute('y2', cut.y1); };
        draw();
        const onMove = (ev) => {
            let x1 = ev.clientX - r.left, y1 = ev.clientY - r.top;
            if (ev.shiftKey) { // snap the strap direction to 15° steps
                const len = Math.hypot(x1 - cut.x0, y1 - cut.y0), ang = Math.round(Math.atan2(y1 - cut.y0, x1 - cut.x0) / (15 * DEG)) * 15 * DEG;
                x1 = cut.x0 + Math.cos(ang) * len; y1 = cut.y0 + Math.sin(ang) * len;
            }
            cut.x1 = x1; cut.y1 = y1; draw();
        };
        const onUp = () => {
            document.removeEventListener('pointermove', onMove); document.removeEventListener('pointerup', onUp);
            const a = { x: cut.x0, y: cut.y0 }, b = { x: cut.x1, y: cut.y1 };
            cut.lineEl.remove(); cut = null;
            if (Math.hypot(b.x - a.x, b.y - a.y) < 4) return;
            // Crossing a strap removes that tie; otherwise tie the crossed wires.
            const crossedTies = [...ties.values()].filter(t => { const [p1, p2] = strapEnds(t); return segIntersect(a, b, p1, p2) !== null; });
            if (crossedTies.length) crossedTies.forEach(t => removeTie(t.id));
            else createTieFromCut(a, b);
        };
        document.addEventListener('pointermove', onMove); document.addEventListener('pointerup', onUp);
    };
    container.addEventListener('pointerdown', startCut, true);
    container.addEventListener('mousedown', (e) => { if (zHeld) { e.stopPropagation(); e.preventDefault(); } }, true);
}
