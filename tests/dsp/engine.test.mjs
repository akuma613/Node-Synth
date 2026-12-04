// Unit tests for the DSP engine (run: node tests/dsp/engine.test.mjs)
import { Engine, KERNELS, svfMagnitude, biquadCoeffs, biquadMagnitude } from '../../js/dsp/engine.worklet.js';

const SR = 48000;
let failures = 0, passes = 0;
const VERBOSE = process.env.VERBOSE;
const ok = (cond, msg) => { if (cond) { passes++; if (VERBOSE) console.log('  ok:', msg); } else { failures++; console.log('FAIL:', msg); } };
const near = (a, b, tol, msg) => ok(Math.abs(a - b) <= tol, `${msg}: got ${a}, want ${b} ±${tol}`);

/** Build an engine with nodes {id: [type, params]} and wires [[from, outKey, to, inKey]]. */
function make(nodes, wires, sr = SR) {
    const msgs = [];
    const e = new Engine(sr, (m) => msgs.push(m));
    e.handle({ t: 'graph', nodes: Object.entries(nodes).map(([id, [type, p]]) => ({ id, type, p: p || {} })),
        wires: wires.map(([f, fo, t, ti]) => ({ f, fo, t, ti })) });
    e.msgs = msgs;
    return e;
}
const out = (e, id, key) => { const nd = e.nodes.get(id); return nd.o[nd.outIndex[key]]; };
/** Run n samples, collecting a node output each sample. */
function run(e, n, id, key) {
    if (!e.playing) e.handle({ t: 'transport', cmd: 'play' });
    const res = new Float64Array(n);
    for (let s = 0; s < n; s++) { e.advance(false); res[s] = id ? out(e, id, key) : 0; }
    return res;
}
function rms(a, from = 0) { let s = 0; for (let k = from; k < a.length; k++) s += a[k] * a[k]; return Math.sqrt(s / (a.length - from)); }
/** Magnitude of the DFT bin nearest freq f (Goertzel-ish via direct sum, Hann window). */
function toneMag(x, f, sr = SR) {
    let re = 0, im = 0; const N = x.length;
    for (let k = 0; k < N; k++) { const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (N - 1)); re += x[k] * w * Math.cos((2 * Math.PI * f * k) / sr); im -= x[k] * w * Math.sin((2 * Math.PI * f * k) / sr); }
    return (2 * Math.sqrt(re * re + im * im)) / (N * 0.5);
}

// ---- every kernel ticks without NaN on default params --------------------------------------------
for (const type of Object.keys(KERNELS)) {
    const e = make({ a: ['lfo', { freq: 3 }], n: [type, {}] }, KERNELS[type].ins?.length ? [['a', 'bi', 'n', KERNELS[type].ins[0]]] : []);
    let bad = false;
    try { for (let s = 0; s < 4800; s++) { e.advance(false); for (const v of e.nodes.get('n').o) if (!Number.isFinite(v)) bad = true; } }
    catch (err) { bad = true; console.log(type, err); }
    ok(!bad, `kernel ${type} runs cleanly`);
}

// ---- LFO -> Audio Out: the original request ---------------------------------------------------------
{
    const e = make({ lfo: ['lfo', { freq: 440, wave: 'SINE' }], out: ['audio_out', { gain: 1 }] }, [['lfo', 'bi', 'out', 'l']]);
    e.handle({ t: 'transport', cmd: 'play' });
    const L = new Float32Array(128), R = new Float32Array(128);
    let peak = 0;
    for (let b = 0; b < 40; b++) { e.render(L, R); for (const v of L) peak = Math.max(peak, Math.abs(v)); }
    ok(peak > 0.5, `LFO into Audio Out is audible (peak ${peak.toFixed(3)})`);
    ok(Math.abs(L[5] - R[5]) < 1e-9, 'Audio Out R follows L when unwired');
}

