// js/transportBar.js — Blender-style timeline docked at the bottom of the workspace.
//
//  [reset] [|<] [<|] [>/||] [|>] [>|] [fit]  STATUS  time          (cache / scale readout)
//  |----|----|----|----|----|----|----|   <- ruler: drag here (or on the playhead) to scrub
//  ======== cached ========~~stale~~         <- track: click to jump, drag to pan
//               ^ playhead
//
// The overall scale is 0 .. furthest simulated time (from transport.getTimelineInfo().viewEnd).
// On top of that the user can zoom/pan a *view window* (UI only, never affects the simulation):
//   zoom: trackpad pinch / Ctrl+wheel / mouse wheel / two-finger touch pinch, anchored at the pointer
//   pan:  drag in the track, middle-mouse drag, horizontal trackpad swipe, Shift+wheel, two-finger drag
//   fit:  double-click the timeline or press the Fit button (view then follows the scale again)
// While zoomed in and playing, the view pages along to keep the playhead visible.
import * as transport from './transport.js';
import { MONOKAI } from './config.js';
import { onThemeChange } from './theme.js';

const MARGIN_X = 14;
const RULER_H = 16;
const MIN_SPAN = 0.2;          // seconds visible at maximum zoom
const DRAG_THRESHOLD_PX = 4;

let els = null;
let view = null;               // null = fit whole scale; otherwise { start, span } in seconds
let gesture = null;            // current pointer gesture (see pointer handlers)
const touches = new Map();     // active touch pointers for pinch: pointerId -> clientX

function fmt(t) {
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return `${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}
function fmtShort(t, step) {
    if (t >= 60) { const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${String(Math.round(s)).padStart(2, '0')}`; }
    const decimals = step < 0.1 ? 2 : step < 1 ? 1 : 0;
    return `${t.toFixed(decimals)}s`;
}

// ---------------------------------------------------------------------------
// View window
// ---------------------------------------------------------------------------
/** The visible time window { start, span } for the current scale. */
export function getView() {
    const full = transport.getTimelineInfo().viewEnd;
    if (!view) return { start: 0, span: full, fitted: true };
    return { ...view, fitted: false };
}

function setView(start, span) {
    const full = transport.getTimelineInfo().viewEnd;
    span = Math.max(MIN_SPAN, span);
    if (span >= full - 1e-9) { view = null; return; } // zoomed all the way out = fit (follows the scale again)
    start = Math.max(0, Math.min(full - span, start));
    view = { start, span };
}

export function fitView() { view = null; scheduleRender(); }

/** Zoom by `factor` (>1 = zoom in) keeping time under clientX fixed. */
function zoomAt(clientX, factor) {
    const v = getView();
    const anchor = timeAtX(clientX, v);
    const span = v.span / factor;
    const frac = (anchor - v.start) / v.span;
    setView(anchor - frac * span, span);
    scheduleRender();
}

function panByPixels(dxPx, v = getView()) {
    setView(v.start - (dxPx / trackWidth()) * v.span, v.span);
    scheduleRender();
}

