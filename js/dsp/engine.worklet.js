// js/dsp/engine.worklet.js
// ---------------------------------------------------------------------------------------------------
// The Node-Synth engine: ONE per-sample simulation for every node. A wire carries a plain number that
// is updated every audio sample, like a voltage on a patch cable. An LFO, a sequencer gate and an
// oscillator are all the same kind of signal, so anything can be plugged into anything.
//
// It runs inside an AudioWorklet (registered as 'node-synth-engine'), and can also be imported as a plain
// ES module (tests, and the main thread reuses the filter/EQ maths for response graphs).
//
// Per sample, nodes run in dependency order. Each input reads the value its wire carries (several wires
// into one input are summed); an unwired input uses the node's parameter value (smoothed for audio
// parameters so knob moves don't click). A wire that closes a loop reads the previous sample's value,
// so feedback patches work (one-sample delay).
//
// Transport (Blender-like timeline): the engine owns simulation time. While playing at the front of what
// has been simulated, it stores snapshots of every node's state (every 0.1 s, thinned to stay within a
// memory budget). Seeking restores the nearest snapshot and silently re-simulates to the exact sample;
// runs are deterministic (seeded random numbers), so replaying gives the same result. Changing the patch
// discards the snapshots after the current time. Reset clears everything and reseeds.
//
// Kernel interface (one entry in KERNELS per node type):
//   ins:    input port keys (order = index into `i` in tick)
//   outs:   output port keys (order = index into `o` in tick)
//   vecIns: input keys that are vectors: nd.vi[j] is a view [length, v0, v1, ...] for input j (scalar wires
//           arrive as 1-item vectors, several wires are summed lane by lane); i[j] holds the first item
//   vecOuts: output keys that are vectors (listed last in outs): write nd.vo[k] (k = index in vecOuts) with
//           vecWrite(view, values, n). A vector wired into a scalar input carries its first item.
//   params: settings keys read from nd.p that change behaviour (changes invalidate the future)
//   smooth: input keys whose unwired parameter value is smoothed (audio-rate parameters)
//   defaults: fallback values for unwired inputs with no parameter value
//   init(nd, c)            -> state object (numbers, typed arrays, arrays of those; keys starting with
//                             '$' are shared, not copied into snapshots — append-only buffers / scopes)
//   prep(nd, c)            -> optional: derive caches in nd.c from nd.p (called on build + param change)
//   tick(st, i, o, nd, c)  -> compute one sample
//   report(st, nd, c)      -> optional: small object sent to the UI with telemetry (~60 Hz)
// nd = { id, type, p (params), c (cache), conn (Uint8Array: input wired?) }, c = engine context.
// ---------------------------------------------------------------------------------------------------

const TAU = Math.PI * 2;
/** Vector ports carry up to VEC_MAX floats: [length, v0, v1, ...] (a view of 1 + VEC_MAX numbers). */
export const VEC_MAX = 32;
/** Write n values (from arr) into vector view v; lanes past n are zeroed. */
function vecWrite(v, arr, n) {
    const prev = v[0] | 0;
    for (let k = 0; k < n; k++) v[1 + k] = arr[k];
    for (let k = n; k < prev; k++) v[1 + k] = 0;
    v[0] = n;
}
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const hi = (x) => x >= 0.5; // logic threshold
export const dbToLin = (d) => Math.pow(10, d / 20);
export const midiToFreq = (m) => 440 * Math.pow(2, (m - 69) / 12);
export const freqToMidi = (f) => 69 + 12 * Math.log2(f / 440);

function hashStr(s) {
    let h = 2166136261;
    for (let k = 0; k < s.length; k++) h = Math.imul(h ^ s.charCodeAt(k), 16777619);
    return h >>> 0;
}
/** xorshift32 on st.rng -> [0, 1). Deterministic per node and per run. */
function rnd(st) {
    let x = st.rng | 0;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    st.rng = x >>> 0;
    return (x >>> 0) / 4294967296;
}
function seedFor(nd, c) { return (hashStr(String(nd.id)) ^ Math.imul(c.seed + 1, 2654435761)) >>> 0 || 1; }

// Deep copy of a kernel state (typed arrays copied; '$' keys shared).
function cloneSt(v) {
    if (v === null || typeof v !== 'object') return v;
    if (ArrayBuffer.isView(v)) return v.slice();
    if (Array.isArray(v)) return v.map(cloneSt);
    const out = {};
    for (const k in v) out[k] = k.charCodeAt(0) === 36 ? v[k] : cloneSt(v[k]);
    return out;
}
function sizeOf(v) {
    if (v === null || typeof v !== 'object') return 8;
    if (ArrayBuffer.isView(v)) return v.byteLength;
    let s = 16;
    if (Array.isArray(v)) { for (const x of v) s += sizeOf(x); return s; }
    for (const k in v) if (k.charCodeAt(0) !== 36) s += sizeOf(v[k]);
    return s;
}

// ---------------------------------------------------------------------------------------------------
// Shared DSP building blocks (also exported for the UI's response graphs)
// ---------------------------------------------------------------------------------------------------

/** PolyBLEP residual for a step discontinuity at phase 0 (t in [0,1), dt = phase increment). */
function polyBlep(t, dt) {
    if (t < dt) { t /= dt; return t + t - t * t - 1; }
    if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
    return 0;
}
/** PolyBLAMP residual for a slope discontinuity at phase 0. */
function polyBlamp(t, dt) {
    if (t < dt) { t = t / dt - 1; return -(t * t * t) / 3; }
    if (t > 1 - dt) { t = (t - 1) / dt + 1; return (t * t * t) / 3; }
    return 0;
}

/** Topology-preserving-transform state-variable filter (Zavalishin / Simper). k = 1/Q. */
export function svfCoeffs(fc, q, sr) {
    const g = Math.tan(Math.PI * clamp(fc, 5, sr * 0.49) / sr);
    const k = 1 / Math.max(0.05, q);
    const a1 = 1 / (1 + g * (g + k));
    return { g, k, a1, a2: g * a1, a3: g * g * a1 };
}
/** Magnitude of the SVF at frequency f (exact for the TPT SVF: analog prototype at the warped frequency). */
export function svfMagnitude(mode, fc, q, f, sr) {
    const g = Math.tan(Math.PI * clamp(fc, 5, sr * 0.49) / sr);
    const w = Math.tan(Math.PI * Math.min(f, sr * 0.4999) / sr) / g; // warped, normalised frequency
    const k = 1 / Math.max(0.05, q);
    const re = 1 - w * w, im = k * w, den = Math.sqrt(re * re + im * im) || 1e-12;
    switch (mode) {
        case 'HP': return (w * w) / den;
        case 'BP': return (k * w) / den;
        case 'NOTCH': return Math.abs(1 - w * w) / den;
        default: return 1 / den;
    }
}

/** RBJ Audio-EQ-Cookbook biquad coefficients, normalised (a0 = 1). type: lowshelf | highshelf | peak. */
export function biquadCoeffs(type, f, gainDb, q, sr) {
    const A = Math.pow(10, gainDb / 40);
    const w0 = TAU * clamp(f, 10, sr * 0.49) / sr;
    const cs = Math.cos(w0), sn = Math.sin(w0);
    let b0, b1, b2, a0, a1, a2;
    if (type === 'peak') {
        const alpha = sn / (2 * Math.max(0.05, q));
        b0 = 1 + alpha * A; b1 = -2 * cs; b2 = 1 - alpha * A;
        a0 = 1 + alpha / A; a1 = -2 * cs; a2 = 1 - alpha / A;
    } else {
        const alpha = (sn / 2) * Math.SQRT2; // shelf slope S = 1
        const sA = 2 * Math.sqrt(A) * alpha;
        if (type === 'lowshelf') {
            b0 = A * ((A + 1) - (A - 1) * cs + sA); b1 = 2 * A * ((A - 1) - (A + 1) * cs); b2 = A * ((A + 1) - (A - 1) * cs - sA);
            a0 = (A + 1) + (A - 1) * cs + sA; a1 = -2 * ((A - 1) + (A + 1) * cs); a2 = (A + 1) + (A - 1) * cs - sA;
        } else {
            b0 = A * ((A + 1) + (A - 1) * cs + sA); b1 = -2 * A * ((A - 1) + (A + 1) * cs); b2 = A * ((A + 1) + (A - 1) * cs - sA);
            a0 = (A + 1) - (A - 1) * cs + sA; a1 = 2 * ((A - 1) - (A + 1) * cs); a2 = (A + 1) - (A - 1) * cs - sA;
        }
    }
    return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}
/** |H(e^jw)| of a normalised biquad at frequency f. */
export function biquadMagnitude(co, f, sr) {
    const w = TAU * f / sr;
    const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
    const nr = co.b0 + co.b1 * c1 + co.b2 * c2, ni = -(co.b1 * s1 + co.b2 * s2);
    const dr = 1 + co.a1 * c1 + co.a2 * c2, di = -(co.a1 * s1 + co.a2 * s2);
    return Math.sqrt((nr * nr + ni * ni) / ((dr * dr + di * di) || 1e-12));
}
// Transposed direct form II, state in z (Float64Array) at offset.
function biquadTick(co, z, off, x) {
    const y = co.b0 * x + z[off];
    z[off] = co.b1 * x - co.a1 * y + z[off + 1];
    z[off + 1] = co.b2 * x - co.a2 * y;
    return y;
}

/** 4-point, 3rd-order Hermite read at `d` samples behind write index w (d >= 1). */
function readHermite(buf, w, d) {
    const len = buf.length;
    let rp = w - d;
    while (rp < 0) rp += len;
    const i = rp | 0, f = rp - i;
    const xm1 = buf[i === 0 ? len - 1 : i - 1], x0 = buf[i];
    const x1 = buf[i + 1 >= len ? i + 1 - len : i + 1], x2 = buf[i + 2 >= len ? i + 2 - len : i + 2];
    const cc = (x1 - xm1) * 0.5, v = x0 - x1, ww = cc + v, a = ww + v + (x2 - x0) * 0.5, b = ww + a;
    return ((a * f - b) * f + cc) * f + x0;
}
function readLinear(buf, w, d) {
    const len = buf.length;
    let rp = w - d;
    while (rp < 0) rp += len;
    const i = rp | 0, f = rp - i;
    const j = i + 1 >= len ? 0 : i + 1;
    return buf[i] + (buf[j] - buf[i]) * f;
}
const tapAt = (buf, w, d) => { let k = w - d; if (k < 0) k += buf.length; return buf[k]; };

