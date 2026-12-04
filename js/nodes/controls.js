// js/nodes/controls.js — hands-on controls for playing a patch: Button and Slider.
// Both are "chromeless": the node is the control itself (no header). Settings live behind a small ⋯ that
// appears on hover; the node moves by its frame/label; the corner grip resizes it.
import { NODE_CATEGORIES, DATA_TYPE_BOOLEAN, DATA_TYPE_FLOAT } from '../config.js';
import { notifyUserEdit } from '../editEvents.js';
import { fmt } from './kit.js';

const CAT = NODE_CATEGORIES.SOURCE;

// ---------------------------------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------------------------------
/** Put a node's single output dot on its right edge (instead of a labelled row). */
function edgeOutput(node) {
    const h = node.outputs[0];
    if (!h) return;
    h.wrapperElement?.remove();
    h.wrapperElement = node.element;
    h.element.classList.add('edge-out');
    node.element.appendChild(h.element);
}

/** Corner grip: drag to resize; apply(dx, dy, start) receives the drag in workspace units. */
function resizeGrip(node, begin, apply) {
    const grip = document.createElement('div');
    grip.className = 'node-resize-grip';
    grip.title = 'Drag to resize';
    node.element.appendChild(grip);
    grip.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        e.stopPropagation(); e.preventDefault();
        const scale = window.appModules?.workspaceManager?.getScale?.() || 1, sx = e.clientX, sy = e.clientY, start = begin();
        document.body.classList.add('no-select');
        const move = (ev) => { apply((ev.clientX - sx) / scale, (ev.clientY - sy) / scale, start); window.appModules?.connectionManager?.updateConnectionsForNodeMovement(node.id); };
        const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); document.body.classList.remove('no-select'); };
        document.addEventListener('mousemove', move); document.addEventListener('mouseup', up);
    });
}

let openPopover = null;
function closePopover() { if (openPopover) { openPopover.remove(); openPopover = null; document.removeEventListener('pointerdown', outside, true); } }
function outside(e) { if (openPopover && !openPopover.contains(e.target) && !e.target.closest?.('.ctl-more')) closePopover(); }
/**
 * Small settings card next to a node. fields: [{ key, label, kind: 'text' | 'number' | 'seg', options?: [[value, label]], step? }]
 */
function settingsPopover(node, anchor, fields, title) {
    if (openPopover?.dataset.node === node.id) { closePopover(); return; }
    closePopover();
    const pop = document.createElement('div');
    pop.className = 'node-popover';
    pop.dataset.node = node.id;
    pop.innerHTML = `<div class="np-title">${title}</div>`;
    for (const f of fields) {
        const row = document.createElement('label');
        row.className = 'np-row';
        row.innerHTML = `<span>${f.label}</span>`;
        if (f.kind === 'seg') {
            const seg = document.createElement('div'); seg.className = 'np-seg';
            const sync = () => seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === String(node.state[f.key])));
            for (const [v, lab] of f.options) {
                const b = document.createElement('button'); b.type = 'button'; b.textContent = lab; b.dataset.v = String(v);
                b.addEventListener('click', () => { notifyUserEdit('setting'); node.updateState({ [f.key]: v }); sync(); });
                seg.appendChild(b);
            }
            sync(); row.appendChild(seg);
        } else {
            const inp = document.createElement('input');
            inp.type = f.kind === 'number' ? 'number' : 'text';
            if (f.step) inp.step = f.step;
            inp.value = node.state[f.key];
            inp.addEventListener('input', () => {
                const v = f.kind === 'number' ? parseFloat(inp.value) : inp.value;
                if (f.kind === 'number' && !Number.isFinite(v)) return;
                notifyUserEdit('setting'); node.updateState({ [f.key]: v });
            });
            inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') closePopover(); });
            row.appendChild(inp);
        }
        pop.appendChild(row);
    }
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect(), pr = pop.getBoundingClientRect();
    pop.style.left = `${Math.min(window.innerWidth - pr.width - 8, Math.max(8, r.right - pr.width))}px`;
    pop.style.top = `${r.bottom + 6 + pr.height > window.innerHeight ? Math.max(8, r.top - pr.height - 6) : r.bottom + 6}px`;
    for (const evt of ['mousedown', 'wheel']) pop.addEventListener(evt, (e) => e.stopPropagation());
    openPopover = pop;
    setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
}
function moreButton(node, el, open) {
    const b = document.createElement('button');
    b.className = 'ctl-more'; b.type = 'button'; b.title = 'Settings'; b.textContent = '⋯';
    b.addEventListener('mousedown', (e) => e.stopPropagation());
    b.addEventListener('click', (e) => { e.stopPropagation(); open(b); });
    el.appendChild(b);
    return b;
}

