// js/nodeDefinitions.js
import {
    DATA_TYPE_BOOLEAN, DATA_TYPE_FLOAT, DATA_TYPE_GENERIC, DATA_TYPE_SIGNAL,
    MONOKAI, NODE_CATEGORIES,
    AUDIO_OUT_FFT_SIZE, FILTER_GRAPH_POINTS, FILTER_GRAPH_HEIGHT, // For LPF, AudioOut
    A4_PITCH, A4_MIDI_NOTE, // For Clamp Node (musical)
    ENVELOPE_DEFAULT_ATTACK, ENVELOPE_DEFAULT_DECAY,
    ENVELOPE_DEFAULT_SUSTAIN, ENVELOPE_DEFAULT_RELEASE
} from './config.js';
import { createButton, createLabel, createSelect, createNumberInput, createTextInput, createPillSlider } from './uiBuilder.js';
import { clampFloat, noteToFrequency } from './utils.js'; // noteToFrequency might not be used directly in this file after float_input refactor
import { getAudioContext } from './audioManager.js';
import { triggerEvaluation } from './evaluationEngine.js';
import { Node } from './Node.js'; // << ENSURE THIS IMPORT IS PRESENT

import {

    calculateBaseMidiNoteFromFrequency // Renamed for clarity if desired
} from './utils.js'; // Adjust path if necessary

// --- GLOBAL HELPER FUNCTIONS & CONSTANTS FOR NODE DEFINITIONS ---
// For Beat Sequencer Node
function _refreshSequencerVisibility(node) {
    const rows = node.state.rows;
    const connManager = window.appModules?.connectionManager;

    // 1. Hide/Show Input Rows (PillSliders)
    if (node.internalElements.rowUIs) {
        for (let i = 0; i < 16; i++) {
            const uiObj = node.internalElements.rowUIs[i];
            if (uiObj && uiObj.rowElement) {
                const isVisible = i < rows;
                uiObj.rowElement.style.display = isVisible ? 'flex' : 'none';
                
                // If hidden, cut any wires connected to it
                if (!isVisible) {
                    const inHandle = node.inputs.find(h => h.paramKey === `rowVal_${i}`);
                    if (inHandle && connManager?.removeConnectionsForHandle) {
                        connManager.removeConnectionsForHandle(inHandle.id);
                    }
                }
            }
        }
    }

    // 2. Hide/Show Output Handles
    for (let i = 0; i < 16; i++) {
        const outH = node.outputs.find(h => h._internalId === `seq_out_${i}`);
        if (outH && outH.wrapperElement) {
            const isVisible = i < rows;
            outH.wrapperElement.style.display = isVisible ? 'flex' : 'none';
            
            if (!isVisible && connManager?.removeConnectionsForHandle) {
                connManager.removeConnectionsForHandle(outH.id);
            }
        }
    }
}

function _rebuildSequencerGrid(node) {
    const container = node.internalElements.gridContainer;
    if (!container) return;
    
    container.innerHTML = '';
    container.style.display = 'grid';
    container.style.gridTemplateColumns = `repeat(${node.state.steps}, 1fr)`;
    container.style.gap = '2px';
    container.style.marginTop = '10px';
    container.style.backgroundColor = 'var(--monokai-bg-darker)';
    container.style.padding = '4px';
    container.style.borderRadius = '4px';

    node.internalElements.gridCells = [];

    // Only render the visible rows
    for (let r = 0; r < node.state.rows; r++) {
        node.internalElements.gridCells[r] = [];
        for (let c = 0; c < node.state.steps; c++) {
            const cell = document.createElement('div');
            cell.className = 'sequencer-cell';
            cell.style.aspectRatio = '1 / 1';
            cell.style.borderRadius = '2px';
            cell.style.cursor = 'pointer';
            cell.style.boxSizing = 'border-box';
            cell.style.border = `1px solid ${MONOKAI.COMMENT}`;

            cell.addEventListener('mousedown', () => {
                const newGrid = node.state.gridData.map(row => [...row]);
                newGrid[r][c] = !newGrid[r][c];
                node.updateState({ gridData: newGrid });
            });

            container.appendChild(cell);
            node.internalElements.gridCells[r].push(cell);
        }
    }
    node.updateDisplay();
}
// For Plotter Node
const PLOTTER_COLORS = [
    MONOKAI.GREEN, MONOKAI.PINK, MONOKAI.BLUE, MONOKAI.ORANGE, MONOKAI.YELLOW, MONOKAI.PURPLE,
    MONOKAI.FG, // Fallback
];

// --- Keyboard Node Specific Constants ---
const KEYBOARD_MAPPING = {
    // Bottom row (white keys on piano layout)
    'a': 0,  // Base note (e.g., C)
    's': 2,  // D
    'd': 4,  // E
    'f': 5,  // F
    'g': 7,  // G
    'h': 9,  // A
    'j': 11, // B
    'k': 12, // C (octave up)
    'l': 14, // D (octave up)
    ';': 16, // E (octave up)
    "'": 17, // F (octave up)

    // Top row (black keys on piano layout)
    'w': 1,  // C#
    'e': 3,  // D#
    't': 6,  // F#
    'y': 8,  // G#
    'u': 10, // A#
    'o': 13, // C# (octave up)
    'p': 15, // D# (octave up)
};

const KEY_ORDER_FOR_VISUAL = [
    'a', 'w', 's', 'e', 'd', 'f', 't', 'g', 'y', 'h', 'u', 'j', 'k', 'o', 'l', 'p', ';', "'"
];
// --- End Keyboard Node Specific Constants ---





function calculateAndUpdateBaseMidiNote(nodeInstance) {
    const baseMidi = frequencyToMIDINote2(nodeInstance.state.tonicFrequency);
    if (baseMidi !== null && isFinite(baseMidi)) {
        // Directly modify the state if this function is only called internally
        // and followed by an updateState or if it's part of an updateState payload.
        // For clarity here, let's assume it prepares a value to be set.
        return Math.round(baseMidi);
    }
    return 60; // Fallback to C4
}

function getValueAtTimeOffset(targetTimeOffset, data, loopDuration) {
    if (!data || data.length === 0) {
        return 0; // Default if no data
    }
    if (loopDuration <= 0 && data.length > 0) { // If loop duration is 0 but there's data (e.g. single point)
        return data[0].value;
    }
    if (loopDuration <= 0) { // No duration and no data
        return 0;
    }


    // Ensure targetTimeOffset is effectively within the loop for sampling
    const effectiveTime = targetTimeOffset % loopDuration;

    if (data.length === 1) {
        return data[0].value; // Only one point
    }

    // Find the two points that bracket the effectiveTime
    // This assumes data is sorted by timeOffset, which it should be by construction
    let p1 = data[0]; // Point before or at effectiveTime
    let p2 = data[data.length - 1]; // Point after or at effectiveTime

    if (effectiveTime <= data[0].timeOffset) return data[0].value; // Before or at first point
    if (effectiveTime >= data[data.length - 1].timeOffset) return data[data.length - 1].value; // At or after last point

    for (let i = 0; i < data.length - 1; i++) {
        if (data[i].timeOffset <= effectiveTime && data[i + 1].timeOffset >= effectiveTime) {
            p1 = data[i];
            p2 = data[i + 1];
            break;
        }
    }

    if (p1.timeOffset === p2.timeOffset) { // Exact match or multiple points at the same time
        return p1.value;
    }

    // Linear interpolation
    const tFraction = (effectiveTime - p1.timeOffset) / (p2.timeOffset - p1.timeOffset);
    if (isNaN(tFraction) || !isFinite(tFraction)) {
        // This case can happen if p2.timeOffset is unexpectedly equal to p1.timeOffset
        // or if effectiveTime is outside the p1-p2 range (should be caught by boundary checks above)
        return p1.value;
    }

    return p1.value * (1 - tFraction) + p2.value * tFraction;
}




// For LFO Node
function drawLfoWaveIcon(canvas, waveType) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const displayWidth = canvas.clientWidth;
    const displayHeight = canvas.clientHeight;
    if (displayWidth === 0 || displayHeight === 0) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== displayWidth * dpr || canvas.height !== displayHeight * dpr) {
        canvas.width = displayWidth * dpr;
        canvas.height = displayHeight * dpr;
        ctx.scale(dpr, dpr);
    }
    const w = displayWidth; const h = displayHeight;
    const padding = 2;
    ctx.clearRect(0, 0, w, h); ctx.strokeStyle = MONOKAI.BLUE; ctx.lineWidth = 2; ctx.beginPath();
    const amp = (h - 2 * padding) / 2; const centerY = h / 2; const period = w - 2 * padding;
    switch (waveType.toUpperCase()) {
        case 'SINE':
            for (let x_draw = 0; x_draw <= period; x_draw++) {
                const rad = (x_draw / period) * 2 * Math.PI;
                const y_draw = centerY - Math.sin(rad) * amp;
                if (x_draw === 0) ctx.moveTo(padding + x_draw, y_draw); else ctx.lineTo(padding + x_draw, y_draw);
            } break;
        case 'SQUARE':
            ctx.moveTo(padding, centerY + amp); ctx.lineTo(padding, centerY - amp);
            ctx.lineTo(padding + period / 2, centerY - amp); ctx.lineTo(padding + period / 2, centerY + amp);
            ctx.lineTo(padding + period, centerY + amp); break;
        case 'SAWTOOTH':
            ctx.moveTo(padding, centerY + amp); ctx.lineTo(padding, centerY - amp);
            ctx.lineTo(padding + period, centerY + amp); break;
        case 'TRIANGLE':
            ctx.moveTo(padding, centerY); ctx.lineTo(padding + period / 4, centerY - amp);
            ctx.lineTo(padding + (3 * period) / 4, centerY + amp); ctx.lineTo(padding + period, centerY); break;
        default:
            ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = MONOKAI.COMMENT;
            ctx.font = `${8 * (dpr > 1 ? 1.5 : 1)}px Consolas`; ctx.fillText('?', w / 2, h / 2); break;
    }
    ctx.stroke();
}

// For Low-Pass Filter Node
function drawFilterResponseGraph(node) {
    if (!node.internalElements?.filterGraphCtx || !node.audioProcessingNode || !getAudioContext()) return;
    const audioCtx = getAudioContext();
    const ctx = node.internalElements.filterGraphCtx;
    const canvas = node.internalElements.filterGraphCanvas;
    const biquadFilter = node.audioProcessingNode;
    const displayWidth = canvas.clientWidth; const displayHeight = canvas.clientHeight;
    if(displayWidth === 0 || displayHeight === 0) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== displayWidth * dpr || canvas.height !== displayHeight * dpr) {
        canvas.width = displayWidth * dpr; canvas.height = displayHeight * dpr; ctx.scale(dpr, dpr);
    }
    const nyquist = audioCtx.sampleRate / 2;
    const frequencies = new Float32Array(FILTER_GRAPH_POINTS);
    const magResponse = new Float32Array(FILTER_GRAPH_POINTS);
    const phaseResponse = new Float32Array(FILTER_GRAPH_POINTS); // Not used for drawing magnitude but required by API
    for (let i = 0; i < FILTER_GRAPH_POINTS; i++) {
        frequencies[i] = Math.pow(nyquist / 20, i / (FILTER_GRAPH_POINTS - 1)) * 20; // Logarithmic scale from 20Hz
    }
    try { biquadFilter.getFrequencyResponse(frequencies, magResponse, phaseResponse); }
    catch(e) { ctx.fillStyle = MONOKAI.BG; ctx.fillRect(0, 0, displayWidth, displayHeight); return; } // Error case
    
    ctx.fillStyle = MONOKAI.BG; ctx.fillRect(0, 0, displayWidth, displayHeight);
    ctx.strokeStyle = MONOKAI.PURPLE; ctx.lineWidth = 1.5 * (dpr > 1 ? 1 : dpr); ctx.beginPath();
    for (let i = 0; i < FILTER_GRAPH_POINTS; i++) {
        const x = (i / (FILTER_GRAPH_POINTS - 1)) * displayWidth;
        const dbResponse = 20 * Math.log10(magResponse[i]);
        const minDb = -60; const maxDb = 6;
        const percent = (Math.max(minDb, Math.min(maxDb, dbResponse)) - minDb) / (maxDb - minDb);
        const y = displayHeight - (percent * displayHeight);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Draw cutoff frequency line
    ctx.strokeStyle = MONOKAI.ORANGE; ctx.lineWidth = 0.5 * (dpr > 1 ? 1 : dpr);
    const currentCutoff = node.state?.cutoff || 1000;
    const displayCutoff = Math.max(20, Math.min(nyquist, currentCutoff));
    // Calculate X position on a logarithmic scale
    const cutoffX = (Math.log10(displayCutoff / 20) / Math.log10(nyquist / 20)) * displayWidth;
    if (cutoffX >= 0 && cutoffX <= displayWidth) {
        ctx.beginPath(); ctx.moveTo(cutoffX, 0); ctx.lineTo(cutoffX, displayHeight); ctx.stroke();
    }
}

// For Random Value Node (Interpolation)
function smoothstepFactor(t) {
    const tClamped = Math.max(0, Math.min(1, t));
    return tClamped * tClamped * (3 - 2 * tClamped);
}

function cosineFactor(t) {
    const tClamped = Math.max(0, Math.min(1, t));
    return (1 - Math.cos(tClamped * Math.PI)) / 2;
}

function lerp(a, b, t) {
    return a * (1 - t) + b * t;
}

// For Random Value Node & Clamp Node (Float mode)
function roundToNearestMultiple(value, multiple) {
    if (multiple === 0) return value;
    if (isNaN(value) || isNaN(multiple)) return value;
    return Math.round(value / multiple) * multiple;
}

// For Clamp Node (Scale mode)
function frequencyToMIDINote(frequency, a4Pitch = A4_PITCH, a4Midi = A4_MIDI_NOTE) {
    if (frequency <= 0) return -Infinity; // Indicates invalid input for log
    return a4Midi + 12 * Math.log2(frequency / a4Pitch);
}

function MIDINoteToFrequency(midiNote, a4Pitch = A4_PITCH, a4Midi = A4_MIDI_NOTE) {
    return a4Pitch * Math.pow(2, (midiNote - a4Midi) / 12);
}

const SCALE_INTERVALS = {
    CHROMATIC: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    MAJOR: [0, 2, 4, 5, 7, 9, 11],
    MINOR_NATURAL: [0, 2, 3, 5, 7, 8, 10],
    MINOR_HARMONIC: [0, 2, 3, 5, 7, 8, 11],
    MINOR_MELODIC: [0, 2, 3, 5, 7, 9, 11], // Ascending form
    PENTATONIC_MAJOR: [0, 2, 4, 7, 9],
    PENTATONIC_MINOR: [0, 3, 5, 7, 10],
    BLUES: [0, 3, 5, 6, 7, 10],
    WHOLE_TONE: [0, 2, 4, 6, 8, 10],
    DIMINISHED_HW: [0, 1, 3, 4, 6, 7, 9, 10], // Half-Whole
    DIMINISHED_WH: [0, 2, 3, 5, 6, 8, 9, 11], // Whole-Half
};

function findClosestScaleNoteFrequency(inputValueHz, tonicHz, scaleIntervalsSet) {
    if (inputValueHz <= 0 || tonicHz <= 0 || !scaleIntervalsSet || scaleIntervalsSet.length === 0) {
        return inputValueHz;
    }

    const inputMIDI = frequencyToMIDINote(inputValueHz);
    const baseTonicMIDI = frequencyToMIDINote(tonicHz);

    if (!isFinite(inputMIDI) || !isFinite(baseTonicMIDI)) return inputValueHz;

    let closestOverallMIDI = inputMIDI;
    let minOverallDistance = Infinity;

    for (const interval of scaleIntervalsSet) {
        const scaleDegreeBaseMIDI = baseTonicMIDI + interval;
        const diff = inputMIDI - scaleDegreeBaseMIDI;
        const octaveShift = Math.round(diff / 12.0);
        const scaleDegreeInClosestOctaveMIDI = scaleDegreeBaseMIDI + (octaveShift * 12);
        const currentDistance = Math.abs(inputMIDI - scaleDegreeInClosestOctaveMIDI);

        if (currentDistance < minOverallDistance) {
            minOverallDistance = currentDistance;
            closestOverallMIDI = scaleDegreeInClosestOctaveMIDI;
        }
    }
    return MIDINoteToFrequency(closestOverallMIDI);
}

// For Plotter Node (Dynamic Handle Management) - Note: depends on node structure and Node class's _addHandle method
function _plotterRefreshHandles(node) {
    const desiredInputs = parseInt(node.state.numInputs, 10) || 1;
    const currentInputs = node.inputs.length;
    const connectionMgr = window.appModules?.connectionManager;

    if (currentInputs > desiredInputs) {
        for (let i = currentInputs - 1; i >= desiredInputs; i--) {
            const handleToRemove = node.inputs[i];
            if (handleToRemove && connectionMgr?.disconnectAndRemoveHandle) {
                connectionMgr.disconnectAndRemoveHandle(node, handleToRemove.id);
            }
            node.inputs.splice(i, 1);
            if (node.state.dataChannels) node.state.dataChannels.splice(i, 1);
        }
    }
    else if (currentInputs < desiredInputs) {
        for (let i = currentInputs; i < desiredInputs; i++) {
            const handleDef = {
                name: `In ${i + 1}`,
                dataType: DATA_TYPE_GENERIC,
            };
            node._addHandle('input', handleDef, i);
            if (node.state.dataChannels && !node.state.dataChannels[i]) {
                node.state.dataChannels[i] = {
                    history: [],
                    color: PLOTTER_COLORS[i % PLOTTER_COLORS.length],
                    label: `In ${i + 1}`,
                    lastValue: undefined
                };
            } else if (node.state.dataChannels && node.state.dataChannels[i]) {
                node.state.dataChannels[i].color = PLOTTER_COLORS[i % PLOTTER_COLORS.length];
                node.state.dataChannels[i].label = `In ${i + 1}`;
            }
        }
    }

    if (node.state.dataChannels) {
        node.state.dataChannels.forEach((channel, i) => {
            if (i < desiredInputs) {
                channel.label = `In ${i + 1}`;
                channel.color = PLOTTER_COLORS[i % PLOTTER_COLORS.length];
            }
        });
        if (node.state.dataChannels.length > desiredInputs) {
            node.state.dataChannels.length = desiredInputs;
        }
    }
    node.updateDisplay();
}

