// js/nodeDefinitions.js — every node type, gathered from js/nodes/*.js.
//
// A node = DSP kernel (js/dsp/engine.worklet.js, matched by the type name or `dsp`) + UI definition.
// Most UIs are declared with defineNode() (js/nodes/kit.js); a few with custom layouts (Beat Sequencer,
// Graph Plotter, flow nodes) are written out in full. Palette order follows the order below.
import * as sources from './nodes/sources.js';
import * as control from './nodes/control.js';
import * as math from './nodes/math.js';
import * as effects from './nodes/effects.js';
import * as mix from './nodes/mix.js';
import * as flow from './nodes/flow.js';
import * as vectors from './nodes/vectors.js';
import * as controls from './nodes/controls.js';

export const nodeDefinitions = {
    // Sources
    oscillator: sources.oscillator,
    noise: sources.noise,
    harmonic_synth: sources.harmonic_synth,
    lfo: sources.lfo,
    keyboard_input: sources.keyboard_input,
    input: controls.input,
    slider: controls.slider,
    float_input: sources.float_input,
    // Control & Time
    envelope: control.envelope,
    beat_sequencer: control.beat_sequencer,
    random_value: control.random_value,
    sample_hold: control.sample_hold,
    counter: control.counter,
    slew: control.slew,
    env_follower: control.env_follower,
    float_to_gate: control.float_to_gate,
    loop_recorder: control.loop_recorder,
    // Math & Logic
    math_op: math.math_op,
    map_range: math.map_range,
    quantize: math.quantize,
    key88: math.key88,
    gate: math.gate,
    latch: math.latch,
    switch: math.switch_,
    float_to_vector: vectors.float_to_vector,
    vector_split: vectors.vector_split,
    // Effects
    filter: effects.filter,
    eq3: effects.eq3,
    delay: effects.delay,
    reverb: effects.reverb,
    chorus: effects.chorus,
    distortion: effects.distortion,
    compressor: effects.compressor,
    bitcrusher: effects.bitcrusher,
    // Mix & Output
    amplifier: mix.amplifier,
    mixer: mix.mixer,
    panner: mix.panner,
    audio_out: mix.audio_out,
    output: mix.output,
    vector_color: vectors.vector_color,
    graph_plotter: mix.graph_plotter,
    // Flow & Routing
    send: flow.send,
    receive: flow.receive,
    selector: flow.selector,
    router: flow.router,
};

// Definitions made at runtime (one per node group: the group node, its Group Input and Group Output). Kept out of
// nodeDefinitions so the palette's fixed categories don't list them.
const dynamicDefinitions = new Map();
export function registerDynamicDefinition(type, def) { dynamicDefinitions.set(type, def); }
export function unregisterDynamicDefinition(type) { dynamicDefinitions.delete(type); }
export function getNodeDefinition(type) { return nodeDefinitions[type] || dynamicDefinitions.get(type); }