// ---------------------------------------------------------------------------------------------------
// Button: a plain rounded square (like the Colour node), red off / green on. Toggle or Momentary.
// ---------------------------------------------------------------------------------------------------
const BTN_MIN = 40, BTN_MAX = 400;
export const input = {
    title: 'Button',
    paletteLabel: 'Button (toggle / momentary)',
    category: CAT,
    description: 'A pad to play your patch: click to toggle, or set it to Momentary (on while held). Drag it to move it. Outputs the On value when on, the Off value when off (1 / 0 by default). Settings: hover and click ⋯. Space or Enter presses it when it has focus.',
    defaultState: { value: 0, momentary: false, name: 'Button', onValue: 1, offValue: 0, size: 96 },
    handles: { inputs: [], outputs: [{ name: 'Out', dataType: DATA_TYPE_BOOLEAN, key: 'out' }] },
    buildUI(node, el) {
        const ie = node.internalElements;
        node.element.classList.add('ctl-node', 'btn-node');
        ie.pad = document.createElement('button');
        ie.pad.type = 'button';
        ie.pad.className = 'btn-pad';
        ie.pad.dataset.nodrag = '1'; // presses are handled here; dragging the pad moves the node (below)
        ie.pad.innerHTML = '<span class="btn-led"></span><span class="btn-state"></span>';
        ie.label = document.createElement('div');
        ie.label.className = 'ctl-label';
        el.append(ie.pad, ie.label);
        const press = (down) => {
            if (node.state.momentary) { if (!!node.state.value !== down) { if (down) notifyUserEdit('button'); node.updateState({ value: down ? 1 : 0 }); } }
            else if (down) { notifyUserEdit('button'); node.updateState({ value: node.state.value ? 0 : 1 }); }
        };
        // The whole node is the button, so a press that moves more than a few pixels becomes a node drag
        // (and the press is undone): click to play it, drag to move it.
        let start = null;
        ie.pad.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            e.stopPropagation();
            ie.pad.focus({ preventScroll: true });
            start = { x: e.clientX, y: e.clientY, before: node.state.value, ev: e, dragging: false };
            press(true);
        });
        ie.pad.addEventListener('pointermove', (e) => {
            if (!start || start.dragging || Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5) return;
            start.dragging = true;
            if (node.state.value !== start.before) node.updateState({ value: start.before }); // undo the press
            window.appModules?.selectionManager?.updateSelectionOnNodeClick(node.id, start.ev.shiftKey || start.ev.ctrlKey || start.ev.metaKey);
            window.appModules?.workspaceManager?.setPotentiallyDraggingNode(node, start.ev);
        });
        const release = () => { if (start && !start.dragging) press(false); start = null; };
        ie.pad.addEventListener('pointerup', release);
        ie.pad.addEventListener('pointercancel', release);
        ie.pad.addEventListener('mousedown', (e) => e.stopPropagation());
        ie.pad.addEventListener('keydown', (e) => { if ((e.code === 'Space' || e.code === 'Enter') && !e.repeat) { e.preventDefault(); e.stopPropagation(); press(true); } });
        ie.pad.addEventListener('keyup', (e) => { if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); e.stopPropagation(); press(false); } });
        ie.pad.addEventListener('click', (e) => e.preventDefault());
        moreButton(node, node.element, (anchor) => settingsPopover(node, anchor, [
            { key: 'name', label: 'Name', kind: 'text' },
            { key: 'momentary', label: 'Mode', kind: 'seg', options: [[false, 'Toggle'], [true, 'Momentary']] },
            { key: 'onValue', label: 'On value', kind: 'number', step: 'any' },
            { key: 'offValue', label: 'Off value', kind: 'number', step: 'any' },
        ], 'Button'));
    },
    onCreate(node) {
        edgeOutput(node);
        applyBtnSize(node);
        resizeGrip(node, () => node.state.size, (dx, dy, s0) => { node.state.size = Math.round(Math.max(BTN_MIN, Math.min(BTN_MAX, s0 + Math.max(dx, dy)))); applyBtnSize(node); });
    },
    onStateUpdate(node, o, n) {
        if (o.momentary !== n.momentary && n.value) node.updateState({ value: 0 });
        if (o.size !== n.size) applyBtnSize(node);
    },
    updateDisplay(node) {
        const ie = node.internalElements, st = node.state;
        if (!ie.pad) return;
        ie.pad.classList.toggle('on', !!st.value);
        ie.pad.classList.toggle('momentary', !!st.momentary);
        ie.pad.querySelector('.btn-state').textContent = st.value ? (st.onValue === 1 ? 'ON' : fmt(st.onValue, 4)) : (st.momentary ? 'HOLD' : (st.offValue === 0 ? 'OFF' : fmt(st.offValue, 4)));
        ie.label.textContent = st.name || '';
    },
};
function applyBtnSize(node) {
    node.element.style.width = `${node.state.size}px`; // the pad is square (CSS aspect-ratio)
    window.appModules?.connectionManager?.updateConnectionsForNodeMovement(node.id);
}

