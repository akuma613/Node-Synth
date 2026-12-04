// js/theme.js — colour themes.
//
// Each theme is a set of CSS custom properties defined in style.css under
// :root[data-theme="<id>"]. Everything in the UI uses those role-based tokens
// (--bg, --surface, --control, --text, --accent, --type-float, ...). Canvas drawing reads the
// same tokens through the MONOKAI object in config.js, refreshed here on every switch.
// index.html applies the saved theme before the page renders, so there is no flash.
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
const STORAGE_KEY = 'node-synth-theme';
const listeners = new Set();

export function getTheme() {
    return document.documentElement.dataset.theme || THEMES[0].id;
}

export function setTheme(id) {
    if (!THEMES.some(t => t.id === id)) id = THEMES[0].id;
    document.documentElement.dataset.theme = id;
    try { localStorage.setItem(STORAGE_KEY, id); } catch (_) { /* storage unavailable: theme still applies */ }
    refreshThemeColors();
    listeners.forEach(fn => { try { fn(id); } catch (e) { console.error(e); } });
}

/** Called after a theme switch so canvases / inline colours can repaint. */
export function onThemeChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