const onePoleCoef = (seconds, sr) => (seconds <= 0 ? 0 : Math.exp(-1 / (seconds * sr)));
function logcosh(x) { const a = Math.abs(x); return a + Math.log1p(Math.exp(-2 * a)) - Math.LN2; }

// Musical helpers
export const SCALE_INTERVALS = {
    CHROMATIC: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    MAJOR: [0, 2, 4, 5, 7, 9, 11],
    MINOR_NATURAL: [0, 2, 3, 5, 7, 8, 10],
    MINOR_HARMONIC: [0, 2, 3, 5, 7, 8, 11],
    MINOR_MELODIC: [0, 2, 3, 5, 7, 9, 11],
    PENTATONIC_MAJOR: [0, 2, 4, 7, 9],
    PENTATONIC_MINOR: [0, 3, 5, 7, 10],
    BLUES: [0, 3, 5, 6, 7, 10],
    WHOLE_TONE: [0, 2, 4, 6, 8, 10],
    DIMINISHED_HW: [0, 1, 3, 4, 6, 7, 9, 10],
    DIMINISHED_WH: [0, 2, 3, 5, 6, 8, 9, 11],
};
export function snapToScale(hz, tonicHz, intervals) {
    if (!(hz > 0) || !(tonicHz > 0) || !intervals?.length) return hz;
    const m = freqToMidi(hz), t = freqToMidi(tonicHz);
    let best = m, bestD = Infinity;
    for (const iv of intervals) {
        const base = t + iv;
        const cand = base + Math.round((m - base) / 12) * 12;
        const d = Math.abs(m - cand);
        if (d < bestD) { bestD = d; best = cand; }
    }
    return midiToFreq(best);
}
const roundTo = (v, m) => (m > 0 ? Math.round(v / m) * m : v);

// ---------------------------------------------------------------------------------------------------
// Kernels
// ---------------------------------------------------------------------------------------------------
export const KERNELS = {};
const K = (type, def) => { KERNELS[type] = def; return def; };
const range = (prefix, n, from = 0) => Array.from({ length: n }, (_, k) => `${prefix}${k + from}`);

// ---- Logic & values --------------------------------------------------------------------------------
K('input', { outs: ['out'], params: ['value', 'onValue', 'offValue'], init: () => ({}),
    tick(st, i, o, nd) { const p = nd.p; o[0] = hi(+p.value || 0) ? (p.onValue ?? 1) : (p.offValue ?? 0); } });
// Slider: outputs its value, smoothed (~12 ms) so moving it never clicks.
K('slider', { ins: ['value'], outs: ['out'], smooth: ['value'], defaults: { value: 0.5 }, init: () => ({}),
    tick(st, i, o) { o[0] = i[0]; } });

K('float_input', { outs: ['out'], params: ['value'], init: () => ({}),
    tick(st, i, o, nd) { o[0] = +nd.p.value || 0; } });

K('output', { ins: ['in'], vecIns: ['in'], outs: ['v', 'vv'], vecOuts: ['vv'], init: () => ({}),
    tick(st, i, o, nd) { o[0] = i[0]; const v = nd.vi[0]; vecWrite(nd.vo[0], v.subarray(1), v[0] | 0); } });

// ---- Vectors ---------------------------------------------------------------------------------------
K('float_to_vector', { ins: range('in', 16), outs: ['out'], vecOuts: ['out'], params: ['count'], init: () => ({}),
    tick(st, i, o, nd) { vecWrite(nd.vo[0], i, clamp(nd.p.count | 0 || 3, 1, 16)); } });
K('vector_split', { ins: ['in'], vecIns: ['in'], outs: ['len', ...range('out', VEC_MAX)], init: () => ({}),
    tick(st, i, o, nd) {
        const v = nd.vi[0], n = v[0] | 0;
        o[0] = n;
        for (let k = 0; k < VEC_MAX; k++) o[1 + k] = k < n ? v[1 + k] : 0;
    } });
K('vector_color', { ins: ['in'], vecIns: ['in'], outs: ['v'], vecOuts: ['v'], init: () => ({}),
    tick(st, i, o, nd) { const v = nd.vi[0]; vecWrite(nd.vo[0], v.subarray(1), Math.min(4, v[0] | 0)); } });

K('gate', { ins: ['a', 'b'], outs: ['out'], params: ['gateType'], init: () => ({}),
    tick(st, i, o, nd) {
        const a = hi(i[0]), b = hi(i[1]);
        let r;
        switch (nd.p.gateType) {
            case 'OR': r = a || b; break;
            case 'XOR': r = a !== b; break;
            case 'NAND': r = !(a && b); break;
            case 'NOR': r = !(a || b); break;
            case 'NOT': r = !b; break;
            default: r = a && b;
        }
        o[0] = r ? 1 : 0;
    } });

K('latch', { ins: ['d', 's'], outs: ['q'], init: () => ({ q: 0 }),
    tick(st, i, o) { if (hi(i[1])) st.q = hi(i[0]) ? 1 : 0; o[0] = st.q; } });

K('switch', { ins: ['sw', 'a', 'b'], outs: ['out'], init: () => ({}),
    tick(st, i, o) { o[0] = hi(i[0]) ? i[2] : i[1]; } });

K('math_op', { ins: ['a', 'b'], outs: ['out'], params: ['operation'], init: () => ({}),
    tick(st, i, o, nd) {
        const a = i[0], b = i[1];
        let r;
        switch (nd.p.operation) {
            case 'SUB': r = a - b; break;
            case 'MUL': r = a * b; break;
            case 'DIV': r = b === 0 ? 0 : a / b; break;
            case 'MOD': r = b === 0 ? 0 : a - b * Math.floor(a / b); break;
            case 'MIN': r = Math.min(a, b); break;
            case 'MAX': r = Math.max(a, b); break;
            case 'POW': r = Math.pow(a, b); break;
            case 'LT': r = a < b ? 1 : 0; break;
            case 'GT': r = a > b ? 1 : 0; break;
            case 'EQ': r = Math.abs(a - b) < 1e-9 ? 1 : 0; break;
            case 'ABS': r = Math.abs(a); break;
            default: r = a + b;
        }
        o[0] = Number.isFinite(r) ? clamp(r, -1e12, 1e12) : 0;
    } });

K('map_range', { ins: ['in', 'inMin', 'inMax', 'outMin', 'outMax'], outs: ['out'], params: ['clampOut'],
    defaults: { inMax: 1, outMax: 1 }, init: () => ({}),
    tick(st, i, o, nd) {
        const [x, a, b, c, d] = i;
        if (a === b) { o[0] = (c + d) / 2; return; }
        let t = (x - a) / (b - a);
        if (nd.p.clampOut) t = clamp(t, 0, 1);
        o[0] = c + t * (d - c);
    } });

// Quantize (was "Clamp"): round to a step, or snap a frequency to a musical scale.
K('quantize', { ins: ['in', 'amount'], outs: ['out'], params: ['enabled', 'mode', 'scaleType'], init: () => ({}),
    tick(st, i, o, nd) {
        const x = i[0], p = nd.p;
        if (!p.enabled) { o[0] = x; return; }
        o[0] = p.mode === 'SCALE' ? snapToScale(x, i[1], SCALE_INTERVALS[p.scaleType] || SCALE_INTERVALS.CHROMATIC) : roundTo(x, i[1]);
    } });

K('key88', { ins: ['index'], outs: ['index', 'midi', 'freq'], defaults: { index: 49 }, init: () => ({}),
    tick(st, i, o) {
        const k = clamp(Math.round(i[0]), 1, 88);
        o[0] = k; o[1] = k + 20; o[2] = midiToFreq(k + 20);
    } });

// ---- Control: LFO, envelope, random, sequencer, etc. -----------------------------------------------
K('lfo', { ins: ['freq', 'offset', 'reset'], outs: ['out', 'bi'], params: ['wave'], defaults: { freq: 1 },
    init: (nd, c) => ({ ph: 0, prevReset: 0, rng: seedFor(nd, c), sh: 0.5 }),
    tick(st, i, o, nd, c) {
        if (hi(i[2]) && !st.prevReset) st.ph = 0;
        st.prevReset = hi(i[2]) ? 1 : 0;
        let p = st.ph + i[1];
        p -= Math.floor(p);
        let v;
        switch (nd.p.wave) {
            case 'SQUARE': v = p < 0.5 ? 1 : 0; break;
            case 'SAWTOOTH': v = p; break;
            case 'RAMP_DOWN': v = 1 - p; break;
            case 'TRIANGLE': v = p < 0.5 ? p * 2 : 2 - p * 2; break;
            case 'RANDOM': v = st.sh; break;
            default: v = 0.5 + 0.5 * Math.sin(TAU * p);
        }
        o[0] = v; o[1] = v * 2 - 1;
        st.ph += i[0] / c.sr;
        if (st.ph >= 1 || st.ph < 0) { st.ph -= Math.floor(st.ph); st.sh = rnd(st); }
    } });

// ADSR with click-free retrigger (attack starts from the current level) and selectable segment curves.
// GATE: sustain while the gate is high. TRIGGER: a rising edge plays A-D-sustain(for `hold` s)-R.
const ENV_IDLE = 0, ENV_A = 1, ENV_D = 2, ENV_S = 3, ENV_R = 4;
function envShape(curve, x) {
    if (curve === 'LINEAR') return x;
    if (curve === 'SMOOTH') return x * x * (3 - 2 * x);
    return (1 - Math.exp(-5 * x)) / (1 - Math.exp(-5)); // EXP: analog-style RC curve, exact end point
}
K('envelope', { ins: ['gate', 'attack', 'decay', 'sustain', 'release', 'hold'], outs: ['out'], params: ['curve', 'mode'],
    defaults: { attack: 0.05, decay: 0.1, sustain: 0.7, release: 0.5, hold: 0.5 },
    init: () => ({ stage: ENV_IDLE, pos: 0, from: 0, to: 0, out: 0, prev: 0, held: 0 }),
    tick(st, i, o, nd, c) {
        const g = hi(i[0]), trig = nd.p.mode === 'TRIGGER';
        const S = clamp(i[3], 0, 1);
        if (g && !st.prev) { st.stage = ENV_A; st.pos = 0; st.from = st.out; st.to = 1; }
        else if (!g && st.prev && !trig && st.stage !== ENV_IDLE && st.stage !== ENV_R) { st.stage = ENV_R; st.pos = 0; st.from = st.out; st.to = 0; }
        st.prev = g ? 1 : 0;
        const dt = 1 / c.sr;
        const seg = (dur, next) => {
            st.pos += dur > 0 ? dt / dur : 1;
            if (st.pos >= 1) { st.out = st.to; next(); }
            else st.out = st.from + (st.to - st.from) * envShape(nd.p.curve, st.pos);
        };
        switch (st.stage) {
            case ENV_A: seg(Math.max(0, i[1]), () => { st.stage = ENV_D; st.pos = 0; st.from = 1; st.to = S; }); break;
            case ENV_D: st.to = S; seg(Math.max(0, i[2]), () => { st.stage = ENV_S; st.held = 0; }); break;
            case ENV_S:
                st.out = S;
                if (trig) { st.held += dt; if (st.held >= Math.max(0, i[5])) { st.stage = ENV_R; st.pos = 0; st.from = st.out; st.to = 0; } }
                break;
            case ENV_R: seg(Math.max(0, i[4]), () => { st.stage = ENV_IDLE; st.out = 0; }); break;
            default: st.out = 0;
        }
        o[0] = st.out;
    },
    report: (st) => ({ stage: st.stage }) });