// ---- Oscillator band-limiting: PolyBLEP saw aliasing is far below naive --------------------------
{
    const f0 = 3517; // high, non-harmonic to SR: aliases land between harmonics
    const e = make({ o: ['oscillator', { freq: f0, wave: 'sawtooth' }] }, []);
    const x = run(e, 16384, 'o', 'out');
    const naive = new Float64Array(16384); let ph = 0;
    for (let k = 0; k < naive.length; k++) { naive[k] = 2 * ph - 1; ph += f0 / SR; ph -= Math.floor(ph); }
    // first alias of harmonic 7 (24619 Hz) folds to 48000-24619 = 23381; harmonic 8 (28136) -> 19864
    const alias = 48000 - 8 * f0;
    const a1 = toneMag(x, alias), a0 = toneMag(naive, alias);
    ok(a1 < a0 * 0.35, `PolyBLEP saw alias at ${alias} Hz reduced (${a1.toExponential(2)} vs naive ${a0.toExponential(2)})`);
    near(toneMag(x, f0), 2 / Math.PI, 0.05, 'saw fundamental amplitude');
    for (const wave of ['square', 'triangle', 'sine']) {
        const y = run(make({ o: ['oscillator', { freq: 220, wave }] }, []), 9600, 'o', 'out');
        const pk = Math.max(...y.map(Math.abs));
        ok(pk > 0.9 && pk < 1.2, `${wave} peak ≈ 1 (${pk.toFixed(3)})`);
    }
    // triangle: alias reduction vs naive
    const ft = 4410.7;
    const tri = run(make({ o: ['oscillator', { freq: ft, wave: 'triangle' }] }, []), 16384, 'o', 'out');
    const nt = new Float64Array(16384); ph = 0;
    for (let k = 0; k < nt.length; k++) { nt[k] = 1 - 4 * Math.abs(ph - 0.5); ph += ft / SR; ph -= Math.floor(ph); }
    const at = 48000 - 7 * ft;
    ok(toneMag(tri, at) < toneMag(nt, at) * 0.5, `PolyBLAMP triangle alias at ${at.toFixed(0)} Hz reduced (${toneMag(tri, at).toExponential(2)} vs ${toneMag(nt, at).toExponential(2)})`);
}

// ---- SVF matches its analytic response ----------------------------------------------------------
for (const mode of ['LP', 'HP', 'BP', 'NOTCH']) {
    for (const f of [200, 1000, 5000]) {
        const e = make({ o: ['oscillator', { freq: f, wave: 'sine' }], fl: ['filter', { cutoff: 1000, q: 2, mode }] }, [['o', 'out', 'fl', 'in']]);
        const y = run(e, 24000, 'fl', 'out');
        const meas = rms(y, 12000) * Math.SQRT2, want = svfMagnitude(mode, 1000, 2, f, SR);
        near(meas, want, 0.03 + want * 0.03, `SVF ${mode} @${f}Hz`);
    }
}
// ---- EQ: biquad response matches coefficient maths ---------------------------------------------
{
    const p = { lowGain: 6, midGain: -9, highGain: 3, lowFreq: 150, midFreq: 1200, midQ: 1.2, highFreq: 6000 };
    for (const f of [60, 1200, 12000]) {
        const e = make({ o: ['oscillator', { freq: f, wave: 'sine' }], eq: ['eq3', p] }, [['o', 'out', 'eq', 'in']]);
        const y = run(e, 24000, 'eq', 'out');
        const want = biquadMagnitude(biquadCoeffs('lowshelf', 150, 6, 0.707, SR), f, SR) * biquadMagnitude(biquadCoeffs('peak', 1200, -9, 1.2, SR), f, SR) * biquadMagnitude(biquadCoeffs('highshelf', 6000, 3, 0.707, SR), f, SR);
        near(rms(y, 12000) * Math.SQRT2, want, want * 0.03, `EQ @${f}Hz`);
    }
    near(20 * Math.log10(biquadMagnitude(biquadCoeffs('peak', 1200, -9, 1.2, SR), 1200, SR)), -9, 0.01, 'peak gain at centre');
}

// ---- Logic & feedback ---------------------------------------------------------------------------
{
    const e = make({ a: ['input', { value: 1 }], b: ['input', { value: 0 }], g: ['gate', { gateType: 'XOR' }] }, [['a', 'out', 'g', 'a'], ['b', 'out', 'g', 'b']]);
    run(e, 2); ok(out(e, 'g', 'out') === 1, 'XOR(1,0) = 1');
    e.handle({ t: 'params', list: [['b', 'value', 1]] }); run(e, 2); ok(out(e, 'g', 'out') === 0, 'XOR(1,1) = 0 after param change');
    // NOT feeding itself: oscillates every sample (one-sample feedback delay)
    const f = make({ n: ['gate', { gateType: 'NOT' }] }, [['n', 'out', 'n', 'b']]);
    const y = run(f, 6, 'n', 'out');
    ok(y[0] !== y[1] && y[1] !== y[2], `NOT loop toggles each sample (${[...y]})`);
    // accumulator: math ADD fed back = counter
    const c = make({ one: ['float_input', { value: 1 }], add: ['math_op', { operation: 'ADD' }] }, [['one', 'out', 'add', 'a'], ['add', 'out', 'add', 'b']]);
    const z = run(c, 100, 'add', 'out');
    near(z[99], 100, 1e-9, 'feedback accumulator counts samples');
}
// ---- multiple wires into one input are summed ----------------------------------------------------
{
    const e = make({ a: ['float_input', { value: 2 }], b: ['float_input', { value: 3 }], o: ['output', {}] }, [['a', 'out', 'o', 'in'], ['b', 'out', 'o', 'in']]);
    run(e, 2); near(out(e, 'o', 'v'), 5, 0, 'two wires into one input sum');
}

