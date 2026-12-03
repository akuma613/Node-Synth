// --- WhiteNoiseProcessor ---
class WhiteNoiseProcessor extends AudioWorkletProcessor {
    static get parameterDescriptors() {
        return [{ name: 'gain', defaultValue: 0.2, minValue: 0, maxValue: 1 }];
    }
    constructor(options) { super(options); }
    process(inputs, outputs, parameters) {
        const output = outputs[0];
        const gainValues = parameters.gain;
        for (let channel = 0; channel < output.length; ++channel) {
            const outputChannel = output[channel];
            for (let i = 0; i < outputChannel.length; ++i) {
                const noiseSample = Math.random() * 2 - 1;
                const currentGain = gainValues.length > 1 ? gainValues[i] : gainValues[0];
                outputChannel[i] = noiseSample * currentGain;
            }
        }
        return true;
    }
}
try {
    registerProcessor('white-noise-processor', WhiteNoiseProcessor);
} catch (e) {
    console.error("Failed to register white-noise-processor (already registered?):", e);
}

// --- HarmonicSynthProcessor (can remain largely the same as before) ---
class HarmonicSynthProcessor extends AudioWorkletProcessor {
    static get parameterDescriptors() {
        const params = [
            { name: 'baseFrequency', defaultValue: 440, minValue: 20, maxValue: 20000 },
            { name: 'gain0', defaultValue: 0.5, minValue: 0, maxValue: 1 } // Fundamental (H1)
        ];
        // Gains for harmonics H2 to H16 (total 15 harmonics after fundamental)
        for (let i = 1; i <= 15; i++) { // Corresponds to H(i+1)
            params.push({ name: `gain${i}`, defaultValue: 0.0, minValue: 0, maxValue: 1 });
        }
        return params;
    }

    constructor(options) {
        super(options);
        this.phases = new Array(16).fill(0); // 0 for fundamental, 1-15 for actual harmonics 2-16
        // sampleRate is globally available
    }

    process(inputs, outputs, parameters) {
        const output = outputs[0];
        const baseFrequencyValues = parameters.baseFrequency;
        
        const gainParams = [];
        for (let i = 0; i <= 15; i++) { // 0 for fundamental, 1-15 for H2-H16
            gainParams.push(parameters[`gain${i}`]);
        }

        const numFrames = output[0].length;

        for (let frame = 0; frame < numFrames; frame++) {
            const currentBaseFreq = baseFrequencyValues.length > 1 ? baseFrequencyValues[frame] : baseFrequencyValues[0];
            let sampleValue = 0;

            for (let h = 0; h < 16; h++) { // h=0 is fundamental, h=1 is H2, etc.
                const harmonicMultiplier = h + 1;
                const harmonicFreq = currentBaseFreq * harmonicMultiplier;
                const gainValues = gainParams[h];
                const currentGain = gainValues.length > 1 ? gainValues[frame] : gainValues[0];

                if (currentGain > 0) {
                    sampleValue += Math.sin(this.phases[h]) * currentGain;
                }
                this.phases[h] += 2 * Math.PI * harmonicFreq / sampleRate;
                if (this.phases[h] >= 2 * Math.PI) this.phases[h] -= 2 * Math.PI;
            }
            
            for (let channel = 0; channel < output.length; ++channel) {
                output[channel][frame] = sampleValue / 16.0; // Basic normalization to prevent clipping if all gains are high
            }
        }
        return true;
    }
}

try {
    registerProcessor('harmonic-synth-processor', HarmonicSynthProcessor);
    // console.log("AudioWorkletProcessor file: 'harmonic-synth-processor' REGISTERED.");
} catch (e) {
    // console.warn("Processor 'harmonic-synth-processor' might already be registered:", e.message);
}

class AlgorithmicReverbProcessor extends AudioWorkletProcessor {
    static get parameterDescriptors() {
        return [
            { name: 'wetLevel', defaultValue: 0.5, minValue: 0, maxValue: 1 },
            { name: 'dryLevel', defaultValue: 0.5, minValue: 0, maxValue: 1 },
            { name: 'roomSize', defaultValue: 0.7, minValue: 0.1, maxValue: 0.99 }, // Affects delay times & feedback
            { name: 'damping', defaultValue: 0.5, minValue: 0, maxValue: 0.95 }     // Affects LPF in comb feedback
        ];
    }

    constructor(options) {
        super(options);
        this.sampleRate = sampleRate; // sampleRate is globally available in AudioWorkletGlobalScope

        // Define a number of comb filters and all-pass filters
        this.numCombFilters = 4;
        this.numAllPassFilters = 2;

        // Unique prime-ish delay lengths for comb filters (in samples, will be scaled by roomSize)
        this.combDelayTimesBase = [1116, 1356, 1422, 1557].map(t => Math.floor(t * (this.sampleRate / 44100)));
        this.combBuffers = [];
        this.combBufferIndices = [];
        this.combFilterOutputs = new Array(this.numCombFilters).fill(0); // Store last output for LPF

        // Unique prime-ish delay lengths for all-pass filters
        this.allPassDelayTimesBase = [225, 556].map(t => Math.floor(t * (this.sampleRate / 44100)));
        this.allPassBuffers = [];
        this.allPassBufferIndices = [];
        this.allPassG = 0.5; // All-pass feedback coefficient

        this.initializeBuffers();
    }

