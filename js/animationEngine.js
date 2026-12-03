// js/animationEngine.js — one requestAnimationFrame loop for the whole app.
//
// Each display frame:
//   1. visualizers (onAnimate without timeBased: Audio Out scope, filter graph) animate on real time;
//   2. while playing behind the end of the recorded cache, the transport REPLAYS (restores the frame);
//   3. otherwise, while playing, the simulation runs in fixed steps of transport.SIM_STEP (several per
//      frame if frames are slow): time-based nodes animate, the circuit evaluates, observers sample,
//      and the step is recorded;
//   4. when not simulating, pending evaluations (user edits) still run.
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

    // Visualizers (not time-based) animate once per display frame on real time.
    for (const node of nodes) {
        const def = node.definition;
        if (!def.onAnimate || def.timeBased) continue;
        try { def.onAnimate(node, realTime, realDt); }
        catch (e) { console.error(`onAnimate failed for ${node.type} (${node.id})`, e); }
    }

    if (frame.playing && !frame.replay && frame.steps > 0) {
        // Live simulation in fixed steps. Simulating nodes animate, the circuit evaluates, then observers
        // (time-based nodes with no recorded state, e.g. Graph Plotter) sample this step's values.
        const simulators = [], observers = [];
        for (const node of nodes) {
            const def = node.definition;
            if (!def.timeBased || !def.onAnimate) continue;
            (transport.isUnrecordedTimeNode(def) ? observers : simulators).push(node);
        }
        for (let i = 0; i < frame.steps; i++) {
            const simTime = transport.stepClock();
            for (const node of simulators) {
                try { node.definition.onAnimate(node, simTime, transport.SIM_STEP); }
                catch (e) { console.error(`onAnimate failed for ${node.type} (${node.id})`, e); }
            }
            evaluateCircuitIfDirty();
            for (const node of observers) {
                try { node.definition.onAnimate(node, simTime, transport.SIM_STEP); }
                catch (e) { console.error(`onAnimate failed for ${node.type} (${node.id})`, e); }
            }
            transport.recordStep();
        }
    } else {
        evaluateCircuitIfDirty(); // user edits while paused/stopped, replayed frames
    }
    transport.endFrame();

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
