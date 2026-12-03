// js/transport.js
// Simulation transport, modelled on Blender's timeline + simulation cache:
//
//   * One simulation clock (seconds). Play / Pause / Reset.
//   * While the clock moves beyond anything simulated before, nodes are simulated LIVE and every frame
//     of their time-varying state is recorded into the cache.
//   * The timeline's scale is 0 .. the furthest time ever reached ("maxReached"). It stretches as a run
//     goes further and is kept when rewinding. Only Reset clears it.
//   * Scrubbing / rewinding restores recorded frames. Pressing Play at an earlier point REPLAYS the cache
//     (the playhead moves forward through already-simulated time); on reaching the end of the cache the
//     simulation continues live.
//   * Editing the patch (a control, a wire, adding/removing nodes) while behind the end of the cache
//     discards the cache after the current time; simulation continues live from there. maxReached
//     (the scale) is kept, so the discarded span shows as "stale" on the timeline.
//
// How nodes take part (optional fields on a node definition):
//   timeBased: true            -> onAnimate(node, simTime, dt) runs while live-playing, once per fixed
//                                 SIM_STEP (dt = SIM_STEP), on the shared clock.
//   timeState: ['key', ...]    -> state keys that change over time: recorded per frame, restored on
//                                 scrub/replay, reset to defaultState on Reset. Other keys (settings) are
//                                 left as the user set them.
//   onTransportReset(node)     -> extra work on Reset (roll new random values, apply offset, ...).
// timeBased nodes WITHOUT timeState (e.g. Graph Plotter) are also animated during replay so they redraw.
// Use getSimTime() for "now" outside onAnimate.

import { nodes } from './nodeManager.js';
import { triggerEvaluation, evaluateCircuitIfDirty } from './evaluationEngine.js';
import { setAudioShouldRun } from './audioManager.js';
import { onUserEdit } from './editEvents.js';

export const MODE_STOPPED = 'stopped'; // at t = 0, nothing recorded
export const MODE_PLAYING = 'playing';
export const MODE_PAUSED = 'paused';

const MAX_FRAME_DT = 0.1;          // clamp long frames (background tab) so nodes don't jump
// The simulation advances in fixed steps, independent of the display's frame rate: a slow or uneven
// frame runs several steps, so recorded data is evenly and finely sampled (smooth plots) and a run gives
// the same results on any machine.
export const SIM_STEP = 1 / 120;
const MAX_STEPS_PER_FRAME = Math.ceil(MAX_FRAME_DT / SIM_STEP);
const MAX_RECORDED_SECONDS = 600;  // cache keeps at most the last 10 minutes
export const MIN_VIEW_SECONDS = 5; // the timeline always shows at least this much

let mode = MODE_STOPPED;
let simTime = 0;
let maxReached = 0;                // furthest simTime since Reset (timeline scale)
let lastRealTime = null;
let accumulator = 0;               // real time not yet simulated (less than one SIM_STEP)
let frames = [];                   // cache: [{ t, s: { nodeId: { key: value } } }], sorted by t
const listeners = new Set();

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------
export function getSimTime() { return simTime; }
export function getMode() { return mode; }
export function isPlaying() { return mode === MODE_PLAYING; }
export function getCacheRange() {
    return { start: frames.length ? frames[0].t : 0, end: frames.length ? frames[frames.length - 1].t : 0 };
}
/** Everything the timeline UI needs. viewEnd is the right edge of the timeline's scale. */
export function getTimelineInfo() {
    const { start, end } = getCacheRange();
    return { mode, simTime, cacheStart: start, cacheEnd: end, maxReached,
             viewEnd: Math.max(MIN_VIEW_SECONDS, maxReached), replaying: isReplaying() };
}
/** True while playing back recorded frames (behind the end of the cache). */
export function isReplaying() {
    return mode === MODE_PLAYING && frames.length > 0 && simTime < frames[frames.length - 1].t - TIME_EPS;
}

