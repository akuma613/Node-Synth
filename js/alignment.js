// js/alignment.js — lining nodes up with each other.
//
//   * Snap guides: while dragging nodes, the selection's edges and centre snap to the edges and centres
//     of other nodes nearby, and a guide line shows what it lined up with. Hold Alt to drag freely.
//   * Align / distribute: with 2+ nodes selected, a toolbar at the top of the workspace aligns their
//     left / centre / right / top / middle / bottom, or spaces them evenly (equal gaps). Shortcuts:
//     Alt+Shift+←/→/↑/↓ align edges, Alt+Shift+H / V distribute horizontally / vertically.
import { getAllNodes, updateMovedNode } from './nodeManager.js';
import { workspace, workspaceContainer } from './main.js';
import { getScale } from './workspaceManager.js';
import { notifyUserEdit } from './editEvents.js';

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

/** Call when a node drag starts: remembers the dragged group's box and the other nodes' boxes. */
export function beginDragSnap(nodeIds) {
    const set = new Set(nodeIds);
    const all = getAllNodes();
    return { start: unionRect(all.filter((n) => set.has(n.id))), others: all.filter((n) => !set.has(n.id) && !n._removed).map(rectOf) };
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

/** kind: left | hcenter | right | top | vcenter | bottom | distH | distV. Returns true if anything moved. */
export function alignSelected(kind) {
    const nodes = selectedNodes();
    if (nodes.length < 2 || (kind.startsWith('dist') && nodes.length < 3)) return false;
    notifyUserEdit('align');
    const u = unionRect(nodes);
    const W = (n) => n.element.offsetWidth, H = (n) => n.element.offsetHeight;
    switch (kind) {
        case 'left': nodes.forEach((n) => moveTo(n, u.x0, n.y)); break;
        case 'right': nodes.forEach((n) => moveTo(n, u.x1 - W(n), n.y)); break;
        case 'hcenter': nodes.forEach((n) => moveTo(n, (u.x0 + u.x1) / 2 - W(n) / 2, n.y)); break;
        case 'top': nodes.forEach((n) => moveTo(n, n.x, u.y0)); break;
        case 'bottom': nodes.forEach((n) => moveTo(n, n.x, u.y1 - H(n))); break;
        case 'vcenter': nodes.forEach((n) => moveTo(n, n.x, (u.y0 + u.y1) / 2 - H(n) / 2)); break;
        case 'distH': case 'distV': { // equal gaps between neighbours, first and last stay put
            const horiz = kind === 'distH';
            const sorted = [...nodes].sort((a, b) => (horiz ? a.x - b.x : a.y - b.y));
            const total = sorted.reduce((s, n) => s + (horiz ? W(n) : H(n)), 0);
            const gap = ((horiz ? u.x1 - u.x0 : u.y1 - u.y0) - total) / (sorted.length - 1);
            let pos = horiz ? u.x0 : u.y0;
            for (const n of sorted) { horiz ? moveTo(n, pos, n.y) : moveTo(n, n.x, pos); pos += (horiz ? W(n) : H(n)) + gap; }
            break;
        }
        default: return false;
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
let bar = null, lastCount = -1;

export function initAlignment() {
    bar = document.createElement('div');
    bar.id = 'align-bar';
    bar.innerHTML = BUTTONS.map((b) => (b ? `<button data-align="${b[0]}" title="${b[1]}">${b[2]}</button>` : '<span class="align-sep"></span>')).join('') + '<span class="align-count"></span>';
    for (const evt of ['mousedown', 'pointerdown', 'click', 'dblclick', 'wheel']) bar.addEventListener(evt, (e) => e.stopPropagation());
    bar.querySelectorAll('[data-align]').forEach((b) => b.addEventListener('click', () => { alignSelected(b.dataset.align); b.blur(); }));
    workspaceContainer.appendChild(bar);
    const tick = () => { // follow the selection (cheap; avoids hooking every place selection changes)
        const n = (window.appModules?.selectionManager?.selectedNodeIds || []).length;
        if (n !== lastCount) {
            lastCount = n;
            bar.classList.toggle('visible', n >= 2);
            bar.querySelector('.align-count').textContent = `${n} nodes`;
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
