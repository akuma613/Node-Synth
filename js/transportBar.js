// js/transportBar.js — Play/Pause, Reset and the timeline scrubber, docked at the bottom of the workspace.
import * as transport from './transport.js';

let els = null;

function fmt(t) {
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return `${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}

export function initTransportBar(container) {
    const bar = document.createElement('div');
    bar.id = 'transport-bar';
    bar.innerHTML = `
        <button id="transport-reset" title="Reset to the beginning and clear the timeline">&#9198;</button>
        <button id="transport-play" title="Play / Pause (Space)">&#9654;</button>
        <span id="transport-status">STOPPED</span>
        <span id="transport-time">00:00.00</span>
        <input id="transport-scrub" type="range" min="0" max="0" step="0.001" value="0" disabled
               title="Drag to rewind or scrub through the recorded timeline">
        <span id="transport-length">00:00.00</span>`;
    container.appendChild(bar);
    // Keep workspace pan/zoom/selection from reacting to clicks, drags and wheel on the bar.
    for (const evt of ['mousedown', 'wheel', 'click', 'dblclick']) bar.addEventListener(evt, e => e.stopPropagation());

    els = {
        bar,
        play: bar.querySelector('#transport-play'),
        reset: bar.querySelector('#transport-reset'),
        status: bar.querySelector('#transport-status'),
        time: bar.querySelector('#transport-time'),
        scrub: bar.querySelector('#transport-scrub'),
        length: bar.querySelector('#transport-length'),
    };
    els.play.addEventListener('click', () => transport.togglePlay());
    els.reset.addEventListener('click', () => transport.reset());
    els.scrub.addEventListener('input', () => transport.seek(parseFloat(els.scrub.value)));

    document.addEventListener('keydown', (e) => {
        if (e.code !== 'Space' || e.repeat) return;
        const a = document.activeElement;
        if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable)) return;
        e.preventDefault();
        transport.togglePlay();
    });

    let pending = false; // coalesce updates to once per frame
    transport.onTransportChange(() => {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => { pending = false; render(); });
    });
    render();
}

function render() {
    if (!els) return;
    const mode = transport.getMode();
    const t = transport.getSimTime();
    const { start, end } = transport.getRecordedRange();
    els.play.innerHTML = mode === transport.MODE_PLAYING ? '&#10074;&#10074;' : '&#9654;';
    els.play.classList.toggle('playing', mode === transport.MODE_PLAYING);
    els.status.textContent = mode.toUpperCase();
    els.status.dataset.mode = mode;
    els.time.textContent = fmt(t);
    els.length.textContent = fmt(end);
    els.scrub.min = String(start);
    els.scrub.max = String(Math.max(end, start));
    els.scrub.disabled = end <= start;
    if (document.activeElement !== els.scrub) els.scrub.value = String(t);
    els.scrub.style.setProperty('--progress', end > start ? `${((t - start) / (end - start)) * 100}%` : '0%');
}
