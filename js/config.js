export const DATA_TYPE_BOOLEAN = 'boolean';
export const DATA_TYPE_FLOAT = 'float';
export const DATA_TYPE_SIGNAL = 'signal';
export const DATA_TYPE_GENERIC = 'generic';

export const MAX_FLOAT_VALUE = 1e12;
export const MIN_FLOAT_VALUE = -1e12;
export const ZOOM_SENSITIVITY = 0.05;
export const SCRIPT_PROCESSOR_BUFFER_SIZE = 1024;
export const AUDIO_OUT_FFT_SIZE = 1024;
export const SEQUENCER_MAX_ROWS = 16;
export const SEQUENCER_MAX_COLS = 32;
export const SEQUENCER_DEFAULT_ROWS = 4;
export const SEQUENCER_DEFAULT_COLS = 8;
export const SEQUENCER_DEFAULT_TEMPO = 120;
export const FILTER_GRAPH_POINTS = 100;
export const FILTER_GRAPH_HEIGHT = 60; // << ENSURE THIS IS EXPORTED AS A JS CONSTANT

export const ENVELOPE_DEFAULT_ATTACK = 0.05; // seconds
export const ENVELOPE_DEFAULT_DECAY = 0.1;   // seconds
export const ENVELOPE_DEFAULT_SUSTAIN = 0.7; // level (0-1)
export const ENVELOPE_DEFAULT_RELEASE = 0.5; // seconds
export const ENVELOPE_DEFAULT_DURATION = 0.5; // seconds (total note duration for simple trigger)

export const DRAG_THRESHOLD = 5;
export const MIN_SCALE = 0.2;
export const MAX_SCALE = 3.0;


// Attempt to get colors from CSS variables, with fallbacks
let rootStyle = null;
if (typeof window !== 'undefined' && typeof getComputedStyle === 'function') {
   try {
       rootStyle = getComputedStyle(document.documentElement);
   } catch(e) {
       console.warn("Could not get computed style, using fallback colors.");
   }
}


const getColor = (varName, fallback) => rootStyle ? rootStyle.getPropertyValue(varName).trim() || fallback : fallback;
const getInt = (varName, fallback) => rootStyle ? parseInt(rootStyle.getPropertyValue(varName)) || fallback : fallback;




export const MONOKAI = {
   BG: getColor('--monokai-bg', '#272822'),
   FG: getColor('--monokai-fg', '#F8F8F2'),
   COMMENT: getColor('--monokai-comment', '#75715E'),
   GREEN: getColor('--monokai-green', '#A6E22E'),
   PINK: getColor('--monokai-pink', '#F92672'),
   BLUE: getColor('--monokai-blue', '#66D9EF'),
   ORANGE: getColor('--monokai-orange', '#FD971F'),
   YELLOW: getColor('--monokai-yellow', '#E6DB74'),
   PURPLE: getColor('--monokai-purple', '#AE81FF'),
   // Shades used by visualizers / keyboard / curve editor (previously undefined)
   BG_DARKER: getColor('--monokai-bg-darker', '#1E1F1C'),
   BG_LIGHTER: getColor('--monokai-bg-lighter', '#3E3D32'),
   BG_HIGHLIGHT: getColor('--monokai-bg-highlight', '#32332B'),
   COMMENT_LIGHT: getColor('--monokai-comment-light', '#474842'),
   BLUE_BRIGHT: getColor('--monokai-blue-bright', '#8BE9FD')
};


export const NOTE_FREQUENCIES = { // Semitones from C0
   'C': 0, 'C#': 1, 'DB': 1, 'D': 2, 'D#': 3, 'EB': 3, 'E': 4, 'F': 5,
   'F#': 6, 'GB': 6, 'G': 7, 'G#': 8, 'AB': 8, 'A': 9, 'A#': 10, 'BB': 10, 'B': 11
};
export const A4_PITCH = 440;
export const A4_MIDI_NOTE = 69;


export const GRID_DOT_COLOR = getColor('--grid-dot-color', '#555');
export const GRID_DOT_SIZE = getInt('--grid-dot-size', 1);
export const BASE_GRID_SPACING = getInt('--grid-spacing', 20);


export const NODE_CATEGORIES = {
   GENERAL: "General Logic",
   FLOAT: "Float & Math",
   SIGNAL: "Signal & Audio", // Combined category for simplicity
};
