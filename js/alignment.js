// js/alignment.js — lining nodes up with each other.
//
//   * Snap guides: while dragging nodes, the selection's edges and centre snap to the edges and centres
//     of other nodes nearby, and a guide line shows what it lined up with. Hold Alt to drag freely.
//   * Align / distribute: with 2+ nodes (or 2+ zip ties) selected, a toolbar at the top of the workspace
//     aligns their left / centre / right / top / middle / bottom, or spaces them evenly (equal gaps).
//     Shortcuts: Alt+Shift+←/→/↑/↓ align edges, Alt+Shift+H / V distribute horizontally / vertically.
// Zip ties take part as boxes around their straps: dragged ties snap to nodes and other ties, dragged
// nodes snap to ties too.
import { getAllNodes, updateMovedNode } from './nodeManager.js';
import { workspace, workspaceContainer } from './main.js';
import { getScale } from './workspaceManager.js';
import { notifyUserEdit } from './editEvents.js';
import * as zipTies from './zipTies.js';

const SNAP_PX = 7; // screen pixels

const rectOf = (n) => ({ x0: n.x, y0: n.y, x1: n.x + n.element.offsetWidth, y1: n.y + n.element.offsetHeight });
function unionRect(nodes) {
    const r = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const n of nodes) { const q = rectOf(n); r.x0 = Math.min(r.x0, q.x0); r.y0 = Math.min(r.y0, q.y0); r.x1 = Math.max(r.x1, q.x1); r.y1 = Math.max(r.y1, q.y1); }
    return r;
}
const selectedNodes = () => {
    const ids = window.appModules?.selectionManager?.selectedNodeIds || [];
    return ids.map((id) => getAllNodes().find((n) => n.id === id)).filter(Boolean);
};

// ---------------------------------------------------------------------------------------------------
// Snap guides while dragging
// ---------------------------------------------------------------------------------------------------
let guideEls = [];
function clearGuides() { guideEls.forEach((g) => g.remove()); guideEls = []; }
function drawGuide(vertical, pos, from, to) {
    const g = document.createElement('div');
    g.className = 'align-guide';
    const w = 1 / getScale();
    Object.assign(g.style, vertical
        ? { left: `${pos - w / 2}px`, top: `${from}px`, width: `${w}px`, height: `${to - from}px` }
        : { top: `${pos - w / 2}px`, left: `${from}px`, height: `${w}px`, width: `${to - from}px` });
    workspace.appendChild(g);
    guideEls.push(g);
}

