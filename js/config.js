export const DATA_TYPE_BOOLEAN = 'boolean';
export const DATA_TYPE_FLOAT = 'float';
export const DATA_TYPE_SIGNAL = 'signal';
export const DATA_TYPE_GENERIC = 'generic';
export const DATA_TYPE_VECTOR = 'vector'; // a list of floats (up to 32) in one wire

export const MAX_FLOAT_VALUE = 1e12;
export const MIN_FLOAT_VALUE = -1e12;
export const ZOOM_SENSITIVITY = 0.05;
export const SEQUENCER_MAX_ROWS = 16;
export const SEQUENCER_MAX_COLS = 32;
export const SEQUENCER_DEFAULT_ROWS = 4;
export const SEQUENCER_DEFAULT_COLS = 8;
export const SEQUENCER_DEFAULT_TEMPO = 120;

export const ENVELOPE_DEFAULT_ATTACK = 0.05; // seconds
export const ENVELOPE_DEFAULT_DECAY = 0.1;   // seconds
export const ENVELOPE_DEFAULT_SUSTAIN = 0.7; // level (0-1)
export const ENVELOPE_DEFAULT_RELEASE = 0.5; // seconds
export const ENVELOPE_DEFAULT_DURATION = 0.5; // seconds (total note duration for simple trigger)

export const DRAG_THRESHOLD = 5;
export const MIN_SCALE = 0.2;
export const MAX_SCALE = 3.0;


// --- Theme colours for JS (canvas drawing and the few inline styles) ---
// Values come from the active theme's CSS custom properties (see style.css / theme.js).
// MONOKAI is kept as the name for compatibility; its keys map onto role-based tokens and the
// object is updated IN PLACE by refreshThemeColors(), so code that reads MONOKAI.X at draw time
// always gets the current theme.
// Canvases are "screens": they read --screen-* tokens, which equal the surface tokens in the Classic design and
// can differ in Studio (a light device body with black screens).
const THEME_TOKENS = {
   VECTOR: ['--type-vector', '#fd971f'],
   BG: ['--screen-bg', '#1e1f1a'],        // canvas/graph backgrounds; also text on coloured badges
   FG: ['--screen-fg', '#f8f8f2'],
   COMMENT: ['--screen-dim', '#a59f85'],   // dim lines, ticks, secondary text
   GREEN: ['--c-green', '#a6e22e'],
   PINK: ['--c-red', '#f92672'],
   BLUE: ['--c-blue', '#66d9ef'],
   ORANGE: ['--c-orange', '#fd971f'],
   YELLOW: ['--c-yellow', '#e6db74'],
   PURPLE: ['--c-purple', '#ae81ff'],
   BG_DARKER: ['--screen-bg', '#1e1f1a'],
   BG_LIGHTER: ['--screen-line', '#44453d'],
   BG_HIGHLIGHT: ['--screen-bg', '#1e1f1a'],
   COMMENT_LIGHT: ['--screen-line', '#57584f'],
   BLUE_BRIGHT: ['--c-blue', '#66d9ef'],
   // Role names (preferred for new code)
   TEXT: ['--screen-fg', '#f8f8f2'],
   TEXT_DIM: ['--screen-dim', '#a59f85'],
   BORDER: ['--screen-line', '#57584f'],
   SURFACE: ['--screen-raise', '#34352e'],
   CONTROL: ['--screen-line', '#44453d'],
   ACCENT: ['--accent', '#fd971f'],
   ON_ACCENT: ['--on-accent', '#1e1f1a'],
};

export const MONOKAI = {};

export function refreshThemeColors() {
   let style = null;
   try { style = getComputedStyle(document.documentElement); } catch (_) { /* no DOM */ }
   for (const [key, [cssVar, fallback]] of Object.entries(THEME_TOKENS)) {
       MONOKAI[key] = (style && style.getPropertyValue(cssVar).trim()) || fallback;
   }
}
refreshThemeColors();

export const NOTE_FREQUENCIES = { // Semitones from C0
   'C': 0, 'C#': 1, 'DB': 1, 'D': 2, 'D#': 3, 'EB': 3, 'E': 4, 'F': 5,
   'F#': 6, 'GB': 6, 'G': 7, 'G#': 8, 'AB': 8, 'A': 9, 'A#': 10, 'BB': 10, 'B': 11
};
export const A4_PITCH = 440;
export const A4_MIDI_NOTE = 69;


export const GRID_DOT_COLOR = 'var(--grid-dot)'; // resolved by CSS, so it follows the theme
export const GRID_DOT_SIZE = 1;
export const BASE_GRID_SPACING = 20;


// Palette groups. Every port carries the same kind of value (a number per audio sample); the
// category only groups nodes and colours their header stripe.
export const NODE_CATEGORIES = {
   SOURCE: 'Sources',
   CONTROL: 'Control & Time',
   MATH: 'Math & Logic',
   EFFECT: 'Effects',
   MIX: 'Mix & Output',
   FLOW: 'Flow & Routing',
   GROUP: 'Groups',
};
export const CATEGORY_ORDER = [NODE_CATEGORIES.SOURCE, NODE_CATEGORIES.CONTROL, NODE_CATEGORIES.MATH,
   NODE_CATEGORIES.EFFECT, NODE_CATEGORIES.MIX, NODE_CATEGORIES.FLOW];
const CATEGORY_SLUGS = { Sources: 'source', 'Control & Time': 'control', 'Math & Logic': 'math',
   Effects: 'effect', 'Mix & Output': 'mix', 'Flow & Routing': 'flow', Groups: 'group' };

/** 'Effects' -> 'effect' etc., used as data-category for colour-coding in CSS. */
export function categorySlug(category) { return CATEGORY_SLUGS[category] || 'math'; }