// ---- Envelope ------------------------------------------------------------------------------------
{
    const e = make({ g: ['input', { value: 0 }], env: ['envelope', { attack: 0.01, decay: 0.02, sustain: 0.5, release: 0.05, curve: 'LINEAR', mode: 'GATE' }] }, [['g', 'out', 'env', 'gate']]);
    run(e, 10);
    e.handle({ t: 'params', list: [['g', 'value', 1]] });
    const a = run(e, Math.round(0.005 * SR), 'env', 'out');
    near(a[a.length - 1], 0.5, 0.01, 'linear attack halfway at 5 ms');
    run(e, Math.round(0.03 * SR));
    near(out(e, 'env', 'out'), 0.5, 1e-6, 'sustain level');
    e.handle({ t: 'params', list: [['g', 'value', 0]] });
    run(e, Math.round(0.025 * SR));
    near(out(e, 'env', 'out'), 0.25, 0.01, 'release halfway');
    run(e, Math.round(0.03 * SR));
    near(out(e, 'env', 'out'), 0, 1e-9, 'release ends at 0');
    // TRIGGER mode
    const t = make({ g: ['input', { value: 0 }], env: ['envelope', { attack: 0.001, decay: 0.001, sustain: 0.8, release: 0.01, hold: 0.02, mode: 'TRIGGER', curve: 'EXP' }] }, [['g', 'out', 'env', 'gate']]);
    run(t, 4); t.handle({ t: 'params', list: [['g', 'value', 1]] }); run(t, 4); t.handle({ t: 'params', list: [['g', 'value', 0]] });
    run(t, Math.round(0.01 * SR)); near(out(t, 'env', 'out'), 0.8, 1e-6, 'trigger mode sustains after gate drops');
    run(t, Math.round(0.03 * SR)); near(out(t, 'env', 'out'), 0, 1e-9, 'trigger mode releases after hold');
}

// ---- Sequencer timing ----------------------------------------------------------------------------
{
    const grid = Array.from({ length: 16 }, () => Array(32).fill(false)); grid[0][0] = grid[0][2] = true;
    const e = make({ s: ['beat_sequencer', { rows: 1, steps: 4, tempo: 120, gridData: grid, rowVal_0: 1, offset: 0 }] }, []);
    const y = run(e, SR, 's', 'row0'); const st = run(e, 1, 's', 'step');
    // 120 BPM, 16ths: 8 steps/s -> step length 6000 samples
    ok(y[10] === 1 && y[6010] === 0 && y[12010] === 1, 'sequencer steps on 16ths at 120 BPM');
}

