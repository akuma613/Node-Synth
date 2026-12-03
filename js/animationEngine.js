// js/animationEngine.js — one requestAnimationFrame loop for the whole app.
//
// Each frame:
//   1. the transport advances the simulation clock (only while playing). Behind the end of the
//      recorded cache it REPLAYS (restores the recorded frame); otherwise the frame is simulated live,
//   2. live: time-based nodes (definition.timeBased) animate on simulation time (nodes that only observe,
//      i.e. timeBased without timeState such as Graph Plotter, run after evaluation in step 3);
//      always: other nodes with onAnimate (visualizers: Audio Out scope, filter graph) animate on real time,
//   3. any pending circuit evaluation runs,
//   4. the transport records the frame (live only).
import { nodes } from './nodeManager.js';
import { evaluateCircuitIfDirty } from './evaluationEngine.js';
import * as transport from './transport.js';

let animationFrameId = null;
let lastRealTime = null;

function animationLoop(timestamp) {
    const realTime = timestamp / 1000.0;
    const realDt = lastRealTime === null ? 0 : realTime - lastRealTime;
    lastRealTime = realTime;

    const frame = transport.beginFrame(realTime);
    const simulateLive = frame.playing && !frame.replay;

    const observers = []; // time-based nodes with no recorded state (e.g. Graph Plotter): they observe values
    for (const node of nodes) {
        const def = node.definition;
        if (!def.onAnimate) continue;
        try {
            if (def.timeBased) {
                if (!simulateLive) continue;
                if (transport.isUnrecordedTimeNode(def)) observers.push(node);
                else def.onAnimate(node, frame.simTime, frame.dt);
            } else {
                def.onAnimate(node, realTime, realDt);
            }
        } catch (e) {
            console.error(`onAnimate failed for ${node.type} (${node.id})`, e);
        }
    }

    evaluateCircuitIfDirty();
    // Observers sample AFTER evaluation so they see this frame's values (not last frame's).
    for (const node of observers) {
        try { node.definition.onAnimate(node, frame.simTime, frame.dt); }
        catch (e) { console.error(`onAnimate failed for ${node.type} (${node.id})`, e); }
    }
    transport.endFrame(frame);

    animationFrameId = requestAnimationFrame(animationLoop);
}

export function startAnimationLoop() {
    if (animationFrameId) cancelAnimationFrame(animationFrameId);
    lastRealTime = null;
    animationFrameId = requestAnimationFrame(animationLoop);
}

export function stopAnimationLoop() {
    if (animationFrameId) {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
    }
}