export const nodeDefinitions = {
    'input': {
        title: 'INPUT (0/1)',
        paletteLabel: 'Input (0/1)',
        category: NODE_CATEGORIES.GENERAL,
        defaultState: { value: 0 },
        handles: {
            // No inputs for this node
            outputs: [
                { name: 'Out', dataType: DATA_TYPE_BOOLEAN, getValue: (state) => state.value }
            ]
        },
        buildUI: (node, contentEl) => {
            // This node is a simple toggle button controlling its output state.
            // It doesn't have input handles to be paired with.
            node.internalElements.toggleDisplayButton = createButton(
                node.state.value ? "1" : "0", // Initial text
                () => { // onClick
                    node.updateState({ value: node.state.value === 0 ? 1 : 0 });
                }
            );
            node.internalElements.toggleDisplayButton.className = 'node-toggle-display-button'; // For specific styling if needed
            
            // Center the button
            const buttonRow = document.createElement('div');
            buttonRow.className = 'inline-controls'; // Use for consistent spacing/styling
            buttonRow.style.justifyContent = 'center';
            buttonRow.appendChild(node.internalElements.toggleDisplayButton);
            contentEl.appendChild(buttonRow);
        },
        updateDisplay: (node) => {
            if (node.internalElements.toggleDisplayButton) {
                const button = node.internalElements.toggleDisplayButton;
                const value = node.state.value;
                button.textContent = value;
                if (value === 1) {
                    button.classList.add('active-toggle'); // Assumes green style
                    // Or direct style: button.style.backgroundColor = MONOKAI.GREEN; button.style.color = MONOKAI.BG;
                } else {
                    button.classList.remove('active-toggle');
                    // Or direct style: button.style.backgroundColor = MONOKAI.PINK; button.style.color = MONOKAI.FG;
                }
            }
        }
    },

    'output': {
        title: 'OUTPUT DISPLAY',
        paletteLabel: 'Output Display',
        category: NODE_CATEGORIES.GENERAL,
        defaultState: { displayValue: 'N/A', displayColor: MONOKAI.ORANGE },
        handles: {
            inputs: [
                // This is a standalone input handle. _addHandle will create its wrapper and label.
                { name: 'In', dataType: DATA_TYPE_GENERIC, _internalId: 'output_generic_in' }
            ],
            // No outputs
        },
        buildUI: (node, contentEl) => {
            // The display is the primary UI.
            node.internalElements.valueDisplay = document.createElement('div');
            node.internalElements.valueDisplay.className = 'node-value'; // For styling (centered, bold)
            contentEl.appendChild(node.internalElements.valueDisplay);
        },
        updateDisplay: (node) => {
            // This logic determines the display based on the connected input's value and type.
            const inputHandle = node.inputs.find(h => h._internalId === 'output_generic_in');
            const display = node.internalElements.valueDisplay;

            if (!inputHandle || inputHandle.value === undefined) {
                node.updateState({ displayValue: 'N/A', displayColor: MONOKAI.ORANGE }, {evaluate: false});
            } else {
                const val = inputHandle.value;
                let dataType = inputHandle.dataType; // Data type of the *input handle itself*

                // Attempt to get data type of the *source* of the connection for more accurate display
                const connManager = window.appModules?.connectionManager;
                const nodeManager = window.appModules?.nodeManager;
                if (connManager && nodeManager) {
                    const conn = connManager.connections.find(c => c.toHandle === inputHandle.id);
                    if (conn) {
                        const sourceNode = nodeManager.getNodeById(conn.fromNode);
                        if (sourceNode) {
                            const sourceHandle = sourceNode.outputs.find(h => h.id === conn.fromHandle);
                            if (sourceHandle) {
                                dataType = sourceHandle.dataType; // Use data type of the connected output handle
                            }
                        }
                    }
                }
                
                let newDisplayValue = String(val);
                let newDisplayColor = MONOKAI.FG;

                if (dataType === DATA_TYPE_BOOLEAN) {
                    newDisplayValue = (val === 1 || val === true) ? '1' : '0';
                    newDisplayColor = (val === 1 || val === true) ? MONOKAI.GREEN : MONOKAI.PINK;
                } else if (dataType === DATA_TYPE_FLOAT || typeof val === 'number') {
                    newDisplayValue = parseFloat(val.toPrecision(4)).toString();
                    newDisplayColor = MONOKAI.PURPLE;
                } else if (dataType === DATA_TYPE_SIGNAL && val === undefined) { // Signal itself doesn't have a simple value
                    newDisplayValue = "Signal";
                    newDisplayColor = MONOKAI.PURPLE;
                }
                node.updateState({ displayValue: newDisplayValue, displayColor: newDisplayColor }, {evaluate: false});
            }
            // Update the DOM element
            if(display) {
                display.textContent = node.state.displayValue;
                display.style.color = node.state.displayColor;
            }
        }
    },

    'gate': {
        title: (state) => `${state.gateType || 'AND'} GATE`,
        paletteLabel: 'Logic Gate',
        category: NODE_CATEGORIES.GENERAL,
        defaultState: { gateType: 'AND', outputValue: undefined },
        handles: {
            inputs: [ // Order matters for display if standalone, but these are paired with UI
                { name: 'A', dataType: DATA_TYPE_BOOLEAN, _internalId: 'gate_A_in' }, // No paramKey, value used in evaluate
                { name: 'B', dataType: DATA_TYPE_BOOLEAN, _internalId: 'gate_B_in' }  // No paramKey
            ],
            outputs: [{ name: 'Out', dataType: DATA_TYPE_BOOLEAN, getValue: (state) => state.outputValue }]
        },
        buildUI: (node, contentEl) => {
            // Helper for rows that are just a label + control, no edge handle
            const createLabeledControlRow = (labelText, controlElement) => {
                const row = document.createElement('div');
                row.className = 'inline-controls non-handled-row';
                row.style.paddingLeft = `calc(var(--handle-size, 12.8px) / 2 + 2px)`;
                if (labelText) row.appendChild(createLabel(labelText));
                row.appendChild(controlElement);
                contentEl.appendChild(row);
                return controlElement;
            };

            const gateTypes = ['AND', 'OR', 'XOR', 'NAND', 'NOR', 'NOT'];
            node.internalElements.gateSelect = createSelect(gateTypes, node.state.gateType, (e) => {
                node.updateState({ gateType: e.target.value });
            });
            createLabeledControlRow("Type:", node.internalElements.gateSelect);

            // The input handles A and B are "standalone" in the sense that they don't have
            // a dedicated UI input field like a PillSlider next to them. Their values are
            // taken directly from connections. So, _addHandle will create their full wrappers.
            // The refreshDynamicHandles will hide/show the 'A' handle's wrapper.
        },
        refreshDynamicHandles: (node) => {
            const isNotGate = node.state.gateType === 'NOT';
            const handleA = node.inputs.find(h => h._internalId === 'gate_A_in');
            // const handleB = node.inputs.find(h => h._internalId === 'gate_B_in'); // B is always visible

            if (handleA?.wrapperElement) { // wrapperElement is created by _addHandle for standalone handles
                handleA.wrapperElement.style.display = isNotGate ? 'none' : 'flex';
                if (isNotGate) {
                    const connManager = window.appModules?.connectionManager;
                    if (connManager?.removeConnectionsForHandle) {
                        connManager.removeConnectionsForHandle(handleA.id);
                    }
                    handleA.value = undefined; // Clear value when hidden
                }
            }
        },
        evaluate: (node, inputValues) => { /* ... same logic ... */
            const type = node.state.gateType;
            const handleA_actual = node.inputs.find(h => h._internalId === 'gate_A_in');
            const handleB_actual = node.inputs.find(h => h._internalId === 'gate_B_in');
            const a_val = handleA_actual ? inputValues[handleA_actual.id] : undefined;
            const b_val = handleB_actual ? inputValues[handleB_actual.id] : undefined;
            let result; const a_bool = (a_val === 1 || a_val === true); const b_bool = (b_val === 1 || b_val === true);
            if (type === 'NOT') { result = (b_val !== undefined) ? (!b_bool ? 1 : 0) : undefined; }
            else { if (a_val !== undefined && b_val !== undefined) {
                    switch (type) {
                        case 'AND':  result = (b_bool && a_bool) ? 1 : 0; break; case 'OR':   result = (b_bool || a_bool) ? 1 : 0; break;
                        case 'XOR':  result = (b_bool !== a_bool) ? 1 : 0; break; case 'NAND': result = !(b_bool && a_bool) ? 1 : 0; break;
                        case 'NOR':  result = !(b_bool || a_bool) ? 1 : 0; break; default: result = undefined;
                    } } else { result = undefined; }
            } node.updateState({ outputValue: result }, { evaluate: false });
        },
        onCreate: (node) => { node.refreshDynamicHandles(); },
        onStateUpdate: (node, oldState, newState) => {
            if (oldState.gateType !== newState.gateType) {
                node.refreshDynamicHandles();
            }
        }
    },

    'latch': {
        title: 'LATCH (D)', /* ... same as before ... */
        paletteLabel: 'Latch (D)', category: NODE_CATEGORIES.GENERAL,
        defaultState: { storedValue: undefined },
        handles: { 
            inputs: [ 
                { name: 'D', dataType: DATA_TYPE_BOOLEAN, _internalId: 'latch_D_in' }, // Changed order for typical D Latch
                { name: 'S', dataType: DATA_TYPE_BOOLEAN, _internalId: 'latch_S_in' }  // S for Set/Store/Enable
            ],
            outputs: [{ name: 'Q', dataType: DATA_TYPE_BOOLEAN, getValue: (state) => state.storedValue }]
        },
        buildUI: (node, contentEl) => {
            node.internalElements.valueDisplay = document.createElement('div');
            node.internalElements.valueDisplay.className = 'node-value'; // For centered display
            contentEl.appendChild(node.internalElements.valueDisplay);
            // Input handles D and S are standalone, created by _addHandle.
        },
        evaluate: (node, inputValues) => {
            const d_handle = node.inputs.find(h => h._internalId === 'latch_D_in');
            const s_handle = node.inputs.find(h => h._internalId === 'latch_S_in');
            const d_val = d_handle ? inputValues[d_handle.id] : undefined;
            const s_val = s_handle ? inputValues[s_handle.id] : undefined;
            
            let newStoredValue = node.state.storedValue;
            if ((s_val === 1 || s_val === true) && d_val !== undefined) { // When S is high, Q follows D
                newStoredValue = (d_val === 1 || d_val === true) ? 1 : 0;
            }
            // If S is low, Q retains its value (no change to newStoredValue)
            
            if (node.state.storedValue !== newStoredValue) {
                node.updateState({ storedValue: newStoredValue }, { evaluate: false });
            }
        },
        updateDisplay: (node) => { /* ... same as before ... */
            if (node.internalElements.valueDisplay) { const display = node.internalElements.valueDisplay; const val = node.state.storedValue;
                if (val === 1) { display.textContent = '1'; display.style.color = MONOKAI.GREEN; }
                else if (val === 0) { display.textContent = '0'; display.style.color = MONOKAI.PINK; }
                else { display.textContent = 'X'; display.style.color = MONOKAI.ORANGE; }
            }
        }
    },

    'float_input': {
        title: 'VALUE INPUT',
        paletteLabel: 'Value Input',
        category: NODE_CATEGORIES.FLOAT,
        defaultState: { value: 0, floatInputText: "0", invalidInput: false },
        handles: {
            // No inputs
            outputs: [{ name: 'Out', dataType: DATA_TYPE_FLOAT, getValue: (state) => state.value }]
        },
        buildUI: (node, contentEl, sourceNodeData) => {
            // This node's primary UI is its input field.
            // It doesn't have input handles, so its UI is simpler in terms of layout.
            const initialText = sourceNodeData?.floatInputText ?? node.state.floatInputText ?? "0";
            
            // Option 1: Keep using createTextInput for note parsing flexibility
            node.internalElements.textInput = createTextInput(initialText, (e) => {
                const text = e.target.value.trim();
                let numValue = parseFloat(text);
                let isInvalid = false;
                if (isNaN(numValue)) {
                    const noteFreq = noteToFrequency(text); // From utils.js
                    if (noteFreq !== null) {
                        numValue = noteFreq;
                    } else {
                        numValue = node.state.value; // Revert to last valid if current input is totally bogus
                        isInvalid = text.length > 0;
                    }
                }
                node.updateState({ value: clampFloat(numValue), floatInputText: text, invalidInput: isInvalid });
            });
            node.internalElements.textInput.style.textAlign = 'center'; // Center text in input
            
            // Option 2: Use PillSlider if you want that UI style (loses easy note name parsing)
            // node.internalElements.valuePill = createPillSlider({
            //     labelText: "", // No internal label for the pill for this node
            //     initialValue: node.state.value,
            //     step: 0.1, // Or make configurable
            //     valuePrecision: 3,
            //     onChange: (newValue) => {
            //         node.updateState({ value: newValue, floatInputText: String(newValue) });
            //     }
            // });

            const inputRow = document.createElement('div');
            inputRow.className = 'inline-controls'; // For consistent spacing/styling
            inputRow.style.justifyContent = 'center'; // Center the input element
            inputRow.appendChild(node.internalElements.textInput); // Or valuePill
            contentEl.appendChild(inputRow);

            node.internalElements.freqDisplay = document.createElement('div');
            node.internalElements.freqDisplay.className = 'float-input-display'; // For Hz display
            contentEl.appendChild(node.internalElements.freqDisplay);
        },
        updateDisplay: (node) => { /* ... same as before, updates textInput.value and freqDisplay ... */
            const textInput = node.internalElements.textInput; // Or node.internalElements.valuePill
            const freqDisplay = node.internalElements.freqDisplay;

            // If using textInput
            if (textInput && textInput.value !== node.state.floatInputText && document.activeElement !== textInput) {
                 textInput.value = node.state.floatInputText;
            }
            // If using valuePill
            // if (node.internalElements.valuePill?.updatePillValue && node.state.value !== /* internal pill value */) {
            //    node.internalElements.valuePill.updatePillValue(node.state.value);
            // }


            const currentText = node.state.floatInputText; const currentValue = node.state.value;
            if (node.state.invalidInput) { freqDisplay.textContent = '(Invalid)'; freqDisplay.style.color = MONOKAI.PINK;
            } else { const potentialNoteFreq = noteToFrequency(currentText);
                if (potentialNoteFreq !== null && Math.abs(potentialNoteFreq - currentValue) < 0.001) { freqDisplay.textContent = `(${currentValue.toFixed(2)} Hz)`; }
                else if (currentText !== String(currentValue) && !isNaN(parseFloat(currentText))) { freqDisplay.textContent = `(Val: ${currentValue.toPrecision(4)})`; }
                else { freqDisplay.textContent = ''; }
                freqDisplay.style.color = MONOKAI.PURPLE;
            }
        },
        onCreate: (node, sourceNodeData) => { /* ... same as before, ensures initial state from text ... */
            const initialText = sourceNodeData?.floatInputText ?? node.state.floatInputText;
            let numValue = parseFloat(initialText); let isInvalid = false;
            if (isNaN(numValue)) { const noteFreq = noteToFrequency(initialText);
                if (noteFreq !== null) { numValue = noteFreq; } else { numValue = sourceNodeData?.value ?? 0; isInvalid = initialText.length > 0 && initialText !== "0"; }
            } node.updateState({ value: clampFloat(numValue), floatInputText: initialText, invalidInput: isInvalid }, {evaluate: true});
        }
    },

    'math_op': {
        title: (state) => `${state.mathOpType || 'ADD'} OP`, /* ... same ... */
        paletteLabel: 'Math Operation', category: NODE_CATEGORIES.FLOAT,
        defaultState: { mathOpType: 'ADD', outputValue: undefined },
        handles: { 
            inputs: [ 
                // These will be standalone handles as they don't have direct UI input fields in this design
                { name: 'A', dataType: DATA_TYPE_FLOAT, _internalId: 'math_A_in' }, 
                { name: 'B', dataType: DATA_TYPE_FLOAT, _internalId: 'math_B_in' }
            ],
            outputs: [{ name: 'Out', dataType: (state) => ['LT', 'GT', 'EQ'].includes(state.mathOpType) ? DATA_TYPE_BOOLEAN : DATA_TYPE_FLOAT, getValue: (state) => state.outputValue }] 
        },
        buildUI: (node, contentEl) => {
            const createLabeledControlRow = (labelText, controlElement) => { /* ... (defined above or globally) ... */
                const row = document.createElement('div');
                row.className = 'inline-controls non-handled-row';
                row.style.paddingLeft = `calc(var(--handle-size, 12.8px) / 2 + 2px)`;
                if (labelText) row.appendChild(createLabel(labelText));
                row.appendChild(controlElement);
                contentEl.appendChild(row);
                return controlElement;
            };

            const opTypes = ['ADD', 'SUB', 'MUL', 'DIV', 'MIN', 'MAX', 'POW', 'LT', 'GT', 'EQ'];
            node.internalElements.opSelect = createSelect(opTypes, node.state.mathOpType, (e) => {
                node.updateState({ mathOpType: e.target.value });
            });
            createLabeledControlRow("Operation:", node.internalElements.opSelect);
            // Input handles A and B are standalone.
        },
        evaluate: (node, inputValues) => { /* ... same logic, but access inputs by _internalId ... */
            const type = node.state.mathOpType;
            const handleA = node.inputs.find(h => h._internalId === 'math_A_in');
            const handleB = node.inputs.find(h => h._internalId === 'math_B_in');
            const a_operand_val = handleA ? inputValues[handleA.id] : undefined;
            const b_operand_val = handleB ? inputValues[handleB.id] : undefined;

            let result;
            if (a_operand_val === undefined || b_operand_val === undefined || typeof a_operand_val !== 'number' || typeof b_operand_val !== 'number') { result = undefined; }
            else { const isBoolOutput = ['LT', 'GT', 'EQ'].includes(type);
                if (isBoolOutput) { switch (type) {
                    case 'LT': result = a_operand_val < b_operand_val ? 1 : 0; break;
                    case 'GT': result = a_operand_val > b_operand_val ? 1 : 0; break;
                    case 'EQ': result = a_operand_val === b_operand_val ? 1 : 0; break; default: result = undefined; }
                } else { switch (type) {
                    case 'ADD': result = a_operand_val + b_operand_val; break; case 'SUB': result = a_operand_val - b_operand_val; break; // Note: A-B or B-A? Original was B-A based on handle order.
                    case 'MUL': result = a_operand_val * b_operand_val; break;
                    case 'DIV': result = (b_operand_val === 0) ? (a_operand_val === 0 ? NaN : (a_operand_val > 0 ? Infinity : -Infinity)) : a_operand_val / b_operand_val; break;
                    case 'MIN': result = Math.min(a_operand_val, b_operand_val); break; case 'MAX': result = Math.max(a_operand_val, b_operand_val); break;
                    case 'POW': result = Math.pow(a_operand_val, b_operand_val); break; default: result = NaN; }
                    result = clampFloat(result);
                }
            } node.updateState({ outputValue: result }, { evaluate: false });
        },
        // onStateUpdate: if opSelect needs direct update from state (not typical for selects)
    },
    
    'lfo': {
        title: 'LFO',
        paletteLabel: 'LFO (Float)',
        category: NODE_CATEGORIES.FLOAT,
        defaultState: { lfoWave: 'SINE', lfoFreq: 1, outputValue: 0.5 },
        handles: {
            inputs: [
                { name: 'Rate', dataType: DATA_TYPE_FLOAT, paramKey: 'lfoFreq' }
            ],
            outputs: [{ name: 'Out', dataType: DATA_TYPE_FLOAT, getValue: (state) => state.outputValue }]
        },
        buildUI: (node, contentEl) => {
            // Helper for PillSlider rows
            const createPillSliderWithHandleRow = (pillLabelText, paramKey, initialValue, min, max, step, precision = 2) => { /* ... (defined above or globally) ... */
                const row = document.createElement('div');
                row.className = 'inline-controls pill-slider-container-row';
                const handleElement = document.createElement('div');
                handleElement.id = Node.getDomHandleId(node.id, 'input', paramKey);
                handleElement.classList.add('handle', 'handle-input');
                row.appendChild(handleElement);
                const pillComponentWrapper = createPillSlider({
                    labelText: pillLabelText, initialValue: initialValue,
                    min: min, max: max, step: step, valuePrecision: precision,
                    onChange: (newValue) => { node.updateState({ [paramKey]: newValue }); },
                });
                row.appendChild(pillComponentWrapper); 
                contentEl.appendChild(row);
                return pillComponentWrapper;
            };
            // Helper for Labeled Control rows
            const createLabeledControlRow = (labelText, controlElement) => { /* ... (defined above or globally) ... */
                 const row = document.createElement('div');
                row.className = 'inline-controls non-handled-row';
                row.style.paddingLeft = `calc(var(--handle-size, 12.8px) / 2 + 2px)`;
                if (labelText) row.appendChild(createLabel(labelText));
                row.appendChild(controlElement);
                contentEl.appendChild(row);
                return controlElement;
            };


            // Order: Non-handled controls, then handled controls

            // LFO Wave Select (Non-handled UI)
            const waveTypes = ['SINE', 'SQUARE', 'SAWTOOTH', 'TRIANGLE'];
            node.internalElements.selectWave = createSelect(waveTypes, node.state.lfoWave, (e) => {
                node.updateState({ lfoWave: e.target.value });
            });
            // Also add the wave icon canvas next to the select
            const waveRow = document.createElement('div');
            waveRow.className = 'inline-controls non-handled-row lfo-wave-row'; // Special class for styling
            waveRow.style.paddingLeft = `calc(var(--handle-size, 12.8px) / 2 + 2px)`; // Align with handled rows
            
            node.internalElements.waveIconCanvas = document.createElement('canvas');
            node.internalElements.waveIconCanvas.className = 'lfo-wave-icon-canvas'; // CSS for size
            waveRow.appendChild(node.internalElements.waveIconCanvas);
            waveRow.appendChild(node.internalElements.selectWave);
            node.internalElements.selectWave.style.flexGrow = "1"; // Select takes remaining space
            contentEl.appendChild(waveRow);


            // LFO Frequency/Rate Pill Slider (Handled UI)
            node.internalElements.freqPill = createPillSliderWithHandleRow(
                "Rate", // Label for the Pill Slider itself
                'lfoFreq', // paramKey (matches handle defined above)
                node.state.lfoFreq,
                0.01, 100, 0.1, 2 // min, max, step, precision
            );
            
            // Initial draw of wave icon
            requestAnimationFrame(() => { drawLfoWaveIcon(node.internalElements.waveIconCanvas, node.state.lfoWave); });
        },
        onAnimate: (node, timeSecondsNow) => { /* ... same logic ... */ 
            const freq = node.state.lfoFreq; const wave = node.state.lfoWave; const t = (timeSecondsNow * freq) % 1.0; let newValue;
            switch (wave) {
                case 'SINE': newValue = (Math.sin(t * 2 * Math.PI) + 1) / 2; break; case 'SQUARE': newValue = t < 0.5 ? 1 : 0; break;
                case 'SAWTOOTH': newValue = t; break; case 'TRIANGLE': newValue = t < 0.5 ? (t * 2) : (1 - (t - 0.5) * 2); break;
                default: newValue = 0.5;
            } if (Math.abs((node.state.outputValue || 0) - newValue) > 1e-4 || node.state.outputValue === undefined) {
                node.updateState({ outputValue: newValue }, { evaluate: true }); return true;
            } return false;
        },
        onStateUpdate: (node, oldState, newState) => {
            if (node.internalElements.freqPill?.updatePillValue && newState.lfoFreq !== oldState.lfoFreq) {
                node.internalElements.freqPill.updatePillValue(newState.lfoFreq);
            }
            if (oldState.lfoWave !== newState.lfoWave) {
                if (node.internalElements.selectWave) {
                    node.internalElements.selectWave.value = newState.lfoWave;
                }
                if (node.internalElements.waveIconCanvas) {
                    requestAnimationFrame(() => { drawLfoWaveIcon(node.internalElements.waveIconCanvas, newState.lfoWave); });
                }
            }
        }
    },

    'audio_oscillator': {
        title: 'OSCILLATOR',
        paletteLabel: 'Oscillator (Signal)',
        category: NODE_CATEGORIES.SIGNAL,
        defaultState: { waveType: 'sine', frequency: 440 }, // Removed audioPhase, not typically controlled directly
        handles: {
            inputs: [
                { name: 'Freq', dataType: DATA_TYPE_FLOAT, paramKey: 'frequency' }
            ],
            outputs: [{ name: 'Out', dataType: DATA_TYPE_SIGNAL }] // _internalId not strictly needed if only one signal output
        },
        buildUI: (node, contentEl) => {
            const createLabeledControlRow = (labelText, controlElement) => { /* ... (defined globally or locally) ... */
                const row = document.createElement('div');
                row.className = 'inline-controls non-handled-row';
                row.style.paddingLeft = `calc(var(--handle-size, 12.8px) / 2 + 2px)`;
                if (labelText) row.appendChild(createLabel(labelText));
                row.appendChild(controlElement);
                contentEl.appendChild(row);
                return controlElement;
            };
            const createPillSliderWithHandleRow = (pillLabelText, paramKey, initialValue, min, max, step, precision = 2) => { /* ... (defined globally or locally) ... */
                const row = document.createElement('div');
                row.className = 'inline-controls pill-slider-container-row';
                const handleElement = document.createElement('div');
                handleElement.id = Node.getDomHandleId(node.id, 'input', paramKey);
                handleElement.classList.add('handle', 'handle-input');
                row.appendChild(handleElement);
                const pillComponentWrapper = createPillSlider({
                    labelText: pillLabelText, initialValue: initialValue,
                    min: min, max: max, step: step, valuePrecision: precision,
                    onChange: (newValue) => { node.updateState({ [paramKey]: newValue }); },
                });
                row.appendChild(pillComponentWrapper); 
                contentEl.appendChild(row);
                return pillComponentWrapper;
            };

            // Order: Non-handled controls, then handled controls

            // Wave Type Select (Non-handled UI)
            const waveTypes = [
                { label: 'Sine', value: 'sine' }, { label: 'Square', value: 'square' },
                { label: 'Sawtooth', value: 'sawtooth' }, { label: 'Triangle', value: 'triangle' }
            ];
            node.internalElements.selectWave = createSelect(waveTypes, node.state.waveType, (e) => {
                node.updateState({ waveType: e.target.value });
            });
            createLabeledControlRow("Wave:", node.internalElements.selectWave);

            // Frequency Pill Slider (Handled UI)
            node.internalElements.freqPill = createPillSliderWithHandleRow(
                "Freq", // Label for the Pill Slider itself
                'frequency', // paramKey (matches handle defined above)
                node.state.frequency,
                20, 20000, 1, 0 // min, max, step (Hz), precision (0 for whole Hz)
            );
        },
        onCreate: (node) => { /* ... same as before ... */
            const audioCtx = getAudioContext();
            if (audioCtx) {
                node.audioNode = audioCtx.createOscillator(); node.audioNode.type = node.state.waveType;
                node.audioNode.frequency.setValueAtTime(node.state.frequency, audioCtx.currentTime);
                node.audioNode.start();
            }
        },
        onStateUpdate: (node, oldState, newState) => {
            if (node.audioNode) {
                const audioCtx = getAudioContext();
                if (oldState.waveType !== newState.waveType) {
                    node.audioNode.type = newState.waveType;
                }
                if (oldState.frequency !== newState.frequency) {
                    // Use setTargetAtTime for smoother frequency changes if driven by LFO,
                    // but for direct pill input, setValueAtTime might feel more responsive.
                    // Let's keep setTarget for consistency with potential modulation.
                    node.audioNode.frequency.setTargetAtTime(newState.frequency, audioCtx.currentTime, 0.01);
                }
            }
            // Update UI elements
            if (node.internalElements.selectWave && node.internalElements.selectWave.value !== newState.waveType) {
                node.internalElements.selectWave.value = newState.waveType;
            }
            if (node.internalElements.freqPill?.updatePillValue && newState.frequency !== oldState.frequency) {
                node.internalElements.freqPill.updatePillValue(newState.frequency);
            }
        },
        onRemove: (node) => { /* ... same as before ... */
            if (node.audioNode) { node.audioNode.stop(); node.audioNode.disconnect(); node.audioNode = null; }
        }
    },

    'audio_out': {
        title: 'AUDIO OUT',
        paletteLabel: 'Audio Out',
        category: NODE_CATEGORIES.SIGNAL,
        defaultState: { gain: 0.5 },
        handles: {
            inputs: [
                { name: 'Signal', dataType: DATA_TYPE_SIGNAL, _internalId: 'audio_out_signal_in' }, // Standalone
                { name: 'Gain', dataType: DATA_TYPE_FLOAT, paramKey: 'gain', _internalId: 'audio_out_gain_in' } // Has PillSlider
            ],
            // No outputs
        },
        buildUI: (node, contentEl) => {
            const createPillSliderWithHandleRow = (pillLabelText, paramKey, initialValue, min, max, step, precision = 2) => { /* ... (defined globally or locally) ... */
                const row = document.createElement('div');
                row.className = 'inline-controls pill-slider-container-row';
                const handleElement = document.createElement('div');
                handleElement.id = Node.getDomHandleId(node.id, 'input', paramKey);
                handleElement.classList.add('handle', 'handle-input');
                row.appendChild(handleElement);
                const pillComponentWrapper = createPillSlider({
                    labelText: pillLabelText, initialValue: initialValue,
                    min: min, max: max, step: step, valuePrecision: precision,
                    onChange: (newValue) => { node.updateState({ [paramKey]: newValue }); },
                });
                row.appendChild(pillComponentWrapper); 
                contentEl.appendChild(row);
                return pillComponentWrapper;
            };

            // Order: Graphs, then Handled UI Controls
            // (Signal input handle is standalone, created by Node.js _addHandle later)

            // 1. Graphs (Visualizers)
            const waveformContainer = document.createElement('div');
            waveformContainer.className = 'canvas-container';
            node.internalElements.waveformCanvas = document.createElement('canvas');
            node.internalElements.waveformCanvas.className = 'audio-visualizer-canvas';
            node.internalElements.waveformCanvas.style.height = "70px"; // Width is 100% via CSS
            waveformContainer.appendChild(node.internalElements.waveformCanvas);
            contentEl.appendChild(waveformContainer);

            const freqContainer = document.createElement('div');
            freqContainer.className = 'canvas-container';
            node.internalElements.freqCanvas = document.createElement('canvas');
            node.internalElements.freqCanvas.className = 'audio-visualizer-canvas';
            node.internalElements.freqCanvas.style.height = "70px";
            freqContainer.appendChild(node.internalElements.freqCanvas);
            
            node.internalElements.freqLabelsCanvas = document.createElement('canvas');
            node.internalElements.freqLabelsCanvas.className = 'freq-labels-canvas';
            node.internalElements.freqLabelsCanvas.style.height = "15px";
            freqContainer.appendChild(node.internalElements.freqLabelsCanvas);
            contentEl.appendChild(freqContainer);

            // 2. Gain Pill Slider (Handled UI for 'Gain' input)
            node.internalElements.gainPill = createPillSliderWithHandleRow(
                "Gain", // Label for the Pill Slider
                'gain',    // paramKey matches handle 'Gain'
                node.state.gain,
                0, 1, 0.01, 2 // min, max, step, precision
            );
            // The 'Signal' input handle will be created by Node.js as a standalone handle
            // and appear in the inputsContainer below this nodeSpecificContentEl.
        },
        onCreate: (node) => { /* ... same as before, setup GainNode, AnalyserNode, contexts ... */
            const audioCtx = getAudioContext();
            if (audioCtx) {
                node.gainNode = audioCtx.createGain(); node.gainNode.gain.setValueAtTime(node.state.gain, audioCtx.currentTime);
                node.analyserNode = audioCtx.createAnalyser(); node.analyserNode.fftSize = AUDIO_OUT_FFT_SIZE;
                node.timeDomainDataArray = new Uint8Array(node.analyserNode.fftSize);
                node.freqDataArray = new Uint8Array(node.analyserNode.frequencyBinCount);
                node.gainNode.connect(node.analyserNode); node.analyserNode.connect(audioCtx.destination);
                if (node.internalElements.waveformCanvas) node.internalElements.waveformCtx = node.internalElements.waveformCanvas.getContext('2d');
                if (node.internalElements.freqCanvas) node.internalElements.freqCtx = node.internalElements.freqCanvas.getContext('2d');
                if (node.internalElements.freqLabelsCanvas) node.internalElements.freqLabelsCtx = node.internalElements.freqLabelsCanvas.getContext('2d');
            }
        },
        onStateUpdate: (node, oldState, newState) => {
            if (node.gainNode) {
                const audioCtx = getAudioContext();
                if (oldState.gain !== newState.gain) {
                    node.gainNode.gain.setTargetAtTime(newState.gain, audioCtx.currentTime, 0.01);
                }
            }
            if (node.internalElements.gainPill?.updatePillValue && newState.gain !== oldState.gain) {
                node.internalElements.gainPill.updatePillValue(newState.gain);
            }
        },
        onAnimate: (node) => { /* ... same visualizer drawing logic ... */ 
            // Note: Ensure canvas clientWidth/clientHeight are valid before drawing.
            // The drawing logic itself doesn't need to change for this layout refactor.
            const audioCtx = getAudioContext(); if (!audioCtx || !node.analyserNode) return false;
            const dpr = window.devicePixelRatio || 1;
            if (node.internalElements.waveformCtx && node.internalElements.waveformCanvas) {
                const canvas = node.internalElements.waveformCanvas; const ctx = node.internalElements.waveformCtx;
                const dW = canvas.clientWidth; const dH = canvas.clientHeight; if(dW === 0 || dH === 0) return false;
                if (canvas.width !== dW * dpr || canvas.height !== dH * dpr) { canvas.width = dW * dpr; canvas.height = dH * dpr; ctx.scale(dpr, dpr); }
                ctx.fillStyle = MONOKAI.BG; ctx.fillRect(0, 0, dW, dH);
                node.analyserNode.getByteTimeDomainData(node.timeDomainDataArray);
                ctx.lineWidth = 1.5; ctx.strokeStyle = MONOKAI.PURPLE; ctx.beginPath();
                const sliceWidth = dW / node.analyserNode.fftSize; let x = 0;
                for (let i = 0; i < node.analyserNode.fftSize; i++) {
                    const v = node.timeDomainDataArray[i] / 128.0; const y = v * dH / 2;
                    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); x += sliceWidth;
                } ctx.lineTo(dW, dH / 2); ctx.stroke();
            }
            if (node.internalElements.freqCtx && node.internalElements.freqCanvas) {
                const canvas = node.internalElements.freqCanvas; const ctx = node.internalElements.freqCtx;
                const labelsCanvas = node.internalElements.freqLabelsCanvas; const labelsCtx = node.internalElements.freqLabelsCtx;
                const dW = canvas.clientWidth; const dH = canvas.clientHeight; if(dW === 0 || dH === 0) return false;
                if (canvas.width !== dW * dpr || canvas.height !== dH * dpr) { canvas.width = dW * dpr; canvas.height = dH * dpr; ctx.scale(dpr, dpr); }
                const lblDW = labelsCanvas?.clientWidth; const lblDH = labelsCanvas?.clientHeight;
                if (labelsCanvas && labelsCtx && lblDW && lblDH && (labelsCanvas.width !== lblDW * dpr || labelsCanvas.height !== lblDH * dpr)) {
                    labelsCanvas.width = lblDW * dpr; labelsCanvas.height = lblDH * dpr; labelsCtx.scale(dpr, dpr);
                }
                ctx.fillStyle = MONOKAI.BG; ctx.fillRect(0, 0, dW, dH);
                node.analyserNode.getByteFrequencyData(node.freqDataArray);
                const barCount = node.analyserNode.frequencyBinCount * 0.8; const barWidth = dW / barCount; let currentX = 0;
                for (let i = 0; i < barCount; i++) {
                    const barHeight = (node.freqDataArray[i] / 255.0) * dH;
                    ctx.fillStyle = MONOKAI.ORANGE; ctx.fillRect(currentX, dH - barHeight, barWidth -1 , barHeight); currentX += barWidth;
                }
                if (labelsCtx && labelsCanvas && lblDW && lblDH) {
                    labelsCtx.clearRect(0,0, lblDW, lblDH); labelsCtx.fillStyle = MONOKAI.FG;
                    labelsCtx.font = `${10 * (dpr > 1.5 ? 1 : dpr)}px Consolas`; labelsCtx.textAlign = "center";
                    const nyquist = audioCtx.sampleRate / 2;
                    const freqLabelsData = [ {freq: 100, text: "100"}, {freq: 1000, text: "1k"}, {freq: 5000, text: "5k"}, {freq: Math.min(15000, nyquist * 0.8), text: "15k"}];
                    freqLabelsData.forEach(label => {
                        if (label.freq < nyquist * 0.8) { const binIndexRatio = label.freq / (nyquist * 0.8);
                            const posX = (binIndexRatio * barCount) * barWidth;
                            if (posX < lblDW - 10 && posX > 5) labelsCtx.fillText(label.text, posX, lblDH - 5);
                        }
                    });
                }
            } return false;
        },
        onRemove: (node) => { /* ... same as before ... */
            if (node.gainNode) { node.gainNode.disconnect(); node.gainNode = null; }
            if (node.analyserNode) { node.analyserNode.disconnect(); node.analyserNode = null; }
        }
    },

    'signal_adder': {
        title: 'SIGNAL ADDER',
        paletteLabel: 'Signal Adder',
        category: NODE_CATEGORIES.SIGNAL,
        defaultState: {},
        handles: {
            inputs: [
                // This is a standalone input handle, accepts multiple.
                { name: 'In', dataType: DATA_TYPE_SIGNAL, _internalId: 'signal_adder_signal_in', acceptsMultiple: true }
            ],
            outputs: [
                { name: 'Out', dataType: DATA_TYPE_SIGNAL } // _internalId not strictly needed here
            ]
        },
        buildUI: (node, contentEl) => {
            // No specific UI controls for this node.
            // Input and Output handles will be created by Node.js as standalone handles.
            const infoLabel = createLabel("Mixes multiple signals");
            infoLabel.style.textAlign = "center";
            infoLabel.style.width = "100%";
            infoLabel.style.padding = "10px 0";
            infoLabel.style.color = "var(--monokai-comment)";
            contentEl.appendChild(infoLabel);
        },
        onCreate: (node) => { /* ... same as before ... */
            const audioCtx = getAudioContext(); if (audioCtx) { node.audioNode = audioCtx.createGain(); node.audioNode.gain.value = 1; }
        },
        onRemove: (node) => { /* ... same as before ... */
            if (node.audioNode) { node.audioNode.disconnect(); node.audioNode = null; }
        }
        // No onStateUpdate or onAnimate needed.
    },

    'lowpass_filter': {
        title: 'LOW-PASS FILTER',
        paletteLabel: 'Low-Pass Filter',
        category: NODE_CATEGORIES.SIGNAL,
        defaultState: { cutoff: 1000, q: 1 },
        handles: {
            inputs: [
                { name: 'Signal', dataType: DATA_TYPE_SIGNAL, _internalId: 'lowpass_filter_signal_in' }, // Standalone
                { name: 'Freq', dataType: DATA_TYPE_FLOAT, paramKey: 'cutoff', _internalId: 'lowpass_filter_cutoff_in' }, // Pill
                { name: 'Q', dataType: DATA_TYPE_FLOAT, paramKey: 'q', _internalId: 'lowpass_filter_q_in' } // Pill
            ],
            outputs: [{ name: 'Out', dataType: DATA_TYPE_SIGNAL }]
        },
        buildUI: (node, contentEl) => {
            const createPillSliderWithHandleRow = (pillLabelText, paramKey, initialValue, min, max, step, precision = 2) => { /* ... (defined globally or locally) ... */
                const row = document.createElement('div');
                row.className = 'inline-controls pill-slider-container-row';
                const handleElement = document.createElement('div');
                handleElement.id = Node.getDomHandleId(node.id, 'input', paramKey);
                handleElement.classList.add('handle', 'handle-input');
                row.appendChild(handleElement);
                const pillComponentWrapper = createPillSlider({
                    labelText: pillLabelText, initialValue: initialValue,
                    min: min, max: max, step: step, valuePrecision: precision,
                    onChange: (newValue) => { node.updateState({ [paramKey]: newValue }); },
                });
                row.appendChild(pillComponentWrapper); 
                contentEl.appendChild(row);
                return pillComponentWrapper;
            };

            // Order: Graph, then Handled UI Controls
            // (Signal input handle is standalone)

            // 1. Graph
            node.internalElements.filterGraphCanvas = document.createElement('canvas');
            node.internalElements.filterGraphCanvas.className = 'filter-graph-canvas'; // CSS handles width
            node.internalElements.filterGraphCanvas.style.height = `${FILTER_GRAPH_HEIGHT}px`;
            contentEl.appendChild(node.internalElements.filterGraphCanvas);

            // 2. Handled UI Controls (Pill Sliders)
            node.internalElements.cutoffPill = createPillSliderWithHandleRow(
                "Cutoff", 'cutoff', node.state.cutoff, 20, 20000, 10, 0 // Hz
            );
            node.internalElements.qPill = createPillSliderWithHandleRow(
                "Q", 'q', node.state.q, 0.001, 30, 0.1, 3 // Q factor
            );
        },
        onCreate: (node) => { /* ... same, ensure filterGraphCtx is set ... */
            const audioCtx = getAudioContext();
            if (audioCtx) {
                node.audioProcessingNode = audioCtx.createBiquadFilter(); node.audioProcessingNode.type = "lowpass";
                node.audioProcessingNode.frequency.setValueAtTime(node.state.cutoff, audioCtx.currentTime);
                node.audioProcessingNode.Q.setValueAtTime(node.state.q, audioCtx.currentTime);
                node.audioNode = node.audioProcessingNode; // For connection manager
                if (node.internalElements.filterGraphCanvas) { 
                    node.internalElements.filterGraphCtx = node.internalElements.filterGraphCanvas.getContext('2d');
                    requestAnimationFrame(() => drawFilterResponseGraph(node)); // Initial draw
                }
            }
        },
        onStateUpdate: (node, oldState, newState) => {
            if (node.audioProcessingNode) {
                const audioCtx = getAudioContext();
                if (oldState.cutoff !== newState.cutoff) {
                    node.audioProcessingNode.frequency.setTargetAtTime(newState.cutoff, audioCtx.currentTime, 0.01);
                }
                if (oldState.q !== newState.q) {
                    node.audioProcessingNode.Q.setTargetAtTime(newState.q, audioCtx.currentTime, 0.01);
                }
                requestAnimationFrame(() => drawFilterResponseGraph(node)); // Redraw on any relevant state change
            }
            if (node.internalElements.cutoffPill?.updatePillValue && newState.cutoff !== oldState.cutoff) {
                node.internalElements.cutoffPill.updatePillValue(newState.cutoff);
            }
            if (node.internalElements.qPill?.updatePillValue && newState.q !== oldState.q) {
                node.internalElements.qPill.updatePillValue(newState.q);
            }
        },
        onAnimate: (node) => { // Still useful if parameters are driven by other animated nodes
            requestAnimationFrame(() => drawFilterResponseGraph(node));
            return false;
        },
        onRemove: (node) => { /* ... same ... */
             if (node.audioProcessingNode) { node.audioProcessingNode.disconnect(); node.audioProcessingNode = null; node.audioNode = null; }
        }
    },

    'amplifier': {
        title: 'AMPLIFIER',
        paletteLabel: 'Amplifier (Signal)',
        category: NODE_CATEGORIES.SIGNAL,
        defaultState: { gain: 1.0 },
        handles: {
            inputs: [
                { name: 'Signal', dataType: DATA_TYPE_SIGNAL, _internalId: 'amplifier_signal_in' }, // Standalone
                { name: 'Gain', dataType: DATA_TYPE_FLOAT, paramKey: 'gain', _internalId: 'amplifier_gain_in' } // Pill
            ],
            outputs: [{ name: 'Out', dataType: DATA_TYPE_SIGNAL }]
        },
        buildUI: (node, contentEl) => {
            const createPillSliderWithHandleRow = (pillLabelText, paramKey, initialValue, min, max, step, precision = 2) => { /* ... (defined globally or locally) ... */
                const row = document.createElement('div');
                row.className = 'inline-controls pill-slider-container-row';
                const handleElement = document.createElement('div');
                handleElement.id = Node.getDomHandleId(node.id, 'input', paramKey);
                handleElement.classList.add('handle', 'handle-input');
                row.appendChild(handleElement);
                const pillComponentWrapper = createPillSlider({
                    labelText: pillLabelText, initialValue: initialValue,
                    min: min, max: max, step: step, valuePrecision: precision,
                    onChange: (newValue) => { node.updateState({ [paramKey]: newValue }); },
                });
                row.appendChild(pillComponentWrapper); 
                contentEl.appendChild(row);
                return pillComponentWrapper;
            };

            node.internalElements.gainPill = createPillSliderWithHandleRow(
                "Gain", 'gain', node.state.gain, 0, 10, 0.1, 1 // Factor
            );
            // Signal input handle is standalone.
        },
        onCreate: (node) => { /* ... same ... */
            const audioCtx = getAudioContext(); if (audioCtx) { node.audioNode = audioCtx.createGain(); node.audioNode.gain.setValueAtTime(node.state.gain, audioCtx.currentTime); }
        },
        onStateUpdate: (node, oldState, newState) => {
            if (node.audioNode?.gain) {
                const audioCtx = getAudioContext();
                if (oldState.gain !== newState.gain) {
                    const newGainValue = Math.max(0, newState.gain); // Gain shouldn't be negative
                    node.audioNode.gain.setTargetAtTime(newGainValue, audioCtx.currentTime, 0.01);
                }
            }
            if (node.internalElements.gainPill?.updatePillValue && newState.gain !== oldState.gain) {
                node.internalElements.gainPill.updatePillValue(newState.gain);
            }
        },
        onRemove: (node) => { /* ... same ... */
            if (node.audioNode) { node.audioNode.disconnect(); node.audioNode = null; }
        }
    },
   
    'graph_plotter': {
    title: 'Graph Plotter',
    paletteLabel: 'Graph Plotter',
    category: NODE_CATEGORIES.GENERAL, // Changed category, or new "Visualizers"
    defaultState: {
        numInputs: 1, timeWindow: 5, yMin: 0, yMax: 1, autoScaleY: true,
        dataChannels: [], // Populated by _plotterRefreshHandles via onCreate/onStateUpdate
    },
    handles: { inputs: [], outputs: [] }, // Dynamic
    buildUI: (node, contentEl) => {
        // Helper for rows that are just a label + control, no edge handle
        const createLabeledControlRow = (labelText, controlElement, needsLeftAlign = true) => {
            const row = document.createElement('div');
            row.className = 'inline-controls non-handled-row';
            if (needsLeftAlign) { // Align with rows that DO have handles
                 row.style.paddingLeft = `calc(var(--handle-size, 12.8px) + var(--handle-label-spacing, 8px) - 8px)`; // Adjust as needed
            }
            if (labelText) row.appendChild(createLabel(labelText));
            row.appendChild(controlElement);
            contentEl.appendChild(row);
            return controlElement;
        };
        
        // Order: Graph, then non-handled controls, then handled controls (none here)

        // 1. Graph Canvas
        node.internalElements.graphCanvas = document.createElement('canvas');
        // node.internalElements.graphCanvas.className = 'plotter-graph-canvas'; // Add specific class if needed
        node.internalElements.graphCanvas.style.width = '100%'; // Takes full width of node content
        node.internalElements.graphCanvas.style.height = '150px'; // Adjust as needed
        node.internalElements.graphCanvas.style.backgroundColor = 'var(--monokai-bg)';
        node.internalElements.graphCanvas.style.border = '1px solid var(--monokai-comment)';
        contentEl.appendChild(node.internalElements.graphCanvas);

        // 2. Legend Canvas
        node.internalElements.legendCanvas = document.createElement('canvas');
        // node.internalElements.legendCanvas.className = 'plotter-legend-canvas';
        node.internalElements.legendCanvas.style.width = '100%';
        node.internalElements.legendCanvas.style.height = '20px';
        node.internalElements.legendCanvas.style.marginTop = '2px';
        contentEl.appendChild(node.internalElements.legendCanvas);


        // 3. UI Controls (Non-paramKey, so use createLabeledControlRow)
        // Number of Inputs (Pill Slider - not linked to a paramKey handle, directly controls state)
        // For this, we might need a variant of createPillSlider that doesn't expect a paramKey for handle creation
        // Or, use createNumberInput for simplicity if PillSlider must be tied to a paramKey handle.
        // Let's use createNumberInput for these direct state controls for now.
        node.internalElements.numInputsInput = createNumberInput(node.state.numInputs, 1, 1, 8, (e) => {
            const val = parseInt(e.target.value, 10);
            if (!isNaN(val) && val >= 1 && val <= 8) node.updateState({ numInputs: val });
        });
        createLabeledControlRow("# Inputs:", node.internalElements.numInputsInput);

        node.internalElements.timeWindowInput = createNumberInput(node.state.timeWindow, 0.5, 0.1, 60, (e) => {
            const val = parseFloat(e.target.value);
            if (!isNaN(val) && val > 0) node.updateState({ timeWindow: val });
        });
        createLabeledControlRow("Time (s):", node.internalElements.timeWindowInput);

        node.internalElements.autoScaleYButton = createButton(
            node.state.autoScaleY ? "Auto Y: ON" : "Auto Y: OFF",
            () => { node.updateState({ autoScaleY: !node.state.autoScaleY }); }
        );
        createLabeledControlRow(null, node.internalElements.autoScaleYButton, false); // Button centered

        // Manual Y Min/Max (PillSliders for direct state control, not paramKey handles)
        // These will be shown/hidden by updateDisplay
        // Using createNumberInput for simplicity as these aren't paramKey handles
        node.internalElements.yMinInput = createNumberInput(node.state.yMin, 0.1, undefined, undefined, (e) => {
             if (!node.state.autoScaleY) node.updateState({ yMin: parseFloat(e.target.value) });
        });
        node.internalElements.yMinRow = createLabeledControlRow("Y Min:", node.internalElements.yMinInput);

        node.internalElements.yMaxInput = createNumberInput(node.state.yMax, 0.1, undefined, undefined, (e) => {
            if (!node.state.autoScaleY) node.updateState({ yMax: parseFloat(e.target.value) });
        });
        node.internalElements.yMaxRow = createLabeledControlRow("Y Max:", node.internalElements.yMaxInput);
        
        // Input handles are dynamically created by _plotterRefreshHandles
    },
    onCreate: (node) => { /* ... same as before, init contexts, call _plotterRefreshHandles ... */
        if (node.internalElements.graphCanvas) node.internalElements.graphCtx = node.internalElements.graphCanvas.getContext('2d');
        if (node.internalElements.legendCanvas) node.internalElements.legendCtx = node.internalElements.legendCanvas.getContext('2d');
        
        // Call _plotterRefreshHandles to create initial dataChannels and handles
         _plotterRefreshHandles(node); // This will also call node.updateDisplay()
    },
    onStateUpdate: (node, oldState, newState) => { /* ... same, call _plotterRefreshHandles if numInputs changes ... */
        if (oldState.numInputs !== newState.numInputs) {
            _plotterRefreshHandles(node); // This also calls node.updateDisplay()
        } else if (oldState.autoScaleY !== newState.autoScaleY ||
                   (!newState.autoScaleY && (oldState.yMin !== newState.yMin || oldState.yMax !== newState.yMax))) {
            node.updateDisplay(); // Update Y min/max visibility & legend
        }

        // Update UI from state
        if(node.internalElements.numInputsInput && parseInt(node.internalElements.numInputsInput.value) !== newState.numInputs) node.internalElements.numInputsInput.value = newState.numInputs;
        if(node.internalElements.timeWindowInput && parseFloat(node.internalElements.timeWindowInput.value) !== newState.timeWindow) node.internalElements.timeWindowInput.value = newState.timeWindow;
        if(node.internalElements.autoScaleYButton) node.internalElements.autoScaleYButton.textContent = newState.autoScaleY ? "Auto Y: ON" : "Auto Y: OFF";
        if(!newState.autoScaleY){
            if(node.internalElements.yMinInput && parseFloat(node.internalElements.yMinInput.value) !== newState.yMin) node.internalElements.yMinInput.value = newState.yMin;
            if(node.internalElements.yMaxInput && parseFloat(node.internalElements.yMaxInput.value) !== newState.yMax) node.internalElements.yMaxInput.value = newState.yMax;
        }
    },
    updateDisplay(node) { /* ... same legend drawing and Y min/max visibility logic ... */
        const autoScaleY = node.state.autoScaleY;
        if (node.internalElements.yMinRow) node.internalElements.yMinRow.style.display = autoScaleY ? 'none' : 'flex';
        if (node.internalElements.yMaxRow) node.internalElements.yMaxRow.style.display = autoScaleY ? 'none' : 'flex';
        if(node.internalElements.autoScaleYButton) node.internalElements.autoScaleYButton.textContent = autoScaleY ? "Auto Y: ON" : "Auto Y: OFF";
        
        const legendCtx = node.internalElements.legendCtx; /* ... rest of legend drawing ... */
        const legendCanvas = node.internalElements.legendCanvas;
        if (!legendCtx || !legendCanvas) return;
        const dpr = window.devicePixelRatio || 1; const dW = legendCanvas.clientWidth; const dH = legendCanvas.clientHeight;
        if (dW === 0 || dH === 0) return;
        if (legendCanvas.width !== dW * dpr || legendCanvas.height !== dH * dpr) { legendCanvas.width = dW * dpr; legendCanvas.height = dH * dpr; legendCtx.scale(dpr, dpr); }
        legendCtx.clearRect(0, 0, dW, dH); legendCtx.font = `${10 * (dpr > 1 ? 1.2 : 1)}px Consolas`; legendCtx.textBaseline = 'middle';
        let cX = 5; const lIH = dH - 4; const rS = lIH * 0.6; const sp = 5;
        node.state.dataChannels.forEach((ch, idx) => {
            if (idx < node.state.numInputs) {
                legendCtx.fillStyle = ch.color; legendCtx.fillRect(cX, (dH - rS) / 2, rS, rS); cX += rS + sp;
                legendCtx.fillStyle = MONOKAI.FG; const lt = `${ch.label}: ${typeof ch.lastValue==='number'?ch.lastValue.toFixed(2):"N/A"}`;
                const tm = legendCtx.measureText(lt); if(cX+tm.width < dW){legendCtx.fillText(lt,cX,dH/2);cX+=tm.width+sp*2;}else return;
            }
        });
    },
    onAnimate: (node, timeSecondsNow) => {
        const { graphCtx, graphCanvas } = node.internalElements;
        if (!graphCtx || !graphCanvas) return false; // Return false if canvas not ready

        const dpr = window.devicePixelRatio || 1;
        const cW = graphCanvas.clientWidth;
        const cH = graphCanvas.clientHeight;

        if (cW === 0 || cH === 0) return false; // Don't draw if canvas has no dimensions

        if (graphCanvas.width !== cW * dpr || graphCanvas.height !== cH * dpr) {
            graphCanvas.width = cW * dpr;
            graphCanvas.height = cH * dpr;
            graphCtx.scale(dpr, dpr);
        }

        const state = node.state;
        const graphDisplayDuration = Math.max(0.1, state.timeWindow);
        const graphStartTime = timeSecondsNow - graphDisplayDuration;
        let legendUpdate = false;

        // 1. Acquire new data & Prune old data
        state.dataChannels.forEach((ch, idx) => {
            if (idx < node.inputs.length) { // Ensure input handle exists
                const iH = node.inputs[idx];
                let nV = iH.value; // Value from evaluationEngine
                if (nV !== undefined) {
                    if (typeof nV === 'boolean') nV = nV ? 1 : 0;
                    if (typeof nV === 'number' && !isNaN(nV)) {
                        ch.history.push({ time: timeSecondsNow, value: nV });
                        if (ch.lastValue !== nV) {
                            ch.lastValue = nV;
                            legendUpdate = true;
                        }
                    }
                }
                ch.history = ch.history.filter(p => p.time >= graphStartTime);
            } else {
                ch.history = []; // Should not happen if _plotterRefreshHandles is correct
            }
        });

        // 2. Determine Y-axis bounds
        let yMin = state.yMin, yMax = state.yMax;
        if (state.autoScaleY) {
            yMin = Infinity; yMax = -Infinity;
            let hasData = false;
            state.dataChannels.forEach((ch, idx) => {
                if (idx < state.numInputs) { // Use numInputs from state for channel iteration
                    ch.history.forEach(p => {
                        if (p.time >= graphStartTime) { // Only consider points within current window
                            yMin = Math.min(yMin, p.value);
                            yMax = Math.max(yMax, p.value);
                            hasData = true;
                        }
                    });
                }
            });
            if (!hasData) { yMin = 0; yMax = 1; }
            else if (yMin === yMax) { yMin -= 0.5; yMax += 0.5; }
            else { const pad = (yMax - yMin) * 0.1 || 0.1; yMin -= pad; yMax += pad; } // Added || 0.1 for 0 range
        }

        // 3. Draw
        graphCtx.clearRect(0, 0, cW, cH);

        state.dataChannels.forEach((ch, idx) => {
            if (idx < state.numInputs && ch.history.length > 1) {
                graphCtx.strokeStyle = ch.color;
                graphCtx.lineWidth = 1.5;
                graphCtx.beginPath();
                let firstPoint = true; // CORRECTED: 'let firstPoint = true;'
                for (const p of ch.history) {
                    if (p.time < graphStartTime) continue;
                    const cX = ((p.time - graphStartTime) / graphDisplayDuration) * cW;
                    let cY = cH; // Default to bottom if yMax === yMin
                    if (yMax !== yMin) { // Avoid division by zero
                        cY = cH - (((p.value - yMin) / (yMax - yMin)) * cH);
                    }
                    const pX = Math.max(0, Math.min(cW, cX));
                    const pY = Math.max(0, Math.min(cH, cY));
                    if (firstPoint) {
                        graphCtx.moveTo(pX, pY);
                        firstPoint = false;
                    } else {
                        graphCtx.lineTo(pX, pY);
                    }
                }
                graphCtx.stroke();
            }
        });

        if (legendUpdate) {
            node.updateDisplay(); // Redraw legend if last values changed
        }
        return false; // Typically graph animation doesn't trigger further circuit evaluation
    },
    onRemove: (node) => { /* ... */ }
    },

    'clamp_adv': {
        title: (state) => `Clamp (${state.mode || 'Float'}${state.clampEnabled === 0 ? ' OFF' : ''})`,
        paletteLabel: 'Clamp (Adv)',
        category: NODE_CATEGORIES.FLOAT,
        defaultState: { /* ... same as before ... */
            inputValue: 0, clampEnabled: 1, mode: 'Float', scaleType: 'CHROMATIC',
            clampOrTonicValue: 0.1, outputValue: 0
        },
        handles: { /* ... same (Value, Enable, Clamp/Tonic are paramKey) ... */
            inputs: [
                { name: 'Value', dataType: DATA_TYPE_FLOAT, paramKey: 'inputValue' },
                { name: 'Enable', dataType: DATA_TYPE_BOOLEAN, paramKey: 'clampEnabled' },
                { name: 'Clamp/Tonic', dataType: DATA_TYPE_FLOAT, paramKey: 'clampOrTonicValue' }
            ],
            outputs: [ { name: 'Out', dataType: DATA_TYPE_FLOAT, getValue: (state) => state.outputValue } ]
        },
        buildUI: (node, contentEl) => {
            const createPillSliderWithHandleRow = (pillLabelText, paramKey, initialValue, min, max, step, precision = 2) => { /* ... (defined globally or locally) ... */
                const row = document.createElement('div');
                row.className = 'inline-controls pill-slider-container-row';
                const handleElement = document.createElement('div');
                handleElement.id = Node.getDomHandleId(node.id, 'input', paramKey);
                handleElement.classList.add('handle', 'handle-input');
                row.appendChild(handleElement);
                const pillComponentWrapper = createPillSlider({
                    labelText: pillLabelText, initialValue: initialValue,
                    min: min, max: max, step: step, valuePrecision: precision,
                    onChange: (newValue) => { node.updateState({ [paramKey]: newValue }); },
                });
                row.appendChild(pillComponentWrapper); 
                contentEl.appendChild(row);
                return pillComponentWrapper;
            };
            const createLabeledControlRow = (labelText, controlElement, needsLeftAlign = true) => { /* ... (defined globally or locally) ... */
                const row = document.createElement('div');
                row.className = 'inline-controls non-handled-row';
                if (needsLeftAlign) row.style.paddingLeft = `calc(var(--handle-size, 12.8px) / 2 + 2px)`;
                if (labelText) row.appendChild(createLabel(labelText));
                row.appendChild(controlElement);
                contentEl.appendChild(row);
                return controlElement;
            };
            const createButtonWithHandleRow = (paramKey, buttonTextFunction, onClickFunction, buttonStyle = {}) => { /* ... (defined globally or locally) ... */
                const row = document.createElement('div');
                row.className = 'inline-controls button-container-row';
                const handleElement = document.createElement('div');
                handleElement.id = Node.getDomHandleId(node.id, 'input', paramKey);
                handleElement.classList.add('handle', 'handle-input');
                row.appendChild(handleElement);
                const buttonElement = createButton(buttonTextFunction(node.state), onClickFunction);
                Object.assign(buttonElement.style, buttonStyle);
                const buttonWrapperDiv = document.createElement('div');
                buttonWrapperDiv.style.flexGrow = "1"; buttonWrapperDiv.style.display = "flex";
                buttonWrapperDiv.appendChild(buttonElement);
                row.appendChild(buttonWrapperDiv);
                contentEl.appendChild(row);
                return buttonElement;
            };

            // Order: Non-handled, then Handled
            
            // Non-Handled UI (Mode Select, Scale Type Select)
            const modes = [{value: 'Float', label: 'Float Multiple'}, {value: 'Scale', label: 'Musical Scale'}];
            node.internalElements.modeSelect = createSelect(modes, node.state.mode, (e) => {
                node.updateState({ mode: e.target.value });
            });
            createLabeledControlRow("Mode:", node.internalElements.modeSelect);

            const scaleTypeOptions = Object.keys(SCALE_INTERVALS).map(key => ({ value: key, label: key.replace(/_/g, ' ') }));
            node.internalElements.scaleTypeSelect = createSelect(scaleTypeOptions, node.state.scaleType, (e) => {
                node.updateState({ scaleType: e.target.value });
            });
            node.internalElements.scaleTypeRow = createLabeledControlRow("Scale:", node.internalElements.scaleTypeSelect, true);


            // Handled UI (Pill Sliders and Buttons)
            node.internalElements.inputValuePill = createPillSliderWithHandleRow(
                "In Val", 'inputValue', node.state.inputValue, undefined, undefined, 0.1, 3
            );

            node.internalElements.clampOrTonicPill = createPillSliderWithHandleRow(
                // Label will be updated dynamically by updateDisplay
                node.state.mode === 'Float' ? "Multiple" : "Tonic Hz", 
                'clampOrTonicValue', 
                node.state.clampOrTonicValue, 
                0, undefined, 0.01, 3
            );
            
            node.internalElements.clampEnableButton = createButtonWithHandleRow(
                'clampEnabled',
                (state) => state.clampEnabled ? "Clamp ON" : "Clamp OFF",
                () => { node.updateState({ clampEnabled: node.state.clampEnabled ? 0 : 1 }); },
                { minWidth: '100px' }
            );
            
            node.updateDisplay(); // Initial setup of visibility and dynamic labels
        },
        updateDisplay(node) { /* ... same as before, controls scaleTypeRow visibility and clampOrTonicPill label ... */
            if (node.internalElements.scaleTypeRow) {
                node.internalElements.scaleTypeRow.style.display = node.state.mode === 'Scale' ? 'flex' : 'none';
            }
            // Update the label of the clampOrTonicPill
            if (node.internalElements.clampOrTonicPill?.querySelector('.pill-slider-label')) {
                 node.internalElements.clampOrTonicPill.querySelector('.pill-slider-label').textContent = 
                    node.state.mode === 'Float' ? "Multiple" : "Tonic Hz";
            }
            if (node.internalElements.clampEnableButton) {
                node.internalElements.clampEnableButton.textContent = node.state.clampEnabled ? "Clamp ON" : "Clamp OFF";
                if(node.state.clampEnabled) node.internalElements.clampEnableButton.classList.add('active-toggle');
                else node.internalElements.clampEnableButton.classList.remove('active-toggle');
            }
        },
        onStateUpdate: (node, oldState, newState) => { /* ... same, update pills, button, call updateDisplay ... */
            if (oldState.mode !== newState.mode || oldState.clampEnabled !== newState.clampEnabled) {
                node.updateDisplay(); // Update visibility and labels
            }
            if (node.internalElements.inputValuePill?.updatePillValue && newState.inputValue !== oldState.inputValue) {
                node.internalElements.inputValuePill.updatePillValue(newState.inputValue);
            }
            if (node.internalElements.clampOrTonicPill?.updatePillValue && newState.clampOrTonicValue !== oldState.clampOrTonicValue) {
                node.internalElements.clampOrTonicPill.updatePillValue(newState.clampOrTonicValue);
            }
            if (node.internalElements.modeSelect && node.internalElements.modeSelect.value !== newState.mode) {
                node.internalElements.modeSelect.value = newState.mode;
            }
            if (node.internalElements.scaleTypeSelect && node.internalElements.scaleTypeSelect.value !== newState.scaleType) {
                 node.internalElements.scaleTypeSelect.value = newState.scaleType;
            }
        },
        evaluate: (node, inputValues) => { /* ... same logic ... */
            let newOutputValue = node.state.inputValue;
            if (node.state.clampEnabled === 1 || node.state.clampEnabled === true) {
                const valueToClamp = node.state.inputValue; const clampParam = node.state.clampOrTonicValue;
                if (node.state.mode === 'Float') {
                    if (typeof valueToClamp === 'number' && typeof clampParam === 'number') newOutputValue = roundToNearestMultiple(valueToClamp, clampParam);
                } else if (node.state.mode === 'Scale') {
                    if (typeof valueToClamp === 'number' && typeof clampParam === 'number' && clampParam > 0) {
                        const intervals = SCALE_INTERVALS[node.state.scaleType];
                        if (intervals) newOutputValue = findClosestScaleNoteFrequency(valueToClamp, clampParam, intervals);
                    }
                }
            }
            if (typeof newOutputValue !== 'number' || isNaN(newOutputValue)) newOutputValue = typeof node.state.inputValue === 'number' ? node.state.inputValue : 0;
            if (node.state.outputValue !== newOutputValue) node.updateState({ outputValue: newOutputValue }, { evaluate: false });
        }
    },
   

    'random_value': {
        title: (state) => `Rand (${state.interpolationMode || 'STEP'}${state.clampEnabled ? ' Clamp' : ''}${state.isPlaying === 0 ? ' PAUSED' : ''})`,
        paletteLabel: 'Random Value (Adv)',
        category: NODE_CATEGORIES.FLOAT,
        defaultState: {
            minValue: 0,
            maxValue: 1,
            tempo: 120,
            interpolationMode: 'STEP', // 'STEP', 'LINEAR', 'SMOOTHSTEP', 'COSINE'
            holdPercentage: 0,         // 0-100, percentage of beatInterval to hold
            minStep: 0,                // New: Minimum change between values
            maxStep: 1,                // New: Maximum change (will be clamped by (maxValue-minValue) in onCreate/onStateUpdate)
            clampEnabled: 0,
            clampValue: 0.1,
            isPlaying: 1,              // 1 for playing, 0 for paused

            // Internal state
            currentBeatValue: 0.5,
            nextBeatValue: 0.5,
            lastBeatTimestamp: 0,
            timeAccumulator: 0,
            currentOutputValue: 0.5
        },
        handles: {
            inputs: [
                { name: 'Min', dataType: DATA_TYPE_FLOAT, paramKey: 'minValue' },
                { name: 'Max', dataType: DATA_TYPE_FLOAT, paramKey: 'maxValue' },
                { name: 'Tempo', dataType: DATA_TYPE_FLOAT, paramKey: 'tempo' },
                { name: 'Hold %', dataType: DATA_TYPE_FLOAT, paramKey: 'holdPercentage' },
                { name: 'Min Step', dataType: DATA_TYPE_FLOAT, paramKey: 'minStep' },     // New Handle
                { name: 'Max Step', dataType: DATA_TYPE_FLOAT, paramKey: 'maxStep' },     // New Handle
                { name: 'Clamp Value', dataType: DATA_TYPE_FLOAT, paramKey: 'clampValue' },
                { name: 'Clamp Enable', dataType: DATA_TYPE_BOOLEAN, paramKey: 'clampEnabled' },
                { name: 'Play/Pause', dataType: DATA_TYPE_BOOLEAN, paramKey: 'isPlaying' }
            ],
            outputs: [
                { name: 'Out', dataType: DATA_TYPE_FLOAT, getValue: (state) => state.currentOutputValue }
            ]
        },
        buildUI: (node, contentEl, sourceNodeData) => {
            const createLabeledControlRow = (labelText, controlElement) => {
                const row = document.createElement('div');
                row.className = 'inline-controls non-handled-row';
                row.style.paddingLeft = `calc(var(--handle-size, 12.8px) + var(--node-padding-horizontal, 10px) / 2)`;
                if (labelText) row.appendChild(createLabel(labelText));
                row.appendChild(controlElement);
                contentEl.appendChild(row);
                return controlElement;
            };

            const createPillSliderWithHandleRow = (pillLabelText, paramKey, initialValue, min, max, step, precision = 2) => {
                const row = document.createElement('div');
                row.className = 'inline-controls pill-slider-container-row';
                const handleElement = document.createElement('div');
                handleElement.id = Node.getDomHandleId(node.id, 'input', paramKey);
                handleElement.classList.add('handle', 'handle-input');
                row.appendChild(handleElement);
                const pillComponentWrapper = createPillSlider({
                    labelText: pillLabelText, initialValue: initialValue,
                    min: min, max: max, step: step, valuePrecision: precision,
                    onChange: (newValue) => { node.updateState({ [paramKey]: newValue }); },
                });
                row.appendChild(pillComponentWrapper);
                contentEl.appendChild(row);
                return pillComponentWrapper;
            };

            const createButtonWithHandleRow = (paramKey, buttonTextFunction, onClickFunction, buttonStyle = {}) => {
                const row = document.createElement('div');
                row.className = 'inline-controls button-container-row';
                const handleElement = document.createElement('div');
                handleElement.id = Node.getDomHandleId(node.id, 'input', paramKey);
                handleElement.classList.add('handle', 'handle-input');
                row.appendChild(handleElement);
                const buttonElement = createButton(buttonTextFunction(node.state), onClickFunction);
                Object.assign(buttonElement.style, buttonStyle);
                const buttonWrapperDiv = document.createElement('div');
                buttonWrapperDiv.style.flexGrow = "1"; buttonWrapperDiv.style.display = "flex";
                buttonWrapperDiv.appendChild(buttonElement);
                row.appendChild(buttonWrapperDiv);
                contentEl.appendChild(row);
                return buttonElement;
            };

            node.internalElements.interpolationSelect = createSelect(
                ['STEP', 'LINEAR', 'SMOOTHSTEP', 'COSINE'],
                node.state.interpolationMode,
                (e) => { node.updateState({ interpolationMode: e.target.value }); }
            );
            createLabeledControlRow("Interpolate:", node.internalElements.interpolationSelect);

            node.internalElements.minPill = createPillSliderWithHandleRow(
                "Min", 'minValue', node.state.minValue, undefined, undefined, 0.1, 2
            );
            node.internalElements.maxPill = createPillSliderWithHandleRow(
                "Max", 'maxValue', node.state.maxValue, undefined, undefined, 0.1, 2
            );
            node.internalElements.tempoPill = createPillSliderWithHandleRow(
                "Tempo", 'tempo', node.state.tempo, 1, 960, 1, 0
            );
            node.internalElements.holdPill = createPillSliderWithHandleRow(
                "Hold %", 'holdPercentage', node.state.holdPercentage, 0, 100, 1, 0
            );
            // New Pill Sliders for Min Step and Max Step
            node.internalElements.minStepPill = createPillSliderWithHandleRow(
                "Min Step", 'minStep', node.state.minStep, 0, undefined, 0.01, 2
            );
            node.internalElements.maxStepPill = createPillSliderWithHandleRow(
                "Max Step", 'maxStep', node.state.maxStep, 0, undefined, 0.01, 2
            );
            node.internalElements.clampValuePill = createPillSliderWithHandleRow(
                "Clamp Val", 'clampValue', node.state.clampValue, 0, undefined, 0.01, 2
            );

            node.internalElements.clampEnableButton = createButtonWithHandleRow(
                'clampEnabled',
                (state) => state.clampEnabled ? "Clamp ON" : "Clamp OFF",
                () => { node.updateState({ clampEnabled: node.state.clampEnabled ? 0 : 1 }); },
                { minWidth: '100px', flexGrow: '0' }
            );

            node.internalElements.playToggleButton = createButtonWithHandleRow(
                'isPlaying',
                (state) => state.isPlaying ? "Pause" : "Play",
                () => { node.updateState({ isPlaying: node.state.isPlaying ? 0 : 1 }); },
                { minWidth: '80px', flexGrow: '0' }
            );
        },
        onCreate: (node, sourceNodeData) => {
            const initialMin = sourceNodeData?.minValue ?? node.state.minValue;
            const initialMax = sourceNodeData?.maxValue ?? node.state.maxValue;
            const actualMin = Math.min(initialMin, initialMax);
            const actualMax = Math.max(initialMin, initialMax);
            const outputRange = actualMax - actualMin;

            let finalMinStep = sourceNodeData?.minStep ?? 0;
            let finalMaxStep = sourceNodeData?.maxStep ?? outputRange; // Default maxStep to the full range

            finalMinStep = Math.max(0, Math.min(finalMinStep, outputRange));
            finalMaxStep = Math.max(finalMinStep, Math.min(finalMaxStep, outputRange));

            let firstValue = Math.random() * (actualMax - actualMin) + actualMin;
            let secondValue = Math.random() * (actualMax - actualMin) + actualMin; // Generate second before step constraint for simplicity on create
            let initialOutputValue = firstValue;

            const clampEnabled = sourceNodeData?.clampEnabled ?? node.state.clampEnabled;
            const clampValue = sourceNodeData?.clampValue ?? node.state.clampValue;

            if (clampEnabled === 1 && clampValue > 0) {
                firstValue = roundToNearestMultiple(firstValue, clampValue);
                secondValue = roundToNearestMultiple(secondValue, clampValue);
                initialOutputValue = firstValue;
            }

            const isPlaying = sourceNodeData?.isPlaying ?? node.state.isPlaying;
            const holdPercentage = sourceNodeData?.holdPercentage ?? node.state.holdPercentage;

            node.updateState({
                minValue: actualMin, maxValue: actualMax, // Ensure correct order from start
                currentBeatValue: firstValue, nextBeatValue: secondValue,
                currentOutputValue: initialOutputValue, lastBeatTimestamp: 0,
                timeAccumulator: 0, isPlaying: isPlaying,
                holdPercentage: Math.max(0, Math.min(100, holdPercentage)),
                minStep: finalMinStep, maxStep: finalMaxStep
            }, { evaluate: false });
        },
        onStateUpdate: (node, oldState, newState) => {
            let stateWasModified = false;

            // Consolidate step and range validation
            if (newState.minValue !== oldState.minValue || newState.maxValue !== oldState.maxValue ||
                newState.minStep !== oldState.minStep || newState.maxStep !== oldState.maxStep) {

                const effMinValue = Math.min(newState.minValue, newState.maxValue);
                const effMaxValue = Math.max(newState.minValue, newState.maxValue);
                const outputRange = Math.max(0, effMaxValue - effMinValue);

                let newMinStepVal = newState.minStep;
                let newMaxStepVal = newState.maxStep;

                newMinStepVal = Math.max(0, Math.min(newMinStepVal, outputRange));
                newMaxStepVal = Math.max(newMinStepVal, Math.min(newMaxStepVal, outputRange));
                
                // If main range changed, ensure stored min/max reflect that order
                if (newState.minValue !== effMinValue || newState.maxValue !== effMaxValue) {
                    newState.minValue = effMinValue;
                    newState.maxValue = effMaxValue;
                    stateWasModified = true;
                }
                if (newState.minStep !== newMinStepVal) {
                    newState.minStep = newMinStepVal;
                    stateWasModified = true;
                }
                if (newState.maxStep !== newMaxStepVal) {
                    newState.maxStep = newMaxStepVal;
                    stateWasModified = true;
                }
            }

            // Update Pills
            if (node.internalElements.minPill?.updatePillValue && newState.minValue !== oldState.minValue || stateWasModified) {
                node.internalElements.minPill.updatePillValue(newState.minValue);
            }
            if (node.internalElements.maxPill?.updatePillValue && newState.maxValue !== oldState.maxValue || stateWasModified) {
                node.internalElements.maxPill.updatePillValue(newState.maxValue);
            }
            if (node.internalElements.tempoPill?.updatePillValue && newState.tempo !== oldState.tempo) {
                node.internalElements.tempoPill.updatePillValue(newState.tempo);
            }
            if (node.internalElements.holdPill?.updatePillValue && newState.holdPercentage !== oldState.holdPercentage) {
                node.internalElements.holdPill.updatePillValue(Math.max(0, Math.min(100, newState.holdPercentage)));
            }
            if (node.internalElements.minStepPill?.updatePillValue && newState.minStep !== oldState.minStep || stateWasModified) {
                node.internalElements.minStepPill.updatePillValue(newState.minStep);
            }
            if (node.internalElements.maxStepPill?.updatePillValue && newState.maxStep !== oldState.maxStep || stateWasModified) {
                node.internalElements.maxStepPill.updatePillValue(newState.maxStep);
            }
            if (node.internalElements.clampValuePill?.updatePillValue && newState.clampValue !== oldState.clampValue) {
                node.internalElements.clampValuePill.updatePillValue(newState.clampValue);
            }

            if (node.internalElements.interpolationSelect && node.internalElements.interpolationSelect.value !== newState.interpolationMode) {
                node.internalElements.interpolationSelect.value = newState.interpolationMode;
            }
            if (node.internalElements.clampEnableButton) {
                node.internalElements.clampEnableButton.textContent = newState.clampEnabled ? "Clamp ON" : "Clamp OFF";
                if(newState.clampEnabled) node.internalElements.clampEnableButton.classList.add('active-toggle'); else node.internalElements.clampEnableButton.classList.remove('active-toggle');
            }
            if (node.internalElements.playToggleButton) {
                node.internalElements.playToggleButton.textContent = newState.isPlaying ? "Pause" : "Play";
                if(newState.isPlaying) node.internalElements.playToggleButton.classList.add('active-toggle'); else node.internalElements.playToggleButton.classList.remove('active-toggle');
            }

            if (oldState.isPlaying === 0 && newState.isPlaying === 1 && newState.lastBeatTimestamp > 0) {
                 const animationEngine = window.appModules?.animationEngine;
                 const timeNow = animationEngine?.animationLoopCurrentTimeSeconds !== undefined ? animationEngine.animationLoopCurrentTimeSeconds : (performance.now() / 1000.0);
                 node.updateState({ lastBeatTimestamp: timeNow - newState.timeAccumulator }, { evaluate: false });
            }
        },
        onAnimate: (node, timeSecondsNow) => {
            let {
                isPlaying, tempo, minValue, maxValue, interpolationMode,
                holdPercentage, minStep, maxStep, // New step params
                clampEnabled, clampValue,
                currentBeatValue, nextBeatValue, lastBeatTimestamp, currentOutputValue, timeAccumulator
            } = node.state;
            let stateChanges = {};
            let needsInternalStateUpdate = false;
            let outputValuePotentiallyChanged = false;

            const validHoldPercentage = Math.max(0, Math.min(100, holdPercentage || 0));

            if (isPlaying === 0) { /* Paused logic remains same */
                if (lastBeatTimestamp > 0) {
                    const beatIntervalPaused = 60.0 / (Math.max(1, tempo || 120));
                    if (beatIntervalPaused > 0) {
                        const currentProgressInBeat = (timeSecondsNow - lastBeatTimestamp);
                        const validAccumulator = Math.min(Math.max(0, currentProgressInBeat), beatIntervalPaused);
                        if (Math.abs(validAccumulator - timeAccumulator) > 1e-6) {
                             stateChanges.timeAccumulator = validAccumulator; needsInternalStateUpdate = true;
                        }
                    } else {
                        if (timeAccumulator !== 0) { stateChanges.timeAccumulator = 0; needsInternalStateUpdate = true; }
                    }
                }
                if (needsInternalStateUpdate) node.updateState(stateChanges, { evaluate: false });
                return false;
            }

            // --- Playing ---
            if (lastBeatTimestamp === 0 && timeSecondsNow > 0) { /* First beat logic remains similar, but nextBeatValue will be generated by new logic */
                lastBeatTimestamp = timeSecondsNow - timeAccumulator;
                const effMin = Math.min(minValue, maxValue); const effMax = Math.max(minValue, maxValue);
                let firstValInit = currentBeatValue;
                if ((firstValInit === 0.5 && nextBeatValue === 0.5 && effMin === 0 && effMax === 1 && timeAccumulator === 0) || timeAccumulator > 0) {
                    firstValInit = Math.random() * (effMax - effMin) + effMin;
                }
                if (clampEnabled === 1 && clampValue > 0) {
                    firstValInit = roundToNearestMultiple(firstValInit, clampValue);
                }
                currentBeatValue = firstValInit; // Set currentBeatValue before generating next
                // Initial nextBeatValue will be generated by the new logic below, based on the firstValInit
                stateChanges = { ...stateChanges, lastBeatTimestamp, currentBeatValue: firstValInit, currentOutputValue: firstValInit, timeAccumulator: 0 };
                needsInternalStateUpdate = true; outputValuePotentiallyChanged = true;
            } else if (timeAccumulator !== 0) {
                 stateChanges.timeAccumulator = 0; needsInternalStateUpdate = true;
            }

            tempo = Math.max(1, tempo || 120);
            const beatInterval = 60.0 / tempo;
            let interpolatedValue = currentOutputValue;

            if (beatInterval > 0 && timeSecondsNow >= lastBeatTimestamp + beatInterval) { // New beat occurs
                stateChanges.lastBeatTimestamp = lastBeatTimestamp + beatInterval;
                lastBeatTimestamp = stateChanges.lastBeatTimestamp;
                stateChanges.currentBeatValue = nextBeatValue; // Old nextBeatValue becomes current
                currentBeatValue = nextBeatValue;

                // --- Generate new nextBeatValue using step constraints ---
                let newCalculatedNextBeat;
                const outMin = Math.min(minValue, maxValue);
                const outMax = Math.max(minValue, maxValue);
                const outputRange = Math.max(0, outMax - outMin);

                let vMinStep = Math.max(0, minStep);
                let vMaxStep = Math.max(vMinStep, maxStep);
                vMinStep = Math.min(vMinStep, outputRange);
                vMaxStep = Math.min(vMaxStep, outputRange);
                vMinStep = Math.min(vMinStep, vMaxStep);


                if (outputRange === 0) {
                    newCalculatedNextBeat = outMin;
                } else {
                    const possibleSegments = [];
                    // Positive direction
                    const upTargetMin = currentBeatValue + vMinStep;
                    const upTargetMax = currentBeatValue + vMaxStep;
                    if (upTargetMin <= outMax) {
                        const actualUpMin = Math.max(outMin, upTargetMin);
                        const actualUpMax = Math.min(outMax, upTargetMax);
                        if (actualUpMin <= actualUpMax) {
                            possibleSegments.push({ min: actualUpMin, max: actualUpMax, length: Math.max(0, actualUpMax - actualUpMin) });
                        }
                    }
                    // Negative direction
                    const downTargetMin = currentBeatValue - vMaxStep;
                    const downTargetMax = currentBeatValue - vMinStep;
                    if (downTargetMax >= outMin) {
                        const actualDownMin = Math.max(outMin, downTargetMin);
                        const actualDownMax = Math.min(outMax, downTargetMax);
                        if (actualDownMin <= actualDownMax) {
                            possibleSegments.push({ min: actualDownMin, max: actualDownMax, length: Math.max(0, actualDownMax - actualDownMin) });
                        }
                    }

                    if (vMinStep === 0 && possibleSegments.length === 0) { // Allow staying if minStep is 0 and stuck
                         possibleSegments.push({ min: currentBeatValue, max: currentBeatValue, length: 0 });
                    }

                    if (possibleSegments.length > 0) {
                        const totalLength = possibleSegments.reduce((sum, seg) => sum + seg.length, 0);
                        if (totalLength === 0) { // All segments are points
                            const randomIndex = Math.floor(Math.random() * possibleSegments.length);
                            newCalculatedNextBeat = possibleSegments[randomIndex].min;
                        } else {
                            let randomPick = Math.random() * totalLength;
                            for (const seg of possibleSegments) {
                                if (randomPick < seg.length || seg.length === 0 && randomPick === 0) { // Handle zero-length segment if it's the only one
                                    newCalculatedNextBeat = seg.min + randomPick;
                                    break;
                                }
                                randomPick -= seg.length;
                            }
                        }
                    } else { // No valid move, stay at current value
                        newCalculatedNextBeat = currentBeatValue;
                    }
                }
                // --- End of new nextBeatValue generation ---
                stateChanges.nextBeatValue = (clampEnabled === 1 && clampValue > 0) ? roundToNearestMultiple(newCalculatedNextBeat, clampValue) : newCalculatedNextBeat;
                nextBeatValue = stateChanges.nextBeatValue; // Update local var for this frame

                interpolatedValue = currentBeatValue; // Snap to the new currentBeatValue
                needsInternalStateUpdate = true; outputValuePotentiallyChanged = true;

            } else if (beatInterval > 0) { /* Interpolation logic remains same */
                const holdDuration = beatInterval * (validHoldPercentage / 100.0);
                const timeIntoBeatCycle = timeSecondsNow - lastBeatTimestamp;
                if (timeIntoBeatCycle < holdDuration) {
                    interpolatedValue = currentBeatValue;
                } else {
                    const interpolationSpan = beatInterval - holdDuration;
                    if (interpolationSpan <= 0) {
                        interpolatedValue = currentBeatValue;
                    } else {
                        const elapsedInInterpolation = timeIntoBeatCycle - holdDuration;
                        const factor = Math.max(0, Math.min(1, elapsedInInterpolation / interpolationSpan));
                        switch (interpolationMode) {
                            case 'LINEAR': interpolatedValue = lerp(currentBeatValue, nextBeatValue, factor); break;
                            case 'SMOOTHSTEP': interpolatedValue = lerp(currentBeatValue, nextBeatValue, smoothstepFactor(factor)); break;
                            case 'COSINE': interpolatedValue = lerp(currentBeatValue, nextBeatValue, cosineFactor(factor)); break;
                            case 'STEP': default: interpolatedValue = currentBeatValue; break;
                        }
                    }
                }
                outputValuePotentiallyChanged = true;
            } else { // beatInterval is <= 0
                interpolatedValue = currentBeatValue; outputValuePotentiallyChanged = true;
            }

            let finalOutputValue = interpolatedValue;
            if (clampEnabled === 1 && clampValue > 0 && (interpolationMode !== 'STEP' || (timeSecondsNow >= lastBeatTimestamp + beatInterval) )) {
                finalOutputValue = roundToNearestMultiple(interpolatedValue, clampValue);
            } else if (clampEnabled === 1 && clampValue === 0) {
                finalOutputValue = 0;
            }

            if (Math.abs(finalOutputValue - currentOutputValue) > 1e-6) {
                stateChanges.currentOutputValue = finalOutputValue; outputValuePotentiallyChanged = true;
            } else if (outputValuePotentiallyChanged && stateChanges.currentOutputValue === undefined) {
                stateChanges.currentOutputValue = finalOutputValue;
            }

            if (needsInternalStateUpdate || (outputValuePotentiallyChanged && stateChanges.currentOutputValue !== undefined)) {
                node.updateState(stateChanges, { evaluate: outputValuePotentiallyChanged });
            }
            return outputValuePotentiallyChanged;
        }
    },
