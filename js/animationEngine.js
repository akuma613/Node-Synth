// js/animationEngine.js — one requestAnimationFrame loop for the UI.
//
// The simulation itself runs in the audio engine (js/dsp/engine.worklet.js). Each display frame:
//   1. telemetry received since the last frame is handed to nodes (def.onTelemetry(node, tels)), so
//      plots can append the fine-grained series and displays can show the latest values;
//   2. every node's display and handle states are refreshed from the latest values;
//   3. boolean-coloured wires update;
//   4. real-time visualizers (def.onAnimate(node, realTime, dt)) redraw.
import { nodes } from './nodeManager.js';
import { connections, updateConnectionStyle } from './connectionManager.js';
import * as engine from './engineClient.js';

let animationFrameId = null;
let lastRealTime = null;

function animationLoop(timestamp) {
    const realTime = timestamp / 1000.0;
    const realDt = lastRealTime === null ? 0 : realTime - lastRealTime;
    lastRealTime = realTime;

    const tels = engine.takeFrameTelemetry();
    if (tels.length) {
        for (const node of nodes) {
            try {
                node.definition.onTelemetry?.(node, tels);
                node.updateDisplay();
            } catch (e) { console.error(`telemetry update failed for ${node.type} (${node.id})`, e); }
        }
        for (const c of connections) if (c.dataType === 'boolean') updateConnectionStyle(c);
    }
    for (const node of nodes) {
        const def = node.definition;
        if (!def.onAnimate) continue;
        try { def.onAnimate(node, realTime, realDt); }
        catch (e) { console.error(`onAnimate failed for ${node.type} (${node.id})`, e); }
    }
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