// ---- Delay: an impulse comes back after `time` ms -----------------------------------------------
{
    const e = make({ g: ['input', { value: 0 }], d: ['delay', { time: 100, feedback: 0, mix: 1, damp: 20000 }] }, [['g', 'out', 'd', 'in']]);
    run(e, 1); e.handle({ t: 'params', list: [['g', 'value', 1]] });
    run(e, 1); e.handle({ t: 'params', list: [['g', 'value', 0]] });
    const y = run(e, 6000, 'd', 'out');
    let pk = 0, at = 0; y.forEach((v, k) => { if (Math.abs(v) > pk) { pk = Math.abs(v); at = k; } });
    near(at + 2, 4800, 3, 'delay impulse returns at 100 ms');
}
// ---- Reverb: decays, stereo is decorrelated, and stays finite with max settings -----------------
{
    const e = make({ n: ['noise', { level: 0.5, color: 'white' }], g: ['amplifier', { gain: 1 }], env: ['input', { value: 1 }], r: ['reverb', { mix: 1, decay: 0.7, predelay: 0 }] },
        [['n', 'out', 'g', 'in'], ['env', 'out', 'g', 'cv'], ['g', 'out', 'r', 'in']]);
    run(e, SR / 2);
    e.handle({ t: 'params', list: [['env', 'value', 0]] });
    const L = run(e, SR * 2, 'r', 'out');
    const early = rms(L.subarray(0, 4800)), late = rms(L.subarray(SR * 2 - 4800));
    ok(early > 0.01 && late < early * 0.05, `reverb tail decays (early ${early.toFixed(4)}, late ${late.toExponential(2)})`);
    const e2 = make({ n: ['noise', { level: 0.5 }], r: ['reverb', { mix: 1, decay: 0.995, damping: 0, size: 2, mod: 2 }] }, [['n', 'out', 'r', 'in']]);
    const y = run(e2, SR * 3, 'r', 'out');
    ok(y.every(Number.isFinite) && Math.max(...y.subarray(SR * 2).map(Math.abs)) < 50, 'reverb stable at max decay');
    // decorrelation
    const e3 = make({ n: ['noise', { level: 0.5 }], r: ['reverb', { mix: 1 }] }, [['n', 'out', 'r', 'in']]);
    run(e3, SR); let sxy = 0, sx = 0, sy = 0;
    for (let k = 0; k < SR; k++) { e3.advance(false); const a = out(e3, 'r', 'out'), b = out(e3, 'r', 'outR'); sxy += a * b; sx += a * a; sy += b * b; }
    const corr = sxy / Math.sqrt(sx * sy);
    ok(Math.abs(corr) < 0.5, `reverb L/R decorrelated (r = ${corr.toFixed(3)})`);
}
// ---- Compressor: steady-state gain matches the static curve -------------------------------------
{
    const e = make({ o: ['oscillator', { freq: 1000, wave: 'square', level: 1 }], c: ['compressor', { threshold: -20, ratio: 4, knee: 0, attack: 0.001, release: 0.05, makeup: 0 }] }, [['o', 'out', 'c', 'in']]);
    run(e, SR / 2);
    // square at 0 dBFS: 20 dB over -> output -20 + 20/4 = -15 dB -> GR 15 dB
    near(out(e, 'c', 'gr'), 15, 0.3, 'compressor gain reduction');
}
// ---- Distortion: ADAA keeps aliasing lower than naive tanh --------------------------------------
{
    const f0 = 5003;
    const e = make({ o: ['oscillator', { freq: f0, wave: 'sine' }], d: ['distortion', { drive: 24, tone: 20000, mix: 1, shape: 'HARD' }] }, [['o', 'out', 'd', 'in']]);
    const y = run(e, 16384, 'd', 'out');
    const naive = new Float64Array(16384);
    for (let k = 0; k < naive.length; k++) naive[k] = Math.max(-1, Math.min(1, Math.sin(2 * Math.PI * f0 * (k + 1) / SR) * 10 ** (24 / 20)));
    const alias = 48000 - 5 * f0; // 5th harmonic folds to 22985
    const alias2 = 7 * f0 - 48000; // 7th folds to -12979 -> 12979
    ok(toneMag(y, alias2) < toneMag(naive, alias2) * 0.7, `ADAA hard clip alias at ${alias2} Hz lower (${toneMag(y, alias2).toExponential(2)} vs ${toneMag(naive, alias2).toExponential(2)})`);
}

