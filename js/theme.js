// js/theme.js — designs and colour themes.
//
// Two designs ("skins"), chosen in the palette footer:
//   Classic — the original look; its colour themes are sets of CSS custom properties in style.css under
//             :root[data-theme="<id>"].
//   Studio  — studio.css, active when <html data-skin="studio">: analogue-device shapes, a light or dark body,
//             one bold accent colour and a choice of seven-segment or light sans numerals.
// Everything is attributes on <html> (data-skin, data-theme, data-accent, data-numerals), saved in localStorage
// and applied by index.html before the first paint. Canvas drawing reads the same tokens through the MONOKAI
// object in config.js, refreshed here on every change.
import { refreshThemeColors } from './config.js';

export const THEMES = [
    { id: 'monokai', label: 'Monokai' },
    { id: 'midnight', label: 'Midnight' },
    { id: 'daylight', label: 'Daylight' },
    { id: 'dracula', label: 'Dracula' },
    { id: 'nord', label: 'Nord' },
    { id: 'solarized', label: 'Solarized Dark' },
    { id: 'synthwave', label: 'Synthwave' },
    { id: 'paper', label: 'Paper' },
];
export const STUDIO_VARIANTS = [{ id: 'studio-light', label: 'Light' }, { id: 'studio-dark', label: 'Dark' }];
export const ACCENTS = [
    { id: 'orange', label: 'Orange', color: '#ff5b1f' },
    { id: 'red', label: 'Red', color: '#ff2d2d' },
    { id: 'yellow', label: 'Yellow', color: '#ffc21a' },
    { id: 'green', label: 'Green', color: '#1fd17a' },
    { id: 'blue', label: 'Blue', color: '#2f7bff' },
];
export const NUMERALS = [{ id: 'segments', label: '7-seg' }, { id: 'sans', label: 'Sans' }];

const KEYS = { skin: 'node-synth-skin', theme: 'node-synth-theme', variant: 'node-synth-studio', accent: 'node-synth-accent', numerals: 'node-synth-numerals' };
const DEFAULTS = { skin: 'studio', theme: THEMES[0].id, variant: 'studio-light', accent: 'orange', numerals: 'segments' };
const root = document.documentElement;
const listeners = new Set();
const load = (k) => {
    let v; try { v = localStorage.getItem(KEYS[k]) || DEFAULTS[k]; } catch (_) { v = DEFAULTS[k]; }
    return k === 'numerals' && v === 'dots' ? 'segments' : v; // the old dot-matrix choice became seven-segment
};
const save = (k, v) => { try { localStorage.setItem(KEYS[k], v); } catch (_) { /* storage unavailable: still applies */ } };

export function getSkin() { return root.dataset.skin === 'studio' ? 'studio' : 'classic'; }
export function getTheme() { return root.dataset.theme || THEMES[0].id; }
export function getClassicTheme() { const t = load('theme'); return THEMES.some((x) => x.id === t) ? t : THEMES[0].id; }
export function getStudioVariant() { const v = load('variant'); return STUDIO_VARIANTS.some((x) => x.id === v) ? v : DEFAULTS.variant; }
export function getAccent() { return root.dataset.accent || load('accent'); }
export function getNumerals() { return root.dataset.numerals || load('numerals'); }

function apply() {
    const studio = getSkin() === 'studio';
    root.dataset.theme = studio ? getStudioVariant() : getClassicTheme();
    root.dataset.accent = load('accent');
    root.dataset.numerals = load('numerals');
    refreshThemeColors();
    listeners.forEach((fn) => { try { fn(root.dataset.theme); } catch (e) { console.error(e); } });
}

/** 'studio' or 'classic'. */
export function setSkin(skin) {
    skin = skin === 'classic' ? 'classic' : 'studio';
    root.dataset.skin = skin;
    save('skin', skin);
    apply();
}

/** A Classic theme id switches to the Classic design with that theme; a Studio variant id to Studio. */
export function setTheme(id) {
    if (STUDIO_VARIANTS.some((v) => v.id === id)) { save('variant', id); setSkin('studio'); return; }
    if (!THEMES.some((t) => t.id === id)) id = THEMES[0].id;
    save('theme', id);
    setSkin('classic');
}
export function setAccent(id) { if (ACCENTS.some((a) => a.id === id)) { save('accent', id); apply(); } }
export function setNumerals(id) { if (NUMERALS.some((n) => n.id === id)) { save('numerals', id); apply(); } }

/** Called after any design/theme change so canvases / inline colours can repaint. */
export function onThemeChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
