// js/audioManager.js
// Owns the single AudioContext. The engine (an AudioWorklet) runs continuously and outputs silence
// while the transport is paused, so the patch can still be evaluated (values shown on nodes) while
// paused. Browsers only let audio start after a user gesture, so resume() is retried on any gesture.

let audioContext = null;

export function initAudioContext() {
    if (audioContext) return audioContext;
    try {
        audioContext = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    } catch (e) {
        console.error("Web Audio API is not supported", e);
        return null;
    }
    const resume = () => { resumeAudioContext(); };
    for (const evt of ['pointerdown', 'keydown', 'drop', 'touchend']) {
        document.addEventListener(evt, resume, { capture: true, passive: true });
    }
    return audioContext;
}

export function getAudioContext() {
    return audioContext || initAudioContext();
}

export async function resumeAudioContext() {
    if (audioContext && audioContext.state === 'suspended') {
        try { await audioContext.resume(); } catch (e) { console.error("Error resuming AudioContext:", e); }
    }
}

export function isAudioReady() {
    return !!audioContext && audioContext.state === 'running';
}
