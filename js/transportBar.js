// js/transportBar.js — Blender-style timeline docked at the bottom of the workspace.
//
//  [reset] [|<] [<|] [>/||] [|>] [>|]  STATUS   time            (cache / scale readout)
//  |----|----|----|----|----|----|----|  <- ruler, 0 .. furthest time reached (stretches, never shrinks
//  ======== cached ========~~stale~~        until Reset); click/drag anywhere to scrub
//               ^ playhead
import * as transport from './transport.js';
import { MONOKAI } from './config.js';

const MARGIN_X = 14;
let els = null;
let scrubbing = false;

function fmt(t) {
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return `${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}
function fmtShort(t, step) {
    if (t >= 60) { const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${String(Math.round(s)).padStart(2, '0')}`; }
    return step < 1 ? `${t.toFixed(1)}s` : `${Math.round(t)}s`;
}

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
            <span class="tb-sep"></span>
            <span class="tb-status">STOPPED</span>
            <span class="tb-time">00:00.00</span>
            <span class="tb-info"></span>
        </div>
        <canvas class="tb-timeline" title="Click or drag to scrub through simulated time"></canvas>`;
    container.appendChild(bar);
    // Keep workspace pan/zoom/selection from reacting to clicks, drags and wheel on the bar.
    for (const evt of ['mousedown', 'pointerdown', 'wheel', 'click', 'dblclick']) bar.addEventListener(evt, e => e.stopPropagation());

    els = {
        bar,
        play: bar.querySelector('[data-act="play"]'),
        status: bar.querySelector('.tb-status'),
        time: bar.querySelector('.tb-time'),
        info: bar.querySelector('.tb-info'),
        canvas: bar.querySelector('.tb-timeline'),
    };
    const actions = {
        reset: () => transport.reset(), play: () => transport.togglePlay(),
        start: () => transport.jumpToStart(), end: () => transport.jumpToEnd(),
        prev: () => transport.stepFrame(-1), next: () => transport.stepFrame(1),
    };
    bar.querySelectorAll('button[data-act]').forEach(b => b.addEventListener('click', () => { actions[b.dataset.act](); b.blur(); }));

    // Scrub: click or drag anywhere on the timeline.
    const timeAtX = (clientX) => {
        const r = els.canvas.getBoundingClientRect();
        const { viewEnd } = transport.getTimelineInfo();
        return Math.max(0, ((clientX - r.left - MARGIN_X) / (r.width - 2 * MARGIN_X)) * viewEnd);
    };
    els.canvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        scrubbing = true;
        els.canvas.setPointerCapture(e.pointerId);
        transport.seek(timeAtX(e.clientX));
    });
    els.canvas.addEventListener('pointermove', (e) => { if (scrubbing) transport.seek(timeAtX(e.clientX)); });
    const endScrub = () => { scrubbing = false; };
    els.canvas.addEventListener('pointerup', endScrub);
    els.canvas.addEventListener('pointercancel', endScrub);

    document.addEventListener('keydown', (e) => {
        const a = document.activeElement;
        if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable)) return;
        const map = {
            Space: () => transport.togglePlay(),
            ArrowLeft: () => (e.shiftKey ? transport.jumpToStart() : transport.stepFrame(-1)),
            ArrowRight: () => (e.shiftKey ? transport.jumpToEnd() : transport.stepFrame(1)),
            Home: () => transport.jumpToStart(),
            End: () => transport.jumpToEnd(),
        };
        const fn = map[e.code];
        if (!fn || (e.code === 'Space' && e.repeat)) return;
        e.preventDefault();
        fn();
    });

    let pending = false; // coalesce redraws to once per animation frame
    const schedule = () => {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => { pending = false; render(); });
    };
    transport.onTransportChange(schedule);
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(schedule).observe(els.canvas);
    render();
}

function render() {
    if (!els) return;
    const info = transport.getTimelineInfo();
    const playing = info.mode === transport.MODE_PLAYING;
    els.play.innerHTML = playing ? '&#10074;&#10074;' : '&#9654;';
    els.play.classList.toggle('playing', playing);
    const status = playing ? (info.replaying ? 'REPLAY' : 'LIVE') : info.mode.toUpperCase();
    els.status.textContent = status;
    els.status.dataset.mode = status.toLowerCase();
    els.time.textContent = fmt(info.simTime);
    els.info.textContent = info.maxReached > 0
        ? `cached ${fmt(info.cacheEnd)}${info.cacheEnd < info.maxReached - 1e-6 ? ` · scale ${fmt(info.maxReached)}` : ''}`
        : 'Space: play · ←/→: step · Home/End';
    drawTimeline(info);
}

function niceStep(raw) {
    const steps = [0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
    return steps.find(s => s >= raw) || 600;
}

function drawTimeline(info) {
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

    const x0 = MARGIN_X, x1 = w - MARGIN_X, span = x1 - x0;
    const X = (t) => x0 + (t / info.viewEnd) * span;
    const rulerH = 16, barY = h - 9, barH = 5;

    // Background + simulated area
    ctx.fillStyle = MONOKAI.BG_DARKER; ctx.fillRect(0, 0, w, h);
    if (info.maxReached > 0) { ctx.fillStyle = 'rgba(117,113,94,0.12)'; ctx.fillRect(X(0), rulerH, X(info.maxReached) - X(0), h - rulerH); }

    // Ruler: labelled major ticks at least ~70px apart, 5 minor ticks between.
    const major = niceStep((info.viewEnd / span) * 70);
    const minor = major / 5;
    ctx.font = '10px Consolas, Monaco, monospace'; ctx.textBaseline = 'top'; ctx.textAlign = 'center';
    for (let i = 0, t = 0; t <= info.viewEnd + 1e-9; i++, t = i * minor) {
        const x = Math.round(X(t)) + 0.5;
        const isMajor = i % 5 === 0;
        ctx.strokeStyle = isMajor ? MONOKAI.COMMENT : 'rgba(117,113,94,0.45)';
        ctx.beginPath(); ctx.moveTo(x, rulerH - (isMajor ? 6 : 3)); ctx.lineTo(x, isMajor ? h : rulerH); ctx.stroke();
        if (isMajor) { ctx.fillStyle = MONOKAI.COMMENT; ctx.fillText(fmtShort(t, major), x, 2); }
    }
    ctx.strokeStyle = MONOKAI.COMMENT; ctx.beginPath(); ctx.moveTo(0, rulerH + 0.5); ctx.lineTo(w, rulerH + 0.5); ctx.stroke();

    // Cache bar (simulated + recorded) and stale span (simulated before, discarded by an edit)
    if (info.maxReached > 0) {
        if (info.cacheEnd < info.maxReached) {
            ctx.fillStyle = 'rgba(117,113,94,0.6)';
            for (let x = X(info.cacheEnd); x < X(info.maxReached); x += 6) ctx.fillRect(x, barY, Math.min(3, X(info.maxReached) - x), barH);
        }
        ctx.fillStyle = MONOKAI.PURPLE; ctx.fillRect(X(info.cacheStart), barY, Math.max(1, X(info.cacheEnd) - X(info.cacheStart)), barH);
    }

    // Playhead: line + label box (Blender style)
    const px = Math.round(X(info.simTime)) + 0.5;
    const color = info.mode === transport.MODE_PLAYING && !info.replaying ? MONOKAI.GREEN : MONOKAI.BLUE;
    ctx.strokeStyle = color; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(px, rulerH); ctx.lineTo(px, h); ctx.stroke(); ctx.lineWidth = 1;
    const label = info.simTime < 60 ? `${info.simTime.toFixed(2)}` : fmt(info.simTime);
    const lw = ctx.measureText(label).width + 10;
    const lx = Math.max(1, Math.min(w - lw - 1, px - lw / 2));
    ctx.fillStyle = color; roundRect(ctx, lx, 0, lw, rulerH, 3); ctx.fill();
    ctx.fillStyle = MONOKAI.BG; ctx.fillText(label, lx + lw / 2, 3);
}

function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
}