// ---- Loop recorder: records, then loops the take; scrub picks a sample ---------------------------
{
    const e = make({ l: ['lfo', { freq: 5, wave: 'SAWTOOTH' }], rec: ['input', { value: 1 }], play: ['input', { value: 0 }], lr: ['loop_recorder', { speed: 1, clipMax: 1 }] },
        [['l', 'out', 'lr', 'in'], ['rec', 'out', 'lr', 'rec'], ['play', 'out', 'lr', 'play']]);
    const recorded = run(e, 4800, 'l', 'out');      // 0.1 s of a 5 Hz saw = half a cycle
    e.handle({ t: 'params', list: [['rec', 'value', 0], ['play', 'value', 1]] });
    run(e, 1);
    const pb = run(e, 9600, 'lr', 'out');
    let worst = 0; for (let k = 0; k < 9000; k++) worst = Math.max(worst, Math.abs(pb[k] - recorded[(k + 2) % 4800]));
    ok(worst < 0.01, `loop recorder plays the take back in a loop (worst diff ${worst.toExponential(2)})`);
    e.handle({ t: 'params', list: [['play', 'value', 0], ['lr', 'scrub', 0.5]] });
    run(e, 2); near(out(e, 'lr', 'out'), recorded[2400], 0.002, 'scrub 0.5 outputs the middle sample');
    const rep = KERNELS.loop_recorder.report(e.nodes.get('lr').st, e.nodes.get('lr'), e.c);
    ok(rep.overview && rep.overview.length === 400 && Math.abs(rep.len - 0.1) < 0.001, 'recorder reports length and a waveform overview');
}
// ---- Keyboard, quantize, key88, harmonic synth, panner, bitcrusher, S&H, slew --------------------
{
    const e = make({ kb: ['keyboard_input', { tonic: 261.63, held: [] }] }, []);
    run(e, 10); ok(out(e, 'kb', 'gate') === 0, 'keyboard gate low with no keys');
    e.handle({ t: 'params', list: [['kb', 'held', [9]]] }); run(e, 10);
    near(out(e, 'kb', 'freq'), 440, 1e-9, 'keyboard: 9 semitones above C4 = A4'); ok(out(e, 'kb', 'gate') === 1, 'keyboard gate high');
    e.handle({ t: 'params', list: [['kb', 'held', [9, 12]]] }); const g = run(e, 300, 'kb', 'gate');
    ok(g[0] === 0 && g[299] === 1, 'keyboard retriggers the gate for a legato note');
    e.handle({ t: 'params', list: [['kb', 'held', [9]]] }); const g2 = run(e, 300, 'kb', 'gate');
    ok(g2.every((v) => v === 1) && Math.abs(out(e, 'kb', 'freq') - 440) < 1e-9, 'releasing one of two keys falls back to the other without retriggering');
    const q = make({ q: ['quantize', { in: 450, amount: 261.63, enabled: true, mode: 'SCALE', scaleType: 'MAJOR' }], q2: ['quantize', { in: 0.37, amount: 0.25, enabled: true, mode: 'FLOAT' }] }, []);
    run(q, 2); near(out(q, 'q', 'out'), 440, 0.01, 'quantize snaps 450 Hz to A4 in C major'); near(out(q, 'q2', 'out'), 0.25, 1e-12, 'quantize rounds to step');
    const k = make({ k: ['key88', { index: 40 }] }, []); run(k, 2);
    ok(out(k, 'k', 'midi') === 60 && Math.abs(out(k, 'k', 'freq') - 261.6256) < 1e-3, 'key 40 = middle C');
    const h = make({ h: ['harmonic_synth', { freq: 200, level: 1, gains: [1, 0, 0.5] }] }, []);
    const y = run(h, 24000, 'h', 'out');
    near(toneMag(y, 200), 1 / 1.5, 0.02, 'harmonic synth fundamental (normalised by the sum of gains)');
    near(toneMag(y, 600), 0.5 / 1.5, 0.02, 'harmonic synth 3rd harmonic'); ok(toneMag(y, 400) < 0.01, 'harmonic synth: silent 2nd harmonic');
    const p = make({ v: ['float_input', { value: 1 }], p: ['panner', { pan: -1 }] }, [['v', 'out', 'p', 'in']]); run(p, 2000);
    ok(Math.abs(out(p, 'p', 'out') - 1) < 1e-6 && Math.abs(out(p, 'p', 'outR')) < 1e-6, 'panner hard left');
    const b = make({ v: ['float_input', { value: 0.3 }], b: ['bitcrusher', { bits: 2, rate: 1, mix: 1 }] }, [['v', 'out', 'b', 'in']]); run(b, 2000);
    near(out(b, 'b', 'out'), 0.5, 1e-12, 'bitcrusher: 2 bits quantises 0.3 to 0.5');
    const sh = make({ l: ['lfo', { freq: 3, wave: 'SAWTOOTH' }], c: ['lfo', { freq: 10, wave: 'SQUARE' }], s: ['sample_hold', {}] }, [['l', 'out', 's', 'in'], ['c', 'out', 's', 'trig']]);
    const z = run(sh, 16800, 's', 'out'); const distinct = new Set([...z].map((v) => v.toFixed(6))).size;
    ok(distinct === 4, `sample & hold: a new level on each clock edge (${distinct} levels in 0.35 s at 10 Hz)`);
    const ct = make({ c: ['lfo', { freq: 10, wave: 'SQUARE' }], n: ['counter', {}] }, [['c', 'out', 'n', 'gate']]);
    run(ct, 48000); const cnt = out(ct, 'n', 'out');
    ok(cnt === 10, `counter: 10 Hz clock for 1 s counts 10 gates (${cnt})`);
    ct.handle({ t: 'params', list: [['n', 'wrap', 4]] }); run(ct, 48000 * 0.35);
    ok(out(ct, 'n', 'out') < 4, `counter: Wrap 4 keeps the count in 0..3 (${out(ct, 'n', 'out')})`);
    const cr = make({ c: ['lfo', { freq: 10, wave: 'SQUARE' }], r: ['float_input', { value: 0 }], n: ['counter', {}] }, [['c', 'out', 'n', 'gate'], ['r', 'out', 'n', 'reset']]);
    run(cr, 24000); cr.handle({ t: 'params', list: [['r', 'value', 1]] }); run(cr, 100);
    ok(out(cr, 'n', 'out') === 0, 'counter: Reset sets it back to 0');
    cr.handle({ t: 'params', list: [['r', 'value', 0]] }); run(cr, 4800 * 2 + 10);
    ok(out(cr, 'n', 'out') >= 1 && out(cr, 'n', 'out') <= 3, `counter: counts again after Reset (${out(cr, 'n', 'out')})`);
    const sl = make({ v: ['float_input', { value: 0 }], s: ['slew', { rise: 0.1, fall: 0.1 }] }, [['v', 'out', 's', 'in']]);
    run(sl, 10); sl.handle({ t: 'params', list: [['v', 'value', 1]] }); const w = run(sl, 4800, 's', 'out');
    ok(w[2400] > 0.85 && w[2400] < 0.95 && w[4799] > 0.98, `glide reaches ~99% in the set time (${w[2400].toFixed(3)} at half, ${w[4799].toFixed(3)} at end)`);
}