// Use the same (fractional) rect width everywhere so pointer <-> time mapping is exact.
function trackWidth() { return Math.max(1, els.canvas.getBoundingClientRect().width - 2 * MARGIN_X); }
function timeAtX(clientX, v = getView()) {
    const r = els.canvas.getBoundingClientRect();
    return v.start + ((clientX - r.left - MARGIN_X) / trackWidth()) * v.span;
}
function xOfTime(t, v = getView()) { return MARGIN_X + ((t - v.start) / v.span) * trackWidth(); }

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------
export function initTransportBar(container) {
    const bar = document.createElement('div');
    bar.id = 'transport-bar';
    bar.innerHTML = `
        <div class="tb-row">
            <button id="transport-reset" data-act="reset" title="Reset: back to 0, clear the timeline (new random values on next Play)">&#8634;</button>
            <span class="tb-sep"></span>
            <button data-act="start" title="Jump to start (Home)">&#9198;</button>
            <button data-act="prev" title="Previous frame (←)">&#9664;&#9646;</button>
            <button id="transport-play" data-act="play" class="tb-play" title="Play / Pause (Space)">&#9654;</button>
            <button data-act="next" title="Next frame (→)">&#9646;&#9654;</button>
            <button data-act="end" title="Jump to end of simulated time (End)">&#9197;</button>
            <button id="transport-record" data-act="record" class="tb-rec" title="Record (R key): on = Play advances the timeline and caches it for scrubbing; off = Play runs the patch live without moving the timeline or caching">&#9679; Rec</button>
            <span class="tb-sep"></span>
            <button id="transport-fit" data-act="fit" class="tb-fit" title="Fit the whole timeline (or double-click the timeline)">&#8596; Fit</button>
            <span class="tb-reels" aria-hidden="true"><i></i><i></i></span>
            <span class="tb-status">STOPPED</span>
            <span class="tb-time">00:00.00</span>
            <span class="tb-grille" aria-hidden="true"></span>
            <span class="tb-info"></span>
        </div>
        <canvas class="tb-timeline" title="Pinch / wheel: zoom · Drag: pan · Click: jump · Drag ruler or playhead: scrub · Double-click: fit"></canvas>`;
    container.appendChild(bar);
    // Keep workspace pan/zoom/selection from reacting to clicks, drags and wheel on the bar.
    for (const evt of ['mousedown', 'pointerdown', 'wheel', 'click', 'dblclick']) bar.addEventListener(evt, e => e.stopPropagation());

    els = {
        bar,
        play: bar.querySelector('[data-act="play"]'),
        fit: bar.querySelector('[data-act="fit"]'),
        rec: bar.querySelector('[data-act="record"]'),
        status: bar.querySelector('.tb-status'),
        time: bar.querySelector('.tb-time'),
        info: bar.querySelector('.tb-info'),
        canvas: bar.querySelector('.tb-timeline'),
    };
    const actions = {
        reset: () => { transport.reset(); fitView(); }, play: () => transport.togglePlay(),
        start: () => transport.jumpToStart(), end: () => transport.jumpToEnd(),
        prev: () => transport.stepFrame(-1), next: () => transport.stepFrame(1),
        fit: () => fitView(),
        record: () => transport.toggleRecording(),
    };
    bar.querySelectorAll('button[data-act]').forEach(b => b.addEventListener('click', () => { actions[b.dataset.act](); b.blur(); }));

    initTimelineGestures(els.canvas);

    document.addEventListener('keydown', (e) => {
        const a = document.activeElement;
        if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable)) return;
        const map = {
            Space: () => transport.togglePlay(),
            ArrowLeft: () => (e.shiftKey ? transport.jumpToStart() : transport.stepFrame(-1)),
            ArrowRight: () => (e.shiftKey ? transport.jumpToEnd() : transport.stepFrame(1)),
            Home: () => transport.jumpToStart(),
            End: () => transport.jumpToEnd(),
            KeyR: () => transport.toggleRecording(),
        };
        if (e.code === 'KeyR' && (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || window.appModules?.zipTies?.hasSelection())) return; // R rotates selected zip ties
        const fn = map[e.code];
        if (!fn || (e.code === 'Space' && e.repeat)) return;
        e.preventDefault();
        fn();
    });

    transport.onTransportChange(scheduleRender);
    onThemeChange(scheduleRender);
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(scheduleRender).observe(els.canvas);
    render();
}

function initTimelineGestures(canvas) {
    // --- Wheel: trackpad pinch arrives as wheel + ctrlKey; horizontal swipe as deltaX ---
    canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? canvas.clientWidth : 1; // lines/pages -> px
        const dx = e.deltaX * unit, dy = e.deltaY * unit;
        if (e.ctrlKey || e.metaKey) {
            zoomAt(e.clientX, Math.exp(-dy * 0.01));                 // pinch / Ctrl+wheel: smooth zoom
        } else if (e.shiftKey) {
            panByPixels(-(dy || dx));                                // Shift+wheel: pan
        } else if (Math.abs(dx) > Math.abs(dy)) {
            panByPixels(-dx);                                        // horizontal swipe: pan
        } else {
            zoomAt(e.clientX, Math.exp(-dy * 0.0025));               // plain wheel: zoom
        }
    }, { passive: false });

    canvas.addEventListener('dblclick', (e) => { e.preventDefault(); fitView(); });

    // --- Pointer: scrub (ruler/playhead), pan (track drag, middle button), click-to-jump, touch pinch ---
    canvas.addEventListener('pointerdown', (e) => {
        try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* pointer already gone */ }
        if (e.pointerType === 'touch') {
            touches.set(e.pointerId, e.clientX);
            if (touches.size === 2) { gesture = startPinch(); return; }
        }
        if (touches.size > 1) return;
        const r = canvas.getBoundingClientRect();
        const y = e.clientY - r.top;
        const nearPlayhead = Math.abs(e.clientX - r.left - xOfTime(transport.getSimTime())) <= 6;
        if (e.button === 1) {
            e.preventDefault();
            gesture = { kind: 'pan', startX: e.clientX, view: getView() };
        } else if (e.button === 0 && (y < RULER_H || nearPlayhead)) {
            gesture = { kind: 'scrub' };
            transport.seek(timeAtX(e.clientX));
        } else if (e.button === 0) {
            gesture = { kind: 'pending', startX: e.clientX, view: getView() }; // click -> jump, drag -> pan
        }
        updateCursor(e);
    });

    canvas.addEventListener('pointermove', (e) => {
        if (e.pointerType === 'touch' && touches.has(e.pointerId)) touches.set(e.pointerId, e.clientX);
        if (!gesture) { updateCursor(e); return; }
        if (gesture.kind === 'pinch') { updatePinch(); return; }
        if (gesture.kind === 'scrub') { transport.seek(timeAtX(e.clientX)); return; }
        if (gesture.kind === 'pending' && Math.abs(e.clientX - gesture.startX) > DRAG_THRESHOLD_PX) gesture.kind = 'pan';
        if (gesture.kind === 'pan') panByPixels(e.clientX - gesture.startX, gesture.view);
    });

    const end = (e) => {
        touches.delete(e.pointerId);
        if (gesture?.kind === 'pending' && e.type === 'pointerup') transport.seek(timeAtX(e.clientX)); // plain click
        if (gesture?.kind === 'pinch' && touches.size < 2) gesture = null;
        else if (touches.size === 0) gesture = null;
        updateCursor(e);
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('auxclick', (e) => e.preventDefault()); // no middle-click paste/autoscroll
}

