// js/sevenSegment.js — draw text as a classic seven-segment (+ decimal point) display, as inline SVG.
// Unlit segments stay faintly visible, like a real LED/LCD read-out. Colours come from CSS (.seg-on / .seg-off).
//
//    aaa
//   f   b
//    ggg
//   e   c
//    ddd  .
const SEGS = {
    0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg',
    '-': 'g', '–': 'g', '—': 'g', e: 'adefg', E: 'adefg', ' ': '', '+': '',
};
const W = 18, H = 36, T = 4, GAP = 0.9, CELL = 26, DOT_CELL = 8, PAD = 2, SKEW = 0.1; // units of the viewBox

// one segment as a hexagon (pointed ends), horizontal or vertical
function hSeg(x0, x1, y) {
    const h = T / 2;
    return `${x0},${y} ${x0 + h},${y - h} ${x1 - h},${y - h} ${x1},${y} ${x1 - h},${y + h} ${x0 + h},${y + h}`;
}
function vSeg(x, y0, y1) {
    const h = T / 2;
    return `${x},${y0} ${x + h},${y0 + h} ${x + h},${y1 - h} ${x},${y1} ${x - h},${y1 - h} ${x - h},${y0 + h}`;
}
function digitShapes(ox) {
    const l = ox + PAD + T / 2, r = ox + PAD + W - T / 2, t = PAD + T / 2, m = PAD + H / 2, b = PAD + H - T / 2;
    return {
        a: hSeg(l + GAP, r - GAP, t), g: hSeg(l + GAP, r - GAP, m), d: hSeg(l + GAP, r - GAP, b),
        f: vSeg(l, t + GAP, m - GAP), b: vSeg(r, t + GAP, m - GAP), e: vSeg(l, m + GAP, b - GAP), c: vSeg(r, m + GAP, b - GAP),
    };
}

/** The SVG markup for `text` (digits, '-', '.', 'e'; anything else is a blank cell). */
export function sevenSegmentSVG(text) {
    let x = 0, body = '';
    for (const ch of String(text)) {
        if (ch === '.' || ch === ',') {
            body += `<circle class="seg-on" cx="${x + DOT_CELL / 2 - 1}" cy="${PAD + H - T / 2}" r="${T * 0.62}"/>`;
            x += DOT_CELL;
            continue;
        }
        const on = SEGS[ch] ?? '';
        const shapes = digitShapes(x);
        for (const [k, pts] of Object.entries(shapes)) body += `<polygon class="${on.includes(k) ? 'seg-on' : 'seg-off'}" points="${pts}"/>`;
        x += CELL;
    }
    const w = Math.max(1, x - (CELL - W - PAD * 2)) + H * SKEW, h = H + PAD * 2;
    return `<svg class="seg-display" viewBox="0 0 ${w.toFixed(1)} ${h}" preserveAspectRatio="xMinYMid meet" aria-hidden="true">`
        + `<g transform="translate(${(H * SKEW).toFixed(2)} 0) skewX(${-Math.atan(SKEW) * 180 / Math.PI})">${body}</g></svg>`;
}

/** Studio design with the seven-segment numerals option (the default). */
export function segmentsWanted() {
    const r = document.documentElement;
    return r.dataset.skin === 'studio' && r.dataset.numerals !== 'sans';
}

/** Show `text` in `el` as segments (re-renders only when the text changes). */
export function renderSegments(el, text) {
    if (el._segText === text && el.querySelector('svg.seg-display')) return;
    el._segText = text;
    el.innerHTML = sevenSegmentSVG(text);
    el.setAttribute('aria-label', text);
    el.title = text;
}
