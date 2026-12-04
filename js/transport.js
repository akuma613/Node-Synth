// js/transport.js — Play / Pause / Reset / scrub, modelled on Blender's timeline + simulation cache.
//
// The audio engine owns simulation time (see js/dsp/engine.worklet.js): it simulates every node per
// sample, keeps snapshots while running at the front of what has been simulated, restores + re-simulates
// on seek (deterministically), and discards the future when the patch is edited. This module is the
// UI's view of that: it forwards commands and mirrors the state reported in telemetry.
//
//   * The timeline's scale is 0 .. the furthest time ever reached (maxReached); it is kept when rewinding,
//     and only Reset clears it.
//   * Scrubbing moves the playhead within what has been simulated (0 .. cacheEnd).
//   * Pressing Play at an earlier point replays: the engine re-simulates, which gives the same result.
//   * Editing behind the end discards the simulated future (shown as a stale span until reached again).
//   * Record off: Play runs the patch live (sound, values, plots) without moving the timeline or caching;
//     Pause still works. Recording later continues from the live state (the cache after now is dropped).
import * as engine from './engineClient.js';

export const MODE_STOPPED = 'stopped'; // at t = 0, nothing simulated
export const MODE_PLAYING = 'playing';
export const MODE_PAUSED = 'paused';
export const MIN_VIEW_SECONDS = 5;     // the timeline always shows at least this much
const STEP_SECONDS = 1 / 60;           // ← / → step

const RECORD_KEY = 'node-synth-record';
let record = true;
try { record = localStorage.getItem(RECORD_KEY) !== 'off'; } catch (_) { /* storage unavailable */ }
engine.transportCommand('record', record);
let info = { mode: MODE_STOPPED, simTime: 0, cacheStart: 0, cacheEnd: 0, maxReached: 0, replaying: false, record, liveTime: 0 };
let seekPendingUntil = 0;             // ignore stale times from telemetry right after a local seek
const listeners = new Set();
const resetListeners = new Set();

engine.onTelemetry((m) => {
    const sr = m.sr;
    const t = m.n / sr;
    const now = performance.now();
    const next = {
        mode: m.mode, simTime: t,
        cacheStart: m.cacheStart / sr, cacheEnd: m.cacheEnd / sr, maxReached: m.maxReached / sr,
        replaying: m.record && m.mode === MODE_PLAYING && m.n < m.cacheEnd,
        record: m.record, liveTime: m.liveN / sr,
    };
    if (now < seekPendingUntil && m.mode !== MODE_PLAYING) next.simTime = info.simTime;
    info = next;
    notify();
});

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------
export function getSimTime() { return info.simTime; }
export function getMode() { return info.mode; }
export function isPlaying() { return info.mode === MODE_PLAYING; }
export function isReplaying() { return info.replaying; }
/** Record on: playing advances the timeline and caches. Off: the patch runs live, the timeline stays put. */
export function isRecording() { return record; }
/** Seconds the patch has run with Record off (time base for live plots). */
export function getLiveTime() { return info.liveTime; }
export function setRecording(on) {
    record = !!on;
    try { localStorage.setItem(RECORD_KEY, record ? 'on' : 'off'); } catch (_) { /* ignore */ }
    engine.transportCommand('record', record);
    info = { ...info, record, replaying: record && info.replaying };
    notify();
}
export function toggleRecording() { setRecording(!record); }
export function getCacheRange() { return { start: info.cacheStart, end: info.cacheEnd }; }
/** Everything the timeline UI needs. viewEnd is the right edge of the timeline's scale. */
export function getTimelineInfo() {
    return { ...info, viewEnd: Math.max(MIN_VIEW_SECONDS, info.maxReached) };
}

/** Subscribe to transport changes (mode, time, cache). Returns an unsubscribe fn. */
export function onTransportChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
/** Subscribe to Reset (UI that keeps its own history, e.g. the Graph Plotter, clears it). */
export function onTransportReset(fn) { resetListeners.add(fn); return () => resetListeners.delete(fn); }
function notify() { listeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } }); }

// ---------------------------------------------------------------------------
// Controls (the engine confirms through telemetry; the local state updates optimistically)
// ---------------------------------------------------------------------------
export function play() {
    if (info.mode === MODE_PLAYING) return;
    engine.transportCommand('play');
    info = { ...info, mode: MODE_PLAYING };
    notify();
}
export function pause() {
    if (info.mode !== MODE_PLAYING) return;
    engine.transportCommand('pause');
    info = { ...info, mode: MODE_PAUSED };
    notify();
}
export function togglePlay() { isPlaying() ? pause() : play(); }

/** Back to t = 0: every node restarts from its initial state; cache and scale are cleared, randomness reseeded. */
export function reset() {
    engine.transportCommand('reset');
    info = { mode: MODE_STOPPED, simTime: 0, cacheStart: 0, cacheEnd: 0, maxReached: 0, replaying: false, record, liveTime: 0 };
    resetListeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
    notify();
}

// Scrubbing sends at most one seek per animation frame (the latest position).
let seekTarget = null;
/** Move the playhead to time t (clamped to what has been simulated). Keeps playing if playing. */
export function seek(t) {
    if (info.cacheEnd <= 0 && info.mode === MODE_STOPPED) return;
    const target = Math.max(info.cacheStart, Math.min(info.cacheEnd, t));
    info = { ...info, simTime: target };
    seekPendingUntil = performance.now() + 250;
    notify();
    if (seekTarget === null) requestAnimationFrame(() => { engine.transportCommand('seek', seekTarget); seekTarget = null; });
    seekTarget = target;
}

/** Step back / forward by one display frame (dir = -1 / +1). Pauses first; stepping forward past the end simulates. */
export function stepFrame(dir) {
    if (info.mode === MODE_PLAYING) pause();
    if (dir < 0 && info.simTime <= info.cacheStart) return;
    engine.transportCommand('step', dir * STEP_SECONDS);
    info = { ...info, mode: info.mode === MODE_STOPPED && dir > 0 ? MODE_PAUSED : info.mode, simTime: Math.max(0, info.simTime + dir * STEP_SECONDS) };
    notify();
}
export function jumpToStart() { seek(info.cacheStart); }
export function jumpToEnd() { seek(info.cacheEnd); }