function startPinch() {
    const [a, b] = [...touches.values()];
    return { kind: 'pinch', dist: Math.max(10, Math.abs(a - b)), mid: (a + b) / 2, view: getView() };
}
function updatePinch() {
    const [a, b] = [...touches.values()];
    const g = gesture;
    const dist = Math.max(10, Math.abs(a - b)), mid = (a + b) / 2;
    // Time under the original midpoint stays under the new midpoint (zoom + pan in one gesture).
    const anchor = timeAtX(g.mid, g.view);
    const span = g.view.span * (g.dist / dist);
    const r = els.canvas.getBoundingClientRect();
    const frac = (mid - r.left - MARGIN_X) / trackWidth();
    setView(anchor - frac * span, span);
    scheduleRender();
}

function updateCursor(e) {
    const c = els.canvas;
    if (gesture?.kind === 'pan') { c.style.cursor = 'grabbing'; return; }
    if (gesture?.kind === 'scrub') { c.style.cursor = 'col-resize'; return; }
    const r = c.getBoundingClientRect();
    const y = e.clientY - r.top;
    const nearPlayhead = Math.abs(e.clientX - r.left - xOfTime(transport.getSimTime())) <= 6;
    c.style.cursor = (y < RULER_H || nearPlayhead) ? 'col-resize' : 'grab';
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
let pending = false; // coalesce redraws to once per animation frame
function scheduleRender() {
    if (pending || !els) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; render(); });
}

let followUntil = 0, lastFollowTime = -1;
function followPlayhead(info) {
    // While zoomed in and playing, page the view so the playhead stays visible (a little before the edge,
    // so it never slips off between frames). Just after pausing the engine fades out and reports the
    // final time a moment later, so keep following while the time is still settling.
    const now = performance.now();
    const moved = info.simTime !== lastFollowTime;
    lastFollowTime = info.simTime;
    if (info.mode === transport.MODE_PLAYING) followUntil = now + 500;
    if (!view || !(info.mode === transport.MODE_PLAYING || (now < followUntil && moved))) return;
    if (info.simTime > view.start + view.span * 0.95 || info.simTime < view.start) {
        setView(info.simTime - view.span * 0.1, view.span);
    }
}

function render() {
    if (!els) return;
    const info = transport.getTimelineInfo();
    followPlayhead(info);
    const playing = info.mode === transport.MODE_PLAYING;
    els.play.innerHTML = playing ? '&#10074;&#10074;' : '&#9654;';
    els.play.classList.toggle('playing', playing);
    document.body.classList.toggle('transport-playing', playing); // Studio: tape reels turn while playing
    els.fit.classList.toggle('active', !!view);
    els.rec.classList.toggle('active', !!info.record);
    els.rec.setAttribute('aria-pressed', info.record ? 'true' : 'false');
    const status = playing ? (!info.record ? 'LIVE' : info.replaying ? 'REPLAY' : 'REC') : info.mode.toUpperCase();
    els.status.textContent = status;
    els.status.dataset.mode = status.toLowerCase();
    els.time.textContent = fmt(info.simTime);
    els.info.textContent = !info.record
        ? `record off · live ${fmt(info.liveTime)}${info.maxReached > 0 ? ` · cached ${fmt(info.cacheEnd)}` : ''}`
        : info.maxReached > 0
        ? `cached ${fmt(info.cacheEnd)}${info.cacheEnd < info.maxReached - 1e-6 ? ` · scale ${fmt(info.maxReached)}` : ''}`
        : 'Space: play · ←/→: step · pinch/drag timeline: zoom/pan';
    drawTimeline(info, getView());
}