// ---- Vectors ---------------------------------------------------------------------------------------
{
    const vec = (e, id, key) => { const nd = e.nodes.get(id), v = nd.vo[nd.k.vecOuts.indexOf(key)]; return Array.from(v.subarray(1, 1 + (v[0] | 0))); };
    const e = make({ a: ['float_input', { value: 0.2 }], b: ['float_input', { value: 0.5 }], c: ['float_input', { value: 0.9 }],
        fv: ['float_to_vector', { count: 3 }], sp: ['vector_split', {}], d: ['output', {}], osc: ['oscillator', {}] },
        [['a', 'out', 'fv', 'in0'], ['b', 'out', 'fv', 'in1'], ['c', 'out', 'fv', 'in2'], ['fv', 'out', 'sp', 'in'], ['fv', 'out', 'd', 'in'], ['fv', 'out', 'osc', 'freq']]);
    run(e, 3);
    ok(JSON.stringify(vec(e, 'fv', 'out')) === JSON.stringify([0.2, 0.5, 0.9]), `float → vector packs its inputs (${vec(e, 'fv', 'out')})`);
    ok(out(e, 'sp', 'len') === 3 && out(e, 'sp', 'out0') === 0.2 && out(e, 'sp', 'out2') === 0.9 && out(e, 'sp', 'out3') === 0, 'vector → float unpacks items and length');
    ok(JSON.stringify(vec(e, 'd', 'vv')) === '[0.2,0.5,0.9]' && out(e, 'd', 'v') === 0.2, 'value display receives the whole vector');
    ok(e.nodes.get('osc').i[0] === 0.2, 'a vector into a scalar input carries its first item');
    e.handle({ t: 'params', list: [['fv', 'count', 2]] }); run(e, 2);
    ok(out(e, 'sp', 'len') === 2 && out(e, 'sp', 'out2') === 0, 'shrinking the vector clears the dropped items');
    // two vectors into one vector input are summed lane by lane; a scalar wire is a 1-item vector
    const s2 = make({ a: ['float_input', { value: 1 }], b: ['float_input', { value: 2 }], f1: ['float_to_vector', { count: 2 }], f2: ['float_to_vector', { count: 3 }], sp: ['vector_split', {}], sp2: ['vector_split', {}] },
        [['a', 'out', 'f1', 'in0'], ['b', 'out', 'f1', 'in1'], ['b', 'out', 'f2', 'in0'], ['a', 'out', 'f2', 'in2'], ['f1', 'out', 'sp', 'in'], ['f2', 'out', 'sp', 'in'], ['a', 'out', 'sp2', 'in']]);
    run(s2, 3);
    ok(out(s2, 'sp', 'len') === 3 && out(s2, 'sp', 'out0') === 3 && out(s2, 'sp', 'out1') === 2 && out(s2, 'sp', 'out2') === 1, 'vector wires sum lane by lane (length = longest)');
    ok(out(s2, 'sp2', 'len') === 1 && out(s2, 'sp2', 'out0') === 1, 'a scalar into a vector input is a 1-item vector');
    // keyboard key vector
    const kb = make({ kb: ['keyboard_input', { tonic: 261.63, held: [], octave: 0 }] }, []);
    run(kb, 2); let kv = vec(kb, 'kb', 'keys');
    ok(kv.length === 18 && kv.every((x) => x === 0), 'keyboard key vector: 18 items, all 0 with no keys');
    kb.handle({ t: 'params', list: [['kb', 'held', [0, 9]]] }); run(kb, 2); kv = vec(kb, 'kb', 'keys');
    ok(Math.abs(kv[0] - 261.6256) < 1e-3 && Math.abs(kv[9] - 440) < 1e-9 && kv.filter((x) => x).length === 2, 'keyboard key vector: held keys carry their frequency');
    kb.handle({ t: 'params', list: [['kb', 'octave', 1], ['kb', 'held', [12]]] }); run(kb, 2); kv = vec(kb, 'kb', 'keys');
    ok(Math.abs(kv[0] - 523.2511) < 1e-3, 'keyboard key vector follows the octave');
    // vectors survive seek (snapshotted) and feedback through a vector loop works
    const fb = make({ one: ['float_input', { value: 1 }], fv: ['float_to_vector', { count: 1 }], sp: ['vector_split', {}], add: ['math_op', { operation: 'ADD' }] },
        [['one', 'out', 'add', 'a'], ['sp', 'out0', 'add', 'b'], ['add', 'out', 'fv', 'in0'], ['fv', 'out', 'sp', 'in']]);
    const ys = run(fb, 4800, 'add', 'out');
    ok(ys[4799] > 1000 && Number.isInteger(ys[4799]), `feedback through vectors works (${ys[4799]})`);
    fb.handle({ t: 'transport', cmd: 'pause' }); while (fb.playing) fb.render(null, null, 128);
    fb.handle({ t: 'transport', cmd: 'seek', v: 0.05 });
    near(out(fb, 'sp', 'len'), 1, 0, 'vector outputs restored on seek');
}