    initializeBuffers() {
        // Initialize Comb Filter Buffers
        for (let i = 0; i < this.numCombFilters; i++) {
            // Max delay time * safety factor (e.g., if roomSize can go up to 1.0, though clamped at 0.99 here)
            const bufferSize = Math.ceil(this.combDelayTimesBase[i] * 1.5); // A bit more than max expected delay
            this.combBuffers[i] = new Float32Array(bufferSize);
            this.combBufferIndices[i] = 0;
        }

        // Initialize All-Pass Filter Buffers
        for (let i = 0; i < this.numAllPassFilters; i++) {
            const bufferSize = Math.ceil(this.allPassDelayTimesBase[i] * 1.5);
            this.allPassBuffers[i] = new Float32Array(bufferSize);
            this.allPassBufferIndices[i] = 0;
        }
    }

    process(inputs, outputs, parameters) {
        const input = inputs[0]; // Assuming mono input for simplicity, or use first channel
        const output = outputs[0];
        const inputChannel = input[0]; // Process first channel of input
        
        const wetLevelParams = parameters.wetLevel;
        const dryLevelParams = parameters.dryLevel;
        const roomSizeParams = parameters.roomSize; // 0.1 to 0.99
        const dampingParams = parameters.damping;   // 0 to 0.95 (for LPF coeff)

        const numFrames = inputChannel ? inputChannel.length : output[0].length;

        for (let frame = 0; frame < numFrames; frame++) {
            const drySignal = inputChannel ? inputChannel[frame] : 0; // If no input, dry is 0

            const wet = wetLevelParams.length > 1 ? wetLevelParams[frame] : wetLevelParams[0];
            const dry = dryLevelParams.length > 1 ? dryLevelParams[frame] : dryLevelParams[0];
            const roomSize = roomSizeParams.length > 1 ? roomSizeParams[frame] : roomSizeParams[0];
            const damping = dampingParams.length > 1 ? dampingParams[frame] : dampingParams[0];

            let combOutputSum = 0;

            // --- Parallel Comb Filters ---
            for (let i = 0; i < this.numCombFilters; i++) {
                const delayTimeSamples = Math.floor(this.combDelayTimesBase[i] * roomSize);
                const buffer = this.combBuffers[i];
                let readIndex = (this.combBufferIndices[i] - delayTimeSamples + buffer.length) % buffer.length;
                
                const delayedSample = buffer[readIndex];
                
                // Feedback gain for comb (related to roomSize/decay)
                // Higher roomSize = more feedback (longer decay)
                const feedbackGain = 0.2 + roomSize * 0.7; // Example mapping: 0.27 to 0.893

                // Damping LPF (simple one-pole) in the feedback loop
                // y[n] = x[n] * (1-d) + y[n-1]*d
                // Here, x[n] is delayedSample, y[n-1] is this.combFilterOutputs[i]
                const dampedFeedbackSample = delayedSample * (1 - damping) + this.combFilterOutputs[i] * damping;
                this.combFilterOutputs[i] = dampedFeedbackSample; // Store for next frame's LPF

                buffer[this.combBufferIndices[i]] = drySignal + dampedFeedbackSample * feedbackGain;
                
                combOutputSum += delayedSample; // Sum outputs of comb filters
                
                this.combBufferIndices[i] = (this.combBufferIndices[i] + 1) % buffer.length;
            }
            combOutputSum /= this.numCombFilters; // Average comb outputs

            // --- Serial All-Pass Filters ---
            let allPassInput = combOutputSum;
            for (let i = 0; i < this.numAllPassFilters; i++) {
                const delayTimeSamples = Math.floor(this.allPassDelayTimesBase[i] * (0.5 + roomSize * 0.5)); // Scale all-pass delay too
                const buffer = this.allPassBuffers[i];
                let readIndex = (this.allPassBufferIndices[i] - delayTimeSamples + buffer.length) % buffer.length;

                const delayedSample = buffer[readIndex];
                const bufferInput = allPassInput + delayedSample * this.allPassG;
                buffer[this.allPassBufferIndices[i]] = bufferInput;
                
                allPassInput = -this.allPassG * bufferInput + delayedSample; // All-pass output formula
                
                this.allPassBufferIndices[i] = (this.allPassBufferIndices[i] + 1) % buffer.length;
            }
            const wetSignal = allPassInput;

            // Mix dry and wet signals
            const outSample = drySignal * dry + wetSignal * wet;

            // Output to all output channels
            for (let channel = 0; channel < output.length; ++channel) {
                output[channel][frame] = outSample;
            }
        }
        return true;
    }
}

try {
    registerProcessor('algorithmic-reverb-processor', AlgorithmicReverbProcessor);
    console.log("AudioWorkletProcessor file: 'algorithmic-reverb-processor' REGISTERED.");
} catch (e) {
    console.warn("Processor 'algorithmic-reverb-processor' might already be registered:", e.message);
}