// Random walk on a tempo: each beat picks a new target within [current ± step] inside [min, max],
// holds for `hold`% of the beat, then glides there (STEP / LINEAR / SMOOTHSTEP / COSINE).
function pickNextRandom(st, cur, lo, hi_, minStep, maxStep) {
    const outMin = Math.min(lo, hi_), outMax = Math.max(lo, hi_), span = outMax - outMin;
    if (span <= 0) return outMin;
    let a = clamp(Math.max(0, minStep), 0, span), b = clamp(Math.max(a, maxStep), 0, span);
    a = Math.min(a, b);
    const segs = [];
    if (cur + a <= outMax) { const s0 = Math.max(outMin, cur + a), s1 = Math.min(outMax, cur + b); if (s0 <= s1) segs.push([s0, s1]); }
    if (cur - a >= outMin) { const s0 = Math.max(outMin, cur - b), s1 = Math.min(outMax, cur - a); if (s0 <= s1) segs.push([s0, s1]); }
    if (!segs.length) return clamp(cur, outMin, outMax);
    const total = segs.reduce((s, g) => s + (g[1] - g[0]), 0);
    if (total <= 0) return segs[Math.floor(rnd(st) * segs.length) % segs.length][0];
    let r = rnd(st) * total;
    for (const g of segs) { const L = g[1] - g[0]; if (r <= L) return g[0] + r; r -= L; }
    return segs[segs.length - 1][1];
}
K('random_value', { ins: ['min', 'max', 'tempo', 'hold', 'minStep', 'maxStep', 'quant', 'run'], outs: ['out'],
    params: ['interp', 'quantize', 'offset'], defaults: { max: 1, tempo: 120, maxStep: 1, quant: 0.1, run: 1 },
    init(nd, c) {
        const st = { rng: seedFor(nd, c), ph: 0, cur: 0, next: 0 };
        const p = nd.p, lo = +p.min || 0, hiV = p.max ?? 1;
        st.cur = lo + rnd(st) * (hiV - lo);
        st.next = pickNextRandom(st, st.cur, lo, hiV, +p.minStep || 0, p.maxStep ?? 1);
        st.ph = ((+p.offset || 0) % 1 + 1) % 1;
        return st;
    },
    tick(st, i, o, nd, c) {
        const q = (v) => (nd.p.quantize && i[6] > 0 ? roundTo(v, i[6]) : v);
        if (hi(i[7])) {
            st.ph += Math.max(1, i[2]) / 60 / c.sr;
            if (st.ph >= 1) {
                st.ph -= Math.floor(st.ph);
                st.cur = st.next;
                st.next = q(pickNextRandom(st, st.cur, i[0], i[1], i[4], i[5]));
            }
        }
        const hold = clamp(i[3], 0, 100) / 100;
        let t = hold >= 1 ? 0 : clamp((st.ph - hold) / (1 - hold), 0, 1);
        switch (nd.p.interp) {
            case 'LINEAR': break;
            case 'SMOOTHSTEP': t = t * t * (3 - 2 * t); break;
            case 'COSINE': t = (1 - Math.cos(t * Math.PI)) / 2; break;
            default: t = 0;
        }
        o[0] = q(st.cur + (st.next - st.cur) * t);
    } });

// Fires a gate pulse of `dur` seconds whenever the input changes.
K('float_to_gate', { ins: ['in', 'dur'], outs: ['out'], defaults: { dur: 0.1 },
    init: () => ({ last: NaN, left: 0 }),
    tick(st, i, o, nd, c) {
        if (st.last === st.last && Math.abs(i[0] - st.last) > 1e-9) st.left = Math.max(1, Math.round(Math.max(0.001, i[1]) * c.sr));
        st.last = i[0];
        if (st.left > 0) { st.left--; o[0] = 1; } else o[0] = 0;
    } });

K('sample_hold', { ins: ['in', 'trig'], outs: ['out'], init: () => ({ v: 0, prev: 0 }),
    tick(st, i, o) { const g = hi(i[1]); if (g && !st.prev) st.v = i[0]; st.prev = g ? 1 : 0; o[0] = st.v; } });

// Counter: counts rising edges of Gate. Reset (high) holds it at 0; Wrap > 0 counts 0..Wrap-1 and starts over.
K('counter', { ins: ['gate', 'reset', 'wrap'], outs: ['out'], init: () => ({ n: 0, prev: 0 }),
    tick(st, i, o) {
        const g = hi(i[0]);
        if (hi(i[1])) st.n = 0;
        else if (g && !st.prev) { st.n++; const w = Math.round(i[2]); if (w > 0 && st.n >= w) st.n = 0; }
        st.prev = g ? 1 : 0;
        o[0] = st.n;
    } });

// Glide / slew: exponential lag with separate rise and fall times (portamento, smoothing).
K('slew', { ins: ['in', 'rise', 'fall'], outs: ['out'], defaults: { rise: 0.1, fall: 0.1 }, init: () => ({ y: NaN }),
    tick(st, i, o, nd, c) {
        const x = i[0];
        if (st.y !== st.y) st.y = x;
        const t = x > st.y ? i[1] : i[2];
        const a = onePoleCoef(Math.max(0, t) / 4.6, c.sr); // reach ~99% in t seconds
        st.y = x + (st.y - x) * a;
        o[0] = st.y;
    } });

K('env_follower', { ins: ['in', 'attack', 'release'], outs: ['out'], defaults: { attack: 0.005, release: 0.15 }, init: () => ({ y: 0 }),
    tick(st, i, o, nd, c) {
        const x = Math.abs(i[0]);
        const a = onePoleCoef(Math.max(0.0001, x > st.y ? i[1] : i[2]), c.sr);
        st.y = x + (st.y - x) * a;
        o[0] = st.y;
    } });

// Step sequencer: 16th-note steps at `tempo` BPM; row outputs carry the row value while its cell is on.
K('beat_sequencer', { ins: ['tempo', 'run', 'offset', ...range('rowVal_', 16)], outs: ['step', 'count', ...range('row', 16)],
    params: ['rows', 'steps', 'gridData'], defaults: { tempo: 120, run: 1 },
    prep(nd) {
        const g = new Uint8Array(16 * 32), data = nd.p.gridData || [];
        for (let r = 0; r < 16; r++) for (let s = 0; s < 32; s++) g[r * 32 + s] = data[r]?.[s] ? 1 : 0;
        nd.c.grid = g;
    },
    init(nd) {
        const steps = Math.max(1, nd.p.steps | 0 || 8);
        return { step: ((Math.round(+nd.p.offset || 0) % steps) + steps) % steps, ph: 0 };
    },
    tick(st, i, o, nd, c) {
        const steps = clamp(nd.p.steps | 0 || 8, 1, 32), rows = clamp(nd.p.rows | 0 || 4, 1, 16);
        if (st.step >= steps) st.step %= steps;
        if (hi(i[1])) {
            st.ph += (Math.max(1, i[0]) * 4) / 60 / c.sr;
            while (st.ph >= 1) { st.ph -= 1; st.step = (st.step + 1) % steps; }
        }
        const g = nd.c.grid;
        let n = 0;
        for (let r = 0; r < 16; r++) {
            const on = r < rows && g[r * 32 + st.step];
            o[2 + r] = on ? i[3 + r] : 0;
            if (on) n++;
        }
        o[0] = st.step; o[1] = n;
    } });

// Loop recorder: records the input at full rate while Record is high (up to 60 s); while Play is high it
// loops the clip [clipMin, clipMax] at `speed`; otherwise outputs the sample at the Scrub position.
const LOOP_MAX_SECONDS = 60;
K('loop_recorder', { ins: ['in', 'scrub', 'clipMin', 'clipMax', 'speed', 'rec', 'play'], outs: ['out'],
    defaults: { clipMax: 1, speed: 1 },
    init: () => ({ $buf: null, len: 0, pos: 0, prevRec: 0, prevPlay: 0, ver: 0 }),
    tick(st, i, o, nd, c) {
        const rec = hi(i[5]), play = hi(i[6]);
        if (rec && !st.prevRec) { st.$buf = new Float32Array(Math.round(c.sr * 2)); st.len = 0; st.ver++; }
        if (rec && st.$buf) {
            if (st.len >= st.$buf.length && st.$buf.length < LOOP_MAX_SECONDS * c.sr) {
                const nb = new Float32Array(Math.min(LOOP_MAX_SECONDS * c.sr, st.$buf.length * 2));
                nb.set(st.$buf.subarray(0, st.len)); st.$buf = nb;
            }
            if (st.len < st.$buf.length) st.$buf[st.len++] = i[0];
        }
        if (!rec && st.prevRec) st.ver++;
        st.prevRec = rec ? 1 : 0;
        const L = st.len;
        if (rec || !L || !st.$buf) { o[0] = rec ? i[0] : 0; st.prevPlay = play ? 1 : 0; return; }
        let a = clamp(Math.min(i[2], i[3]), 0, 1) * L, b = clamp(Math.max(i[2], i[3]), 0, 1) * L;
        if (b - a < 1) b = Math.min(L, a + 1);
        if (play && !st.prevPlay) st.pos = a + clamp(i[1], 0, 1) * (b - a);
        st.prevPlay = play ? 1 : 0;
        let p;
        if (play) {
            st.pos += Math.max(0, i[4]);
            if (st.pos >= b || st.pos < a) st.pos = a + ((st.pos - a) % (b - a) + (b - a)) % (b - a);
            p = st.pos;
        } else p = a + clamp(i[1], 0, 1) * (b - a);
        const k = Math.min(L - 1, p | 0), f = p - k, k1 = k + 1 < L ? k + 1 : k;
        o[0] = st.$buf[k] + (st.$buf[k1] - st.$buf[k]) * f;
    },
    report(st, nd, c) {
        const L = st.len, r = { len: L / c.sr, rec: st.prevRec, play: st.prevPlay, pos: L ? st.pos / L : 0, ver: st.ver };
        if (nd.c.sentVer !== st.ver && !st.prevRec) { // overview (min/max per bin) when a new take finishes
            nd.c.sentVer = st.ver;
            const bins = 200, ov = new Float32Array(bins * 2);
            for (let b = 0; b < bins && L; b++) {
                let mn = Infinity, mx = -Infinity;
                const s0 = Math.floor((b * L) / bins), s1 = Math.max(s0 + 1, Math.floor(((b + 1) * L) / bins));
                for (let s = s0; s < s1; s++) { const v = st.$buf[s]; if (v < mn) mn = v; if (v > mx) mx = v; }
                ov[b * 2] = mn; ov[b * 2 + 1] = mx;
            }
            r.overview = ov;
        }
        return r;
    } });

