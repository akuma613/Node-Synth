// js/audioManager.js
// Owns the single AudioContext. Audio runs only while the transport is playing
// (transport.js calls setAudioShouldRun). Browsers also require a user gesture before
// audio can start, so while audio *should* run we retry resume() on any gesture.

let audioContext = null;
let audioShouldRun = false;

/** Called by the transport: true while playing, false when paused/stopped. */
export function setAudioShouldRun(run) {
    audioShouldRun = run;
    if (!audioContext) return;
    if (run) resumeAudioContextOnGesture();
    else if (audioContext.state === 'running') audioContext.suspend().catch(() => {});
}

export function initAudioContext() {
    if (audioContext) return audioContext;
    try {
        audioContext = new (window.AudioContext || window.webkitAudioContext)();
    } catch (e) {
        console.error("Web Audio API is not supported", e);
        return null;
    }
    const resumeIfSuspended = () => { resumeAudioContextOnGesture(); };
    for (const evt of ['pointerdown', 'keydown', 'drop', 'touchend']) {
        document.addEventListener(evt, resumeIfSuspended, { capture: true, passive: true });
    }
    if (audioContext.state === 'running' && !audioShouldRun) audioContext.suspend().catch(() => {});
    console.log("AudioContext initialized. State:", audioContext.state);
    return audioContext;
}

export function getAudioContext() {
    return audioContext || initAudioContext();
}

export async function resumeAudioContextOnGesture() {
    if (audioContext && audioShouldRun && audioContext.state === 'suspended') {
        try {
            await audioContext.resume();
        } catch (e) {
            console.error("Error resuming AudioContext:", e);
        }
    }
}

export function isAudioReady() {
    return !!audioContext && audioContext.state === 'running';
}