/** Subscribe to transport changes (mode, time, cache). Returns an unsubscribe fn. */
export function onTransportChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function notify() { listeners.forEach(fn => { try { fn(); } catch (e) { console.error(e); } }); }

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------
export function play() {
    if (mode === MODE_PLAYING) return;
    if (mode === MODE_STOPPED) {
        frames = [{ t: 0, s: captureState() }]; // the beginning state
        maxReached = 0;
    }
    mode = MODE_PLAYING;
    lastRealTime = null;
    accumulator = 0;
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

/** Back to t = 0: time-varying values return to their starting values, cache and scale are cleared. */
export function reset() {
    mode = MODE_STOPPED;
    simTime = 0;
    maxReached = 0;
    frames = [];
    lastRealTime = null;
    accumulator = 0;
    setAudioShouldRun(false);
    nodes.forEach(resetNode);
    triggerEvaluation();
    evaluateCircuitIfDirty();
    nodes.forEach(n => redrawUnrecordedNode(n, 0));
    notify();
}

/** Move the playhead to time t (clamped to the cache). Keeps playing if playing, like Blender. */
export function seek(t) {
    if (!frames.length) return;
    const { start, end } = getCacheRange();
    const target = Math.max(start, Math.min(end, t));
    simTime = target;
    lastRealTime = null;
    accumulator = 0;
    restoreFrame(frames[indexAtOrBefore(target)]);
    notify();
}

/** Step to the previous/next recorded frame (dir = -1 / +1). Pauses first. */
export function stepFrame(dir) {
    if (!frames.length) return;
    pause();
    const i = indexAtOrBefore(simTime);
    const j = dir < 0 ? (frames[i].t < simTime ? i : i - 1) : i + 1;
    seek(frames[Math.max(0, Math.min(frames.length - 1, j))].t);
}
export function jumpToStart() { if (frames.length) seek(frames[0].t); }
export function jumpToEnd() { if (frames.length) seek(frames[frames.length - 1].t); }

// ---------------------------------------------------------------------------
// Called by animationEngine every frame
// ---------------------------------------------------------------------------
/**
 * Called once per animation frame. Decides how the frame is produced:
 *   { playing: false }                 -> nothing advances
 *   { playing, replay: true }          -> behind the end of the cache: the clock moved by real time and the
 *                                         recorded state for simTime has been restored; don't simulate
 *   { playing, replay: false, steps }  -> simulate `steps` fixed steps of SIM_STEP: for each, call stepClock(),
 *                                         animate + evaluate, then recordStep()
 */
export function beginFrame(realTimeSeconds) {
    if (mode !== MODE_PLAYING) { lastRealTime = realTimeSeconds; return { playing: false, replay: false, steps: 0, simTime }; }
    const realDt = lastRealTime === null ? 0 : Math.min(MAX_FRAME_DT, Math.max(0, realTimeSeconds - lastRealTime));
    lastRealTime = realTimeSeconds;

    const cacheEnd = frames.length ? frames[frames.length - 1].t : 0;
    if (simTime < cacheEnd - TIME_EPS) {
        if (simTime + realDt < cacheEnd - TIME_EPS) {
            simTime += realDt;
            restoreFrame(frames[indexAtOrBefore(simTime)]);
            return { playing: true, replay: true, steps: 0, simTime };
        }
        // Crossing the end of the cache: continue live from the last recorded state.
        accumulator = simTime + realDt - cacheEnd;
        simTime = cacheEnd;
        restoreFrame(frames[frames.length - 1]);
    } else {
        accumulator += realDt;
    }
    let steps = Math.floor(accumulator / SIM_STEP + 1e-9);
    if (steps > MAX_STEPS_PER_FRAME) { steps = MAX_STEPS_PER_FRAME; accumulator = 0; }
    else accumulator = Math.max(0, accumulator - steps * SIM_STEP);
    return { playing: true, replay: false, steps, simTime };
}

/** Advances the simulation clock by one fixed step (live simulation only). Returns the new simTime. */
export function stepClock() {
    simTime += SIM_STEP;
    return simTime;
}

/** Records the current time-varying state as a cache frame (after a step was animated + evaluated). */
export function recordStep() {
    if (mode !== MODE_PLAYING) return;
    const last = frames[frames.length - 1];
    if (last && last.t >= simTime) last.s = captureState();
    else frames.push({ t: simTime, s: captureState() });
    if (simTime > maxReached) maxReached = simTime;
    // Trim old frames in chunks so the cache doesn't grow forever.
    if (frames.length > 1 && simTime - frames[0].t > MAX_RECORDED_SECONDS + 10) {
        frames = frames.slice(indexAtOrBefore(simTime - MAX_RECORDED_SECONDS));
    }
}

/** End of an animation frame: tell the UI. */
export function endFrame() {
    if (mode === MODE_PLAYING) notify();
}

// ---------------------------------------------------------------------------
// Edits invalidate the cache after the current time (Blender-style)
// ---------------------------------------------------------------------------
onUserEdit(() => {
    if (!frames.length) return;
    const end = frames[frames.length - 1].t;
    if (simTime >= end - TIME_EPS) return; // already at the live edge: nothing to invalidate
    const i = indexAtOrBefore(simTime);
    frames.length = i + 1;
    // Continue exactly from the kept frame so the new run is consistent with the recording before it.
    simTime = frames[i].t;
    lastRealTime = null;
    accumulator = 0;
    notify();
});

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

function restoreFrame(frame) {
    const snapshot = frame.s;
    for (const node of nodes) {
        const keys = node.definition.timeState;
        const saved = snapshot[node.id];
        if (!keys || !saved) continue; // nodes added after this point keep their current values
        const partial = {};
        // JSON drops undefined values, so restore every declared key explicitly.
        for (const k of keys) partial[k] = saved[k] === undefined ? undefined : JSON.parse(JSON.stringify(saved[k]));
        node.updateState(partial, { evaluate: false });
    }
    triggerEvaluation();
    evaluateCircuitIfDirty();
    nodes.forEach(n => redrawUnrecordedNode(n, 0));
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
 * Time-based nodes with no recorded state (e.g. Graph Plotter) are animated at the current simTime even
 * during replay/scrub so they redraw. Nodes with timeState are NOT re-animated there: their restored
 * values already are the complete result of that frame, and recomputing could differ (e.g. an envelope
 * at a gate edge).
 */
export function isUnrecordedTimeNode(def) {
    return !!(def.timeBased && def.onAnimate && !(def.timeState && def.timeState.length));
}
function redrawUnrecordedNode(node, dt) {
    const def = node.definition;
    if (!isUnrecordedTimeNode(def)) return;
    try { def.onAnimate(node, simTime, dt); } catch (e) { console.error(`onAnimate failed for ${node.type}`, e); }
}

const TIME_EPS = 1e-6; // step times are sums of SIM_STEP and carry tiny float error (5.000000000000038)

function indexAtOrBefore(t) {
    let lo = 0, hi = frames.length - 1, ans = 0;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (frames[mid].t <= t + TIME_EPS) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
}

/** Called when a node is created: while stopped it starts at its beginning values. */
export function initNodeForTransport(node) {
    if (mode === MODE_STOPPED) resetNode(node);
}