// Computer keyboard: nd.p.held = semitone offsets of held keys (last pressed wins). 'keys' is a vector with
// one item per key (18, chromatic from the A key): 0, or that key's frequency while it is held.
const KB_KEYS = 18;
K('keyboard_input', { ins: ['tonic'], outs: ['freq', 'gate', 'keys'], vecOuts: ['keys'], params: ['held', 'octave'], defaults: { tonic: 261.63 },
    prep(nd) { nd.c.ver = (nd.c.ver || 0) + 1; },
    init: () => ({ f: 0, top: -999, gap: 0, n: 0, kt: NaN, kv: -1, lanes: new Float64Array(KB_KEYS) }),
    tick(st, i, o, nd, c) {
        if (st.kt !== i[0] || st.kv !== nd.c.ver) { // key vector: recompute only when tonic / held keys / octave change
            st.kt = i[0]; st.kv = nd.c.ver;
            const held = nd.p.held || [], oct = 12 * (nd.p.octave | 0), base = Math.round(freqToMidi(Math.max(1, i[0])));
            for (let k = 0; k < KB_KEYS; k++) st.lanes[k] = held.includes(k + oct) ? midiToFreq(base + k + oct) : 0;
        }
        vecWrite(nd.vo[0], st.lanes, KB_KEYS);
        const held = nd.p.held || [];
        const top = held.length ? held[held.length - 1] : -999;
        if (top !== st.top) {
            // a NEW key pressed while another is sounding retriggers (short gate gap); releasing one of
            // several held keys just falls back to the previous key without retriggering
            if (top !== -999 && st.top !== -999 && held.length > (st.n | 0)) st.gap = Math.round(0.003 * c.sr);
            st.top = top;
        }
        st.n = held.length;
        if (top !== -999) st.f = midiToFreq(Math.round(freqToMidi(Math.max(1, i[0]))) + top);
        o[0] = st.f;
        if (st.gap > 0) { st.gap--; o[1] = 0; } else o[1] = top !== -999 ? 1 : 0;
    } });

// ---- Sources ---------------------------------------------------------------------------------------
// Band-limited oscillator: PolyBLEP saw/square (with pulse width), PolyBLAMP triangle, sine.
// freq + fm (Hz, linear FM / pitch CV), sync (rising edge resets phase), level.
K('oscillator', { ins: ['freq', 'fm', 'pw', 'sync', 'level'], outs: ['out'], params: ['wave'], smooth: ['level', 'pw'],
    defaults: { freq: 440, pw: 0.5, level: 1 },
    init: () => ({ ph: 0, prevSync: 0 }),
    tick(st, i, o, nd, c) {
        if (hi(i[3]) && !st.prevSync) st.ph = 0;
        st.prevSync = hi(i[3]) ? 1 : 0;
        const f = i[0] + i[1];
        const dt = Math.min(0.5, Math.abs(f) / c.sr);
        const t = st.ph;
        let v;
        switch (nd.p.wave) {
            case 'sawtooth': v = 2 * t - 1 - polyBlep(t, dt); break;
            case 'square': {
                const pw = clamp(i[2], 0.02, 0.98);
                v = (t < pw ? 1 : -1) + polyBlep(t, dt) - polyBlep((t + 1 - pw) % 1, dt);
                break;
            }
            case 'triangle':
                v = 1 - 4 * Math.abs(t - 0.5); // -1 at t = 0, +1 at t = 0.5
                v += 4 * dt * (polyBlamp(t, dt) - polyBlamp((t + 0.5) % 1, dt));
                break;
            default: v = Math.sin(TAU * t);
        }
        o[0] = v * i[4];
        st.ph += f / c.sr;
        if (st.ph >= 1 || st.ph < 0) st.ph -= Math.floor(st.ph);
    } });

// Noise: white, pink (Paul Kellet's refined filter, -3 dB/oct), brown (-6 dB/oct, leaky integrator).
K('noise', { ins: ['level'], outs: ['out'], params: ['color'], smooth: ['level'], defaults: { level: 0.5 },
    init: (nd, c) => ({ rng: seedFor(nd, c), b: new Float64Array(7), br: 0 }),
    tick(st, i, o, nd) {
        const w = rnd(st) * 2 - 1;
        let v;
        if (nd.p.color === 'pink') {
            const b = st.b;
            b[0] = 0.99886 * b[0] + w * 0.0555179; b[1] = 0.99332 * b[1] + w * 0.0750759;
            b[2] = 0.969 * b[2] + w * 0.153852; b[3] = 0.8665 * b[3] + w * 0.3104856;
            b[4] = 0.55 * b[4] + w * 0.5329522; b[5] = -0.7616 * b[5] - w * 0.016898;
            v = (b[0] + b[1] + b[2] + b[3] + b[4] + b[5] + b[6] + w * 0.5362) * 0.11;
            b[6] = w * 0.115926;
        } else if (nd.p.color === 'brown') {
            st.br = (st.br + 0.02 * w) / 1.02;
            v = st.br * 3.5;
        } else v = w;
        o[0] = v * i[0];
    } });

// Additive synth: 16 harmonics with gains from the node's curve (nd.p.gains); normalised so it can't clip.
K('harmonic_synth', { ins: ['freq', 'level'], outs: ['out'], params: ['gains'], smooth: ['level'],
    defaults: { freq: 220, level: 0.8 },
    prep(nd) {
        const g = new Float64Array(16), src = nd.p.gains || [];
        let sum = 0;
        for (let h = 0; h < 16; h++) { g[h] = Math.max(0, +src[h] || 0); sum += g[h]; }
        nd.c.g = g; nd.c.norm = 1 / Math.max(1, sum);
    },
    init: () => ({ ph: 0 }),
    tick(st, i, o, nd, c) {
        const f = i[0], g = nd.c.g, ny = c.sr * 0.5;
        let s = 0;
        for (let h = 0; h < 16; h++) {
            if (g[h] === 0) continue;
            if ((h + 1) * f >= ny) break;
            const p = st.ph * (h + 1);
            s += g[h] * Math.sin(TAU * (p - Math.floor(p)));
        }
        o[0] = s * nd.c.norm * i[1];
        st.ph += f / c.sr;
        if (st.ph >= 1 || st.ph < 0) st.ph -= Math.floor(st.ph);
    } });

// ---- Utilities -------------------------------------------------------------------------------------
K('amplifier', { ins: ['in', 'cv', 'gain'], outs: ['out'], smooth: ['gain'], defaults: { gain: 1 }, init: () => ({}),
    tick(st, i, o, nd) { o[0] = i[0] * i[2] * (nd.conn[1] ? i[1] : 1); } });

K('mixer', { ins: ['in1', 'in2', 'in3', 'in4', 'lvl1', 'lvl2', 'lvl3', 'lvl4', 'master'], outs: ['out'],
    smooth: ['lvl1', 'lvl2', 'lvl3', 'lvl4', 'master'], defaults: { lvl1: 1, lvl2: 1, lvl3: 1, lvl4: 1, master: 1 }, init: () => ({}),
    tick(st, i, o) { o[0] = (i[0] * i[4] + i[1] * i[5] + i[2] * i[6] + i[3] * i[7]) * i[8]; } });

// Equal-power panner: mono in -> stereo out.
K('panner', { ins: ['in', 'pan'], outs: ['out', 'outR'], smooth: ['pan'], init: () => ({}),
    tick(st, i, o) { const a = (clamp(i[1], -1, 1) + 1) * Math.PI / 4; o[0] = i[0] * Math.cos(a); o[1] = i[0] * Math.sin(a); } });

// ---- Filters & EQ ----------------------------------------------------------------------------------
// State-variable filter (TPT): LP / HP / BP (constant peak) / Notch, resonance (Q), input drive.
K('filter', { ins: ['in', 'cutoff', 'q', 'drive'], outs: ['out'], params: ['mode'], smooth: ['cutoff', 'q', 'drive'],
    defaults: { cutoff: 1000, q: 0.707, drive: 1 },
    init: () => ({ ic1: 0, ic2: 0, fc: -1, q: -1, g: 0, k: 0, a1: 0, a2: 0, a3: 0 }),
    tick(st, i, o, nd, c) {
        const fc = i[1], q = i[2];
        if (fc !== st.fc || q !== st.q) {
            const co = svfCoeffs(fc, q, c.sr);
            st.fc = fc; st.q = q; st.g = co.g; st.k = co.k; st.a1 = co.a1; st.a2 = co.a2; st.a3 = co.a3;
        }
        let x = i[0];
        const d = i[3];
        if (d > 1.0001) x = Math.tanh(x * d) / Math.tanh(d) ; // gentle saturation, unity at full scale
        const v3 = x - st.ic2;
        const v1 = st.a1 * st.ic1 + st.a2 * v3;
        const v2 = st.ic2 + st.a2 * st.ic1 + st.a3 * v3;
        st.ic1 = 2 * v1 - st.ic1; st.ic2 = 2 * v2 - st.ic2;
        switch (nd.p.mode) {
            case 'HP': o[0] = x - st.k * v1 - v2; break;
            case 'BP': o[0] = st.k * v1; break;
            case 'NOTCH': o[0] = x - st.k * v1; break;
            default: o[0] = v2;
        }
    } });