// }; // This would be the end of the full nodeDefinitions object


    // ... (other node definitions) ...
// }; // End of export const nodeDefinitions

    'envelope_generator': {
    title: (state) => `Env (${state.behaviorMode || 'GATE'})`,
    paletteLabel: 'Envelope (ADSR/AR)',
    category: NODE_CATEGORIES.FLOAT,
    defaultState: {
        attackTime: ENVELOPE_DEFAULT_ATTACK,
        decayTime: ENVELOPE_DEFAULT_DECAY,
        sustainLevel: ENVELOPE_DEFAULT_SUSTAIN,
        releaseTime: ENVELOPE_DEFAULT_RELEASE,
        
        interpolationMode: 'LINEAR', // 'LINEAR' or 'SMOOTHSTEP'
        behaviorMode: 'GATE',      // 'GATE' or 'TRIGGER'
        sustainDuration: 0.2,      // Seconds, for TRIGGER mode

        // Internal state variables
        _actualGateInputState: false, // Tracks the raw true/false of the gate input
        _lastGateInputForTrigger: false, // Helps detect 0->1 for TRIGGER mode precisely
        _isCycleActive: false,     // True if envelope is currently in A, D, S, or R phase

        envelopePhase: 'idle',     // 'idle', 'attack', 'decay', 'sustain_gate', 'sustain_timed', 'release'
        currentLevel: 0.0,         // The current output level of the envelope
        phaseStartTime: 0,         // Timestamp when the current phase started
        levelAtPhaseStart: 0.0,    // Level when the current phase began
    },
    handles: {
        inputs: [
            { name: 'Gate/Trig', dataType: DATA_TYPE_BOOLEAN, _internalId: 'env_gate_in' },
            { name: 'Attack', dataType: DATA_TYPE_FLOAT, paramKey: 'attackTime' },
            { name: 'Decay', dataType: DATA_TYPE_FLOAT, paramKey: 'decayTime' },
            { name: 'Sustain Lvl', dataType: DATA_TYPE_FLOAT, paramKey: 'sustainLevel' },
            { name: 'Release', dataType: DATA_TYPE_FLOAT, paramKey: 'releaseTime' },
            { name: 'SusDur (Trig)', dataType: DATA_TYPE_FLOAT, paramKey: 'sustainDuration' }
        ],
        outputs: [
            { name: 'Out', dataType: DATA_TYPE_FLOAT, getValue: (state) => state.currentLevel }
        ]
    },
    buildUI: (node, contentEl) => {
        const createPillSliderWithHandleRow = (pillLabelText, paramKey, initialValue, min, max, step, precision = 2) => {
            const row = document.createElement('div');
            row.className = 'inline-controls pill-slider-container-row';
            const handleElement = document.createElement('div');
            handleElement.id = Node.getDomHandleId(node.id, 'input', paramKey);
            handleElement.classList.add('handle', 'handle-input');
            row.appendChild(handleElement);
            const pillComponentWrapper = createPillSlider({
                labelText: pillLabelText, initialValue: initialValue,
                min: min, max: max, step: step, valuePrecision: precision,
                onChange: (newValue) => { node.updateState({ [paramKey]: newValue }); },
            });
            row.appendChild(pillComponentWrapper); 
            contentEl.appendChild(row);
            return pillComponentWrapper;
        };
        const createLabeledControlRow = (labelText, controlElement, needsLeftAlign = true) => {
            const row = document.createElement('div');
            row.className = 'inline-controls non-handled-row';
            if(needsLeftAlign) row.style.paddingLeft = `calc(var(--handle-size, 12.8px) + var(--node-padding-horizontal, 10px) / 2)`;
            if (labelText) row.appendChild(createLabel(labelText));
            row.appendChild(controlElement);
            contentEl.appendChild(row);
            return controlElement;
        };

        node.internalElements.behaviorModeButton = createButton(
            `Mode: ${node.state.behaviorMode}`,
            () => {
                const newMode = node.state.behaviorMode === 'GATE' ? 'TRIGGER' : 'GATE';
                node.updateState({ behaviorMode: newMode });
            }
        );
        // Center the button if it's the only element in its conceptual "row"
        const behaviorModeRow = document.createElement('div');
        behaviorModeRow.className = 'inline-controls non-handled-row';
        behaviorModeRow.style.paddingLeft = `calc(var(--handle-size, 12.8px) + var(--node-padding-horizontal, 10px) / 2)`;
        behaviorModeRow.style.justifyContent = 'flex-start'; // Or 'center' if you prefer button centered
        behaviorModeRow.appendChild(node.internalElements.behaviorModeButton);
        contentEl.appendChild(behaviorModeRow);


        node.internalElements.interpolationSelect = createSelect(
            [{ value: 'LINEAR', label: 'Linear Curve' }, { value: 'SMOOTHSTEP', label: 'Smooth Curve' }],
            node.state.interpolationMode,
            (e) => { node.updateState({ interpolationMode: e.target.value }); }
        );
        createLabeledControlRow("Shape:", node.internalElements.interpolationSelect);

        node.internalElements.attackPill = createPillSliderWithHandleRow(
            "Attack", 'attackTime', node.state.attackTime, 0.001, 10, 0.01, 3
        );
        node.internalElements.decayPill = createPillSliderWithHandleRow(
            "Decay", 'decayTime', node.state.decayTime, 0.001, 10, 0.01, 3
        );
        node.internalElements.sustainPill = createPillSliderWithHandleRow(
            "Sustain", 'sustainLevel', node.state.sustainLevel, 0, 1, 0.01, 2
        );
        node.internalElements.releasePill = createPillSliderWithHandleRow(
            "Release", 'releaseTime', node.state.releaseTime, 0.001, 10, 0.01, 3
        );
        node.internalElements.sustainDurationPill = createPillSliderWithHandleRow(
            "SusDur", 'sustainDuration', node.state.sustainDuration, 0.001, 10, 0.01, 3
        );
        node.internalElements.sustainDurationRow = node.internalElements.sustainDurationPill.closest('.pill-slider-container-row');
        
        node.updateDisplay();
    },
    onCreate: (node) => {
        node.updateState({ 
            currentLevel: 0.0, 
            envelopePhase: 'idle', 
            _actualGateInputState: false,
            _lastGateInputForTrigger: false, // Initialize to ensure first trigger works
            _isCycleActive: false 
        }, {evaluate: false});
    },
    evaluate: (node, inputValues) => {
        const gateHandle = node.inputs.find(h => h._internalId === 'env_gate_in');
        if (!gateHandle) return;

        const rawGateInput = inputValues[gateHandle.id];
        const currentGateIsTrue = (rawGateInput === 1 || rawGateInput === true);
        
        const previousLastGateForTrigger = node.state._lastGateInputForTrigger;
        const previousActualGateState = node.state._actualGateInputState;

        let stateChanges = { _lastGateInputForTrigger: currentGateIsTrue }; // Always update this
        let needsUpdate = previousLastGateForTrigger !== currentGateIsTrue; // Basic check if raw input changed

        const timeNow = window.appModules?.animationEngine?.animationLoopCurrentTimeSeconds || (performance.now() / 1000.0);

        if (node.state.behaviorMode === 'GATE') {
            if (currentGateIsTrue && !previousActualGateState) { // Gate rising edge
                stateChanges = {
                    ...stateChanges,
                    _actualGateInputState: true,
                    envelopePhase: 'attack',
                    phaseStartTime: timeNow,
                    levelAtPhaseStart: 0.0, // Gate mode always attacks from 0
                    _isCycleActive: true
                };
                needsUpdate = true;
            } else if (!currentGateIsTrue && previousActualGateState) { // Gate falling edge
                stateChanges._actualGateInputState = false;
                if (node.state._isCycleActive && node.state.envelopePhase !== 'release') {
                    stateChanges.envelopePhase = 'release';
                    stateChanges.phaseStartTime = timeNow;
                    stateChanges.levelAtPhaseStart = node.state.currentLevel;
                }
                needsUpdate = true;
            }
        } else { // TRIGGER Mode
            if (currentGateIsTrue && !previousLastGateForTrigger) { // Rising edge (0->1) specific for trigger
                stateChanges = {
                    ...stateChanges,
                    // _actualGateInputState is updated below, primarily for GATE mode's release check
                    envelopePhase: 'attack',
                    phaseStartTime: timeNow,
                    levelAtPhaseStart: 0.0, // Trigger always starts attack from 0
                    _isCycleActive: true
                };
                needsUpdate = true;
            }
            // Update actual gate state regardless for potential use in onAnimate if gate drops early
            // but it won't interrupt a triggered cycle.
            if (currentGateIsTrue !== previousActualGateState) {
                stateChanges._actualGateInputState = currentGateIsTrue;
                needsUpdate = true;
            }
        }

        if (needsUpdate) {
            node.updateState(stateChanges, { evaluate: true }); // Evaluate to make onAnimate react immediately
        }
    },
    onStateUpdate: (node, oldState, newState) => {
        // Update Pill Sliders
        if (node.internalElements.attackPill?.updatePillValue && newState.attackTime !== oldState.attackTime) { node.internalElements.attackPill.updatePillValue(newState.attackTime); }
        if (node.internalElements.decayPill?.updatePillValue && newState.decayTime !== oldState.decayTime) { node.internalElements.decayPill.updatePillValue(newState.decayTime); }
        if (node.internalElements.sustainPill?.updatePillValue && newState.sustainLevel !== oldState.sustainLevel) { node.internalElements.sustainPill.updatePillValue(newState.sustainLevel); }
        if (node.internalElements.releasePill?.updatePillValue && newState.releaseTime !== oldState.releaseTime) { node.internalElements.releasePill.updatePillValue(newState.releaseTime); }
        if (node.internalElements.sustainDurationPill?.updatePillValue && newState.sustainDuration !== oldState.sustainDuration) { node.internalElements.sustainDurationPill.updatePillValue(newState.sustainDuration); }
        
        // Update UI for mode changes
        if (oldState.behaviorMode !== newState.behaviorMode || oldState.interpolationMode !== newState.interpolationMode) {
            node.updateDisplay(); // This updates button text and SusDur visibility
        }
        if (node.internalElements.interpolationSelect && newState.interpolationMode !== oldState.interpolationMode) {
            node.internalElements.interpolationSelect.value = newState.interpolationMode;
        }
    },
    updateDisplay(node) {
        if (node.internalElements.behaviorModeButton) {
            node.internalElements.behaviorModeButton.textContent = `Mode: ${node.state.behaviorMode}`;
             if(node.state.behaviorMode === 'GATE') node.internalElements.behaviorModeButton.classList.add('active-toggle');
             else node.internalElements.behaviorModeButton.classList.remove('active-toggle');
        }
        if (node.internalElements.sustainDurationRow) {
            node.internalElements.sustainDurationRow.style.display = node.state.behaviorMode === 'TRIGGER' ? 'flex' : 'none';
        }
    },
    onAnimate: (node, timeSecondsNow) => {
        let {
            attackTime, decayTime, sustainLevel, releaseTime, sustainDuration,
            interpolationMode, behaviorMode, 
            _actualGateInputState, // Current actual input of gate
            _isCycleActive,      // Is an envelope cycle (A/D/S/R) currently running?
            envelopePhase, currentLevel, phaseStartTime, levelAtPhaseStart
        } = node.state;

        // If the cycle isn't active and we're not in a lingering release phase, do minimal work.
        if (!_isCycleActive && envelopePhase !== 'release') {
            if (currentLevel !== 0.0) {
                node.updateState({ currentLevel: 0.0, envelopePhase: 'idle' }, { evaluate: true });
                return true; // Level changed
            }
            return false; // No change
        }

        let newLevel = currentLevel;
        let newPhase = envelopePhase;
        let newPhaseStartTime = phaseStartTime;
        let newLevelAtPhaseStart = levelAtPhaseStart;
        let newIsCycleActive = _isCycleActive;
        let hasOutputChangedThisFrame = false;

        attackTime = Math.max(0.001, attackTime); decayTime = Math.max(0.001, decayTime);
        sustainLevel = Math.max(0, Math.min(1, sustainLevel)); releaseTime = Math.max(0.001, releaseTime);
        sustainDuration = Math.max(0.001, sustainDuration);

        const elapsedTimeInPhase = timeSecondsNow - phaseStartTime;
        let factor = 0;

        switch (envelopePhase) {
            case 'idle':
                newLevel = 0.0;
                newIsCycleActive = false;
                break;

            case 'attack':
                // For GATE mode, if gate goes low, 'evaluate' will change phase to 'release'.
                // For TRIGGER mode, it continues regardless of gate.
                if (elapsedTimeInPhase >= attackTime) {
                    newLevel = 1.0; newPhase = 'decay'; 
                    newPhaseStartTime = phaseStartTime + attackTime; newLevelAtPhaseStart = 1.0;
                } else {
                    factor = elapsedTimeInPhase / attackTime;
                    if (interpolationMode === 'SMOOTHSTEP') factor = smoothstepFactor(factor);
                    newLevel = lerp(levelAtPhaseStart, 1.0, factor);
                }
                break;

            case 'decay':
                // For GATE mode, if gate goes low, 'evaluate' will change phase to 'release'.
                // For TRIGGER mode, it continues.
                if (elapsedTimeInPhase >= decayTime) {
                    newLevel = sustainLevel;
                    newPhase = (behaviorMode === 'GATE') ? 'sustain_gate' : 'sustain_timed';
                    newPhaseStartTime = phaseStartTime + decayTime; newLevelAtPhaseStart = sustainLevel;
                } else {
                    factor = elapsedTimeInPhase / decayTime;
                    if (interpolationMode === 'SMOOTHSTEP') factor = smoothstepFactor(factor);
                    newLevel = lerp(levelAtPhaseStart, sustainLevel, factor);
                }
                break;

            case 'sustain_gate': // GATE mode sustain
                newLevel = sustainLevel;
                // If gate goes low, 'evaluate' handles transition to 'release'.
                // No time-based transition out of this phase; relies on gate.
                break;

            case 'sustain_timed': // TRIGGER mode sustain (timed)
                newLevel = sustainLevel;
                // In TRIGGER mode, gate going low during timed sustain does NOT interrupt it.
                // It completes its duration then releases.
                if (elapsedTimeInPhase >= sustainDuration) {
                    newPhase = 'release'; 
                    newPhaseStartTime = phaseStartTime + sustainDuration; 
                    newLevelAtPhaseStart = sustainLevel; 
                }
                break;

            case 'release':
                // Retriggering (gate going ON again) is handled by 'evaluate' setting phase to 'attack'.
                if (elapsedTimeInPhase >= releaseTime) {
                    newLevel = 0.0; newPhase = 'idle'; newIsCycleActive = false; // Cycle ends
                } else {
                    factor = elapsedTimeInPhase / releaseTime;
                    if (interpolationMode === 'SMOOTHSTEP') factor = smoothstepFactor(factor);
                    newLevel = lerp(levelAtPhaseStart, 0.0, factor);
                }
                break;
        }
        
        newLevel = Math.max(0.0, Math.min(1.0, newLevel));

        let needsStateUpdateInNodeClass = false;
        if (Math.abs(newLevel - currentLevel) > 1e-6) { 
            needsStateUpdateInNodeClass = true; 
            hasOutputChangedThisFrame = true; 
        }
        if (newPhase !== envelopePhase) { needsStateUpdateInNodeClass = true; }
        if (newIsCycleActive !== _isCycleActive) { needsStateUpdateInNodeClass = true; }
        
        if (needsStateUpdateInNodeClass) {
            let updatePayload = { currentLevel: newLevel, envelopePhase: newPhase, _isCycleActive: newIsCycleActive };
            if (newPhase !== envelopePhase) { // Only update these if phase *actually* changed
                updatePayload.phaseStartTime = newPhaseStartTime;
                updatePayload.levelAtPhaseStart = newLevelAtPhaseStart;
            }
            node.updateState(updatePayload, { evaluate: true });
        }
        return hasOutputChangedThisFrame; 
    }
    },

    'signal_trigger_pulse': {
    title: (state) => `Float to Gate`,
    paletteLabel: 'Float to Gate',
    category: NODE_CATEGORIES.GENERAL,
    defaultState: {
        pulseDuration: 0.1,         // Default duration in seconds
        _previousSignalValue: undefined, // Stores the last known signal value to detect changes
        _pulseActiveUntil: 0,       // Timestamp (seconds) when the current pulse ends, 0 if not active
        _outputGateValue: 0,        // Current gate output (0 or 1)
    },
    handles: {
        inputs: [
            // This handle is "standalone" - its UI is just the handle itself on the node's edge.
            { name: 'Signal', dataType: DATA_TYPE_GENERIC, _internalId: 'stp_signal_in' },
            // This handle is associated with a UI control (PillSlider) via its paramKey.
            { name: 'Duration', dataType: DATA_TYPE_FLOAT, paramKey: 'pulseDuration', _internalId: 'stp_duration_in' }
        ],
        outputs: [
            { name: 'Gate', dataType: DATA_TYPE_BOOLEAN, getValue: (state) => state._outputGateValue }
        ]
    },
    buildUI: (node, contentEl) => {
        // Helper for creating a row with an input handle on the left and a PillSlider on the right.
        // This pattern is common in your existing code.
        const createPillSliderWithHandleRow = (pillLabelText, paramKey, initialValue, min, max, step, precision = 2) => {
            const row = document.createElement('div');
            row.className = 'inline-controls pill-slider-container-row'; // For styling consistency

            // Create the div that will become the input handle (managed by Node.js class)
            const handleElement = document.createElement('div');
            handleElement.id = Node.getDomHandleId(node.id, 'input', paramKey); // Crucial for linking
            handleElement.classList.add('handle', 'handle-input');
            row.appendChild(handleElement);

            // Create the PillSlider UI component
            const pillComponentWrapper = createPillSlider({ // Assumes createPillSlider is imported/available
                labelText: pillLabelText,
                initialValue: initialValue,
                min: min, max: max, step: step, valuePrecision: precision,
                onChange: (newValue) => {
                    node.updateState({ [paramKey]: newValue }); // Update node state when pill changes
                },
            });
            row.appendChild(pillComponentWrapper);
            contentEl.appendChild(row);
            return pillComponentWrapper; // Return for potential direct manipulation (e.g., updatePillValue)
        };

        // UI for Duration input (PillSlider next to its handle)
        node.internalElements.durationPill = createPillSliderWithHandleRow(
            "Duration (s)",      // Label for the Pill Slider component
            'pulseDuration',     // paramKey (must match the handle definition)
            node.state.pulseDuration, // Initial value from state
            0.001, 5, 0.01, 3    // Min, Max, Step, Precision (e.g., 1ms to 5s)
        );

        // UI for displaying the current gate output status within the node
        node.internalElements.gateStatusDisplay = document.createElement('div');
        node.internalElements.gateStatusDisplay.className = 'node-value'; // Use a common class for styling
        node.internalElements.gateStatusDisplay.style.textAlign = 'center';
        node.internalElements.gateStatusDisplay.style.marginTop = '5px'; // Some spacing
        contentEl.appendChild(node.internalElements.gateStatusDisplay);

        // Initial update of the UI from the current state
        // (This might also be handled by a generic updateDisplay or onStateUpdate call after buildUI)
        const gateVal = node.state._outputGateValue;
        node.internalElements.gateStatusDisplay.textContent = `Gate: ${gateVal ? 'ON' : 'OFF'}`;
        node.internalElements.gateStatusDisplay.style.color = gateVal ? MONOKAI.GREEN : MONOKAI.PINK;

        // Note: The 'Signal' input handle is considered "standalone" and will be created
        // by the Node.js class's _addHandle method based on the handles definition.
        // It won't have a specific UI control (like a PillSlider) next to it in this buildUI.
    },
    onCreate: (node) => {
        // Ensure initial state variables are set as expected.
        // defaultState usually handles this, but explicit reset can be good.
        node.updateState({
            _previousSignalValue: undefined,
            _pulseActiveUntil: 0,
            _outputGateValue: 0
        }, { evaluate: false }); // No need to trigger evaluation chain on create
    },
    evaluate: (node, inputValues) => {
        const signalHandle = node.inputs.find(h => h._internalId === 'stp_signal_in');
        // The 'pulseDuration' value is automatically updated in node.state.pulseDuration
        // by the paramKey mechanism if the 'Duration' handle is connected or its pill is changed.

        const currentSignalValue = signalHandle ? inputValues[signalHandle.id] : undefined;

        let stateChanges = {};
        let needsStateUpdate = false;

        // A pulse is triggered if the current signal is defined, has changed from its previous defined value.
        // The first time a defined signal is received, it's stored as _previousSignalValue without triggering.
        if (currentSignalValue !== undefined) {
            if (node.state._previousSignalValue !== undefined) { // We have a previous value to compare against
                if (currentSignalValue !== node.state._previousSignalValue) { // Signal has changed
                    const timeNow = window.appModules?.animationEngine?.animationLoopCurrentTimeSeconds || (performance.now() / 1000.0);
                    const duration = Math.max(0.001, node.state.pulseDuration); // Ensure positive duration

                    stateChanges._pulseActiveUntil = timeNow + duration;
                    stateChanges._outputGateValue = 1; // Set gate high
                    needsStateUpdate = true;
                }
            }
            // Always update _previousSignalValue to the current one for the next comparison
            // This also handles the very first assignment of a defined signal.
            if (currentSignalValue !== node.state._previousSignalValue) { // Avoid redundant update if value is same but undefined check passed
                 stateChanges._previousSignalValue = currentSignalValue;
                 needsStateUpdate = true;
            }
        }
        // If currentSignalValue is undefined, no new pulse is triggered. _previousSignalValue retains its last valid value.

        if (needsStateUpdate) {
            // evaluate: true is important here to ensure onAnimate runs and the output change propagates.
            node.updateState(stateChanges, { evaluate: true });
        }
    },
    onAnimate: (node, timeSecondsNow) => {
        // This method is called on each animation frame.
        // It checks if an active pulse's duration has expired.
        if (node.state._outputGateValue === 1 && node.state._pulseActiveUntil > 0 && timeSecondsNow >= node.state._pulseActiveUntil) {
            // Pulse duration has ended, set gate low.
            node.updateState({ _outputGateValue: 0, _pulseActiveUntil: 0 }, { evaluate: true });
            return true; // Return true because the output value changed, potentially triggering downstream nodes.
        }
        return false; // No change in output value from this animation tick.
    },
    onStateUpdate: (node, oldState, newState) => {
        // This method is called whenever node.updateState is successfully executed.
        // Update UI elements that depend on the node's state.

        // If the pulseDuration was changed externally (e.g., by a connected input overriding the pill)
        if (node.internalElements.durationPill?.updatePillValue && newState.pulseDuration !== oldState.pulseDuration) {
            node.internalElements.durationPill.updatePillValue(newState.pulseDuration);
        }

        // Update the internal display showing the gate status
        if (node.internalElements.gateStatusDisplay && newState._outputGateValue !== oldState._outputGateValue) {
            const gateVal = newState._outputGateValue;
            node.internalElements.gateStatusDisplay.textContent = `Gate: ${gateVal ? 'ON' : 'OFF'}`;
            node.internalElements.gateStatusDisplay.style.color = gateVal ? MONOKAI.GREEN : MONOKAI.PINK;
        }
    }
    // No specific onRemove needed unless timers or other persistent resources were created by this node.
    },


    'map_range': {
    title: 'Map Range',
    paletteLabel: 'Map Range',
    category: NODE_CATEGORIES.FLOAT, // Assuming output is primarily float
    defaultState: {
        signalValue: 0,
        inMin: 0,
        inMax: 1,
        outMin: 0,
        outMax: 100,
        outputValue: 0, // Calculated output
    },
    handles: {
        inputs: [
            // These handles are associated with UI controls (PillSliders) via their paramKey.
            { name: 'Signal', dataType: DATA_TYPE_FLOAT, paramKey: 'signalValue' },
            { name: 'In Min', dataType: DATA_TYPE_FLOAT, paramKey: 'inMin' },
            { name: 'In Max', dataType: DATA_TYPE_FLOAT, paramKey: 'inMax' },
            { name: 'Out Min', dataType: DATA_TYPE_FLOAT, paramKey: 'outMin' },
            { name: 'Out Max', dataType: DATA_TYPE_FLOAT, paramKey: 'outMax' },
        ],
        outputs: [
            { name: 'Out', dataType: DATA_TYPE_FLOAT, getValue: (state) => state.outputValue }
        ]
    },
    buildUI: (node, contentEl) => {
        // Re-usable helper for creating a row with an input handle and a PillSlider.
        const createPillSliderWithHandleRow = (pillLabelText, paramKey, initialValue, min, max, step, precision = 2) => {
            const row = document.createElement('div');
            row.className = 'inline-controls pill-slider-container-row';

            const handleElement = document.createElement('div');
            handleElement.id = Node.getDomHandleId(node.id, 'input', paramKey);
            handleElement.classList.add('handle', 'handle-input');
            row.appendChild(handleElement);

            const pillComponentWrapper = createPillSlider({
                labelText: pillLabelText,
                initialValue: initialValue,
                min: min, max: max, step: step, valuePrecision: precision,
                onChange: (newValue) => {
                    node.updateState({ [paramKey]: newValue });
                },
            });
            row.appendChild(pillComponentWrapper);
            contentEl.appendChild(row);
            return pillComponentWrapper;
        };

        // Create UI for each input parameter using Pill Sliders
        node.internalElements.signalPill = createPillSliderWithHandleRow(
            "Signal", 'signalValue', node.state.signalValue, undefined, undefined, 0.01, 3
        );
        node.internalElements.inMinPill = createPillSliderWithHandleRow(
            "In Min", 'inMin', node.state.inMin, undefined, undefined, 0.01, 3
        );
        node.internalElements.inMaxPill = createPillSliderWithHandleRow(
            "In Max", 'inMax', node.state.inMax, undefined, undefined, 0.01, 3
        );
        node.internalElements.outMinPill = createPillSliderWithHandleRow(
            "Out Min", 'outMin', node.state.outMin, undefined, undefined, 0.01, 3
        );
        node.internalElements.outMaxPill = createPillSliderWithHandleRow(
            "Out Max", 'outMax', node.state.outMax, undefined, undefined, 0.01, 3
        );

        // Optional: Display the current output value within the node
        node.internalElements.outputDisplay = document.createElement('div');
        node.internalElements.outputDisplay.className = 'node-value';
        node.internalElements.outputDisplay.style.textAlign = 'center';
        node.internalElements.outputDisplay.style.marginTop = '5px';
        contentEl.appendChild(node.internalElements.outputDisplay);
        node.internalElements.outputDisplay.textContent = `Out: ${node.state.outputValue.toPrecision(4)}`;
        node.internalElements.outputDisplay.style.color = MONOKAI.PURPLE;
    },
    evaluate: (node, inputValues) => {
        // Input values are automatically updated in node.state via the paramKey mechanism
        // when handles are connected or pills are changed.
        const { signalValue, inMin, inMax, outMin, outMax } = node.state;

        let newOutputValue;

        // Perform the mapping
        // Handle division by zero if inMin equals inMax
        if (inMax - inMin === 0) {
            // If input range is zero, behavior is debatable.
            // Option 1: Output the average of outMin and outMax.
            // Option 2: Output outMin (or outMax).
            // Option 3: Output NaN or a specific error value if signalValue is not exactly inMin.
            // Let's go with outputting outMin if signalValue is inMin, otherwise maybe average or outMin.
            newOutputValue = (signalValue === inMin) ? outMin : (outMin + outMax) / 2;
        } else {
            // Normalize the signalValue to a 0-1 range based on inMin and inMax
            const normalizedValue = (signalValue - inMin) / (inMax - inMin);
            // Then scale and offset this normalized value to the outMin and outMax range
            newOutputValue = normalizedValue * (outMax - outMin) + outMin;
        }

        // Clamp the output to the outMin/outMax range if desired,
        // or let it extrapolate. For typical map_range, it often extrapolates.
        // If clamping is desired:
        // const actualOutMin = Math.min(outMin, outMax);
        // const actualOutMax = Math.max(outMin, outMax);
        // newOutputValue = Math.max(actualOutMin, Math.min(actualOutMax, newOutputValue));

        // Ensure the output is a valid float, use clampFloat if available from utils.js
        newOutputValue = typeof clampFloat === 'function' ? clampFloat(newOutputValue) : parseFloat(newOutputValue.toPrecision(10));


        if (node.state.outputValue !== newOutputValue) {
            node.updateState({ outputValue: newOutputValue }, { evaluate: false }); // evaluate:false, as this node's output change itself doesn't trigger new inputs for itself.
                                                                                // The core evaluation engine handles propagation to other nodes.
        }
    },
    onStateUpdate: (node, oldState, newState) => {
        // Update Pill Sliders if state was changed externally (e.g., by a connected input)
        if (node.internalElements.signalPill?.updatePillValue && newState.signalValue !== oldState.signalValue) {
            node.internalElements.signalPill.updatePillValue(newState.signalValue);
        }
        if (node.internalElements.inMinPill?.updatePillValue && newState.inMin !== oldState.inMin) {
            node.internalElements.inMinPill.updatePillValue(newState.inMin);
        }
        if (node.internalElements.inMaxPill?.updatePillValue && newState.inMax !== oldState.inMax) {
            node.internalElements.inMaxPill.updatePillValue(newState.inMax);
        }
        if (node.internalElements.outMinPill?.updatePillValue && newState.outMin !== oldState.outMin) {
            node.internalElements.outMinPill.updatePillValue(newState.outMin);
        }
        if (node.internalElements.outMaxPill?.updatePillValue && newState.outMax !== oldState.outMax) {
            node.internalElements.outMaxPill.updatePillValue(newState.outMax);
        }

        // Update the internal display for the output value
        if (node.internalElements.outputDisplay && newState.outputValue !== oldState.outputValue) {
            node.internalElements.outputDisplay.textContent = `Out: ${newState.outputValue.toPrecision(4)}`;
        }
    }
    // No specific onCreate or onAnimate needed for this node.
    },

    'loop_recorder': {
    title: (state) => {
        let status = state._isCurrentlyRecording ? 'REC' : (state._isCurrentlyPlaying ? 'PLAY' : 'IDLE');
        if (state._isCurrentlyPlaying && state.playbackFactor !== 1) {
            status += ` x${state.playbackFactor.toFixed(1)}`;
        }
        return `Loop (${status})`;
    },
    paletteLabel: 'Loop Recorder (Factor)',
    category: NODE_CATEGORIES.FLOAT,
    defaultState: {
        signalValue: 0,
        timebarScrub: 0,
        clipMinNormal: 0,
        clipMaxNormal: 1,
        playbackFactor: 1, // New: Playback speed multiplier

        recordedData: [],
        loopDuration: 0,

        _currentRecordingStartTime: 0,
        _currentPlaybackStartTime: 0, // This will store the unscaled start time
        _isCurrentlyRecording: false,
        _isCurrentlyPlaying: false,

        _actualPlayheadPosition: 0,
        outputValue: 0,

        _lastRecordInputState: 0,
        _lastPlayInputState: 0,
        _lastSignalValueForRecording: undefined,
    },
    handles: {
        inputs: [
            { name: 'Signal', dataType: DATA_TYPE_FLOAT, paramKey: 'signalValue' },
            { name: 'Timebar', dataType: DATA_TYPE_FLOAT, paramKey: 'timebarScrub' },
            { name: 'Clip Min', dataType: DATA_TYPE_FLOAT, paramKey: 'clipMinNormal' },
            { name: 'Clip Max', dataType: DATA_TYPE_FLOAT, paramKey: 'clipMaxNormal' },
            { name: 'Factor', dataType: DATA_TYPE_FLOAT, paramKey: 'playbackFactor' }, // New handle
            { name: 'Record', dataType: DATA_TYPE_BOOLEAN, _internalId: 'loop_record_in' },
            { name: 'Play', dataType: DATA_TYPE_BOOLEAN, _internalId: 'loop_play_in' }
        ],
        outputs: [
            { name: 'Out', dataType: DATA_TYPE_FLOAT, getValue: (state) => state.outputValue }
        ]
    },
    buildUI: (node, contentEl) => {
        const createPillSliderWithHandleRow = (pillLabelText, paramKey, initialValue, min, max, step, precision = 2) => {
            const row = document.createElement('div');
            row.className = 'inline-controls pill-slider-container-row';
            const handleElement = document.createElement('div');
            handleElement.id = Node.getDomHandleId(node.id, 'input', paramKey);
            handleElement.classList.add('handle', 'handle-input');
            row.appendChild(handleElement);
            const pillComponentWrapper = createPillSlider({
                labelText: pillLabelText, initialValue: initialValue,
                min: min, max: max, step: step, valuePrecision: precision,
                onChange: (newValue) => {
                    // Ensure playbackFactor is not less than 0
                    if (paramKey === 'playbackFactor' && newValue < 0) {
                        newValue = 0;
                    }
                    node.updateState({ [paramKey]: newValue });
                },
            });
            row.appendChild(pillComponentWrapper);
            contentEl.appendChild(row);
            return pillComponentWrapper;
        };

        node.internalElements.graphCanvas = document.createElement('canvas');
        node.internalElements.graphCanvas.style.width = '100%';
        node.internalElements.graphCanvas.style.height = '100px'; // Adjusted height slightly
        node.internalElements.graphCanvas.style.backgroundColor = MONOKAI.BG_HIGHLIGHT;
        node.internalElements.graphCanvas.style.border = `1px solid ${MONOKAI.COMMENT}`;
        node.internalElements.graphCanvas.style.borderRadius = '3px';
        node.internalElements.graphCanvas.style.marginTop = '5px';
        contentEl.appendChild(node.internalElements.graphCanvas);
        if (node.internalElements.graphCanvas) {
             node.internalElements.graphCtx = node.internalElements.graphCanvas.getContext('2d');
        }

        node.internalElements.signalPill = createPillSliderWithHandleRow(
            "Signal", 'signalValue', node.state.signalValue, -5, 5, 0.01, 3
        );
        node.internalElements.timebarPill = createPillSliderWithHandleRow(
            "Scrub", 'timebarScrub', node.state.timebarScrub, 0, 1, 0.001, 3
        );
        node.internalElements.clipMinPill = createPillSliderWithHandleRow(
            "Clip Min", 'clipMinNormal', node.state.clipMinNormal, 0, 1, 0.001, 3
        );
        node.internalElements.clipMaxPill = createPillSliderWithHandleRow(
            "Clip Max", 'clipMaxNormal', node.state.clipMaxNormal, 0, 1, 0.001, 3
        );
        node.internalElements.factorPill = createPillSliderWithHandleRow( // New PillSlider
            "Factor", 'playbackFactor', node.state.playbackFactor, 0, 8, 0.1, 1 // Min 0, Max e.g., 8x speed
        );

        node.internalElements.clearButton = createButton("Clear Loop", () => {
            node.updateState({
                recordedData: [], loopDuration: 0,
                _isCurrentlyRecording: false, _isCurrentlyPlaying: false,
                _actualPlayheadPosition: 0, outputValue: 0,
                clipMinNormal: 0, clipMaxNormal: 1, playbackFactor: 1,
            }, { evaluate: true });
        });
        node.internalElements.clearButton.style.marginTop = '8px';
        node.internalElements.clearButton.style.width = '100%';
        contentEl.appendChild(node.internalElements.clearButton);
    },
    onCreate: (node) => {
        node.updateState({
            recordedData: [], loopDuration: 0,
            _currentRecordingStartTime: 0, _currentPlaybackStartTime: 0,
            _isCurrentlyRecording: false, _isCurrentlyPlaying: false,
            _actualPlayheadPosition: 0, outputValue: 0,
            _lastRecordInputState: 0, _lastPlayInputState: 0,
            _lastSignalValueForRecording: undefined,
            clipMinNormal: 0, clipMaxNormal: 1, playbackFactor: 1,
        }, { evaluate: false });
    },
    evaluate: (node, inputValues) => {
        const timeNow = window.appModules?.animationEngine?.animationLoopCurrentTimeSeconds || (performance.now() / 1000.0);
        let stateChanges = {};
        let needsStateUpdate = false;

        const recordInputHandle = node.inputs.find(h => h._internalId === 'loop_record_in');
        const playInputHandle = node.inputs.find(h => h._internalId === 'loop_play_in');

        const currentRecordInputState = recordInputHandle ? (inputValues[recordInputHandle.id] === 1 || inputValues[recordInputHandle.id] === true ? 1 : 0) : 0;
        const currentPlayInputState = playInputHandle ? (inputValues[playInputHandle.id] === 1 || inputValues[playInputHandle.id] === true ? 1 : 0) : 0;

        let { clipMinNormal, clipMaxNormal, playbackFactor } = node.state;

        // Validate playbackFactor (already partially handled by PillSlider's onChange, but good for direct handle input)
        if (playbackFactor < 0) {
            stateChanges.playbackFactor = 0;
            playbackFactor = 0; // Use the corrected value for subsequent logic
            needsStateUpdate = true;
        }


        if (clipMinNormal > clipMaxNormal) {
            [clipMinNormal, clipMaxNormal] = [clipMaxNormal, clipMinNormal];
            stateChanges.clipMinNormal = clipMinNormal;
            stateChanges.clipMaxNormal = clipMaxNormal;
            needsStateUpdate = true;
        }

        // --- Recording Logic ---
        if (currentRecordInputState === 1 && node.state._lastRecordInputState === 0) {
            Object.assign(stateChanges, {
                recordedData: [{ timeOffset: 0, value: node.state.signalValue }],
                loopDuration: 0,
                _currentRecordingStartTime: timeNow,
                _isCurrentlyRecording: true,
                _isCurrentlyPlaying: false,
                _actualPlayheadPosition: 0,
                _lastSignalValueForRecording: node.state.signalValue,
                clipMinNormal: 0, clipMaxNormal: 1, playbackFactor: 1, // Reset on new recording
            });
            needsStateUpdate = true;
        } else if (currentRecordInputState === 0 && node.state._lastRecordInputState === 1) {
            Object.assign(stateChanges, { _isCurrentlyRecording: false });
            if (node.state.recordedData.length > 0) {
                 stateChanges.loopDuration = node.state.recordedData[node.state.recordedData.length - 1].timeOffset;
            }
            needsStateUpdate = true;
        }

        if (node.state._isCurrentlyRecording) {
            const timeOffset = timeNow - node.state._currentRecordingStartTime;
            const lastDataPoint = node.state.recordedData.length > 0 ? node.state.recordedData[node.state.recordedData.length - 1] : null;
            const signalChanged = Math.abs(node.state.signalValue - node.state._lastSignalValueForRecording) > 1e-4;
            const timeThresholdPassed = lastDataPoint ? (timeOffset - lastDataPoint.timeOffset > 0.02) : true;

            if (signalChanged || timeThresholdPassed) {
                 const newTimeOffset = lastDataPoint && timeOffset <= lastDataPoint.timeOffset ? lastDataPoint.timeOffset + 0.0001 : timeOffset;
                stateChanges.recordedData = [...(stateChanges.recordedData || node.state.recordedData), { timeOffset: newTimeOffset, value: node.state.signalValue }];
                stateChanges._lastSignalValueForRecording = node.state.signalValue;
                needsStateUpdate = true;
            }
            stateChanges.loopDuration = timeOffset;
            stateChanges._actualPlayheadPosition = 1;
        }

        // --- Playback Logic ---
        if (currentPlayInputState === 1 && node.state._lastPlayInputState === 0) { // Rising edge of Play
            if (node.state.recordedData.length > 0 && node.state.loopDuration > 0) {
                const clipStartOffsetUnscaled = clipMinNormal * node.state.loopDuration;
                const clipEndOffsetUnscaled = clipMaxNormal * node.state.loopDuration;
                const clippedLoopDurationUnscaled = clipEndOffsetUnscaled - clipStartOffsetUnscaled;

                if (clippedLoopDurationUnscaled > 0) {
                    // _currentPlaybackStartTime is set as if factor were 1.
                    // The scaling happens in onAnimate when calculating current position.
                    // timebarScrub indicates position within the UN SCALED clipped duration.
                    const unscaledTimeFromScrub = node.state.timebarScrub * clippedLoopDurationUnscaled;
                    
                    Object.assign(stateChanges, {
                        _currentPlaybackStartTime: timeNow - (unscaledTimeFromScrub / Math.max(0.001, playbackFactor)), // Adjust start time based on current scrub and factor
                        _isCurrentlyPlaying: true,
                        _isCurrentlyRecording: false,
                    });
                    needsStateUpdate = true;
                } else {
                     Object.assign(stateChanges, { _isCurrentlyPlaying: false });
                     needsStateUpdate = true;
                }
            }
        } else if (currentPlayInputState === 0 && node.state._lastPlayInputState === 1) { // Falling edge of Play
            Object.assign(stateChanges, { _isCurrentlyPlaying: false });
            // When stopping, update timebarScrub to reflect the current playhead position
            if (node.state.loopDuration > 0) {
                const clipStartOff = clipMinNormal * node.state.loopDuration;
                const clipEndOff = clipMaxNormal * node.state.loopDuration;
                const clippedDurUnscaled = clipEndOff - clipStartOff;
                if (clippedDurUnscaled > 0) {
                    const elapsedRealTime = timeNow - node.state._currentPlaybackStartTime;
                    const elapsedScaledTime = elapsedRealTime * Math.max(0.001, playbackFactor);
                    const currentLoopTimeInClippedSegmentUnscaled = elapsedScaledTime % clippedDurUnscaled;
                    stateChanges.timebarScrub = currentLoopTimeInClippedSegmentUnscaled / clippedDurUnscaled;
                }
            }
            needsStateUpdate = true;
        }


        if (currentRecordInputState !== node.state._lastRecordInputState) {
            stateChanges._lastRecordInputState = currentRecordInputState;
            needsStateUpdate = true;
        }
        if (currentPlayInputState !== node.state._lastPlayInputState) {
            stateChanges._lastPlayInputState = currentPlayInputState;
            needsStateUpdate = true;
        }

        if (needsStateUpdate) {
            node.updateState(stateChanges, { evaluate: true });
        }
    },
    onAnimate: (node, timeSecondsNow) => {
        let newOutputValue = node.state.outputValue;
        let newActualPlayheadPosition = node.state._actualPlayheadPosition;
        let stateChanges = {};
        let outputDidChange = false;
        let playheadDidChange = false;

        const currentClipMin = Math.min(node.state.clipMinNormal, node.state.clipMaxNormal);
        const currentClipMax = Math.max(node.state.clipMinNormal, node.state.clipMaxNormal);
        const effectivePlaybackFactor = Math.max(0, node.state.playbackFactor); // Ensure non-negative

        const clipStartOffsetUnscaled = currentClipMin * node.state.loopDuration;
        const clipEndOffsetUnscaled = currentClipMax * node.state.loopDuration;
        const clippedLoopDurationUnscaled = clipEndOffsetUnscaled - clipStartOffsetUnscaled;

        if (node.state._isCurrentlyPlaying && node.state.loopDuration > 0 && clippedLoopDurationUnscaled > 0) {
            const elapsedRealTime = timeSecondsNow - node.state._currentPlaybackStartTime;
            // Apply playbackFactor to the elapsed time to get "scaled" time progression
            const elapsedScaledTime = elapsedRealTime * effectivePlaybackFactor;
            
            // Modulo by the UN SCALED clipped duration to find position within that segment
            const currentLoopTimeInClippedSegmentUnscaled = elapsedScaledTime % clippedLoopDurationUnscaled;
            
            newActualPlayheadPosition = currentLoopTimeInClippedSegmentUnscaled / clippedLoopDurationUnscaled;
            
            const absoluteSampleTimeOffsetUnscaled = clipStartOffsetUnscaled + currentLoopTimeInClippedSegmentUnscaled;
            newOutputValue = getValueAtTimeOffset(absoluteSampleTimeOffsetUnscaled, node.state.recordedData, node.state.loopDuration);

        } else if (!node.state._isCurrentlyRecording) { // Scrubbing or Idle
            newActualPlayheadPosition = node.state.timebarScrub;
            if (node.state.recordedData.length > 0 && node.state.loopDuration > 0) {
                if (clippedLoopDurationUnscaled > 0) {
                    const sampleTimeInClippedSegmentUnscaled = newActualPlayheadPosition * clippedLoopDurationUnscaled;
                    const absoluteSampleTimeOffsetUnscaled = clipStartOffsetUnscaled + sampleTimeInClippedSegmentUnscaled;
                    newOutputValue = getValueAtTimeOffset(absoluteSampleTimeOffsetUnscaled, node.state.recordedData, node.state.loopDuration);
                } else {
                    newOutputValue = getValueAtTimeOffset(clipStartOffsetUnscaled, node.state.recordedData, node.state.loopDuration);
                }
            } else {
                newOutputValue = 0;
            }
        } else { // Currently recording
            newOutputValue = node.state.signalValue;
            newActualPlayheadPosition = 1.0;
        }
        
        newActualPlayheadPosition = Math.max(0, Math.min(1, newActualPlayheadPosition));

        if (Math.abs(newOutputValue - node.state.outputValue) > 1e-6) {
            stateChanges.outputValue = newOutputValue;
            outputDidChange = true;
        }
        if (Math.abs(newActualPlayheadPosition - node.state._actualPlayheadPosition) > 1e-4) {
            stateChanges._actualPlayheadPosition = newActualPlayheadPosition;
            playheadDidChange = true;
        }

        if (outputDidChange || playheadDidChange) {
            node.updateState(stateChanges, { evaluate: outputDidChange });
        }

        // --- Graph Drawing (Same as previous version, no changes needed here for playbackFactor) ---
        const { graphCtx, graphCanvas } = node.internalElements;
        if (graphCtx && graphCanvas) {
            const dpr = window.devicePixelRatio || 1;
            const cW = graphCanvas.clientWidth;
            const cH = graphCanvas.clientHeight;

            if (cW > 0 && cH > 0) {
                if (graphCanvas.width !== cW * dpr || graphCanvas.height !== cH * dpr) {
                    graphCanvas.width = cW * dpr;
                    graphCanvas.height = cH * dpr;
                    graphCtx.scale(dpr, dpr);
                }
                graphCtx.clearRect(0, 0, cW, cH);

                let yMinGraph = -1, yMaxGraph = 1;
                if (node.state.recordedData.length > 0) {
                    let minVal = Infinity, maxVal = -Infinity;
                    node.state.recordedData.forEach(p => { minVal = Math.min(minVal, p.value); maxVal = Math.max(maxVal, p.value); });
                    if (minVal !== Infinity && maxVal !== -Infinity) {
                        yMinGraph = minVal; yMaxGraph = maxVal;
                        if (yMinGraph === yMaxGraph) { yMinGraph -= 0.5; yMaxGraph += 0.5; }
                        const padding = (yMaxGraph - yMinGraph) * 0.1 || 0.1;
                        yMinGraph -= padding; yMaxGraph += padding;
                    }
                }
                const yRangeGraph = yMaxGraph - yMinGraph;

                const plotLineSegment = (dataPoints, color, lineWidth = 1.5) => {
                    if (!dataPoints || dataPoints.length < 2 || node.state.loopDuration <= 0) return;
                    graphCtx.beginPath();
                    graphCtx.strokeStyle = color;
                    graphCtx.lineWidth = lineWidth;
                    dataPoints.forEach((p, index) => {
                        const x = (p.timeOffset / node.state.loopDuration) * cW;
                        const yValNormalized = (yRangeGraph === 0) ? 0.5 : (p.value - yMinGraph) / yRangeGraph;
                        const y = cH - (yValNormalized * cH);
                        if (index === 0) graphCtx.moveTo(x, y); else graphCtx.lineTo(x, y);
                    });
                    graphCtx.stroke();
                };
                const plotSinglePoint = (point, color, radius = 2) => {
                    if (!point || node.state.loopDuration < 0 ) return;
                    let x;
                    if (node.state.loopDuration === 0) x = 0; // If loopDuration is 0, plot at the beginning.
                    else x = (point.timeOffset / node.state.loopDuration) * cW;
                    const yValNormalized = (yRangeGraph === 0) ? 0.5 : (point.value - yMinGraph) / yRangeGraph;
                    const y = cH - (yValNormalized * cH);
                    graphCtx.beginPath();
                    graphCtx.fillStyle = color;
                    graphCtx.arc(x, y, radius, 0, 2 * Math.PI);
                    graphCtx.fill();
                }

                if (node.state.recordedData.length > 0 && node.state.loopDuration >= 0) {
                    const clipMinTime = currentClipMin * node.state.loopDuration;
                    const clipMaxTime = currentClipMax * node.state.loopDuration;

                    if (node.state.recordedData.length === 1) {
                        const p = node.state.recordedData[0];
                        const color = (p.timeOffset >= clipMinTime && p.timeOffset <= clipMaxTime) ? MONOKAI.PURPLE : MONOKAI.COMMENT;
                        plotSinglePoint(p, color);
                    } else {
                        const segments = [];
                        let currentSegmentPoints = [];
                        let currentSegmentColor = MONOKAI.COMMENT;

                        for (let i = 0; i < node.state.recordedData.length; i++) {
                            const p = node.state.recordedData[i];
                            const pIsInsideClip = (p.timeOffset >= clipMinTime && p.timeOffset <= clipMaxTime);
                            const segmentColorForP = pIsInsideClip ? MONOKAI.PURPLE : MONOKAI.COMMENT;

                            if (currentSegmentPoints.length === 0) {
                                currentSegmentPoints.push(p);
                                currentSegmentColor = segmentColorForP;
                            } else {
                                if (segmentColorForP !== currentSegmentColor) {
                                    currentSegmentPoints.push(p); 
                                    segments.push({ points: [...currentSegmentPoints], color: currentSegmentColor });
                                    currentSegmentPoints = [currentSegmentPoints[currentSegmentPoints.length-1], p];
                                    currentSegmentColor = segmentColorForP;
                                } else {
                                    currentSegmentPoints.push(p);
                                }
                            }
                        }
                        if (currentSegmentPoints.length > 0) {
                            segments.push({ points: currentSegmentPoints, color: currentSegmentColor });
                        }
                        segments.forEach(seg => {
                            plotLineSegment(seg.points, seg.color);
                        });
                    }
                }

                graphCtx.strokeStyle = MONOKAI.ORANGE;
                graphCtx.lineWidth = 1;
                graphCtx.setLineDash([2, 3]);
                const clipMinX = currentClipMin * cW;
                graphCtx.beginPath(); graphCtx.moveTo(clipMinX, 0); graphCtx.lineTo(clipMinX, cH); graphCtx.stroke();
                const clipMaxX = currentClipMax * cW;
                graphCtx.beginPath(); graphCtx.moveTo(clipMaxX, 0); graphCtx.lineTo(clipMaxX, cH); graphCtx.stroke();
                graphCtx.setLineDash([]);

                let visualPlayheadX;
                if (node.state._isCurrentlyRecording) {
                    visualPlayheadX = (node.state.recordedData.length > 0 && node.state.loopDuration > 0) ? 
                                      (node.state.recordedData[node.state.recordedData.length-1].timeOffset / node.state.loopDuration) * cW : cW;
                    if (node.state.loopDuration === 0 && node.state.recordedData.length > 0) visualPlayheadX = 0;
                    else if (node.state.loopDuration === 0) visualPlayheadX = cW;
                } else if (node.state._isCurrentlyPlaying || (!node.state._isCurrentlyPlaying && !node.state._isCurrentlyRecording)) {
                    const absolutePlayheadOffsetUnscaled = clipStartOffsetUnscaled + (node.state._actualPlayheadPosition * clippedLoopDurationUnscaled);
                    visualPlayheadX = node.state.loopDuration > 0 ? (absolutePlayheadOffsetUnscaled / node.state.loopDuration) * cW : 0;
                    if (clippedLoopDurationUnscaled <= 0 && node.state.loopDuration > 0) {
                        visualPlayheadX = (clipStartOffsetUnscaled / node.state.loopDuration) * cW;
                    }
                }
                visualPlayheadX = Math.max(0, Math.min(cW, visualPlayheadX || 0));

                graphCtx.beginPath();
                graphCtx.strokeStyle = node.state._isCurrentlyRecording ? MONOKAI.PINK : (node.state._isCurrentlyPlaying ? MONOKAI.GREEN : MONOKAI.BLUE_BRIGHT);
                graphCtx.lineWidth = 2;
                graphCtx.moveTo(visualPlayheadX, 0);
                graphCtx.lineTo(visualPlayheadX, cH);
                graphCtx.stroke();
            }
        }
        return outputDidChange;
    },
    onStateUpdate: (node, oldState, newState) => {
        if (node.internalElements.signalPill?.updatePillValue && newState.signalValue !== oldState.signalValue) {
            node.internalElements.signalPill.updatePillValue(newState.signalValue);
        }
        if (node.internalElements.timebarPill?.updatePillValue && newState.timebarScrub !== oldState.timebarScrub) {
            node.internalElements.timebarPill.updatePillValue(newState.timebarScrub);
        }
        if (node.internalElements.clipMinPill?.updatePillValue && newState.clipMinNormal !== oldState.clipMinNormal) {
            node.internalElements.clipMinPill.updatePillValue(newState.clipMinNormal);
        }
        if (node.internalElements.clipMaxPill?.updatePillValue && newState.clipMaxNormal !== oldState.clipMaxNormal) {
            node.internalElements.clipMaxPill.updatePillValue(newState.clipMaxNormal);
        }
        // New: Update Factor Pill
        if (node.internalElements.factorPill?.updatePillValue && newState.playbackFactor !== oldState.playbackFactor) {
            node.internalElements.factorPill.updatePillValue(Math.max(0, newState.playbackFactor)); // Ensure UI also reflects non-negative
        }

        if(newState.clipMinNormal !== node.state.clipMinNormal && node.internalElements.clipMinPill?.updatePillValue){
             if (node.state.clipMinNormal !== undefined && node.internalElements.clipMinPill.value !== newState.clipMinNormal.toString())
                node.internalElements.clipMinPill.updatePillValue(newState.clipMinNormal);
        }
        if(newState.clipMaxNormal !== node.state.clipMaxNormal && node.internalElements.clipMaxPill?.updatePillValue){
            if (node.state.clipMaxNormal !== undefined && node.internalElements.clipMaxPill.value !== newState.clipMaxNormal.toString())
                node.internalElements.clipMaxPill.updatePillValue(newState.clipMaxNormal);
        }
    }
    },
    
    'keyboard_input': {
        title: 'Keyboard',
        paletteLabel: 'Keyboard Input',
        category: NODE_CATEGORIES.GENERAL,
        defaultState: {
            tonicFrequency: 261.63, // Default to C4
            outputFrequency: 0,
            gateState: 0,
            _pressedKeys: {}, // Stores { keycode: { physicalKey: 'a', semitoneOffset: 0, midiNote: 60, freq: 261.63, pressedAt: timestamp } }
            _lastActiveKeyTimestamp: 0,
            _baseMidiNote: 60, // Calculated from tonicFrequency, default C4 MIDI
        },
        handles: {
            inputs: [
                { name: 'Tonic (Hz)', dataType: DATA_TYPE_FLOAT, paramKey: 'tonicFrequency' }
            ],
            outputs: [
                { name: 'Freq', dataType: DATA_TYPE_FLOAT, getValue: (state) => state.outputFrequency },
                { name: 'Gate', dataType: DATA_TYPE_BOOLEAN, getValue: (state) => state.gateState }
            ]
        },
        buildUI: (node, contentEl) => {
            const createPillSliderWithHandleRow = (pillLabelText, paramKey, initialValue, min, max, step, precision = 2) => {
                const row = document.createElement('div');
                row.className = 'inline-controls pill-slider-container-row';
                const handleElement = document.createElement('div');
                handleElement.id = Node.getDomHandleId(node.id, 'input', paramKey);
                handleElement.classList.add('handle', 'handle-input');
                row.appendChild(handleElement);
                const pillComponentWrapper = createPillSlider({
                    labelText: pillLabelText, initialValue: initialValue,
                    min: min, max: max, step: step, valuePrecision: precision,
                    onChange: (newValue) => { node.updateState({ [paramKey]: newValue }); },
                });
                row.appendChild(pillComponentWrapper);
                contentEl.appendChild(row);
                return pillComponentWrapper;
            };

            node.internalElements.tonicPill = createPillSliderWithHandleRow(
                "Tonic Hz", 'tonicFrequency', node.state.tonicFrequency, 20, 5000, 0.1, 2
            );

            node.internalElements.visualKeyboard = document.createElement('div');
            node.internalElements.visualKeyboard.className = 'visual-keyboard-container';
            Object.assign(node.internalElements.visualKeyboard.style, {
                display: 'flex', flexWrap: 'nowrap', marginTop: '10px', padding: '5px',
                backgroundColor: MONOKAI.BG_HIGHLIGHT, borderRadius: '3px', height: '40px', overflowX: 'auto'
            });

            node.internalElements.keyElements = {};

            KEY_ORDER_FOR_VISUAL.forEach(keyChar => {
                const semitoneOffset = KEYBOARD_MAPPING[keyChar];
                if (semitoneOffset === undefined) return;

                const keyDiv = document.createElement('div');
                keyDiv.className = 'visual-key';
                keyDiv.textContent = keyChar.toUpperCase();
                const isBlackKey = [1, 3, 6, 8, 10, 13, 15].includes(semitoneOffset);
                Object.assign(keyDiv.style, {
                    minWidth: '20px', flex: '1 0 auto', height: '100%',
                    border: `1px solid ${MONOKAI.COMMENT}`, borderRadius: '2px', marginRight: '2px',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontSize: '10px', color: MONOKAI.FG,
                    backgroundColor: isBlackKey ? MONOKAI.BG_DARKER : MONOKAI.BG_LIGHTER,
                    userSelect: 'none'
                });
                node.internalElements.visualKeyboard.appendChild(keyDiv);
                node.internalElements.keyElements[keyChar] = keyDiv;
            });
            contentEl.appendChild(node.internalElements.visualKeyboard);

            node.internalElements.outputDisplay = document.createElement('div');
            node.internalElements.outputDisplay.className = 'node-value';
            Object.assign(node.internalElements.outputDisplay.style, { textAlign: 'center', marginTop: '5px'});
            contentEl.appendChild(node.internalElements.outputDisplay);
            
            // Initial call to updateDisplay which will be defined on the node instance by the Node class
            if (typeof node.updateDisplay === 'function') {
                node.updateDisplay();
            }
        },
        onCreate: (node) => {
            // Now use the imported function
            const initialBaseMidi = calculateBaseMidiNoteFromFrequency(node.state.tonicFrequency);

            node.updateState({
                _baseMidiNote: initialBaseMidi,
                outputFrequency: 0,
                gateState: 0,
                _pressedKeys: {},
                _lastActiveKeyTimestamp: 0,
            }, { evaluate: false });

            node._handleKeyDown = (event) => {
                const key = event.key.toLowerCase();
                if (KEYBOARD_MAPPING.hasOwnProperty(key) && !node.state._pressedKeys[event.code]) {
                    event.preventDefault();
                    
                    const semitoneOffset = KEYBOARD_MAPPING[key];
                    const targetMidiNote = node.state._baseMidiNote + semitoneOffset;
                    const freq = MIDINoteToFrequency(targetMidiNote); // Uses imported function
                    const pressTime = performance.now();

                    const newPressedKeys = {
                        ...node.state._pressedKeys,
                        [event.code]: { 
                            physicalKey: key, semitoneOffset, midiNote: targetMidiNote, freq, pressedAt: pressTime
                        }
                    };
                    
                    node.updateState({ _pressedKeys: newPressedKeys, _lastActiveKeyTimestamp: pressTime }, { evaluate: true });
                }
            };

            node._handleKeyUp = (event) => {
                const key = event.key.toLowerCase();
                if (KEYBOARD_MAPPING.hasOwnProperty(key) && node.state._pressedKeys[event.code]) {
                    event.preventDefault();
                    
                    const newPressedKeys = { ...node.state._pressedKeys };
                    delete newPressedKeys[event.code];
                    
                    node.updateState({ _pressedKeys: newPressedKeys }, { evaluate: true });
                }
            };

            window.addEventListener('keydown', node._handleKeyDown);
            window.addEventListener('keyup', node._handleKeyUp);
        },
        onRemove: (node) => {
            if (node._handleKeyDown) window.removeEventListener('keydown', node._handleKeyDown);
            if (node._handleKeyUp) window.removeEventListener('keyup', node._handleKeyUp);
        },
        onStateUpdate: (node, oldState, newState) => {
            // This method is called after node.state has been updated.
            // oldState contains the state *before* the current update.
            // newState is effectively node.state at this point.

            let needsFurtherUpdateForDisplay = false; // To track if display needs explicit refresh

            // 1. Handle tonicFrequency change and update _baseMidiNote
            if (newState.tonicFrequency !== oldState.tonicFrequency) {
                const newBaseMidi = calculateBaseMidiNote(newState.tonicFrequency);
                if (newState._baseMidiNote !== newBaseMidi) {
                    // Directly update the internal _baseMidiNote as it's derived from a primary state property.
                    // This change will be available for the frequency calculation below.
                    newState._baseMidiNote = newBaseMidi; // Update the current state directly
                                                         // No node.updateState() needed for this internal derived value here
                }
                if (node.internalElements.tonicPill?.updatePillValue) {
                    node.internalElements.tonicPill.updatePillValue(newState.tonicFrequency);
                }
                needsFurtherUpdateForDisplay = true;
            }

            // 2. Derive outputFrequency and gateState based on the potentially updated _pressedKeys and _baseMidiNote
            let derivedOutputFreq = 0;
            let derivedGateState = 0;
            let lastActiveKeyPressTime = 0; // Use a different name to avoid confusion with _lastActiveKeyTimestamp
            let activeKeyDetailsForOutput = null;

            const pressedKeyCodes = Object.keys(newState._pressedKeys);

            if (pressedKeyCodes.length > 0) {
                derivedGateState = 1;
                // "Last note priority" among currently held keys
                pressedKeyCodes.forEach(code => {
                    const keyData = newState._pressedKeys[code];
                    if (keyData.pressedAt >= lastActiveKeyPressTime) {
                        lastActiveKeyPressTime = keyData.pressedAt;
                        activeKeyDetailsForOutput = keyData;
                    }
                });

                if (activeKeyDetailsForOutput) {
                    // Use the (potentially updated in this cycle) _baseMidiNote from newState
                    const targetMidi = newState._baseMidiNote + activeKeyDetailsForOutput.semitoneOffset;
                    derivedOutputFreq = MIDINoteToFrequency(targetMidi); // Using globally assumed function
                }
            }
            
            // 3. Apply derived changes to the state if they differ.
            // These changes will be picked up by getValue for the output handles.
            if (derivedOutputFreq !== newState.outputFrequency) {
                newState.outputFrequency = derivedOutputFreq; // Update current state directly
                needsFurtherUpdateForDisplay = true;
            }
            if (derivedGateState !== newState.gateState) {
                newState.gateState = derivedGateState; // Update current state directly
                needsFurtherUpdateForDisplay = true;
            }

            // 4. Update the visual display
            // The call to node.updateDisplay() is usually handled by the Node class after onStateUpdate,
            // or if `needsFurtherUpdateForDisplay` is true, you might call it explicitly if Node.js doesn't.
            // For now, let's assume the Node class will call updateDisplay if outputs changed or if explicitly requested.
            // Or, just call it:
            if (typeof node.updateDisplay === 'function') {
                 node.updateDisplay();
            }
        },
        updateDisplay(node) { // This will be called by the Node class or explicitly
            if (node.internalElements.keyElements) {
                KEY_ORDER_FOR_VISUAL.forEach(keyChar => {
                    const keyDiv = node.internalElements.keyElements[keyChar];
                    if (keyDiv) {
                        let isPressed = false;
                        for (const code in node.state._pressedKeys) {
                            if (node.state._pressedKeys[code].physicalKey === keyChar) {
                                isPressed = true;
                                break;
                            }
                        }
                        const semitoneOffset = KEYBOARD_MAPPING[keyChar];
                        const isBlackKey = [1, 3, 6, 8, 10, 13, 15].includes(semitoneOffset);
                        const baseColor = isBlackKey ? MONOKAI.BG_DARKER : MONOKAI.BG_LIGHTER;
                        keyDiv.style.backgroundColor = isPressed ? MONOKAI.ORANGE : baseColor;
                        keyDiv.style.borderColor = isPressed ? MONOKAI.PINK : MONOKAI.COMMENT;
                    }
                });
            }

            if (node.internalElements.outputDisplay) {
                const freqText = node.state.outputFrequency > 0 ? `${node.state.outputFrequency.toFixed(2)} Hz` : "---";
                const gateText = node.state.gateState ? "ON" : "OFF";
                node.internalElements.outputDisplay.innerHTML = `Freq: ${freqText} <br> Gate: <span style="color:${node.state.gateState ? MONOKAI.GREEN:MONOKAI.PINK}">${gateText}</span>`;
            }
        }
    },

    // In nodeDefinitions.js:

  // In nodeDefinitions.js:

  'int_to_key_freq_88': {
    title: '88 Int-to-Key Freq',
    paletteLabel: 'Int to Key Freq',
    category: NODE_CATEGORIES.FLOAT,
    defaultState: {
        inputValue: 49,
        outputFrequency: A4_PITCH,
        _roundedInput: 49,
        _midiNote: A4_MIDI_NOTE,
        _noteName: "A4",
    },
    handles: {
        inputs: [
            { name: 'Index (1-88)', dataType: DATA_TYPE_FLOAT, paramKey: 'inputValue' }
        ],
        // Order of outputs here determines their creation order and thus default vertical order
        outputs: [
            { name: 'Index', dataType: DATA_TYPE_FLOAT, getValue: (state) => state._roundedInput },
            { name: 'MIDI', dataType: DATA_TYPE_FLOAT, getValue: (state) => state._midiNote },
            { name: 'Freq', dataType: DATA_TYPE_FLOAT, getValue: (state) => state.outputFrequency }
        ]
    },
    buildUI: (node, contentEl) => {
        // Helper for input pill slider (same as before)
        const createPillSliderWithHandleRow = (pillLabelText, paramKey, initialValue, min, max, step, precision = 0) => {
            const row = document.createElement('div');
            row.className = 'inline-controls pill-slider-container-row';
            const handleElement = document.createElement('div');
            handleElement.id = Node.getDomHandleId(node.id, 'input', paramKey);
            handleElement.classList.add('handle', 'handle-input');
            row.appendChild(handleElement);
            const pillComponentWrapper = createPillSlider({
                labelText: pillLabelText, initialValue: initialValue,
                min: min, max: max, step: step, valuePrecision: precision,
                onChange: (newValue) => { node.updateState({ [paramKey]: newValue }); },
            });
            row.appendChild(pillComponentWrapper);
            contentEl.appendChild(row);
            return pillComponentWrapper;
        };

        // UI for the input 'Key Index'
        node.internalElements.indexPill = createPillSliderWithHandleRow(
            "Key Index", 'inputValue', node.state.inputValue, 1, undefined, 1, 0
        );

        // No specific UI elements for outputs are created in buildUI.
        // This will be handled in onCreate and updateDisplay by modifying the
        // handle wrappers generated by the Node class.
    },
    onCreate: (node, sourceNodeData) => {
        // Initial calculation of state values (same as before)
        const initialInputValue = sourceNodeData?.inputValue ?? node.state.inputValue;
        const roundedIdx = Math.round(initialInputValue);
        const midiNote = roundedIdx + 20;
        const frequency = MIDINoteToFrequency(midiNote);
        let noteName = "N/A";
        if (midiNote >= 0 && midiNote <= 127) {
            const NOTE_NAMES_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
            const noteIndexInOctave = midiNote % 12;
            const octave = Math.floor(midiNote / 12) - 1;
            noteName = NOTE_NAMES_SHARP[noteIndexInOctave] + octave;
        }
        node.updateState({
            inputValue: initialInputValue, _roundedInput: roundedIdx,
            _midiNote: midiNote, _noteName: noteName, outputFrequency: frequency
        }, { evaluate: true });

        // DOM manipulation for output handles:
        node.outputs.forEach(handleObj => {
            if (handleObj.wrapperElement && handleObj.labelElement) {
                // Create a span to display the data value
                const dataDisplaySpan = document.createElement('span');
                dataDisplaySpan.className = 'output-data-value';
                handleObj._customDataDisplayElement = dataDisplaySpan;

                // Insert the data display span before the label
                handleObj.wrapperElement.insertBefore(dataDisplaySpan, handleObj.labelElement);

                // --- Style Adjustments for Desired Layout ---
                // 1. Data Value Span (leftmost, fixed size)
                // (Styling primarily via CSS class 'output-data-value')

                // 2. Label Element (middle, takes up space, text-align right)
                handleObj.labelElement.style.flexGrow = '1'; // Allows label to push data value left and handle right
                handleObj.labelElement.style.textAlign = 'right'; // Align the label text itself to the right
                handleObj.labelElement.style.marginRight = 'calc(var(--handle-size) / 2 + 2px)'; // Space FOR the handle circle (as in default CSS)
                handleObj.labelElement.style.marginLeft = '5px'; // Space between data value and label

                // 3. Wrapper Element (ensure it can accommodate this)
                // The default .handle-wrapper-output styles should mostly work.
                // We just need to make sure the label doesn't push the handle out too much.
                handleObj.wrapperElement.classList.add('custom-output-layout-right-aligned');
            }
        });
        node.updateDisplay();
    },
    evaluate: (node, inputValues) => {
        const roundedIdx = Math.round(node.state.inputValue);
        const midiNote = roundedIdx + 20;
        const newFrequency = MIDINoteToFrequency(midiNote);
        let noteName = "N/A";
        if (midiNote >= 0 && midiNote <= 127) {
            const NOTE_NAMES_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
            const noteIndexInOctave = midiNote % 12;
            const octave = Math.floor(midiNote / 12) - 1;
            noteName = NOTE_NAMES_SHARP[noteIndexInOctave] + octave;
        }

        if (node.state.outputFrequency !== newFrequency ||
            node.state._roundedInput !== roundedIdx ||
            node.state._noteName !== noteName ||
            node.state._midiNote !== midiNote) {
            node.updateState({
                outputFrequency: newFrequency, _roundedInput: roundedIdx,
                _noteName: noteName, _midiNote: midiNote
            }, { evaluate: false });
        }
    },
    onStateUpdate: (node, oldState, newState) => {
        if (node.internalElements.indexPill?.updatePillValue && newState.inputValue !== oldState.inputValue) {
            node.internalElements.indexPill.updatePillValue(newState.inputValue);
        }
        // If any of the core values changed, updateDisplay will be called by Node.js or explicitly
        if (newState._roundedInput !== oldState._roundedInput ||
            newState._midiNote !== oldState._midiNote ||
            newState.outputFrequency !== oldState.outputFrequency) {
            node.updateDisplay(); // Ensure custom data displays are updated
        }
    },
    updateDisplay(node) {
        node.outputs.forEach(handleObj => {
            if (handleObj._customDataDisplayElement) {
                let valueToDisplay = "N/A";
                let unit = "";
                let color = MONOKAI.FG; // Default color

                switch (handleObj.name) {
                    case 'Index':
                        valueToDisplay = typeof node.state._roundedInput === 'number' ? node.state._roundedInput : "N/A";
                        color = MONOKAI.GREEN;
                        break;
                    case 'MIDI':
                        valueToDisplay = typeof node.state._midiNote === 'number' ? node.state._midiNote : "N/A";
                        color = MONOKAI.BLUE;
                        break;
                    case 'Freq':
                        valueToDisplay = typeof node.state.outputFrequency === 'number' ? node.state.outputFrequency.toFixed(2) : "N/A";
                        unit = " Hz";
                        color = MONOKAI.PURPLE;
                        break;
                }
                handleObj._customDataDisplayElement.textContent = `${valueToDisplay}${unit}`;
                handleObj._customDataDisplayElement.style.color = color;
                // Ensure it doesn't grow and has a slight margin if needed
                handleObj._customDataDisplayElement.style.flexShrink = '0';
                handleObj._customDataDisplayElement.style.marginRight = '0px'; // Value now aligns with label's margin-left
            }
        });
    }
    },


   'white_noise': {
        title: 'White Noise',
        paletteLabel: 'White Noise (Band)',
        category: NODE_CATEGORIES.SIGNAL, // Ensure NODE_CATEGORIES is available
        defaultState: {
            minFreq: 20,       // Hz
            maxFreq: 20000,    // Hz
            gain: 0.2,         // Linear gain (0-1)
        },
        handles: {
            inputs: [
                // DATA_TYPE_FLOAT should be available from config.js
                { name: 'Min Freq', dataType: DATA_TYPE_FLOAT, paramKey: 'minFreq' },
                { name: 'Max Freq', dataType: DATA_TYPE_FLOAT, paramKey: 'maxFreq' },
                { name: 'Gain', dataType: DATA_TYPE_FLOAT, paramKey: 'gain' }
            ],
            outputs: [
                // DATA_TYPE_SIGNAL should be available from config.js
                { name: 'Out', dataType: DATA_TYPE_SIGNAL }
            ]
        },
        buildUI: (node, contentEl) => {
            // Helper function to create pill sliders with handles
            const createPillSliderWithHandleRow = (pillLabelText, paramKey, initialValue, min, max, step, precision = 2) => {
                const row = document.createElement('div');
                row.className = 'inline-controls pill-slider-container-row';

                const handleElement = document.createElement('div');
                // Ensure Node class or its getDomHandleId method is accessible
                // Fallback to simpler ID if Node class isn't directly available here
                const domHandleId = (typeof Node !== 'undefined' && Node.getDomHandleId)
                    ? Node.getDomHandleId(node.id, 'input', paramKey)
                    : `dom-handle-${node.id}-input-${paramKey.replace(/\s+/g, '')}`;
                handleElement.id = domHandleId;
                handleElement.classList.add('handle', 'handle-input');
                row.appendChild(handleElement);

                // Ensure createPillSlider function is accessible
                const uiBuilder = window.appModules?.uiBuilder; // Access via appModules if globally available
                const pillSliderFunc = uiBuilder?.createPillSlider || createPillSlider; // Or direct import if nodeDefinitions is a module

                if (!pillSliderFunc) {
                    console.error("createPillSlider function not found for white_noise node UI.");
                    return null;
                }

                const pillComponentWrapper = pillSliderFunc({
                    labelText: pillLabelText, initialValue: initialValue,
                    min: min, max: max, step: step, valuePrecision: precision,
                    onChange: (newValue) => { node.updateState({ [paramKey]: newValue }); },
                });
                row.appendChild(pillComponentWrapper);
                contentEl.appendChild(row);
                return pillComponentWrapper;
            };

            node.internalElements.minFreqPill = createPillSliderWithHandleRow(
                "Min Freq", 'minFreq', node.state.minFreq, 20, 20000, 10, 0
            );
            node.internalElements.maxFreqPill = createPillSliderWithHandleRow(
                "Max Freq", 'maxFreq', node.state.maxFreq, 20, 20000, 10, 0
            );
            node.internalElements.gainPill = createPillSliderWithHandleRow(
                "Gain", 'gain', node.state.gain, 0, 1, 0.01, 2
            );
        },
        onCreate: (node) => {
            // Ensure getAudioContext is available
            const audioManager = window.appModules?.audioManager;
            const getAudioContextFunc = audioManager?.getAudioContext || getAudioContext;
            if (!getAudioContextFunc) {
                console.error("getAudioContext function not found for white_noise node onCreate.");
                return;
            }
            const audioCtx = getAudioContextFunc();

            if (!audioCtx || !audioCtx.audioWorklet) {
                console.warn(`AudioContext or AudioWorklet not available for White Noise node ${node.id}. Node may not function.`);
                if(node.nodeSpecificContentEl) {
                    const warning = document.createElement('div');
                    warning.textContent = "AudioWorklet Error!";
                    // Ensure MONOKAI is available
                    warning.style.color = (typeof MONOKAI !== 'undefined' ? MONOKAI.PINK : '#F92672');
                    warning.style.textAlign = "center";
                    warning.style.marginTop = "5px";
                    node.nodeSpecificContentEl.appendChild(warning);
                }
                return;
            }

            try {
                node.noiseGeneratorNode = new AudioWorkletNode(audioCtx, 'white-noise-processor');
                node.noiseGeneratorNode.parameters.get('gain').setValueAtTime(node.state.gain, audioCtx.currentTime);

                node.highpassFilter = audioCtx.createBiquadFilter();
                node.highpassFilter.type = 'highpass';
                node.highpassFilter.frequency.setValueAtTime(node.state.minFreq, audioCtx.currentTime);
                node.highpassFilter.Q.setValueAtTime(1, audioCtx.currentTime);

                node.lowpassFilter = audioCtx.createBiquadFilter();
                node.lowpassFilter.type = 'lowpass';
                node.lowpassFilter.frequency.setValueAtTime(node.state.maxFreq, audioCtx.currentTime);
                node.lowpassFilter.Q.setValueAtTime(1, audioCtx.currentTime);

                node.noiseGeneratorNode.connect(node.highpassFilter);
                node.highpassFilter.connect(node.lowpassFilter);
                node.audioNode = node.lowpassFilter;

            } catch (e) {
                console.error(`Error creating AudioWorkletNode or filters for White Noise node ${node.id}:`, e);
                 if(node.nodeSpecificContentEl) {
                    const errorMsg = document.createElement('div');
                    errorMsg.textContent = "Worklet Init Failed!";
                    errorMsg.style.color = (typeof MONOKAI !== 'undefined' ? MONOKAI.PINK : '#F92672');
                    errorMsg.style.textAlign = "center";
                    node.nodeSpecificContentEl.appendChild(errorMsg);
                }
            }
        },
        onStateUpdate: (node, oldState, newState) => {
            const audioManager = window.appModules?.audioManager;
            const getAudioContextFunc = audioManager?.getAudioContext || getAudioContext;
            if (!getAudioContextFunc) return;
            const audioCtx = getAudioContextFunc();
            if (!audioCtx) return;

            // Validate and potentially correct minFreq and maxFreq
            let actualMinFreq = newState.minFreq;
            let actualMaxFreq = newState.maxFreq;

            if (actualMinFreq >= actualMaxFreq) {
                actualMinFreq = Math.max(20, actualMaxFreq - 1); // Ensure min is less than max
            }
            actualMinFreq = Math.max(20, actualMinFreq); // Clamp minFreq at 20Hz
            actualMaxFreq = Math.min(audioCtx.sampleRate / 2 -1 , Math.max(actualMinFreq + 1, actualMaxFreq)); // Clamp maxFreq and ensure it's > minFreq

            // Update UI pills if the validated values differ from what was set
            if (node.internalElements.minFreqPill && newState.minFreq !== actualMinFreq) {
                node.internalElements.minFreqPill.updatePillValue(actualMinFreq);
                // No need to call node.updateState here for this correction,
                // as the audio parameters below will use actualMinFreq.
                // The next user interaction or external input will use the pill's value.
            }
            if (node.internalElements.maxFreqPill && newState.maxFreq !== actualMaxFreq) {
                node.internalElements.maxFreqPill.updatePillValue(actualMaxFreq);
            }

            // Update audio parameters
            if (node.noiseGeneratorNode && node.noiseGeneratorNode.parameters.get('gain')) {
                if (oldState.gain !== newState.gain) {
                    node.noiseGeneratorNode.parameters.get('gain').setTargetAtTime(newState.gain, audioCtx.currentTime, 0.01);
                }
            }
            if (node.internalElements.gainPill?.updatePillValue && newState.gain !== oldState.gain) {
                node.internalElements.gainPill.updatePillValue(newState.gain);
            }

            if (node.highpassFilter) {
                // Use actualMinFreq for setting the audio parameter
                if (node.highpassFilter.frequency.value !== actualMinFreq || oldState.minFreq !== newState.minFreq) {
                     node.highpassFilter.frequency.setTargetAtTime(actualMinFreq, audioCtx.currentTime, 0.01);
                }
            }

            if (node.lowpassFilter) {
                // Use actualMaxFreq for setting the audio parameter
                 if (node.lowpassFilter.frequency.value !== actualMaxFreq || oldState.maxFreq !== newState.maxFreq) {
                    node.lowpassFilter.frequency.setTargetAtTime(actualMaxFreq, audioCtx.currentTime, 0.01);
                }
            }
        },
        onRemove: (node) => {
            if (node.noiseGeneratorNode) {
                node.noiseGeneratorNode.disconnect();
                node.noiseGeneratorNode = null;
            }
            if (node.highpassFilter) {
                node.highpassFilter.disconnect();
                node.highpassFilter = null;
            }
            if (node.lowpassFilter) {
                node.lowpassFilter.disconnect();
                node.lowpassFilter = null;
            }
            node.audioNode = null;
        }
    },



   'harmonic_synthesizer_curve': {
    title: 'Harmonic Synth (Curve)',
    paletteLabel: 'Harmonic Synth (Curve)',
    category: NODE_CATEGORIES.SIGNAL,
    defaultState: {
        baseFrequency: 440,
        noteInputText: "A4",
        curvePoints: [ { x: 0, y: 0.6 }, { x: 0.1, y: 0.4 }, { x: 0.3, y: 0.1 }, { x: 1, y: 0.0 } ],
        outputGain: 0.7,
        curveTension: 0.5, // Add tension to state if you want it user-configurable
        _activeMidiNote: 69,
        _numProcessedHarmonics: 16,
    },
    handles: {
        inputs: [
            { name: 'Freq/Note', dataType: DATA_TYPE_FLOAT, paramKey: 'baseFrequency' },
            { name: 'Out Gain', dataType: DATA_TYPE_FLOAT, paramKey: 'outputGain' },
            // Optional: Add a handle for curveTension if desired
            // { name: 'Curve Tension', dataType: DATA_TYPE_FLOAT, paramKey: 'curveTension' }
        ],
        outputs: [ { name: 'Out', dataType: DATA_TYPE_SIGNAL } ]
    },
    buildUI: (node, contentEl) => {
        const uiBuilder = window.appModules?.uiBuilder;
        const nodeClass = window.appModules?.Node || Node;
        const createLabelFunc = uiBuilder?.createLabel || createLabel;
        const createTextInputFunc = uiBuilder?.createTextInput || createTextInput;
        const createPillSliderFunc = uiBuilder?.createPillSlider || createPillSlider;
        const createCurveEditorFunc = uiBuilder?.createCurveEditor || createCurveEditor;

        // --- Freq/Note Input Row --- (Same as before)
        const freqNoteRow = document.createElement('div'); /* ... */ freqNoteRow.className = 'inline-controls';
        const freqHandleElement = document.createElement('div'); const freqDomHandleId = nodeClass?.getDomHandleId ? nodeClass.getDomHandleId(node.id, 'input', 'baseFrequency') : `dom-handle-${node.id}-input-baseFrequency`;
        freqHandleElement.id = freqDomHandleId; freqHandleElement.classList.add('handle', 'handle-input'); freqNoteRow.appendChild(freqHandleElement);
        const freqLabel = createLabelFunc("Freq/Note:"); freqNoteRow.appendChild(freqLabel);
        const textInput = createTextInputFunc(node.state.noteInputText, (e) => { /* ... same parsing logic ... */
            const text = e.target.value; let newFreq = parseFloat(text); let newNoteText = text; let activeMidi = node.state._activeMidiNote;
            if (isNaN(newFreq)) { const freqFromNote = noteToFrequency(text); if (freqFromNote !== null) { newFreq = freqFromNote; const midi = frequencyToMIDINote(newFreq); if(midi !== null && isFinite(midi)) activeMidi = Math.round(midi); } else { newFreq = node.state.baseFrequency; newNoteText = node.state.noteInputText; }} else { const midi = frequencyToMIDINote(newFreq); if(midi !== null && isFinite(midi)) activeMidi = Math.round(midi); }
            node.updateState({ baseFrequency: newFreq, noteInputText: newNoteText, _activeMidiNote: activeMidi });
        });
        textInput.style.flexGrow = "1"; textInput.style.textAlign = "center"; node.internalElements.freqTextInput = textInput;
        freqNoteRow.appendChild(textInput); contentEl.appendChild(freqNoteRow);

        // --- Harmonic Curve Editor ---
        if (!createCurveEditorFunc) { /* ... error handling ... */ }
        else {
            node.internalElements.curveEditorInstance = createCurveEditorFunc({
                parentElement: contentEl,
                initialPoints: node.state.curvePoints,
                height: '80px',
                numDiscreteMarkers: node.state._numProcessedHarmonics,
                tension: node.state.curveTension, // Pass tension from state
                colors: { /* ... MONOKAI ... */
                    background: MONOKAI.BG_DARKER, border: MONOKAI.COMMENT, line: MONOKAI.PURPLE,
                    point: MONOKAI.BLUE, selectedPoint: MONOKAI.ORANGE, markerLine: MONOKAI.COMMENT_LIGHT,
                    pointBorder: MONOKAI.FG
                },
                onPointsChange: (newPoints, isFinalChange) => {
                    // Only trigger full state update (and thus audio param update) on final change
                    // or if a certain number of intermediate changes have occurred.
                    // For now, always update. Add throttling/debouncing here if needed for performance.
                    node.updateState({ curvePoints: newPoints });
                },
                onInteractionStart: () => { document.body.classList.add('no-select'); },
                onInteractionEnd: () => { document.body.classList.remove('no-select'); }
            });
        }

        // --- Output Gain Pill Slider --- (Same as before)
        if (createPillSliderFunc) { /* ... setup outputGainPill ... */
             const pillRow = document.createElement('div'); pillRow.className = 'inline-controls pill-slider-container-row';
             const gainHandleElement = document.createElement('div'); const gainDomHandleId = nodeClass?.getDomHandleId ? nodeClass.getDomHandleId(node.id, 'input', 'outputGain') : `dom-handle-${node.id}-input-outputGain`;
             gainHandleElement.id = gainDomHandleId; gainHandleElement.classList.add('handle', 'handle-input'); pillRow.appendChild(gainHandleElement);
             const pillComponentWrapper = createPillSliderFunc({ labelText: "Out Gain", initialValue: node.state.outputGain, min: 0, max: 1, step: 0.01, valuePrecision: 2, onChange: (newValue) => { node.updateState({ outputGain: newValue }); }, });
             pillRow.appendChild(pillComponentWrapper); contentEl.appendChild(pillRow); node.internalElements.outputGainPill = pillComponentWrapper;
        }

        // Optional: UI for curveTension if you want user to control it
        // node.internalElements.tensionPill = createPillSliderWithHandleRow( "Tension", 'curveTension', node.state.curveTension, 0, 1, 0.05, 2);
    },
    _deriveDiscreteGainsFromCurve: function(curvePoints, numHarmonics, tension = 0.5) {
        // This function now *needs* to implement Catmull-Rom sampling
        if (!curvePoints || curvePoints.length === 0 || numHarmonics <= 0) return Array(numHarmonics).fill(0);
        const discreteGains = Array(numHarmonics).fill(0);
        const sortedPoints = [...curvePoints].sort((a,b) => a.x - b.x);
        if (sortedPoints.length === 1) return Array(numHarmonics).fill(Math.max(0, Math.min(1, sortedPoints[0].y)));

        for (let i = 0; i < numHarmonics; i++) {
            const harmonicX = (numHarmonics === 1) ? 0.5 : i / (numHarmonics - 1);
            let yValue;

            if (harmonicX <= sortedPoints[0].x) {
                yValue = sortedPoints[0].y;
            } else if (harmonicX >= sortedPoints[sortedPoints.length - 1].x) {
                yValue = sortedPoints[sortedPoints.length - 1].y;
            } else {
                let p1_idx = -1;
                for (let j = 0; j < sortedPoints.length - 1; j++) {
                    if (sortedPoints[j].x <= harmonicX && sortedPoints[j + 1].x >= harmonicX) {
                        p1_idx = j; break;
                    }
                }
                if (p1_idx === -1) { yValue = 0.5; /* Should not happen */ }
                else {
                    const p0 = (p1_idx === 0) ? sortedPoints[p1_idx] : sortedPoints[p1_idx - 1];
                    const p1 = sortedPoints[p1_idx];
                    const p2 = sortedPoints[p1_idx + 1];
                    const p3 = (p1_idx === sortedPoints.length - 2) ? sortedPoints[p1_idx + 1] : sortedPoints[p1_idx + 2];
                    
                    if (Math.abs(p1.x - p2.x) < 1e-6) { yValue = p1.y; }
                    else {
                        const t_segment = (harmonicX - p1.x) / (p2.x - p1.x);
                        if (tension === 0 || tension === undefined) { // Linear
                             yValue = p1.y * (1 - t_segment) + p2.y * t_segment;
                        } else { // Catmull-Rom for y-value
                            const t2 = t_segment * t_segment; const t3 = t2 * t_segment;
                            const c1 = -tension * t3 + 2 * tension * t2 - tension * t_segment;
                            const c2 = (2 - tension) * t3 + (tension - 3) * t2 + 1;
                            const c3 = (tension - 2) * t3 + (3 - 2 * tension) * t2 + tension * t_segment;
                            const c4 = tension * t3 - tension * t2;
                            yValue = c1 * p0.y + c2 * p1.y + c3 * p2.y + c4 * p3.y;
                        }
                    }
                }
            }
            discreteGains[i] = Math.max(0, Math.min(1, yValue));
        }
        return discreteGains;
    },
    onCreate: (node, sourceNodeData) => { /* ... same as previous version ... */
        const audioCtx = getAudioContext();
        if (!audioCtx || !audioCtx.audioWorklet) { return; }
        let initialState = JSON.parse(JSON.stringify(node.definition.defaultState));
        if (sourceNodeData) { /* ... merge sourceNodeData ... */
            initialState.baseFrequency = sourceNodeData.baseFrequency ?? initialState.baseFrequency;
            initialState.noteInputText = sourceNodeData.noteInputText ?? initialState.noteInputText;
            initialState._activeMidiNote = sourceNodeData._activeMidiNote ?? initialState._activeMidiNote;
            initialState.outputGain = sourceNodeData.outputGain ?? initialState.outputGain;
            initialState.curveTension = sourceNodeData.curveTension ?? initialState.curveTension;
            if (sourceNodeData.curvePoints && Array.isArray(sourceNodeData.curvePoints) && sourceNodeData.curvePoints.length > 0) {
                initialState.curvePoints = JSON.parse(JSON.stringify(sourceNodeData.curvePoints));
            }
        }
        let parsedFreq = parseFloat(initialState.noteInputText);
        if(isNaN(parsedFreq) || !isFinite(parsedFreq)) { const freqFromNote = noteToFrequency(initialState.noteInputText); if (freqFromNote !== null && isFinite(freqFromNote)) initialState.baseFrequency = freqFromNote;}
        else { initialState.baseFrequency = parsedFreq; }
        const midi = frequencyToMIDINote(initialState.baseFrequency); if(midi !== null && isFinite(midi)) initialState._activeMidiNote = Math.round(midi);
        node.updateState(initialState, { evaluate: false });
        try {
            node.synthNode = new AudioWorkletNode(audioCtx, 'harmonic-synth-processor');
            node.masterGainNode = audioCtx.createGain();
            node.masterGainNode.gain.setValueAtTime(node.state.outputGain, audioCtx.currentTime);
            node.synthNode.connect(node.masterGainNode); node.audioNode = node.masterGainNode;
            node.synthNode.parameters.get('baseFrequency').setValueAtTime(node.state.baseFrequency, audioCtx.currentTime);
            const discreteGains = node.definition._deriveDiscreteGainsFromCurve(node.state.curvePoints, node.state._numProcessedHarmonics, node.state.curveTension);
            for (let i = 0; i < node.state._numProcessedHarmonics; i++) { node.synthNode.parameters.get(`gain${i}`).setValueAtTime(discreteGains[i] || 0, audioCtx.currentTime); }
        } catch (e) { console.error("Error in HarmonicSynthCurve onCreate audio setup:", e); }
        if (node.internalElements.curveEditorInstance) { node.internalElements.curveEditorInstance.setPoints(node.state.curvePoints, true); } // suppressNotify true
    },
    onStateUpdate: (node, oldState, newState) => { /* ... largely same, but uses newState.curveTension for deriving gains ... */
        const audioCtx = getAudioContext(); if (!audioCtx) return;
        // Freq/Note update
        if (newState.baseFrequency !== oldState.baseFrequency) { /* ... same logic ... */
            if (node.synthNode) node.synthNode.parameters.get('baseFrequency').setTargetAtTime(newState.baseFrequency, audioCtx.currentTime, 0.005);
            let textForInput = newState.noteInputText; const freqFromCurrentText = parseFloat(noteToFrequency(newState.noteInputText) || newState.noteInputText);
            if (Math.abs(freqFromCurrentText - newState.baseFrequency) > 0.01 || (isNaN(freqFromCurrentText) && isFinite(newState.baseFrequency))) { const midi = frequencyToMIDINote(newState.baseFrequency); if (midi !== null && isFinite(midi)) { const noteNames = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"]; const octave = Math.floor(Math.round(midi)/12)-1; textForInput = noteNames[Math.round(midi)%12] + octave; } else { textForInput = newState.baseFrequency.toFixed(isFinite(newState.baseFrequency)?2:0); } if (node.state.noteInputText !== textForInput) node.state.noteInputText = textForInput; }
            if (node.internalElements.freqTextInput && node.internalElements.freqTextInput.value !== textForInput) node.internalElements.freqTextInput.value = textForInput;
            const newActiveMidi = frequencyToMIDINote(newState.baseFrequency); if (newActiveMidi !== null && isFinite(newActiveMidi) && Math.round(newActiveMidi) !== node.state._activeMidiNote) node.state._activeMidiNote = Math.round(newActiveMidi);
        } else if (newState.noteInputText !== oldState.noteInputText && node.internalElements.freqTextInput && node.internalElements.freqTextInput.value !== newState.noteInputText) { node.internalElements.freqTextInput.value = newState.noteInputText; }
        // Output Gain update
        if (newState.outputGain !== oldState.outputGain) { /* ... same logic ... */
            if (node.masterGainNode) node.masterGainNode.gain.setTargetAtTime(newState.outputGain, audioCtx.currentTime, 0.01);
            if (node.internalElements.outputGainPill?.updatePillValue) node.internalElements.outputGainPill.updatePillValue(newState.outputGain);
        }
        // Curve Tension update (if UI for it exists)
        if (newState.curveTension !== oldState.curveTension) {
            // if (node.internalElements.tensionPill) node.internalElements.tensionPill.updatePillValue(newState.curveTension);
            if (node.internalElements.curveEditorInstance) node.internalElements.curveEditorInstance.redraw(); // Redraw curve with new tension
            // Force update of harmonic gains as tension affects interpolation
             const discreteGains = node.definition._deriveDiscreteGainsFromCurve(newState.curvePoints, newState._numProcessedHarmonics, newState.curveTension);
             if (node.synthNode) { for (let i = 0; i < newState._numProcessedHarmonics; i++) { node.synthNode.parameters.get(`gain${i}`).setTargetAtTime(discreteGains[i] || 0, audioCtx.currentTime, 0.01); }}
        }

        // Curve Points -> Harmonic Gains update
        if (JSON.stringify(newState.curvePoints) !== JSON.stringify(oldState.curvePoints)) {
            if (node.internalElements.curveEditorInstance && JSON.stringify(node.internalElements.curveEditorInstance.getPoints()) !== JSON.stringify(newState.curvePoints)) {
                 node.internalElements.curveEditorInstance.setPoints(newState.curvePoints, true); // suppressNotify = true
            } else if (node.internalElements.curveEditorInstance) {
                node.internalElements.curveEditorInstance.redraw(); // Redraw if only points changed (e.g. undo/redo)
            }
            if (node.synthNode && typeof node.definition._deriveDiscreteGainsFromCurve === 'function') {
                const discreteGains = node.definition._deriveDiscreteGainsFromCurve(newState.curvePoints, newState._numProcessedHarmonics, newState.curveTension);
                const oldDiscreteGains = (oldState.curvePoints && oldState.curvePoints.length > 0) ? node.definition._deriveDiscreteGainsFromCurve(oldState.curvePoints, newState._numProcessedHarmonics, oldState.curveTension) : null;
                for (let i = 0; i < newState._numProcessedHarmonics; i++) {
                    if (!oldDiscreteGains || Math.abs((discreteGains[i]||0) - (oldDiscreteGains[i]||0)) > 1e-4 ) {
                         node.synthNode.parameters.get(`gain${i}`).setTargetAtTime(discreteGains[i] || 0, audioCtx.currentTime, 0.01);
                    }
                }
            }
        }
    },
    onRemove: (node) => { /* ... same, call curveEditorInstance.destroy() ... */
        if (node.synthNode) node.synthNode.disconnect(); if (node.masterGainNode) node.masterGainNode.disconnect();
        node.synthNode = null; node.masterGainNode = null; node.audioNode = null;
        if (node.internalElements.curveEditorInstance && typeof node.internalElements.curveEditorInstance.destroy === 'function') { node.internalElements.curveEditorInstance.destroy(); }
        node.internalElements.curveEditorInstance = null;
    }
    },

    'algorithmic_reverb': {
        title: 'Algo Reverb',
        paletteLabel: 'Algo Reverb',
        category: NODE_CATEGORIES.SIGNAL,
        defaultState: {
            wetDryMix: 0.5,  // 0 = full dry, 1 = full wet
            roomSize: 0.7,   // 0.1 to 0.99
            damping: 0.5,    // 0 to 0.95
        },
        handles: {
            inputs: [
                { name: 'Signal In', dataType: DATA_TYPE_SIGNAL, _internalId: 'alg_reverb_signal_in' },
                { name: 'Wet/Dry', dataType: DATA_TYPE_FLOAT, paramKey: 'wetDryMix' },
                { name: 'Room Size', dataType: DATA_TYPE_FLOAT, paramKey: 'roomSize' },
                { name: 'Damping', dataType: DATA_TYPE_FLOAT, paramKey: 'damping' }
            ],
            outputs: [
                { name: 'Signal Out', dataType: DATA_TYPE_SIGNAL }
            ]
        },
        buildUI: (node, contentEl) => {
            const uiBuilder = window.appModules?.uiBuilder;
            const nodeClass = window.appModules?.Node || Node;
            const createPillSliderFunc = uiBuilder?.createPillSlider || createPillSlider;

            const createParamPill = (labelText, paramKey, initial, min, max, step, prec) => {
                if (!createPillSliderFunc) return null;
                const row = document.createElement('div');
                row.className = 'inline-controls pill-slider-container-row';
                const handleEl = document.createElement('div');
                const domId = nodeClass?.getDomHandleId ? nodeClass.getDomHandleId(node.id, 'input', paramKey) : `dom-handle-${node.id}-input-${paramKey}`;
                handleEl.id = domId; handleEl.classList.add('handle', 'handle-input');
                row.appendChild(handleEl);
                const pill = createPillSliderFunc({
                    labelText, initialValue: initial, min, max, step, valuePrecision: prec,
                    onChange: (val) => node.updateState({ [paramKey]: val })
                });
                row.appendChild(pill.getElement ? pill.getElement() : pill);
                contentEl.appendChild(row);
                return pill;
            };

            node.internalElements.wetDryPill = createParamPill("Wet/Dry", "wetDryMix", node.state.wetDryMix, 0, 1, 0.01, 2);
            node.internalElements.roomSizePill = createParamPill("Room Size", "roomSize", node.state.roomSize, 0.1, 0.99, 0.01, 2);
            node.internalElements.dampingPill = createParamPill("Damping", "damping", node.state.damping, 0, 0.95, 0.01, 2);
        },
        onCreate: (node) => {
            const audioCtx = getAudioContext();
            if (!audioCtx || !audioCtx.audioWorklet) {
                console.warn(`AudioContext/Worklet not ready for AlgoReverb node ${node.id}.`);
                // Add UI warning if desired
                return;
            }
            try {
                node.reverbWorkletNode = new AudioWorkletNode(audioCtx, 'algorithmic-reverb-processor');
                
                // Input goes directly to the worklet
                node.audioProcessingNode = node.reverbWorkletNode;
                // Output comes directly from the worklet
                node.audioNode = node.reverbWorkletNode;

                // Set initial parameters
                const { wetDryMix, roomSize, damping } = node.state;
                const dryLevel = Math.cos(wetDryMix * 0.5 * Math.PI);
                const wetLevel = Math.sin(wetDryMix * 0.5 * Math.PI);

                node.reverbWorkletNode.parameters.get('wetLevel').setValueAtTime(wetLevel, audioCtx.currentTime);
                node.reverbWorkletNode.parameters.get('dryLevel').setValueAtTime(dryLevel, audioCtx.currentTime);
                node.reverbWorkletNode.parameters.get('roomSize').setValueAtTime(roomSize, audioCtx.currentTime);
                node.reverbWorkletNode.parameters.get('damping').setValueAtTime(damping, audioCtx.currentTime);

            } catch (e) {
                console.error(`Error creating AudioWorkletNode for AlgoReverb node ${node.id}:`, e);
            }
        },
        onStateUpdate: (node, oldState, newState) => {
            const audioCtx = getAudioContext();
            if (!audioCtx || !node.reverbWorkletNode) return;

            if (oldState.wetDryMix !== newState.wetDryMix) {
                const mix = Math.max(0, Math.min(1, newState.wetDryMix));
                const dryLevel = Math.cos(mix * 0.5 * Math.PI);
                const wetLevel = Math.sin(mix * 0.5 * Math.PI);
                node.reverbWorkletNode.parameters.get('dryLevel').setTargetAtTime(dryLevel, audioCtx.currentTime, 0.01);
                node.reverbWorkletNode.parameters.get('wetLevel').setTargetAtTime(wetLevel, audioCtx.currentTime, 0.01);
                if (node.internalElements.wetDryPill?.updatePillValue) {
                    node.internalElements.wetDryPill.updatePillValue(mix);
                }
            }
            if (oldState.roomSize !== newState.roomSize) {
                const size = Math.max(0.1, Math.min(0.99, newState.roomSize));
                node.reverbWorkletNode.parameters.get('roomSize').setTargetAtTime(size, audioCtx.currentTime, 0.02);
                if (node.internalElements.roomSizePill?.updatePillValue) {
                     node.internalElements.roomSizePill.updatePillValue(size);
                }
            }
            if (oldState.damping !== newState.damping) {
                const damp = Math.max(0, Math.min(0.95, newState.damping));
                node.reverbWorkletNode.parameters.get('damping').setTargetAtTime(damp, audioCtx.currentTime, 0.02);
                 if (node.internalElements.dampingPill?.updatePillValue) {
                     node.internalElements.dampingPill.updatePillValue(damp);
                }
            }
        },
        onRemove: (node) => {
            if (node.reverbWorkletNode) {
                node.reverbWorkletNode.disconnect();
                node.reverbWorkletNode = null;
            }
            node.audioProcessingNode = null;
            node.audioNode = null;
        }
    },

    // Ensure NODE_CATEGORIES, DATA_TYPE_BOOLEAN, DATA_TYPE_FLOAT are available.

  // In nodeDefinitions.js:
// Ensure NODE_CATEGORIES, DATA_TYPE_BOOLEAN, DATA_TYPE_FLOAT, MONOKAI, Node, createPillSlider are available.

    'switch': {
    title: 'Switch (A/B)',
    paletteLabel: 'Switch (Float A/B)',
    category: NODE_CATEGORIES.FLOAT,
    defaultState: {
        // State for the pill sliders if not connected
        inputValueA: 0,
        inputValueB: 0,
        // switchControlValue is implicitly handled by the input handle value
    },
    handles: {
        inputs: [
            { name: 'Switch', dataType: DATA_TYPE_BOOLEAN, _internalId: 'switch_control_in' }, // Standalone handle
            { name: 'A', dataType: DATA_TYPE_FLOAT, paramKey: 'inputValueA', _internalId: 'switch_A_in_pill' },
            { name: 'B', dataType: DATA_TYPE_FLOAT, paramKey: 'inputValueB', _internalId: 'switch_B_in_pill' }
        ],
        outputs: [
            {
                name: 'Out', // Label for the handle circle itself
                dataType: DATA_TYPE_FLOAT,
                _internalId: 'switch_out', // For easier identification if needed
                getValue: (state, nodeInstance) => {
                    const switchHandle = nodeInstance.inputs.find(h => h._internalId === 'switch_control_in');
                    // For A and B, their values are already in state.inputValueA and state.inputValueB
                    // due to paramKey linking if not overridden by a connection.
                    // If connected, evaluationEngine would have updated the state via the handle's paramKey.

                    const switchValue = switchHandle ? switchHandle.value : 0;
                    const aValue = nodeInstance.state.inputValueA; // Get from state
                    const bValue = nodeInstance.state.inputValueB; // Get from state

                    return (switchValue === 1 || switchValue === true) ? bValue : aValue;
                }
            }
        ]
    },
    buildUI: (node, contentEl) => {
        const uiBuilder = window.appModules?.uiBuilder;
        const nodeClass = window.appModules?.Node || Node; // For Node.getDomHandleId
        const createPillSliderFunc = uiBuilder?.createPillSlider || createPillSlider;

        // Helper for creating pill sliders with handles
        const createPillSliderWithHandleRow = (pillLabelText, paramKey, initialValue, min, max, step, precision = 2) => {
            if (!createPillSliderFunc) {
                console.error("createPillSlider function not found for Switch node UI.");
                const errDiv = document.createElement('div'); errDiv.textContent="UI Error"; contentEl.appendChild(errDiv);
                return null;
            }
            const row = document.createElement('div');
            row.className = 'inline-controls pill-slider-container-row';
            const handleElement = document.createElement('div');
            const domHandleId = nodeClass?.getDomHandleId
                ? nodeClass.getDomHandleId(node.id, 'input', paramKey) // Use paramKey for ID consistency
                : `dom-handle-${node.id}-input-${paramKey.replace(/\s+/g, '')}`;
            handleElement.id = domHandleId;
            handleElement.classList.add('handle', 'handle-input'); // Class for Node.js to find
            row.appendChild(handleElement);

            const pillComponent = createPillSliderFunc({
                labelText: pillLabelText, initialValue: initialValue,
                min: min, max: max, step: step, valuePrecision: precision,
                onChange: (newValue) => { node.updateState({ [paramKey]: newValue }); },
            });
            // createPillSlider should return the wrapper div
            row.appendChild(pillComponent.getElement ? pillComponent.getElement() : pillComponent);
            contentEl.appendChild(row);
            return pillComponent;
        };

        // Input 'Switch' is standalone, its handle will be created by Node.js in inputsContainer.

        // Pill Sliders for A and B
        node.internalElements.inputAPill = createPillSliderWithHandleRow(
            "A Val", 'inputValueA', node.state.inputValueA, undefined, undefined, 0.1, 3
        );
        node.internalElements.inputBPill = createPillSliderWithHandleRow(
            "B Val", 'inputValueB', node.state.inputValueB, undefined, undefined, 0.1, 3
        );

        // The output display will be injected into the output handle's wrapper in onCreate
    },
    onCreate: (node) => {
        // Setup for custom output display
        const outputHandleObject = node.outputs.find(h => h._internalId === 'switch_out');
        if (outputHandleObject && outputHandleObject.wrapperElement && outputHandleObject.labelElement) {
            const dataDisplaySpan = document.createElement('span');
            dataDisplaySpan.className = 'output-data-value switch-active-indicator'; // Specific class
            outputHandleObject._customDataDisplayElement = dataDisplaySpan;

            // Insert data display before the label "Out"
            outputHandleObject.wrapperElement.insertBefore(dataDisplaySpan, outputHandleObject.labelElement);

            // Adjust label style
            outputHandleObject.labelElement.style.flexGrow = '1'; // Let label take space
            outputHandleObject.labelElement.style.textAlign = 'right';
            outputHandleObject.labelElement.style.marginRight = `calc(var(--handle-size) / 2 + 2px)`;
            outputHandleObject.labelElement.style.marginLeft = '5px'; // Space between custom display and label

            outputHandleObject.wrapperElement.classList.add('custom-output-layout-right-aligned'); // From 88-key node
        }
        node.updateDisplay(); // Initial update
    },
    onStateUpdate: (node, oldState, newState) => {
        // Update pill sliders if state changed externally (e.g., by connected handle)
        if (node.internalElements.inputAPill?.updatePillValue && newState.inputValueA !== oldState.inputValueA) {
            node.internalElements.inputAPill.updatePillValue(newState.inputValueA);
        }
        if (node.internalElements.inputBPill?.updatePillValue && newState.inputValueB !== oldState.inputValueB) {
            node.internalElements.inputBPill.updatePillValue(newState.inputValueB);
        }
        // updateDisplay will be called by the Node class if output values change or
        // if an input that drives the display changes.
        // Let's ensure it's called if the switch input itself changes.
        const switchHandle = node.inputs.find(h => h._internalId === 'switch_control_in');
        const oldSwitchVal = oldState._lastSwitchValueForDisplay; // Need to store this to detect change
        const newSwitchVal = switchHandle ? switchHandle.value : 0;
        if (oldSwitchVal !== newSwitchVal) {
             node.updateDisplay();
             node.state._lastSwitchValueForDisplay = newSwitchVal; // Store for next comparison
        }
    },
    updateDisplay: (node) => {
        const outputHandleObject = node.outputs.find(h => h._internalId === 'switch_out');
        if (outputHandleObject && outputHandleObject._customDataDisplayElement) {
            const switchHandle = node.inputs.find(h => h._internalId === 'switch_control_in');
            const switchValue = switchHandle ? switchHandle.value : 0;

            if (switchValue === 1 || switchValue === true) {
                outputHandleObject._customDataDisplayElement.textContent = 'B Active';
                outputHandleObject._customDataDisplayElement.style.color = MONOKAI.PURPLE; // Color for B
            } else {
                outputHandleObject._customDataDisplayElement.textContent = 'A Active';
                outputHandleObject._customDataDisplayElement.style.color = MONOKAI.BLUE; // Color for A
            }
        }
    }
},

'beat_sequencer': {
        title: 'Beat Sequencer',
        paletteLabel: 'Beat Sequencer',
        category: NODE_CATEGORIES.GENERAL,
        defaultState: (() => {
            const state = {
                rows: 4, steps: 8, tempo: 120, isPlaying: 1, 
                currentStep: 0, lastBeatTimestamp: 0, 
                gridData: [], gateOutputs: Array(16).fill(0),
                activeChannels: 0 // Tracks how many rows are firing on the current step
            };
            // Pre-init 16 row values
            for(let i = 0; i < 16; i++) state[`rowVal_${i}`] = 1.0;
            return state;
        })(),
        handles: {
            inputs: [
                { name: 'Tempo', dataType: DATA_TYPE_FLOAT, paramKey: 'tempo' },
                { name: 'Play/Pause', dataType: DATA_TYPE_BOOLEAN, paramKey: 'isPlaying' },
                // Pre-allocate 16 dynamic input handles
                ...Array.from({length: 16}, (_, i) => ({ 
                    name: `R${i+1} Val`, dataType: DATA_TYPE_FLOAT, paramKey: `rowVal_${i}` 
                }))
            ],
            outputs: [
                // Global output for current step index (loops 0 to steps-1)
                { name: 'Step Index', dataType: DATA_TYPE_FLOAT, getValue: (state) => state.currentStep !== undefined ? state.currentStep : 0 },
                // Global output for number of active channels this step
                { name: 'Active Count', dataType: DATA_TYPE_FLOAT, getValue: (state) => state.activeChannels || 0 },
                // Pre-allocate 16 dynamic output handles
                ...Array.from({length: 16}, (_, i) => ({ 
                    name: `Row ${i+1}`, dataType: DATA_TYPE_FLOAT, _internalId: `seq_out_${i}`, 
                    getValue: (state) => state.gateOutputs ? state.gateOutputs[i] : 0 
                }))
            ]
        },
        buildUI: (node, contentEl) => {
            const createLabeledControlRow = (labelText, controlElement, needsLeftAlign = true) => {
                const row = document.createElement('div');
                row.className = 'inline-controls non-handled-row';
                if (needsLeftAlign) row.style.paddingLeft = `calc(var(--handle-size, 12.8px) + var(--node-padding-horizontal, 10px) / 2)`;
                if (labelText) row.appendChild(createLabel(labelText));
                row.appendChild(controlElement);
                contentEl.appendChild(row);
                return controlElement;
            };

            const createPillSliderWithHandleRow = (pillLabelText, paramKey, initialValue, min, max, step, precision = 2) => {
                const row = document.createElement('div');
                row.className = 'inline-controls pill-slider-container-row';
                const handleElement = document.createElement('div');
                handleElement.id = Node.getDomHandleId(node.id, 'input', paramKey);
                handleElement.classList.add('handle', 'handle-input');
                row.appendChild(handleElement);
                const pillComponentWrapper = createPillSlider({
                    labelText: pillLabelText, initialValue: initialValue,
                    min: min, max: max, step: step, valuePrecision: precision,
                    onChange: (newValue) => { node.updateState({ [paramKey]: newValue }); },
                });
                row.appendChild(pillComponentWrapper); 
                contentEl.appendChild(row);
                // Return BOTH so we can hide the entire row wrapper later
                return { rowElement: row, pillWidget: pillComponentWrapper };
            };

            // Tempo & Play/Pause
            node.internalElements.tempoPill = createPillSliderWithHandleRow("Tempo", 'tempo', node.state.tempo, 10, 960, 1, 0).pillWidget;

            node.internalElements.playToggleButton = createButton(
                node.state.isPlaying ? "Pause" : "Play",
                () => { node.updateState({ isPlaying: node.state.isPlaying ? 0 : 1 }); }
            );
            
            const playRow = document.createElement('div');
            playRow.className = 'inline-controls button-container-row';
            const playHandleElement = document.createElement('div');
            playHandleElement.id = Node.getDomHandleId(node.id, 'input', 'isPlaying');
            playHandleElement.classList.add('handle', 'handle-input');
            playRow.appendChild(playHandleElement);
            
            const btnWrapper = document.createElement('div');
            btnWrapper.style.flexGrow = "1"; btnWrapper.style.display = "flex";
            btnWrapper.appendChild(node.internalElements.playToggleButton);
            playRow.appendChild(btnWrapper);
            contentEl.appendChild(playRow);

            // Grid Dimensions
            node.internalElements.rowsInput = createNumberInput(node.state.rows, 1, 1, 16, (e) => {
                node.updateState({ rows: Math.max(1, Math.min(16, parseInt(e.target.value, 10) || 1)) });
            });
            createLabeledControlRow("Rows:", node.internalElements.rowsInput);

            node.internalElements.stepsInput = createNumberInput(node.state.steps, 1, 1, 32, (e) => {
                node.updateState({ steps: Math.max(1, Math.min(32, parseInt(e.target.value, 10) || 1)) });
            });
            createLabeledControlRow("Steps:", node.internalElements.stepsInput);

            // Pre-create all 16 row pill sliders
            node.internalElements.rowUIs = [];
            for (let i = 0; i < 16; i++) {
                const uiObj = createPillSliderWithHandleRow(`R${i+1} Val`, `rowVal_${i}`, node.state[`rowVal_${i}`], undefined, undefined, 0.1, 2);
                node.internalElements.rowUIs.push(uiObj);
            }

            // Grid UI Container
            node.internalElements.gridContainer = document.createElement('div');
            contentEl.appendChild(node.internalElements.gridContainer);
        },
        onCreate: (node, sourceNodeData) => {
            // Guarantee a 16x32 backing grid so data is never lost when resizing
            let initGrid = Array.from({length: 16}, () => Array(32).fill(false)); 
            
            if (sourceNodeData?.gridData) {
                for(let r=0; r<sourceNodeData.gridData.length; r++) {
                    for(let c=0; c<sourceNodeData.gridData[r].length; c++) {
                        if (initGrid[r] && initGrid[r][c] !== undefined) {
                            initGrid[r][c] = sourceNodeData.gridData[r][c];
                        }
                    }
                }
            }

            node.updateState({ 
                gridData: initGrid,
                gateOutputs: Array(16).fill(0),
                activeChannels: 0,
                currentStep: 0,
                lastBeatTimestamp: 0
            }, { evaluate: false });

            // Using requestAnimationFrame to ensure the engine has built the output wrapper elements
            requestAnimationFrame(() => {
                _refreshSequencerVisibility(node);
                _rebuildSequencerGrid(node);
            });
        },
        onStateUpdate: (node, oldState, newState) => {
            // Rebuild grid / show-hide rows if dimensions changed
            if (oldState.rows !== newState.rows || oldState.steps !== newState.steps) {
                _refreshSequencerVisibility(node);
                _rebuildSequencerGrid(node);
            }

            // Sync pill widgets if driven by handles
            if (node.internalElements.rowUIs) {
                for (let i = 0; i < 16; i++) {
                    const paramKey = `rowVal_${i}`;
                    const uiPill = node.internalElements.rowUIs[i]?.pillWidget;
                    if (uiPill && uiPill.updatePillValue && newState[paramKey] !== oldState[paramKey]) {
                        uiPill.updatePillValue(newState[paramKey]);
                    }
                }
            }

            // Sync static UI
            if (node.internalElements.tempoPill?.updatePillValue && newState.tempo !== oldState.tempo) {
                node.internalElements.tempoPill.updatePillValue(newState.tempo);
            }
            if (node.internalElements.playToggleButton) {
                node.internalElements.playToggleButton.textContent = newState.isPlaying ? "Pause" : "Play";
                if(newState.isPlaying) node.internalElements.playToggleButton.classList.add('active-toggle'); 
                else node.internalElements.playToggleButton.classList.remove('active-toggle');
            }

            // Prevent rapid-fire step catchup when unpausing
            if (oldState.isPlaying === 0 && newState.isPlaying === 1) {
                const timeNow = window.appModules?.animationEngine?.animationLoopCurrentTimeSeconds || (performance.now() / 1000.0);
                node.updateState({ lastBeatTimestamp: timeNow }, { evaluate: false });
            }

            node.updateDisplay();
        },
        updateDisplay: (node) => {
            if (!node.internalElements.gridCells) return;

            for (let r = 0; r < node.state.rows; r++) {
                if (!node.internalElements.gridCells[r]) continue;
                for (let c = 0; c < node.state.steps; c++) {
                    const cell = node.internalElements.gridCells[r][c];
                    if (!cell) continue;

                    const isActive = node.state.gridData[r]?.[c] || false;
                    const isCurrentStep = (c === node.state.currentStep && node.state.isPlaying === 1);

                    cell.style.backgroundColor = isActive ? (typeof MONOKAI !== 'undefined' ? MONOKAI.GREEN : '#A6E22E') : (typeof MONOKAI !== 'undefined' ? MONOKAI.PINK : '#F92672');
                    cell.style.border = isCurrentStep ? `2px solid ${typeof MONOKAI !== 'undefined' ? MONOKAI.FG : '#F8F8F2'}` : `1px solid ${typeof MONOKAI !== 'undefined' ? MONOKAI.COMMENT : '#75715E'}`;
                }
            }
        },
        onAnimate: (node, timeSecondsNow) => {
            if (node.state.isPlaying === 0) return false;

            const tempo = Math.max(1, node.state.tempo);
            const stepsPerBeat = 4; // Assuming 16th notes
            const stepIntervalSeconds = 60.0 / (tempo * stepsPerBeat);

            if (node.state.lastBeatTimestamp === 0) {
                node.updateState({ lastBeatTimestamp: timeSecondsNow }, { evaluate: false });
                return false;
            }

            if (timeSecondsNow >= node.state.lastBeatTimestamp + stepIntervalSeconds) {
                const nextStep = (node.state.currentStep + 1) % node.state.steps;
                let newGates = [...node.state.gateOutputs];
                let outputsChanged = false;
                let newActiveCount = 0;

                // Step index changed, which means our 'Step Index' output changed
                if (nextStep !== node.state.currentStep) {
                    outputsChanged = true;
                }

                for (let r = 0; r < node.state.rows; r++) {
                    const isActive = node.state.gridData[r]?.[nextStep];
                    
                    if (isActive) newActiveCount++; // Tally up active cells for this step

                    const rowValKey = `rowVal_${r}`;
                    const rowValue = node.state[rowValKey] !== undefined ? node.state[rowValKey] : 1.0;
                    
                    const val = isActive ? rowValue : 0.0;
                    if (val !== newGates[r]) {
                        newGates[r] = val;
                        outputsChanged = true;
                    }
                }

                // Zero out inactive rows entirely in the output array
                for (let r = node.state.rows; r < 16; r++) {
                    if (newGates[r] !== 0) {
                        newGates[r] = 0;
                        outputsChanged = true;
                    }
                }

                if (node.state.activeChannels !== newActiveCount) {
                    outputsChanged = true;
                }

                node.updateState({
                    currentStep: nextStep,
                    lastBeatTimestamp: timeSecondsNow,
                    gateOutputs: newGates,
                    activeChannels: newActiveCount // Push the tally to state
                }, { evaluate: outputsChanged });

                return outputsChanged;
            }
            return false;
        }
    },
};
   

export function getNodeDefinition(type) { return nodeDefinitions[type]; }


