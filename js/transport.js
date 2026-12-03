// js/transport.js
// Simulation transport: a single simulation clock plus play / pause / reset and a
// recorded timeline that can be scrubbed.
//
// How nodes take part (all optional fields on a node definition):
//   timeBased: true            -> onAnimate(node, simTime, dt) is called only while playing,
//                                 with simulation time (seconds since Play from the start)
//                                 and the frame delta. All such nodes see the same clock,
//                                 so anything started from Reset runs in sync.
//   timeState: ['key', ...]    -> state keys that change over time. They are recorded every
//                                 frame while playing, restored when scrubbing, and put back
//                                 to their defaultState values on Reset. Everything else in
//                                 state (the node's settings) is left as the user set it.
//   onTransportReset(node)     -> extra work on Reset (e.g. roll new random values, apply offset).
//
// Nodes that need "now" outside onAnimate (e.g. when an input edge arrives) call getSimTime().

import { nodes } from './nodeManager.js';
import { triggerEvaluation, evaluateCircuitIfDirty } from './evaluationEngine.js';
import { setAudioShouldRun } from './audioManager.js';

export const MODE_STOPPED = 'stopped'; // at t = 0, nothing recorded
export const MODE_PLAYING = 'playing';
export const MODE_PAUSED = 'paused';

const MAX_FRAME_DT = 0.1;          // clamp long frames (tab in background) so nodes don't jump
const MAX_RECORDED_SECONDS = 600;  // keep at most the last 10 minutes of timeline

let mode = MODE_STOPPED;
let simTime = 0;
let lastRealTime = null;
let frames = [];                   // [{ t, s: { nodeId: { key: value } } }], sorted by t
let droppedBefore = 0;             // earliest time still in the timeline (after trimming)
const listeners = new Set();

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------
export function getSimTime() { return simTime; }
export function getMode() { return mode; }
export function isPlaying() { return mode === MODE_PLAYING; }
export function getRecordedRange() {
    return { start: frames.length ? frames[0].t : 0, end: frames.length ? frames[frames.length - 1].t : 0 };
}

/** Subscribe to transport changes (mode, time, timeline length). Returns an unsubscribe fn. */
export function onTransportChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function notify() { listeners.forEach(fn => { try { fn(); } catch (e) { console.error(e); } }); }

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------
export function play() {
    if (mode === MODE_PLAYING) return;
    if (mode === MODE_STOPPED) {
        frames = [];
        frames.push({ t: 0, s: captureState() }); // the beginning state
    } else if (frames.length && simTime < frames[frames.length - 1].t) {
        // Playing from a scrubbed-back position: the old future is discarded and re-simulated.
        frames.length = indexAtOrBefore(simTime) + 1;
    }
    mode = MODE_PLAYING;
    lastRealTime = null;
    setAudioShouldRun(true);
    notify();
}

export function pause() {
    if (mode !== MODE_PLAYING) return;
    mode = MODE_PAUSED;
    setAudioShouldRun(false);
    notify();
}

export function togglePlay() { isPlaying() ? pause() : play(); }

/** Back to t = 0: time-varying node values return to their starting values, timeline is cleared. */
export function reset() {
    mode = MODE_STOPPED;
    simTime = 0;
    frames = [];
    lastRealTime = null;
    setAudioShouldRun(false);
    nodes.forEach(resetNode);
    triggerEvaluation();
    evaluateCircuitIfDirty();
    nodes.forEach(n => refreshAtCurrentTime(n));
    notify();
}

/** Jump to time t within the recorded timeline (pauses if playing). */
export function seek(t) {
    if (!frames.length) return;
    if (mode === MODE_PLAYING) { mode = MODE_PAUSED; setAudioShouldRun(false); }
    const i = indexAtOrBefore(t);
    const frame = frames[Math.max(0, i)];
    simTime = frame.t;
    restoreState(frame.s);
    triggerEvaluation();
    evaluateCircuitIfDirty();
    nodes.forEach(n => refreshAtCurrentTime(n));
    notify();
}

// ---------------------------------------------------------------------------
// Called by animationEngine every frame
// ---------------------------------------------------------------------------
/** Advances the clock if playing; returns dt in seconds (0 when not playing). */
export function advance(realTimeSeconds) {
    if (mode !== MODE_PLAYING) { lastRealTime = realTimeSeconds; return 0; }
    const dt = lastRealTime === null ? 0 : Math.min(MAX_FRAME_DT, Math.max(0, realTimeSeconds - lastRealTime));
    lastRealTime = realTimeSeconds;
    simTime += dt;
    return dt;
}

/** Records the current time-varying state as a timeline frame (after nodes animated + evaluated). */
export function recordFrame() {
    if (mode !== MODE_PLAYING) return;
    const last = frames[frames.length - 1];
    if (last && last.t === simTime) last.s = captureState();
    else frames.push({ t: simTime, s: captureState() });
    // Trim old frames in chunks so the timeline doesn't grow forever.
    if (frames.length > 1 && simTime - frames[0].t > MAX_RECORDED_SECONDS + 10) {
        const cutoff = simTime - MAX_RECORDED_SECONDS;
        frames = frames.slice(indexAtOrBefore(cutoff));
        droppedBefore = frames[0].t;
    }
    notify();
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------
function captureState() {
    const snapshot = {};
    for (const node of nodes) {
        const keys = node.definition.timeState;
        if (!keys || !keys.length) continue;
        const values = {};
        for (const k of keys) values[k] = node.state[k];
        snapshot[node.id] = JSON.parse(JSON.stringify(values)); // detach from live state
    }
    return snapshot;
}

function restoreState(snapshot) {
    for (const node of nodes) {
        const keys = node.definition.timeState;
        const saved = snapshot[node.id];
        if (!keys || !saved) continue; // nodes added after this point keep their current values
        const partial = {};
        // JSON drops undefined values, so restore every declared key explicitly.
        for (const k of keys) partial[k] = saved[k] === undefined ? undefined : JSON.parse(JSON.stringify(saved[k]));
        node.updateState(partial, { evaluate: false });
    }
}

function resetNode(node) {
    const def = node.definition;
    if (def.timeState && def.timeState.length) {
        const defaults = def.defaultState || {};
        const partial = {};
        for (const k of def.timeState) {
            const v = defaults[k];
            partial[k] = v === undefined ? undefined : JSON.parse(JSON.stringify(v));
        }
        node.updateState(partial, { evaluate: false });
    }
    if (def.onTransportReset) {
        try { def.onTransportReset(node); } catch (e) { console.error(`onTransportReset failed for ${node.type}`, e); }
    }
}

/**
 * Redraw time-based nodes that have no recorded state (e.g. Graph Plotter) at the current simTime
 * without advancing. Nodes with timeState are NOT re-animated: their restored values already are the
 * complete result of that frame, and recomputing could differ (e.g. an envelope at a gate edge).
 */
function refreshAtCurrentTime(node) {
    const def = node.definition;
    if (def.timeBased && def.onAnimate && !(def.timeState && def.timeState.length)) {
        try { def.onAnimate(node, simTime, 0); } catch (e) { console.error(`onAnimate(dt=0) failed for ${node.type}`, e); }
    }
}

function indexAtOrBefore(t) {
    let lo = 0, hi = frames.length - 1, ans = 0;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (frames[mid].t <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
}

/** Call when a node is created so it starts from its beginning values (used for new nodes while stopped). */
export function initNodeForTransport(node) {
    if (mode === MODE_STOPPED) resetNode(node);
}