// 3-band EQ: low shelf, peaking mid, high shelf (RBJ biquads, TDF-II), stereo.
K('eq3', { ins: ['in', 'inR', 'lowGain', 'midGain', 'highGain', 'lowFreq', 'midFreq', 'midQ', 'highFreq'], outs: ['out', 'outR'],
    smooth: ['lowGain', 'midGain', 'highGain', 'lowFreq', 'midFreq', 'midQ', 'highFreq'],
    defaults: { lowFreq: 200, midFreq: 1000, midQ: 0.9, highFreq: 4000 },
    init: () => ({ z: new Float64Array(12), key: new Float64Array(7).fill(NaN), co: null }),
    tick(st, i, o, nd, c) {
        const key = st.key;
        let changed = false;
        for (let k = 0; k < 7; k++) if (key[k] !== i[2 + k]) { key[k] = i[2 + k]; changed = true; }
        if (changed || !st.co) st.co = [
            biquadCoeffs('lowshelf', i[5], i[2], 0.707, c.sr),
            biquadCoeffs('peak', i[6], i[3], i[7], c.sr),
            biquadCoeffs('highshelf', i[8], i[4], 0.707, c.sr)];
        const [l, m, h] = st.co, z = st.z;
        const xL = i[0], xR = nd.conn[1] ? i[1] : i[0];
        o[0] = biquadTick(h, z, 4, biquadTick(m, z, 2, biquadTick(l, z, 0, xL)));
        o[1] = biquadTick(h, z, 10, biquadTick(m, z, 8, biquadTick(l, z, 6, xR)));
    } });

// ---- Dynamics & colour -----------------------------------------------------------------------------
// Feed-forward compressor (Giannoulis/Massberg/Reiss): soft-knee gain computer in dB, smooth branching
// peak detector, stereo-linked, optional sidechain. 'gr' = gain reduction in dB.
K('compressor', { ins: ['in', 'inR', 'sc', 'threshold', 'ratio', 'attack', 'release', 'knee', 'makeup'], outs: ['out', 'outR', 'gr'],
    smooth: ['threshold', 'ratio', 'knee', 'makeup'], defaults: { threshold: -18, ratio: 4, attack: 0.01, release: 0.15, knee: 6 },
    init: () => ({ yl: 0 }),
    tick(st, i, o, nd, c) {
        const xL = i[0], xR = nd.conn[1] ? i[1] : i[0];
        const det = nd.conn[2] ? Math.abs(i[2]) : Math.max(Math.abs(xL), Math.abs(xR));
        const xg = 20 * Math.log10(det + 1e-9), T = i[3], R = Math.max(1, i[4]), W = Math.max(0, i[7]);
        let yg;
        const over = xg - T;
        if (2 * over < -W) yg = xg;
        else if (2 * Math.abs(over) <= W && W > 0) yg = xg + ((1 / R - 1) * (over + W / 2) * (over + W / 2)) / (2 * W);
        else yg = T + over / R;
        const xl = xg - yg;
        const a = onePoleCoef(Math.max(0.0001, xl > st.yl ? i[5] : i[6]), c.sr);
        st.yl = xl + (st.yl - xl) * a;
        const gain = dbToLin(i[8] - st.yl);
        o[0] = xL * gain; o[1] = xR * gain; o[2] = st.yl;
    } });

// Distortion with first-order antiderivative anti-aliasing (ADAA): Soft (tanh), Hard clip, Fold (sine),
// Tube (asymmetric tanh). Drive in dB, post tone low-pass, DC blocker, dry/wet mix and output level.
const SHAPES = {
    SOFT: { f: Math.tanh, F: logcosh },
    HARD: { f: (x) => clamp(x, -1, 1), F: (x) => (Math.abs(x) <= 1 ? x * x / 2 : Math.abs(x) - 0.5) },
    FOLD: { f: Math.sin, F: (x) => -Math.cos(x) },
    TUBE: { f: (x) => Math.tanh(x + 0.3) - Math.tanh(0.3), F: (x) => logcosh(x + 0.3) - x * Math.tanh(0.3) },
};
K('distortion', { ins: ['in', 'drive', 'tone', 'mix', 'level'], outs: ['out'], params: ['shape'], smooth: ['drive', 'tone', 'mix', 'level'],
    defaults: { drive: 12, tone: 8000, mix: 1, level: 0 },
    init: () => ({ x1: 0, F1: 0, ic1: 0, ic2: 0, dcx: 0, dcy: 0, tf: -1, co: null }),
    tick(st, i, o, nd, c) {
        const sh = SHAPES[nd.p.shape] || SHAPES.SOFT;
        const x = i[0] * dbToLin(i[1]);
        const Fx = sh.F(x);
        const d = x - st.x1;
        let y = Math.abs(d) < 1e-6 ? sh.f((x + st.x1) * 0.5) : (Fx - st.F1) / d;
        st.x1 = x; st.F1 = Fx;
        // DC blocker (needed for the asymmetric shape), then tone (2-pole TPT low-pass)
        const dc = y - st.dcx + 0.995 * st.dcy; st.dcx = y; st.dcy = dc; y = dc;
        if (i[2] !== st.tf) { st.tf = i[2]; st.co = svfCoeffs(i[2], 0.707, c.sr); }
        const co = st.co;
        const v3 = y - st.ic2, v1 = co.a1 * st.ic1 + co.a2 * v3, v2 = st.ic2 + co.a2 * st.ic1 + co.a3 * v3;
        st.ic1 = 2 * v1 - st.ic1; st.ic2 = 2 * v2 - st.ic2;
        const m = clamp(i[3], 0, 1);
        o[0] = (i[0] * (1 - m) + v2 * m) * dbToLin(i[4]);
    } });

// Bitcrusher: amplitude quantisation to `bits` and sample-rate reduction by `rate` (hold factor).
K('bitcrusher', { ins: ['in', 'bits', 'rate', 'mix'], outs: ['out'], smooth: ['mix'], defaults: { bits: 8, rate: 4, mix: 1 },
    init: () => ({ ph: 1, h: 0 }),
    tick(st, i, o) {
        st.ph += 1 / Math.max(1, i[2]);
        if (st.ph >= 1) {
            st.ph -= Math.floor(st.ph);
            const levels = Math.pow(2, clamp(i[1], 1, 24) - 1);
            st.h = Math.round(clamp(i[0], -1, 1) * levels) / levels;
        }
        const m = clamp(i[3], 0, 1);
        o[0] = i[0] * (1 - m) + st.h * m;
    } });

// ---- Time-based effects ----------------------------------------------------------------------------
// Stereo delay: Hermite-interpolated (smooth time changes give tape-style pitch bends), feedback with
// damping low-pass and soft saturation, optional ping-pong, dry/wet mix.
const DELAY_MAX_S = 2.05;
K('delay', { ins: ['in', 'inR', 'time', 'feedback', 'damp', 'mix'], outs: ['out', 'outR'], params: ['pingpong'],
    smooth: ['time', 'feedback', 'damp', 'mix'], defaults: { time: 350, feedback: 0.4, damp: 6000, mix: 0.35 },
    init: (nd, c) => { const n = Math.ceil(DELAY_MAX_S * c.sr) + 4; return { L: new Float32Array(n), R: new Float32Array(n), w: 0, lpL: 0, lpR: 0 }; },
    tick(st, i, o, nd, c) {
        const xL = i[0], xR = nd.conn[1] ? i[1] : i[0];
        const d = clamp(i[2] * 0.001 * c.sr, 2, st.L.length - 4);
        const fb = clamp(i[3], 0, 1.2);
        const a = Math.exp(-TAU * clamp(i[4], 200, c.sr * 0.45) / c.sr); // one-pole damping in the loop
        let dL = readHermite(st.L, st.w, d), dR = readHermite(st.R, st.w, d);
        st.lpL = dL + (st.lpL - dL) * a; st.lpR = dR + (st.lpR - dR) * a;
        const fL = Math.tanh(st.lpL * fb), fR = Math.tanh(st.lpR * fb); // saturating feedback can't run away
        if (nd.p.pingpong) { st.L[st.w] = (xL + xR) * 0.5 + fR; st.R[st.w] = fL; }
        else { st.L[st.w] = xL + fL; st.R[st.w] = xR + fR; }
        st.w = st.w + 1 >= st.L.length ? 0 : st.w + 1;
        const m = clamp(i[5], 0, 1);
        o[0] = xL * (1 - m) + dL * m; o[1] = xR * (1 - m) + dR * m;
    } });

// Chorus / flanger: modulated Hermite delay lines, quadrature LFOs for stereo width.
K('chorus', { ins: ['in', 'inR', 'rate', 'depth', 'feedback', 'mix'], outs: ['out', 'outR'], params: ['mode'],
    smooth: ['depth', 'feedback', 'mix'], defaults: { rate: 0.8, depth: 0.5, feedback: 0, mix: 0.5 },
    init: (nd, c) => { const n = Math.ceil(0.05 * c.sr); return { L: new Float32Array(n), R: new Float32Array(n), w: 0, ph: 0, fL: 0, fR: 0 }; },
    tick(st, i, o, nd, c) {
        const xL = i[0], xR = nd.conn[1] ? i[1] : i[0];
        const flanger = nd.p.mode === 'FLANGER';
        const base = (flanger ? 0.0012 : 0.016) * c.sr, depth = clamp(i[3], 0, 1) * (flanger ? 0.004 : 0.008) * c.sr;
        const fb = clamp(i[4], -0.95, 0.95);
        st.ph += Math.max(0, i[2]) / c.sr; if (st.ph >= 1) st.ph -= Math.floor(st.ph);
        const sL = Math.sin(TAU * st.ph), sR = Math.sin(TAU * (st.ph + 0.25));
        const dL = clamp(base + depth * (flanger ? 0.5 + 0.5 * sL : sL), 2, st.L.length - 4);
        const dR = clamp(base + depth * (flanger ? 0.5 + 0.5 * sR : sR), 2, st.L.length - 4);
        let wL = readHermite(st.L, st.w, dL), wR = readHermite(st.R, st.w, dR);
        if (!flanger) { // a second, slower voice per side thickens the chorus
            const s2 = Math.sin(TAU * (st.ph * 0.67 + 0.5));
            wL = (wL + readHermite(st.L, st.w, clamp(base * 1.3 + depth * s2, 2, st.L.length - 4))) * 0.7;
            wR = (wR + readHermite(st.R, st.w, clamp(base * 1.3 - depth * s2, 2, st.L.length - 4))) * 0.7;
        }
        st.L[st.w] = xL + Math.tanh(wL * fb); st.R[st.w] = xR + Math.tanh(wR * fb);
        st.w = st.w + 1 >= st.L.length ? 0 : st.w + 1;
        const m = clamp(i[5], 0, 1);
        o[0] = xL * (1 - m * 0.5) + wL * m; o[1] = xR * (1 - m * 0.5) + wR * m;
    } });