// ---- Transport: deterministic replay via snapshots + seek ----------------------------------------
{
    const build = () => make({ r: ['random_value', { tempo: 600, interp: 'LINEAR' }], n: ['noise', {}], f: ['filter', { cutoff: 800 }] }, [['n', 'out', 'f', 'in']]);
    const e = build();
    const a = run(e, SR * 2, 'r', 'out');
    const fAt = []; // filter output at 1.5 s
    e.handle({ t: 'transport', cmd: 'pause' }); while (e.playing) e.render(null, null, 128);
    const nPaused = e.n;
    e.handle({ t: 'transport', cmd: 'seek', v: 1.5 });
    ok(e.n === Math.round(1.5 * SR), 'seek lands on the exact sample');
    near(out(e, 'r', 'out'), a[Math.round(1.5 * SR) - 1], 1e-12, 'seek reproduces the recorded value (random)');
    e.handle({ t: 'transport', cmd: 'seek', v: 99 });
    ok(e.n === e.cacheEnd && e.cacheEnd === nPaused, 'seek clamps to the end of the cache');
    // reset gives a new random sequence; two engines with the same seed agree
    const b = run(build(), SR, 'r', 'out');
    ok(b.every((v, k) => v === a[k]), 'same patch, same run: identical output');
    e.handle({ t: 'transport', cmd: 'reset' });
    const c = run(e, SR, 'r', 'out');
    ok(c.some((v, k) => v !== a[k]), 'Reset reseeds randomness');
    // edit invalidates the future
    e.handle({ t: 'transport', cmd: 'pause' }); while (e.playing) e.render(null, null, 128);
    e.handle({ t: 'transport', cmd: 'seek', v: 0.5 });
    e.handle({ t: 'params', list: [['f', 'cutoff', 2000]] });
    ok(e.cacheEnd === Math.round(0.5 * SR), `editing truncates the cache to now (${e.cacheEnd})`);
    ok(e.maxReached > e.cacheEnd, 'timeline scale (maxReached) is kept');
}
// ---- Record off: the patch runs live, time and cache stay put --------------------------------------
{
    const e = make({ l: ['lfo', { freq: 2, wave: 'SAWTOOTH' }], o: ['audio_out', {}] }, [['l', 'bi', 'o', 'l']]);
    e.handle({ t: 'transport', cmd: 'record', v: false });
    e.handle({ t: 'transport', cmd: 'play' });
    const L = new Float32Array(128); let pk = 0;
    for (let b = 0; b < 375; b++) { e.render(L, null); for (const v of L) pk = Math.max(pk, Math.abs(v)); } // 1 s
    ok(e.n === 0 && e.snaps.length === 0 && e.cacheEnd === 0, `record off: time and cache stay at 0 (n=${e.n}, snaps=${e.snaps.length})`);
    ok(e.liveN === 375 * 128 && pk > 0.2, 'record off: the patch still runs and is audible');
    near(out(e, 'l', 'out'), ((375 * 128 - 1) * 2 / SR) % 1, 1e-9, 'record off: the LFO advanced live');
    const tel = e.msgs.filter((m) => m.t === 'tel').pop();
    ok(tel.record === false && tel.mode === 'playing' && tel.series?.live, 'record off: telemetry reports live mode and a live series');
    e.handle({ t: 'transport', cmd: 'pause' }); while (e.playing) e.render(null, null, 128);
    ok(e.n === 0, 'pausing live keeps the timeline where it was');
    // record on: recording continues from the live state
    e.handle({ t: 'transport', cmd: 'record', v: true });
    const before = out(e, 'l', 'out');
    e.handle({ t: 'transport', cmd: 'play' }); e.render(null, null, 128);
    ok(e.n === 128 && e.snaps.length >= 1 && Math.abs(out(e, 'l', 'out') - (before + 128 * 2 / SR)) < 1e-6, 'record on after live: recording continues from the live state');
    for (let b = 0; b < 375; b++) e.render(null, null, 128);
    e.handle({ t: 'transport', cmd: 'pause' }); while (e.playing) e.render(null, null, 128);
    e.handle({ t: 'transport', cmd: 'seek', v: 0.5 });
    const recAt = out(e, 'l', 'out');
    // live jam from 0.5 s, then record again: the cache after 0.5 s is dropped
    e.handle({ t: 'transport', cmd: 'record', v: false }); e.handle({ t: 'transport', cmd: 'play' });
    for (let b = 0; b < 50; b++) e.render(null, null, 128);
    e.handle({ t: 'transport', cmd: 'pause' }); while (e.playing) e.render(null, null, 128);
    ok(e.n === Math.round(0.5 * SR) && e.cacheEnd > e.n, 'live jam does not touch the cache or the playhead');
    e.handle({ t: 'transport', cmd: 'seek', v: 0.5 });
    near(out(e, 'l', 'out'), recAt, 1e-12, 'seeking after a live jam restores the recorded state');
    e.handle({ t: 'transport', cmd: 'record', v: false }); e.handle({ t: 'transport', cmd: 'play' });
    for (let b = 0; b < 50; b++) e.render(null, null, 128);
    e.handle({ t: 'transport', cmd: 'record', v: true });
    ok(e.cacheEnd === e.n, 'switching Record on after a live jam drops the cache after now');
}

