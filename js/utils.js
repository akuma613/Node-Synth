import { MAX_FLOAT_VALUE, MIN_FLOAT_VALUE, NOTE_FREQUENCIES, A4_PITCH, A4_MIDI_NOTE } from './config.js';
import { nodes } from './nodeManager.js'; // Assuming nodeManager exports 'nodes' array

export function clampFloat(value) {
    if (isNaN(value) || value === null || value === undefined) return 0;
    if (value === Infinity) return MAX_FLOAT_VALUE;
    if (value === -Infinity) return MIN_FLOAT_VALUE;
    return Math.max(MIN_FLOAT_VALUE, Math.min(MAX_FLOAT_VALUE, value));
}

export function noteToFrequency(noteStr) {
    const noteRegex = /^([A-G])([#B]?|FL?AT?|SH?ARP?)(\d)$/i;
    const match = noteStr.toUpperCase().match(noteRegex);

    if (!match) return null;

    let noteNamePart = match[1];
    let accidentalPart = (match[2] || '').replace('FLAT', 'B').replace('SHARP', '#');
    const octavePart = parseInt(match[3]);

    let semitoneOffset = NOTE_FREQUENCIES[noteNamePart];
    if (semitoneOffset === undefined) return null;

    if (accidentalPart === '#') semitoneOffset++;
    else if (accidentalPart === 'B') semitoneOffset--;

    const midiNoteNumber = (octavePart * 12) + semitoneOffset + 12; // C0 as MIDI 12

    if (midiNoteNumber < 0 || midiNoteNumber > 127) return null;

    return A4_PITCH * Math.pow(2, (midiNoteNumber - A4_MIDI_NOTE) / 12);
}

export function getBezierPath(x1, y1, x2, y2, zoom = 1) {
    // control-point reach is in workspace units, so a wire keeps its shape at every zoom level
    const offset = Math.max(25 * zoom, Math.min(120 * zoom, Math.abs(x2 - x1) * 0.45));
    return `M ${x1} ${y1} C ${x1 + offset} ${y1}, ${x2 - offset} ${y2}, ${x2} ${y2}`;
}

export function findNodeById(nodeId) {
    return nodes.find(n => n.id === nodeId);
}

export function findHandleInNode(nodeId, handleId) {
    const node = findNodeById(nodeId);
    if (!node) return null;
    return node.inputs.find(h => h.id === handleId) || node.outputs.find(h => h.id === handleId);
}

// Helper to create simple label div (used by multiple node definitions)
export function createLabelElement(text) {
    const label = document.createElement('div');
    label.textContent = text;
    label.style.fontSize = '0.8em'; // Example styling, can be expanded
    label.style.color = 'var(--text)';
    label.style.marginTop = '3px';
    // label.style.pointerEvents = 'none'; // if it's just a label
    // label.style.userSelect = 'none';
    return label;
}

// Helper: Convert frequency to MIDI note (if not already globally available)
function frequencyToMIDINote2(frequency, a4Pitch = 440, a4Midi = 69) {
    if (frequency <= 0) return null;
    return a4Midi + 12 * Math.log2(frequency / a4Pitch);
}

// Helper: Convert MIDI note to frequency (if not already globally available)
function MIDINoteToFrequency2(midiNote, a4Pitch = 440, a4Midi = 69) {
     return a4Pitch * Math.pow(2, (midiNote - a4Midi) / 12);
}

export function calculateBaseMidiNoteFromFrequency(tonicFrequency) {
    const baseMidi = frequencyToMIDINote2(tonicFrequency);
    if (baseMidi !== null && isFinite(baseMidi)) {
        return Math.round(baseMidi);
    }
    return 60; // Fallback to C4 (MIDI note 60)
}