const unionOf = (rects) => rects.reduce((r, q) => ({ x0: Math.min(r.x0, q.x0), y0: Math.min(r.y0, q.y0), x1: Math.max(r.x1, q.x1), y1: Math.max(r.y1, q.y1) }),
    { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
const tieRects = (exclude) => [...zipTies.ties.values()].filter((t) => !exclude.has(t.id)).map(zipTies.tieRect);

/** Call when a node drag starts: remembers the dragged group's box and the boxes of other nodes and ties. */
export function beginDragSnap(nodeIds) {
    const set = new Set(nodeIds);
    const all = getAllNodes();
    const moving = new Set(zipTies.tiesFullyWithin(nodeIds)); // ties that travel with the nodes
    return { start: unionRect(all.filter((n) => set.has(n.id))), others: [...all.filter((n) => !set.has(n.id) && !n._removed).map(rectOf), ...tieRects(moving)] };
}
/** Same for dragging zip ties: they snap to nodes and to the other ties. */
export function beginTieDragSnap(tieIds) {
    const set = new Set(tieIds);
    return { start: unionOf(tieIds.map((id) => zipTies.ties.get(id)).filter(Boolean).map(zipTies.tieRect)),
             others: [...getAllNodes().filter((n) => !n._removed).map(rectOf), ...tieRects(set)] };
}

/** Adjust a drag delta so the group snaps to nearby nodes; draws guide lines. Returns { dx, dy }. */
export function snapDrag(ctx, dx, dy, disabled) {
    clearGuides();
    if (!ctx || disabled || !ctx.others.length) return { dx, dy };
    const tol = SNAP_PX / getScale();
    const s = ctx.start;
    const xs = [s.x0, (s.x0 + s.x1) / 2, s.x1].map((v) => v + dx), ys = [s.y0, (s.y0 + s.y1) / 2, s.y1].map((v) => v + dy);
    let bx = null, by = null;
    for (const o of ctx.others) {
        const ox = [o.x0, (o.x0 + o.x1) / 2, o.x1], oy = [o.y0, (o.y0 + o.y1) / 2, o.y1];
        for (const a of xs) for (const b of ox) { const d = b - a; if (Math.abs(d) <= tol && (!bx || Math.abs(d) < Math.abs(bx.d) - 1e-9)) bx = { d, pos: b, o }; }
        for (const a of ys) for (const b of oy) { const d = b - a; if (Math.abs(d) <= tol && (!by || Math.abs(d) < Math.abs(by.d) - 1e-9)) by = { d, pos: b, o }; }
    }
    if (bx) dx += bx.d;
    if (by) dy += by.d;
    const g = { x0: s.x0 + dx, y0: s.y0 + dy, x1: s.x1 + dx, y1: s.y1 + dy };
    const pad = 12;
    // guides: every other node lined up on the snapped line (not only the one that caused the snap)
    if (bx) {
        const hits = ctx.others.filter((o) => [o.x0, (o.x0 + o.x1) / 2, o.x1].some((v) => Math.abs(v - bx.pos) < 0.5));
        const y0 = Math.min(g.y0, ...hits.map((o) => o.y0)) - pad, y1 = Math.max(g.y1, ...hits.map((o) => o.y1)) + pad;
        drawGuide(true, bx.pos, y0, y1);
    }
    if (by) {
        const hits = ctx.others.filter((o) => [o.y0, (o.y0 + o.y1) / 2, o.y1].some((v) => Math.abs(v - by.pos) < 0.5));
        const x0 = Math.min(g.x0, ...hits.map((o) => o.x0)) - pad, x1 = Math.max(g.x1, ...hits.map((o) => o.x1)) + pad;
        drawGuide(false, by.pos, x0, x1);
    }
    return { dx, dy };
}
export function endDragSnap() { clearGuides(); }

// ---------------------------------------------------------------------------------------------------
// Align / distribute the selection
// ---------------------------------------------------------------------------------------------------
function moveTo(n, x, y) {
    const maxX = workspace.offsetWidth - n.element.offsetWidth, maxY = workspace.offsetHeight - n.element.offsetHeight;
    updateMovedNode(n.id, Math.round(Math.max(0, Math.min(maxX, x))), Math.round(Math.max(0, Math.min(maxY, y))));
}

// An alignable item: its box, and how to move it by (dx, dy).
const nodeItem = (n) => ({ rect: () => rectOf(n), moveBy: (dx, dy) => moveTo(n, n.x + dx, n.y + dy) });
const tieItem = (t) => ({ rect: () => zipTies.tieRect(t), moveBy: (dx, dy) => zipTies.moveTieBy(t.id, dx, dy) });
/** What the align tools act on: 2+ selected nodes, else 2+ selected zip ties. */
function alignTargets() {
    const nodes = selectedNodes();
    if (nodes.length >= 2) return { kind: 'nodes', items: nodes.map(nodeItem) };
    const ties = zipTies.getSelectedTieIds().map((id) => zipTies.ties.get(id));
    if (ties.length >= 2) return { kind: 'ties', items: ties.map(tieItem) };
    return { kind: null, items: [] };
}

/** kind: left | hcenter | right | top | vcenter | bottom | distH | distV. Returns true if anything moved. */
export function alignSelected(kind) {
    const { items } = alignTargets();
    if (items.length < 2 || (kind.startsWith('dist') && items.length < 3)) return false;
    notifyUserEdit('align');
    const rects = items.map((it) => it.rect()), u = unionOf(rects);
    const cx = (u.x0 + u.x1) / 2, cy = (u.y0 + u.y1) / 2;
    items.forEach((it, i) => {
        const r = rects[i];
        switch (kind) {
            case 'left': it.moveBy(u.x0 - r.x0, 0); break;
            case 'right': it.moveBy(u.x1 - r.x1, 0); break;
            case 'hcenter': it.moveBy(cx - (r.x0 + r.x1) / 2, 0); break;
            case 'top': it.moveBy(0, u.y0 - r.y0); break;
            case 'bottom': it.moveBy(0, u.y1 - r.y1); break;
            case 'vcenter': it.moveBy(0, cy - (r.y0 + r.y1) / 2); break;
        }
    });
    if (kind === 'distH' || kind === 'distV') { // equal gaps between neighbours; first and last stay put
        const horiz = kind === 'distH';
        const order = items.map((it, i) => ({ it, r: rects[i] })).sort((a, b) => (horiz ? a.r.x0 - b.r.x0 : a.r.y0 - b.r.y0));
        const size = (r) => (horiz ? r.x1 - r.x0 : r.y1 - r.y0);
        const gap = ((horiz ? u.x1 - u.x0 : u.y1 - u.y0) - order.reduce((s2, o) => s2 + size(o.r), 0)) / (order.length - 1);
        let pos = horiz ? u.x0 : u.y0;
        for (const o of order) { const d = pos - (horiz ? o.r.x0 : o.r.y0); horiz ? o.it.moveBy(d, 0) : o.it.moveBy(0, d); pos += size(o.r) + gap; }
    }
    return true;
}

// ---------------------------------------------------------------------------------------------------
// Toolbar
// ---------------------------------------------------------------------------------------------------
const ICON = (body) => `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round">${body}</svg>`;
const BUTTONS = [
    ['left', 'Align left edges (Alt+Shift+←)', ICON('<path d="M2.5 1.5v13"/><rect x="4.5" y="3.5" width="9" height="3" rx="0.8"/><rect x="4.5" y="9.5" width="5.5" height="3" rx="0.8"/>')],
    ['hcenter', 'Align centres horizontally', ICON('<path d="M8 1.5v13"/><rect x="3" y="3.5" width="10" height="3" rx="0.8"/><rect x="5" y="9.5" width="6" height="3" rx="0.8"/>')],
    ['right', 'Align right edges (Alt+Shift+→)', ICON('<path d="M13.5 1.5v13"/><rect x="2.5" y="3.5" width="9" height="3" rx="0.8"/><rect x="6" y="9.5" width="5.5" height="3" rx="0.8"/>')],
    null,
    ['top', 'Align top edges (Alt+Shift+↑)', ICON('<path d="M1.5 2.5h13"/><rect x="3.5" y="4.5" width="3" height="9" rx="0.8"/><rect x="9.5" y="4.5" width="3" height="5.5" rx="0.8"/>')],
    ['vcenter', 'Align middles vertically', ICON('<path d="M1.5 8h13"/><rect x="3.5" y="3" width="3" height="10" rx="0.8"/><rect x="9.5" y="5" width="3" height="6" rx="0.8"/>')],
    ['bottom', 'Align bottom edges (Alt+Shift+↓)', ICON('<path d="M1.5 13.5h13"/><rect x="3.5" y="2.5" width="3" height="9" rx="0.8"/><rect x="9.5" y="6" width="3" height="5.5" rx="0.8"/>')],
    null,
    ['distH', 'Space evenly, left to right (Alt+Shift+H) — 3+ nodes', ICON('<path d="M1.5 2v12M14.5 2v12"/><rect x="6.5" y="4" width="3" height="8" rx="0.8"/>')],
    ['distV', 'Space evenly, top to bottom (Alt+Shift+V) — 3+ nodes', ICON('<path d="M2 1.5h12M2 14.5h12"/><rect x="4" y="6.5" width="8" height="3" rx="0.8"/>')],
];
let bar = null, lastCount = '';

export function initAlignment() {
    bar = document.createElement('div');
    bar.id = 'align-bar';
    bar.innerHTML = BUTTONS.map((b) => (b ? `<button data-align="${b[0]}" title="${b[1]}">${b[2]}</button>` : '<span class="align-sep"></span>')).join('') + '<span class="align-count"></span>';
    for (const evt of ['mousedown', 'pointerdown', 'click', 'dblclick', 'wheel']) bar.addEventListener(evt, (e) => e.stopPropagation());
    bar.querySelectorAll('[data-align]').forEach((b) => b.addEventListener('click', () => { alignSelected(b.dataset.align); b.blur(); }));
    workspaceContainer.appendChild(bar);
    const tick = () => { // follow the selection (cheap; avoids hooking every place selection changes)
        const nodes = (window.appModules?.selectionManager?.selectedNodeIds || []).length, ties = zipTies.getSelectedTieIds().length;
        const n = nodes >= 2 ? nodes : ties >= 2 ? ties : 0, label = nodes >= 2 ? `${nodes} nodes` : `${ties} ties`;
        if (label + n !== lastCount) {
            lastCount = label + n;
            bar.classList.toggle('visible', n >= 2);
            bar.querySelector('.align-count').textContent = label;
            bar.querySelectorAll('[data-align^="dist"]').forEach((b) => { b.disabled = n < 3; });
        }
        requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    document.addEventListener('keydown', (e) => {
        const a = document.activeElement;
        if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable)) return;
        if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return;
        const kind = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'top', ArrowDown: 'bottom', KeyH: 'distH', KeyV: 'distV' }[e.code];
        if (kind && alignSelected(kind)) { e.preventDefault(); e.stopPropagation(); }
    }, true);
}
