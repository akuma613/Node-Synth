// js/editEvents.js — "the user changed the patch" notifications.
//
// Called from user-facing controls (uiBuilder helpers, pill drags, sequencer cells, keyboard node),
// wiring changes and node add/remove. The transport listens so that, like Blender's simulation
// cache, an edit made behind the end of the recorded timeline discards the recording after the
// current time and simulation continues live from there.
// Kept dependency-free so any module can import it without creating import cycles.

const listeners = new Set();

export function onUserEdit(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export function notifyUserEdit(reason = '') {
    listeners.forEach(fn => { try { fn(reason); } catch (e) { console.error(e); } });
}
