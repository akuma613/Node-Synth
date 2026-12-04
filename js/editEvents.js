// js/editEvents.js — "the user changed the patch" notifications.
//
// Called from user-facing controls (uiBuilder helpers, pill drags, sequencer cells, keyboard node),
// wiring changes and node add/remove. The audio engine itself decides what invalidates the simulated
// future (it compares settings and wiring); these notifications are for UI that wants to know a user
// is editing (and for tests).
// Kept dependency-free so any module can import it without creating import cycles.

const listeners = new Set();

export function onUserEdit(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function notifyUserEdit(reason = '') {
    listeners.forEach(fn => { try { fn(reason); } catch (e) { console.error(e); } });
}