// Plate reverb after Jon Dattorro, "Effect Design Part 1" (JAES 1997): pre-delay, input bandwidth
// filter, four input diffusers, a figure-eight tank of two modulated allpass/delay/damping/allpass/delay
// branches, and seven output taps per side for a decorrelated stereo image. `size` scales the tank.
const DAT_SR = 29761;
const DAT_IN = [142, 107, 379, 277], DAT_IN_G = [0.75, 0.75, 0.625, 0.625];
// tank lines: 0 L mod-allpass, 1 L delay, 2 L allpass, 3 L delay, 4 R mod-allpass, 5 R delay, 6 R allpass, 7 R delay
const DAT_TANK = [672, 4453, 1800, 3720, 908, 4217, 2656, 3163];
const DAT_TAPS_L = [[5, 266, 1], [5, 2974, 1], [6, 1913, -1], [7, 1996, 1], [1, 1990, -1], [2, 187, -1], [3, 1066, -1]];
const DAT_TAPS_R = [[1, 353, 1], [1, 3627, 1], [2, 1228, -1], [3, 2673, 1], [5, 2111, -1], [6, 335, -1], [7, 121, -1]];
const DAT_MAX_SIZE = 2, DAT_EXC = 16;
// One tank branch, first half: modulated allpass (decay diffusion 1 = 0.7, sign-inverted as in the paper) + delay.
function datBranch(T, tw, inp, b0, mod, size) {
    let bf = T[b0], w = tw[b0];
    const dd = readLinear(bf, w, Math.max(1, DAT_TANK[b0] * size + mod));
    const v = inp + 0.7 * dd; bf[w] = v;
    const y = dd - 0.7 * v;
    tw[b0] = w + 1 >= bf.length ? 0 : w + 1;
    bf = T[b0 + 1]; w = tw[b0 + 1]; bf[w] = y;
    tw[b0 + 1] = w + 1 >= bf.length ? 0 : w + 1;
    return tapAt(bf, w, Math.round(DAT_TANK[b0 + 1] * size));
}
// Second half: damping low-pass, decay, allpass (decay diffusion 2), delay.
function datTail(st, y, b0, side, damp, decay, dd2, size) {
    const T = st.tank, tw = st.tw;
    st.damp[side] = y * (1 - damp) + st.damp[side] * damp;
    y = st.damp[side] * decay;
    let bf = T[b0], w = tw[b0];
    const dd = tapAt(bf, w, Math.round(DAT_TANK[b0] * size));
    const v = y - dd2 * dd; bf[w] = v; y = dd + dd2 * v;
    tw[b0] = w + 1 >= bf.length ? 0 : w + 1;
    bf = T[b0 + 1]; w = tw[b0 + 1]; bf[w] = y;
    tw[b0 + 1] = w + 1 >= bf.length ? 0 : w + 1;
    return tapAt(bf, w, Math.round(DAT_TANK[b0 + 1] * size));
}
K('reverb', { ins: ['in', 'inR', 'predelay', 'decay', 'damping', 'size', 'mod', 'mix'], outs: ['out', 'outR'],
    smooth: ['decay', 'damping', 'mix', 'size', 'mod'], defaults: { predelay: 20, decay: 0.7, damping: 0.35, size: 1, mod: 0.5, mix: 0.3 },
    init(nd, c) {
        const s = c.sr / DAT_SR;
        return {
            pre: new Float32Array(Math.ceil(0.5 * c.sr) + 2), pw: 0, bw: 0,
            inp: DAT_IN.map((n) => new Float32Array(Math.ceil(n * s) + 1)), iw: new Int32Array(4),
            tank: DAT_TANK.map((n) => new Float32Array(Math.ceil(n * s * DAT_MAX_SIZE + DAT_EXC * s * 2) + 4)), tw: new Int32Array(8),
            damp: new Float64Array(2), lastL: 0, lastR: 0, ph: 0,
        };
    },
    tick(st, i, o, nd, c) {
        const s = c.sr / DAT_SR, size = clamp(i[5], 0.25, DAT_MAX_SIZE) * s;
        const xL = i[0], xR = nd.conn[1] ? i[1] : i[0];
        const decay = clamp(i[3], 0, 0.995), damp = clamp(i[4], 0, 0.999);
        const dd2 = clamp(decay + 0.15, 0.25, 0.5);
        // pre-delay + bandwidth
        st.pre[st.pw] = (xL + xR) * 0.5;
        let x = tapAt(st.pre, st.pw, clamp(Math.round(i[2] * 0.001 * c.sr), 0, st.pre.length - 1));
        st.pw = st.pw + 1 >= st.pre.length ? 0 : st.pw + 1;
        st.bw += 0.9995 * (x - st.bw);
        x = st.bw;
        // input diffusers (allpass: v = x - g*d, y = d + g*v)
        for (let k = 0; k < 4; k++) {
            const b = st.inp[k], w = st.iw[k], dd = b[w], g = DAT_IN_G[k];
            const v = x - g * dd; b[w] = v; x = dd + g * v;
            st.iw[k] = w + 1 >= b.length ? 0 : w + 1;
        }
        const T = st.tank, tw = st.tw;
        st.ph += 1 / c.sr; if (st.ph >= 1) st.ph -= 1;
        const exc = DAT_EXC * s * clamp(i[6], 0, 2);
        const yL = datTail(st, datBranch(T, tw, x + decay * st.lastR, 0, exc * Math.sin(TAU * st.ph), size), 2, 0, damp, decay, dd2, size);
        const yR = datTail(st, datBranch(T, tw, x + decay * st.lastL, 4, exc * Math.cos(TAU * st.ph), size), 6, 1, damp, decay, dd2, size);
        st.lastL = yL; st.lastR = yR;
        let wl = 0, wr = 0;
        for (const [ln, d, sg] of DAT_TAPS_L) wl += sg * tapAt(T[ln], tw[ln], Math.min(T[ln].length - 1, Math.round(d * size)));
        for (const [ln, d, sg] of DAT_TAPS_R) wr += sg * tapAt(T[ln], tw[ln], Math.min(T[ln].length - 1, Math.round(d * size)));
        const m = clamp(i[7], 0, 1);
        o[0] = xL * (1 - m) + wl * 0.6 * m; o[1] = xR * (1 - m) + wr * 0.6 * m;
    } });

// ---- Output ----------------------------------------------------------------------------------------
// Audio Out: stereo L/R (R follows L when unwired) into the master bus, with a scope buffer for the UI.
const SCOPE_N = 2048;
K('audio_out', { ins: ['l', 'r', 'gain'], outs: ['vl', 'vr'], smooth: ['gain'], defaults: { gain: 0.5 },
    init: () => ({ $ring: new Float32Array(SCOPE_N), rw: 0, pk: 0 }),
    tick(st, i, o, nd, c) {
        const g = i[2], l = i[0] * g, r = (nd.conn[1] ? i[1] : i[0]) * g;
        c.mixL += l; c.mixR += r;
        o[0] = l; o[1] = r;
        const m = (l + r) * 0.5;
        st.$ring[st.rw] = m; st.rw = (st.rw + 1) & (SCOPE_N - 1);
        const a = Math.abs(m); st.pk = a > st.pk ? a : st.pk * 0.99995;
    },
    report(st) {
        const out = new Float32Array(SCOPE_N), r = st.$ring, w = st.rw;
        out.set(r.subarray(w)); out.set(r.subarray(0, w), SCOPE_N - w);
        return { scope: out, peak: st.pk };
    } });

// ---- Flow ------------------------------------------------------------------------------------------
K('send', { ins: ['in'], outs: ['tx'], init: () => ({}), tick(st, i, o) { o[0] = i[0]; } });
K('receive', { ins: ['rx'], outs: ['out'], init: () => ({}), tick(st, i, o) { o[0] = i[0]; } });
K('selector', { ins: ['index', ...range('in', 8)], outs: ['out'], params: ['count'], init: () => ({}),
    tick(st, i, o, nd) { const n = clamp(nd.p.count | 0 || 2, 1, 8); o[0] = i[1 + clamp(Math.round(i[0]), 0, n - 1)]; } });
K('router', { ins: ['in', 'index'], outs: range('out', 8), params: ['count'], init: () => ({}),
    tick(st, i, o, nd) { const n = clamp(nd.p.count | 0 || 2, 1, 8), k = clamp(Math.round(i[1]), 0, n - 1); for (let j = 0; j < 8; j++) o[j] = j === k ? i[0] : 0; } });
K('graph_plotter', { ins: range('in', 8), outs: range('v', 8), init: () => ({}),
    tick(st, i, o) { for (let j = 0; j < 8; j++) o[j] = i[j]; } });

const NULL_KERNEL = { ins: [], outs: [], init: () => ({}), tick() {} };

// ---------------------------------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------------------------------
const SNAP_SECONDS = 0.1;
const SNAP_BUDGET_BYTES = 160 * 1024 * 1024;
const SERIES_HZ = 240;
const FADE_SECONDS = 0.006;

