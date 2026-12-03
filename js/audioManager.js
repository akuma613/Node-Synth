// js/audioManager.js
// Owns the single AudioContext. Browsers start it 'suspended' until a user gesture,
// so we resume it on any pointer/key/drop interaction for as long as it is suspended
// (it can also be suspended again later, e.g. by the OS on mobile).

let audioContext = null;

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
    console.log("AudioContext initialized. State:", audioContext.state);
    return audioContext;
}

export function getAudioContext() {
    return audioContext || initAudioContext();
}

export async function resumeAudioContextOnGesture() {
    if (audioContext && audioContext.state === 'suspended') {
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