function niceStep(raw) {
    const steps = [0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
    return steps.find(s => s >= raw) || 600;
}

function drawTimeline(info, v) {
    const canvas = els.canvas;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const span = trackWidth();
    const X = (t) => xOfTime(t, v);
    const barY = h - 11, barH = 5;
    const clipL = 0, clipR = w;

    // Background + simulated area
    ctx.fillStyle = MONOKAI.BG_DARKER; ctx.fillRect(0, 0, w, h);
    if (info.maxReached > 0) {
        const a = Math.max(clipL, X(0)), b = Math.min(clipR, X(info.maxReached));
        if (b > a) { ctx.fillStyle = MONOKAI.SURFACE; ctx.fillRect(a, RULER_H, b - a, h - RULER_H); }
    }

    // Ruler: labelled major ticks at least ~70px apart, 5 minor ticks between; only the visible range.
    const major = niceStep((v.span / span) * 70);
    const minor = major / 5;
    ctx.font = '10px ui-monospace, "SF Mono", Consolas, Menlo, monospace'; ctx.textBaseline = 'top'; ctx.textAlign = 'center';
    const tEnd = v.start + v.span * (w / span); // a bit past the right edge
    for (let i = Math.floor(v.start / minor); i * minor <= tEnd; i++) {
        const t = i * minor;
        if (t < 0) continue;
        const x = Math.round(X(t)) + 0.5;
        if (x < -1 || x > w + 1) continue;
        const isMajor = i % 5 === 0;
        ctx.strokeStyle = isMajor ? MONOKAI.TEXT_DIM : MONOKAI.BORDER;
        ctx.beginPath(); ctx.moveTo(x, RULER_H - (isMajor ? 6 : 3)); ctx.lineTo(x, isMajor ? h - 3 : RULER_H); ctx.stroke();
        if (isMajor) { ctx.fillStyle = MONOKAI.COMMENT; ctx.fillText(fmtShort(t, major), x, 2); }
    }
    ctx.strokeStyle = MONOKAI.BORDER; ctx.beginPath(); ctx.moveTo(0, RULER_H + 0.5); ctx.lineTo(w, RULER_H + 0.5); ctx.stroke();

    // Cache bar (recorded) and stale span (simulated before, discarded by an edit)
    if (info.maxReached > 0) {
        if (info.cacheEnd < info.maxReached) {
            ctx.fillStyle = MONOKAI.TEXT_DIM;
            const a = Math.max(clipL, X(info.cacheEnd)), b = Math.min(clipR, X(info.maxReached));
            for (let x = a; x < b; x += 6) ctx.fillRect(x, barY, Math.min(3, b - x), barH);
        }
        const a = Math.max(clipL, X(info.cacheStart)), b = Math.min(clipR, X(info.cacheEnd));
        if (b > a) { ctx.fillStyle = MONOKAI.PURPLE; ctx.fillRect(a, barY, Math.max(1, b - a), barH); }
    }

    // Overview strip when zoomed in: where the visible window sits within the whole scale.
    if (!v.fitted) {
        const full = info.viewEnd;
        const ox = MARGIN_X + (v.start / full) * span, ow = Math.max(4, (v.span / full) * span);
        ctx.fillStyle = MONOKAI.BORDER; ctx.fillRect(MARGIN_X, h - 3, span, 3);
        ctx.fillStyle = MONOKAI.ACCENT; ctx.fillRect(ox, h - 3, ow, 3);
    }

    // Playhead: line + label box (Blender style). Off-screen -> small arrow at the edge.
    const color = info.mode === transport.MODE_PLAYING && info.record && !info.replaying ? MONOKAI.PINK
        : info.mode === transport.MODE_PLAYING && !info.record ? MONOKAI.GREEN : MONOKAI.ACCENT;
    const pxRaw = X(info.simTime);
    if (pxRaw < 0 || pxRaw > w) {
        const left = pxRaw < 0;
        ctx.fillStyle = color; ctx.beginPath();
        if (left) { ctx.moveTo(2, RULER_H / 2); ctx.lineTo(10, 2); ctx.lineTo(10, RULER_H - 2); }
        else { ctx.moveTo(w - 2, RULER_H / 2); ctx.lineTo(w - 10, 2); ctx.lineTo(w - 10, RULER_H - 2); }
        ctx.closePath(); ctx.fill();
        return;
    }
    const px = Math.round(pxRaw) + 0.5;
    ctx.strokeStyle = color; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(px, RULER_H); ctx.lineTo(px, h); ctx.stroke(); ctx.lineWidth = 1;
    const label = info.simTime < 60 ? `${info.simTime.toFixed(2)}` : fmt(info.simTime);
    const lw = ctx.measureText(label).width + 10;
    const lx = Math.max(1, Math.min(w - lw - 1, px - lw / 2));
    ctx.fillStyle = color; roundRect(ctx, lx, 0, lw, RULER_H, 3); ctx.fill();
    ctx.fillStyle = MONOKAI.ON_ACCENT; ctx.fillText(label, lx + lw / 2, 3);
}

function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
}