// ---- probe while paused shows new values without advancing time ---------------------------------
{
    const e = make({ a: ['float_input', { value: 1 }], m: ['math_op', { operation: 'MUL' }], b: ['float_input', { value: 3 }] }, [['a', 'out', 'm', 'a'], ['b', 'out', 'm', 'b']]);
    // stopped: edits probe
    e.msgs.length = 0;
    e.handle({ t: 'params', list: [['a', 'value', 2]] });
    near(out(e, 'm', 'out'), 6, 0, 'probe while stopped updates outputs');
    ok(e.n === 0 && e.msgs.some((m) => m.t === 'tel'), 'probe sends telemetry, time stays 0');
}
// ---- snapshot thinning keeps memory bounded -------------------------------------------------------
{
    const e = make({ d: ['delay', {}], r: ['reverb', {}], n: ['noise', {}] }, [['n', 'out', 'd', 'in'], ['d', 'out', 'r', 'in']]);
    e.handle({ t: 'transport', cmd: 'play' });
    for (let b = 0; b < (SR * 60) / 128; b++) e.render(null, null, 128); // 60 s
    ok(e.snapBytes <= 160 * 1024 * 1024, `snapshots within budget (${(e.snapBytes / 1048576).toFixed(1)} MB, ${e.snaps.length} snaps, every ${(e.snapEvery / SR).toFixed(2)} s)`);
    const t0 = performance.now(); e.handle({ t: 'transport', cmd: 'seek', v: 31.7 }); const dt = performance.now() - t0;
    ok(dt < 400, `seek inside a 60 s run with big effects takes ${dt.toFixed(0)} ms`);
}
// ---- performance: a 30-node patch renders much faster than real time ------------------------------
{
    const nodes = {}, wires = [];
    for (let k = 0; k < 6; k++) {
        nodes[`o${k}`] = ['oscillator', { freq: 110 * (k + 1), wave: 'sawtooth' }];
        nodes[`l${k}`] = ['lfo', { freq: 0.3 + k }];
        nodes[`f${k}`] = ['filter', { cutoff: 1200 }];
        nodes[`v${k}`] = ['amplifier', {}];
        nodes[`m${k}`] = ['map_range', { outMin: 300, outMax: 3000 }];
        wires.push([`o${k}`, 'out', `f${k}`, 'in'], [`l${k}`, 'out', `m${k}`, 'in'], [`m${k}`, 'out', `f${k}`, 'cutoff'], [`f${k}`, 'out', `v${k}`, 'in'], [`v${k}`, 'out', 'mix', `in${(k % 4) + 1}`]);
    }
    nodes.mix = ['mixer', {}]; nodes.rv = ['reverb', {}]; nodes.dl = ['delay', {}]; nodes.out = ['audio_out', {}];
    wires.push(['mix', 'out', 'dl', 'in'], ['dl', 'out', 'rv', 'in'], ['rv', 'out', 'out', 'l'], ['rv', 'outR', 'out', 'r']);
    const e = make(nodes, wires);
    e.handle({ t: 'transport', cmd: 'play' });
    const L = new Float32Array(128), R = new Float32Array(128);
    const blocks = Math.round((SR * 5) / 128), t0 = performance.now();
    for (let b = 0; b < blocks; b++) e.render(L, R);
    const ms = performance.now() - t0;
    console.log(`  perf: ${Object.keys(nodes).length} nodes, 5 s of audio in ${ms.toFixed(0)} ms (${(5000 / ms).toFixed(1)}x real time)`);
    ok(ms < 2500, 'perf: at least 2x real time');
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