export class Engine {
    constructor(sr, post = () => {}) {
        this.sr = sr;
        this.post = post;
        this.c = { sr, dt: 1 / sr, seed: 1, mixL: 0, mixR: 0, t: 0 };
        this.nodes = new Map();   // id -> runtime node
        this.order = [];
        this.vals = new Float64Array(0);
        this.lv = 0;              // layout version
        this.graphSig = '';
        this.n = 0;               // samples simulated (sim time = n / sr)
        this.playing = false;
        this.pausing = false;
        this.stopped = true;      // at t = 0 with nothing simulated
        this.record = true;       // Record off: playing runs the patch live without moving the timeline or caching
        this.liveN = 0;           // samples run with Record off (time base for live plots)
        this.liveDirty = false;   // state was advanced live since the last seek/reset (diverges from the cache)
        this.snaps = [];
        this.snapBytes = 0;
        this.snapEvery = Math.round(SNAP_SECONDS * sr);
        this.cacheEnd = 0;
        this.maxReached = 0;
        this.pausePoint = null;
        this.needRestore = false;
        this.dirty = false;
        this.smA = 1 - Math.exp(-1 / (0.012 * sr));
        this.seriesStep = Math.max(1, Math.round(sr / SERIES_HZ));
        this.seriesOn = true;
        this.series = { n: [], data: [] };
        this.fade = 0;
        this.dc = { xl: 0, yl: 0, xr: 0, yr: 0 };
        this.blocks = 0;
        this.telEvery = Math.max(1, Math.round(sr / 128 / 60));
        this.cpu = 0;
    }

    // ---- messages ----
    handle(m) {
        switch (m.t) {
            case 'graph': this.setGraph(m); break;
            case 'params': for (const [id, key, v] of m.list) this.setParam(id, key, v); this.afterEdit(); break;
            case 'transport': this.transport(m.cmd, m.v); break;
            case 'config': if ('series' in m) this.seriesOn = !!m.series; break;
        }
    }

    transport(cmd, v) {
        switch (cmd) {
            case 'play': this.play(); break;
            case 'pause': this.pause(); break;
            case 'toggle': this.playing && !this.pausing ? this.pause() : this.play(); break;
            case 'reset': this.reset(); break;
            case 'seek': this.seek(v); break;
            case 'step': this.step(v); break;
            case 'record': this.setRecord(!!v); break;
        }
    }

    // ---- graph ----
    setGraph({ nodes, wires }) {
        const sig = JSON.stringify([nodes.map((n) => [n.id, n.type]), wires]);
        const structural = sig !== this.graphSig;
        this.graphSig = sig;
        const old = this.nodes;
        const next = new Map();
        let size = 0;
        for (const d of nodes) {
            const k = KERNELS[d.type] || NULL_KERNEL;
            const prev = old.get(d.id);
            const reuse = prev && prev.type === d.type;
            const nd = reuse ? prev : { id: d.id, type: d.type, k, p: {}, c: {}, st: null };
            const ins = k.ins || [], outs = k.outs || [];
            // params: report changed relevant keys as edits
            const oldP = nd.p;
            nd.p = d.p || {};
            if (reuse) for (const key of this.relevantKeys(k)) if (JSON.stringify(oldP[key]) !== JSON.stringify(nd.p[key])) { this.onRelevantParam(nd); break; }
            nd.base = size;
            nd.vecOutMask = outs.map((key) => !!k.vecOuts?.includes(key));
            nd.outOff = [];
            let off = 0;
            outs.forEach((key, j) => { nd.outOff[j] = off; off += nd.vecOutMask[j] ? 1 + VEC_MAX : 1; });
            nd.nScalarOut = outs.length - (k.vecOuts?.length || 0);
            nd.outSize = off;
            size += off;
            nd.ins = ins;
            nd.vecInMask = ins.map((key) => !!k.vecIns?.includes(key));
            nd.vin = ins.map((_, j) => j).filter((j) => nd.vecInMask[j]);
            nd.vi = ins.map((_, j) => (nd.vecInMask[j] ? new Float64Array(1 + VEC_MAX) : null));
            nd.inIndex = Object.fromEntries(ins.map((key, j) => [key, j]));
            nd.outIndex = Object.fromEntries(outs.map((key, j) => [key, j]));
            nd.i = new Float64Array(ins.length);
            nd.conn = new Uint8Array(ins.length);
            nd.sm = new Uint8Array(ins.map((key) => (k.smooth?.includes(key) ? 1 : 0)));
            nd.pt = new Float64Array(ins.length);
            const oldPv = reuse && nd.pv?.length === ins.length ? nd.pv : null;
            this.computeTargets(nd);
            nd.pv = oldPv || nd.pt.slice();
            nd.c = reuse ? nd.c : {};
            k.prep?.(nd, this.c);
            if (!reuse) nd.st = k.init(nd, this.c);
            nd.oldOut = reuse ? nd.oAll : null;
            next.set(d.id, nd);
        }
        const vals = new Float64Array(size);
        for (const nd of next.values()) {
            nd.oAll = vals.subarray(nd.base, nd.base + nd.outSize);
            nd.o = vals.subarray(nd.base, nd.base + nd.nScalarOut);
            nd.vo = (nd.k.vecOuts || []).map((key) => { const j = nd.outIndex[key], a = nd.base + nd.outOff[j]; return vals.subarray(a, a + 1 + VEC_MAX); });
            if (nd.oldOut && nd.oldOut.length === nd.oAll.length) nd.oAll.set(nd.oldOut);
            nd.oldOut = null;
        }
        // wires -> per input source lists
        const srcLists = new Map();
        for (const w of wires) {
            const from = next.get(w.f), to = next.get(w.t);
            if (!from || !to) continue;
            const oi = from.outIndex[w.fo], ii = to.inIndex[w.ti];
            if (oi === undefined || ii === undefined) continue;
            const key = to.id;
            if (!srcLists.has(key)) srcLists.set(key, to.ins.map(() => []));
            srcLists.get(key)[ii].push({ node: from, idx: from.base + from.outOff[oi], vec: from.vecOutMask[oi] });
        }
        for (const nd of next.values()) {
            const lists = srcLists.get(nd.id) || nd.ins.map(() => []);
            nd.cnt = new Int32Array(lists.map((l) => l.length));
            nd.start = new Int32Array(lists.length);
            const flat = [];
            nd.vsrc = lists.map((l, j) => (nd.vecInMask[j] ? l.map((x) => ({ idx: x.idx, vec: x.vec })) : null));
            lists.forEach((l, j) => {
                nd.conn[j] = l.length ? 1 : 0;
                nd.start[j] = flat.length;
                if (nd.vecInMask[j]) { nd.cnt[j] = 0; return; } // gathered lane by lane in tick
                for (const x of l) flat.push(x.vec ? x.idx + 1 : x.idx); // a vector into a scalar input: its first item
            });
            nd.src = new Int32Array(flat);
            nd.deps = lists.flat().map((s) => s.node);
        }
        // order: depth-first so sources run before their consumers; edges that close a loop read last sample
        const order = [], mark = new Map();
        const visit = (nd) => {
            mark.set(nd, 1);
            for (const s of nd.deps) if (!mark.has(s)) visit(s);
            mark.set(nd, 2);
            order.push(nd);
        };
        for (const nd of next.values()) if (!mark.has(nd)) visit(nd);
        this.nodes = next;
        this.order = order;
        this.vals = vals;
        this.lv++;
        this.series = { n: [], data: [] };
        this.post({ t: 'layout', lv: this.lv, size, nodes: Object.fromEntries([...next.values()].map((nd) => [nd.id,
            { base: nd.base, outs: nd.k.outs || [], idx: nd.outOff.map((o) => nd.base + o), vec: nd.vecOutMask }])) });
        if (structural) this.invalidate();
        if (!this.playing) {
            if (this.needRestore && this.pausePoint) this.restore(this.pausePoint);
            this.pausePoint = this.capture();
            this.needRestore = false;
            this.dirty = true;
        }
        this.afterEdit();
    }

    relevantKeys(k) { return [...(k.params || []), ...(k.ins || [])]; }