// ---------------------------------------------------------------------------------------------------
// Slider: a big fader. Drag anywhere on the track (Shift: fine), wheel nudges, double-click resets.
// Hidden settings: name, range, step, taper (linear / log), orientation.
// ---------------------------------------------------------------------------------------------------
const SL_MIN = 90, SL_MAX = 900;
const slTaperOk = (st) => st.taper === 'log' && st.min > 0 && st.max > 0;
function valueToFrac(st, v) {
    if (st.max === st.min) return 0;
    if (slTaperOk(st)) return Math.log(v / st.min) / Math.log(st.max / st.min);
    return (v - st.min) / (st.max - st.min);
}
function fracToValue(st, f) {
    f = Math.max(0, Math.min(1, f));
    let v = slTaperOk(st) ? st.min * Math.pow(st.max / st.min, f) : st.min + f * (st.max - st.min);
    if (st.step > 0) v = st.min + Math.round((v - st.min) / st.step) * st.step;
    const lo = Math.min(st.min, st.max), hi = Math.max(st.min, st.max);
    return +Math.max(lo, Math.min(hi, v)).toPrecision(10);
}
export const slider = {
    title: 'Slider',
    paletteLabel: 'Slider',
    category: CAT,
    dsp: 'slider',
    description: 'A fader to play your patch. Drag the track (Shift for fine control), scroll to nudge, double-click to reset. Hover and click ⋯ to set its name, range (start / end), step, taper and orientation. Output is smoothed so moves never click.',
    defaultState: { value: 0.5, min: 0, max: 1, step: 0, taper: 'lin', orient: 'H', name: 'Slider', length: 220, reset: 0.5 },
    handles: { inputs: [], outputs: [{ name: 'Out', dataType: DATA_TYPE_FLOAT, key: 'out' }] },
    buildUI(node, el) {
        const ie = node.internalElements;
        node.element.classList.add('ctl-node', 'slider-node');
        ie.head = document.createElement('div'); ie.head.className = 'sl-head';
        ie.label = document.createElement('span'); ie.label.className = 'ctl-label';
        ie.value = document.createElement('span'); ie.value.className = 'sl-value';
        ie.head.append(ie.label, ie.value);
        ie.track = document.createElement('div'); ie.track.className = 'sl-track'; ie.track.dataset.nodrag = '1'; ie.track.tabIndex = 0;
        ie.fill = document.createElement('div'); ie.fill.className = 'sl-fill';
        ie.thumb = document.createElement('div'); ie.thumb.className = 'sl-thumb';
        ie.track.append(ie.fill, ie.thumb);
        ie.range = document.createElement('div'); ie.range.className = 'sl-range';
        el.append(ie.head, ie.track, ie.range);
        const fracAt = (e) => {
            const r = ie.track.getBoundingClientRect(), th = 14;
            return node.state.orient === 'V' ? 1 - (e.clientY - r.top - th) / (r.height - 2 * th) : (e.clientX - r.left - th) / (r.width - 2 * th);
        };
        const set = (v) => { if (v !== node.state.value) node.updateState({ value: v }); };
        ie.track.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            e.stopPropagation(); e.preventDefault();
            ie.track.setPointerCapture?.(e.pointerId); ie.track.focus({ preventScroll: true });
            notifyUserEdit('slider');
            node.element.classList.add('dragging');
            let base = { f: valueToFrac(node.state, node.state.value), at: fracAt(e) };
            if (!e.shiftKey) { set(fracToValue(node.state, base.at)); base = { f: base.at, at: base.at }; } // jump to the pointer
            const move = (ev) => { const f = base.f + (fracAt(ev) - base.at) * (ev.shiftKey ? 0.1 : 1); set(fracToValue(node.state, f)); if (ev.shiftKey !== e.shiftKey) base = { f: valueToFrac(node.state, node.state.value), at: fracAt(ev) }; };
            const up = () => { ie.track.removeEventListener('pointermove', move); ie.track.removeEventListener('pointerup', up); ie.track.removeEventListener('pointercancel', up); node.element.classList.remove('dragging'); };
            ie.track.addEventListener('pointermove', move); ie.track.addEventListener('pointerup', up); ie.track.addEventListener('pointercancel', up);
        });
        ie.track.addEventListener('mousedown', (e) => e.stopPropagation());
        ie.track.addEventListener('dblclick', (e) => { e.stopPropagation(); notifyUserEdit('slider'); set(fracToValue(node.state, valueToFrac(node.state, node.state.reset))); });
        ie.track.addEventListener('wheel', (e) => {
            e.preventDefault(); e.stopPropagation();
            const st = node.state, d = (e.deltaY || -e.deltaX) > 0 ? -1 : 1;
            const inc = st.step > 0 ? st.step * d : null;
            notifyUserEdit('slider');
            set(inc !== null ? fracToValue(st, valueToFrac(st, st.value + inc)) : fracToValue(st, valueToFrac(st, st.value) + d * (e.shiftKey ? 0.002 : 0.02)));
        }, { passive: false });
        ie.track.addEventListener('keydown', (e) => {
            const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.code];
            if (!d) return;
            e.preventDefault(); e.stopPropagation(); notifyUserEdit('slider');
            set(fracToValue(node.state, valueToFrac(node.state, node.state.value) + d * (e.shiftKey ? 0.002 : 0.02)));
        });
        moreButton(node, node.element, (anchor) => settingsPopover(node, anchor, [
            { key: 'name', label: 'Name', kind: 'text' },
            { key: 'min', label: 'Start', kind: 'number', step: 'any' },
            { key: 'max', label: 'End', kind: 'number', step: 'any' },
            { key: 'step', label: 'Step (0 = smooth)', kind: 'number', step: 'any' },
            { key: 'reset', label: 'Reset to', kind: 'number', step: 'any' },
            { key: 'taper', label: 'Taper', kind: 'seg', options: [['lin', 'Linear'], ['log', 'Log']] },
            { key: 'orient', label: 'Direction', kind: 'seg', options: [['H', '↔'], ['V', '↕']] },
        ], 'Slider'));
    },
    onCreate(node) {
        edgeOutput(node);
        applySliderLayout(node);
        resizeGrip(node, () => node.state.length, (dx, dy, l0) => {
            node.state.length = Math.round(Math.max(SL_MIN, Math.min(SL_MAX, l0 + (node.state.orient === 'V' ? dy : dx))));
            applySliderLayout(node);
        });
    },
    onStateUpdate(node, o, n) {
        if (o.orient !== n.orient || o.length !== n.length) applySliderLayout(node);
        // a new range keeps the value inside it
        if (o.min !== n.min || o.max !== n.max || o.step !== n.step || o.taper !== n.taper) {
            const v = fracToValue(n, valueToFrac(n, n.value));
            if (Number.isFinite(v) && v !== n.value) node.updateState({ value: v });
        }
    },
    updateDisplay(node) {
        const ie = node.internalElements, st = node.state;
        if (!ie.track) return;
        const f = Math.max(0, Math.min(1, valueToFrac(st, st.value) || 0));
        const pct = `calc(14px + ${f} * (100% - 28px))`;
        if (st.orient === 'V') { ie.fill.style.height = pct; ie.fill.style.width = ''; ie.thumb.style.bottom = pct; ie.thumb.style.left = ''; }
        else { ie.fill.style.width = pct; ie.fill.style.height = ''; ie.thumb.style.left = pct; ie.thumb.style.bottom = ''; }
        ie.label.textContent = st.name || '';
        ie.value.textContent = fmt(st.value, 4);
        ie.range.textContent = `${fmt(st.min, 4)} – ${fmt(st.max, 4)}${slTaperOk(st) ? ' · log' : ''}${st.step > 0 ? ` · step ${fmt(st.step, 3)}` : ''}`;
        ie.track.setAttribute('aria-valuenow', st.value);
    },
};
function applySliderLayout(node) {
    const st = node.state, el = node.element;
    el.classList.toggle('vertical', st.orient === 'V');
    if (st.orient === 'V') { el.style.width = '84px'; node.internalElements.track.style.height = `${st.length}px`; }
    else { el.style.width = `${st.length}px`; node.internalElements.track.style.height = ''; }
    node.updateDisplay();
    window.appModules?.connectionManager?.updateConnectionsForNodeMovement(node.id);
}
