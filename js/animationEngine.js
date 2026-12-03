// js/animationEngine.js — one requestAnimationFrame loop for the whole app.
//
// Each frame:
//   1. the transport advances the simulation clock (only while playing),
//   2. time-based nodes (definition.timeBased) animate on simulation time — only while playing,
//      other nodes with onAnimate (visualizers: Audio Out scope, filter graph) animate every frame,
//   3. any pending circuit evaluation runs,
//   4. the transport records a timeline frame (only while playing).
import { nodes } from './nodeManager.js';
import { evaluateCircuitIfDirty } from './evaluationEngine.js';
import * as transport from './transport.js';

let animationFrameId = null;
let lastRealTime = null;

function animationLoop(timestamp) {
    const realTime = timestamp / 1000.0;
    const realDt = lastRealTime === null ? 0 : realTime - lastRealTime;
    lastRealTime = realTime;

    const dt = transport.advance(realTime);
    const playing = transport.isPlaying();
    const simTime = transport.getSimTime();

    for (const node of nodes) {
        const def = node.definition;
        if (!def.onAnimate) continue;
        try {
            if (def.timeBased) {
                if (playing) def.onAnimate(node, simTime, dt);
            } else {
                def.onAnimate(node, realTime, realDt);
            }
        } catch (e) {
            console.error(`onAnimate failed for ${node.type} (${node.id})`, e);
        }
    }

    evaluateCircuitIfDirty();
    transport.recordFrame();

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