    computeTargets(nd) {
        const d = nd.k.defaults || {};
        nd.ins.forEach((key, j) => {
            let v = nd.p[key];
            if (typeof v === 'boolean') v = v ? 1 : 0;
            v = typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v) ? +v : (d[key] ?? 0));
            nd.pt[j] = v;
        });
    }

    setParam(id, key, v) {
        const nd = this.nodes.get(id);
        if (!nd) return;
        if (JSON.stringify(nd.p[key]) === JSON.stringify(v)) return;
        nd.p[key] = v;
        if (!this.relevantKeys(nd.k).includes(key)) return;
        if (nd.inIndex[key] !== undefined) this.computeTargets(nd);
        if (nd.k.params?.includes(key)) nd.k.prep?.(nd, this.c);
        this.onRelevantParam(nd);
    }

    onRelevantParam(nd) {
        this.invalidate();
        if (this.stopped && !this.playing && !this.liveDirty) { // nothing simulated yet: starting state follows the settings
            nd.st = nd.k.init(nd, this.c);
            if (nd.pv && nd.pt) nd.pv.set(nd.pt);
            if (this.pausePoint) { const e = this.pausePoint.m.get(nd.id); if (e) e.st = cloneSt(nd.st); }
        }
        this.dirty = true;
    }

    afterEdit() { if (!this.playing && this.dirty) this.probe(); }

    /** Discard the future: snapshots after now; the cache ends here. */
    invalidate() {
        if (this.snaps.length && this.snaps[this.snaps.length - 1].n > this.n) {
            this.snaps = this.snaps.filter((s) => s.n <= this.n);
            this.snapBytes = this.snaps.reduce((a, s) => a + s.bytes, 0);
        }
        if (this.cacheEnd > this.n) this.cacheEnd = this.n;
    }

    // ---- state capture ----
    capture() {
        const m = new Map();
        let bytes = 64;
        for (const nd of this.nodes.values()) {
            const st = cloneSt(nd.st);
            m.set(nd.id, { type: nd.type, st, pv: nd.pv.slice(), o: nd.oAll.slice() });
            bytes += sizeOf(st) + nd.pv.byteLength + nd.oAll.byteLength + 64;
        }
        return { n: this.n, m, bytes };
    }
    restore(snap) {
        for (const nd of this.nodes.values()) {
            const e = snap.m.get(nd.id);
            if (e && e.type === nd.type) {
                nd.st = cloneSt(e.st);
                if (e.pv.length === nd.pv.length) nd.pv.set(e.pv); else nd.pv.set(nd.pt);
                if (e.o.length === nd.oAll.length) nd.oAll.set(e.o); else nd.oAll.fill(0);
            } else {
                nd.st = nd.k.init(nd, this.c);
                nd.pv.set(nd.pt);
                nd.oAll.fill(0);
            }
        }
        this.n = snap.n;
    }

    // ---- simulation ----
    tick() {
        const c = this.c, vals = this.vals, smA = this.smA;
        c.mixL = 0; c.mixR = 0; c.t = this.n / this.sr;
        const order = this.order;
        for (let q = 0; q < order.length; q++) {
            const nd = order[q], inp = nd.i, cnt = nd.cnt;
            for (let j = 0; j < inp.length; j++) {
                const k = cnt[j];
                if (k === 0) {
                    if (nd.sm[j]) { nd.pv[j] += (nd.pt[j] - nd.pv[j]) * smA; inp[j] = nd.pv[j]; }
                    else inp[j] = nd.pt[j];
                } else if (k === 1) inp[j] = vals[nd.src[nd.start[j]]];
                else { let s = 0; const a = nd.start[j]; for (let r = 0; r < k; r++) s += vals[nd.src[a + r]]; inp[j] = s; }
            }
            for (let q2 = 0; q2 < nd.vin.length; q2++) { // vector inputs: sum the wires lane by lane
                const j = nd.vin[q2], acc = nd.vi[j], srcs = nd.vsrc[j];
                const prev = acc[0] | 0;
                for (let r = 1; r <= prev; r++) acc[r] = 0;
                let L = 0;
                for (let w = 0; w < srcs.length; w++) {
                    const sx = srcs[w];
                    if (sx.vec) { const n = vals[sx.idx] | 0; for (let r = 0; r < n; r++) acc[1 + r] += vals[sx.idx + 1 + r]; if (n > L) L = n; }
                    else { acc[1] += vals[sx.idx]; if (L < 1) L = 1; }
                }
                acc[0] = L;
                inp[j] = L ? acc[1] : (srcs.length ? 0 : inp[j]);
            }
            nd.k.tick(nd.st, inp, nd.o, nd, c);
            const o = nd.o;
            for (let j = 0; j < o.length; j++) {
                const v = o[j];
                if (!(v > -1e15 && v < 1e15)) { o[j] = 0; if (v !== v) nd.st = nd.k.init(nd, c); } // self-heal NaN
            }
        }
    }

    /** One sample forward, with cache bookkeeping at the front of the simulated range. */
    advance(record) {
        this.tick();
        this.n++;
        if (this.n > this.cacheEnd) {
            this.cacheEnd = this.n;
            if (this.n > this.maxReached) this.maxReached = this.n;
            const last = this.snaps[this.snaps.length - 1];
            if (!last || this.n - last.n >= this.snapEvery) this.addSnap();
        }
        if (record && this.seriesOn && this.n % this.seriesStep === 0) {
            this.series.n.push(this.n);
            this.series.data.push(this.vals.slice());
        }
    }

    addSnap() {
        const s = this.capture();
        this.snaps.push(s);
        this.snapBytes += s.bytes;
        while (this.snapBytes > SNAP_BUDGET_BYTES && this.snaps.length > 3) { // thin: keep every other one
            this.snaps = this.snaps.filter((_, k) => k % 2 === 0 || k === this.snaps.length - 1);
            this.snapBytes = this.snaps.reduce((a, x) => a + x.bytes, 0);
            this.snapEvery *= 2;
        }
    }

    /** Record on: playing advances the timeline and caches (Blender-like). Off: the patch runs live, time stays put. */
    setRecord(on) {
        if (on === this.record) return;
        this.flushSeries();
        this.record = on;
        if (on && this.playing) this.beginRecording();
        this.postTel();
    }

    /** Recording continues from the current state: if it was advanced live, what was cached after now no longer follows. */
    beginRecording() {
        if (this.liveDirty) { this.invalidate(); this.liveDirty = false; }
        if (this.stopped) {
            this.snaps = [this.capture()];
            this.snapBytes = this.snaps[0].bytes;
            this.cacheEnd = 0;
            this.stopped = false;
        }
    }

    /** One sample with Record off: the patch runs but simulation time does not advance and nothing is cached. */
    advanceLive() {
        this.tick();
        this.liveN++;
        this.liveDirty = true;
        if (this.seriesOn && this.liveN % this.seriesStep === 0) {
            this.series.n.push(this.liveN);
            this.series.data.push(this.vals.slice());
        }
    }

    play() {
        if (this.playing && !this.pausing) return;
        if (this.needRestore && this.pausePoint) this.restore(this.pausePoint);
        this.needRestore = false;
        if (this.record) this.beginRecording();
        this.playing = true;
        this.pausing = false;
        // (no telemetry here: the restored start point's outputs predate its first tick; the first
        // rendered block reports real values)
    }

    pause() {
        if (!this.playing || this.pausing) return;
        this.pausing = true; // keep running until the output has faded out (a few ms), then stop
    }

    finishPause() {
        this.playing = false;
        this.pausing = false;
        this.fade = 0;
        this.pausePoint = this.capture();
        this.needRestore = false;
        this.postTel();
    }

    reset() {
        this.playing = false; this.pausing = false; this.stopped = true;
        this.n = 0; this.cacheEnd = 0; this.maxReached = 0;
        this.snaps = []; this.snapBytes = 0; this.snapEvery = Math.round(SNAP_SECONDS * this.sr);
        this.c.seed++;
        this.fade = 0;
        this.liveN = 0; this.liveDirty = false;
        for (const nd of this.nodes.values()) { nd.st = nd.k.init(nd, this.c); nd.pv.set(nd.pt); nd.oAll.fill(0); }
        this.series = { n: [], data: [] };
        this.pausePoint = this.capture();
        this.needRestore = false;
        this.dirty = true;
        this.probe(true);
    }

    seek(t) {
        if (!this.snaps.length) return;
        const target = clamp(Math.round(t * this.sr), 0, this.cacheEnd);
        let s = this.snaps[0];
        for (const x of this.snaps) { if (x.n <= target) s = x; else break; }
        // already between that snapshot and the target, moving forward: just continue
        if (!(this.n <= target && this.n >= s.n && !this.needRestore && !this.liveDirty)) this.restore(s);
        this.liveDirty = false;
        this.needRestore = false;
        this.flushSeries();
        while (this.n < target) this.advance(false);
        if (!this.playing) { this.pausePoint = this.capture(); }
        this.postTel();
    }

    /** Step by dt seconds while paused (forward may simulate new time). */
    step(dt) {
        if (this.playing) this.finishPause();
        const target = Math.max(0, Math.round((this.n / this.sr + dt) * this.sr));
        if (target <= this.cacheEnd) { this.seek(target / this.sr); return; }
        if (this.needRestore && this.pausePoint) this.restore(this.pausePoint);
        this.beginRecording();
        while (this.n < target) this.advance(true);
        this.pausePoint = this.capture();
        this.needRestore = false;
        this.postTel();
    }

    /** While paused: show what the patch outputs now with the current settings (one tick, then undone). */
    probe(force = false) {
        if (this.playing) return;
        if (!this.dirty && !force) return;
        this.dirty = false;
        if (!this.pausePoint) this.pausePoint = this.capture();
        else if (this.needRestore) this.restore(this.pausePoint);
        for (const nd of this.nodes.values()) nd.pv.set(nd.pt);
        this.tick();
        this.needRestore = true;
        this.postTel();
    }

    /** Render one block. L/R may be null (tests). */
    render(L, R, frames = 128) {
        const N = L ? L.length : frames;
        const fadeStep = 1 / Math.max(1, FADE_SECONDS * this.sr);
        const dc = this.dc;
        for (let s = 0; s < N; s++) {
            let l = 0, r = 0;
            if (this.playing) {
                if (this.record) this.advance(true); else this.advanceLive();
                l = this.c.mixL; r = this.c.mixR;
                if (this.pausing) { this.fade -= fadeStep; if (this.fade <= 0) { this.finishPause(); } }
                else if (this.fade < 1) this.fade = Math.min(1, this.fade + fadeStep);
                l *= this.fade; r *= this.fade;
            }
            // master: DC blocker + transparent-below-0.9 soft clip
            const yl = l - dc.xl + 0.9995 * dc.yl; dc.xl = l; dc.yl = yl;
            const yr = r - dc.xr + 0.9995 * dc.yr; dc.xr = r; dc.yr = yr;
            if (L) L[s] = softClip(yl);
            if (R) R[s] = softClip(yr);
        }
        if (this.playing && ++this.blocks % this.telEvery === 0) this.postTel();
    }

    flushSeries() { this.series = { n: [], data: [] }; }

    postTel() {
        const msg = {
            t: 'tel', lv: this.lv, n: this.n, sr: this.sr,
            mode: this.playing && !this.pausing ? 'playing' : this.stopped ? 'stopped' : 'paused',
            record: this.record, liveN: this.liveN,
            cacheStart: this.snaps.length ? this.snaps[0].n : 0, cacheEnd: this.cacheEnd, maxReached: this.maxReached,
            vals: this.vals.slice(),
        };
        if (this.series.n.length) {
            const nv = this.vals.length, cnt = this.series.n.length;
            const data = new Float32Array(cnt * nv);
            this.series.data.forEach((v, k) => { if (v.length === nv) data.set(v, k * nv); });
            msg.series = { n: Float64Array.from(this.series.n), nv, data, live: !this.record };
            this.series = { n: [], data: [] };
        }
        const reports = {};
        let any = false;
        for (const nd of this.nodes.values()) {
            if (!nd.k.report) continue;
            const r = nd.k.report(nd.st, nd, this.c);
            if (r !== undefined) { reports[nd.id] = r; any = true; }
        }
        if (any) msg.reports = reports;
        this.post(msg);
    }
}

export function softClip(x) {
    const a = Math.abs(x);
    if (a <= 0.9) return x;
    return Math.sign(x) * (0.9 + 0.1 * Math.tanh((a - 0.9) / 0.1));
}

// ---------------------------------------------------------------------------------------------------
// AudioWorklet registration
// ---------------------------------------------------------------------------------------------------
if (typeof registerProcessor === 'function' && typeof AudioWorkletProcessor === 'function') {
    class NodeSynthEngineProcessor extends AudioWorkletProcessor {
        constructor() {
            super();
            this.engine = new Engine(sampleRate, (msg) => this.port.postMessage(msg));
            this.port.onmessage = (e) => {
                try { this.engine.handle(e.data); }
                catch (err) { this.port.postMessage({ t: 'error', message: String(err?.stack || err) }); }
            };
        }
        process(inputs, outputs) {
            const out = outputs[0];
            try { this.engine.render(out[0] || null, out[1] || null, 128); }
            catch (err) { this.port.postMessage({ t: 'error', message: String(err?.stack || err) }); }
            return true;
        }
    }
    registerProcessor('node-synth-engine', NodeSynthEngineProcessor);
}
