// This file will contain functions to create common UI elements for nodes.
// For now, it's simple, but can be expanded.
import { clampFloat, noteToFrequency } from './utils.js'; // noteToFrequency might not be used directly in this file after float_input refactor
import { MONOKAI } from './config.js';
import { Node } from './Node.js';
import { notifyUserEdit } from './editEvents.js';
// Live curve editors, so they can repaint when the theme changes.
const liveCurveEditors = new Set();
export function redrawAllCurveEditors() { liveCurveEditors.forEach(ed => ed.redraw()); }


// ---------------------------------------------------------------------------
// Shared row builders used by node buildUI() functions.
// Every input handle that has a paramKey must have its circle created inside
// buildUI with the id Node.getDomHandleId(node.id, 'input', paramKey); these
// helpers do that so individual nodes don't each need their own copy.
// ---------------------------------------------------------------------------

/** Creates the connectable circle for a paramKey input, to be placed inside a row. */
export function createParamHandle(node, paramKey) {
    const handleElement = document.createElement('div');
    handleElement.id = Node.getDomHandleId(node.id, 'input', paramKey);
    handleElement.classList.add('handle', 'handle-input');
    return handleElement;
}

/**
 * Row: [input handle] [pill slider]. Dragging/editing the pill writes state[paramKey].
 * Returns the pill wrapper (call .updatePillValue(v) on it to sync from state).
 * Pass onChange to override the default `node.updateState({ [paramKey]: value })`.
 */
export function createParamPillRow(node, contentEl, labelText, paramKey, initialValue, min, max, step, precision = 2, onChange = null, extra = {}) {
    const row = document.createElement('div');
    row.className = 'inline-controls pill-slider-container-row';
    row.appendChild(createParamHandle(node, paramKey));
    const commit = onChange || ((newValue) => node.updateState({ [paramKey]: newValue }));
    const pill = createPillSlider({
        labelText, initialValue, min, max, step, valuePrecision: precision,
        onChange: commit, onInput: commit, // live while dragging, so you hear the change
        ...extra,
    });
    row.appendChild(pill);
    contentEl.appendChild(row);
    return pill;
}

/** Row: [input handle] [button]. Returns the button element. */
export function createParamButtonRow(node, contentEl, paramKey, buttonTextFunction, onClickFunction, buttonStyle = {}) {
    const row = document.createElement('div');
    row.className = 'inline-controls button-container-row';
    row.appendChild(createParamHandle(node, paramKey));
    const button = createButton(buttonTextFunction(node.state), onClickFunction);
    Object.assign(button.style, buttonStyle);
    const wrap = document.createElement('div');
    wrap.style.flexGrow = '1'; wrap.style.display = 'flex';
    wrap.appendChild(button);
    row.appendChild(wrap);
    contentEl.appendChild(row);
    return button;
}

/**
 * Row with no handle: [label] [control]. Returns the control element (not the row)
 * so existing code like `const sel = createControlRow(...)` keeps working; the row
 * is available as control.parentElement. indent=false centres the control.
 */
export function createControlRow(contentEl, labelText, controlElement, indent = true) {
    const row = document.createElement('div');
    row.className = 'inline-controls non-handled-row' + (indent ? '' : ' centered-row');
    if (labelText) row.appendChild(createLabel(labelText));
    row.appendChild(controlElement);
    contentEl.appendChild(row);
    return controlElement;
}

export function createLabel(text) {
    const label = document.createElement('div');
    label.textContent = text;
    label.style.fontSize = '0.75em';
    label.style.color = 'var(--text)';
    label.style.marginRight = '3px';
    label.style.pointerEvents = 'none';
    label.style.flexGrow = '0';
    label.style.whiteSpace = 'nowrap';
    return label;
}

export function createButton(text, onClickCallback) {
    const button = document.createElement('button');
    button.textContent = text;
    button.addEventListener('click', () => notifyUserEdit('button'));
    if (onClickCallback) {
        button.addEventListener('click', onClickCallback);
    }
    button.addEventListener('mousedown', (e) => e.stopPropagation()); // Prevent node drag
    // Add common styling from your CSS or here if needed
    return button;
}

export function createSelect(options, initialValue, onChangeCallback) {
    const select = document.createElement('select');
    options.forEach(opt => {
        const optionEl = document.createElement('option');
        optionEl.value = typeof opt === 'object' ? opt.value : opt;
        optionEl.textContent = typeof opt === 'object' ? opt.label : opt;
        select.appendChild(optionEl);
    });
    select.value = initialValue;
    select.addEventListener('change', () => notifyUserEdit('select'));
    select.addEventListener('change', () => select.blur()); // don't keep keyboard focus (keyboard node, shortcuts)
    if (onChangeCallback) {
        select.addEventListener('change', onChangeCallback);
    }
    select.addEventListener('mousedown', (e) => e.stopPropagation()); // Prevent node drag
    return select;
}

export function createNumberInput(initialValue, step, min, max, onChangeCallback) {
    const input = document.createElement('input');
    input.type = 'number';
    input.value = initialValue;
    if (step !== undefined) input.step = step;
    if (min !== undefined) input.min = min;
    if (max !== undefined) input.max = max;
    input.addEventListener('input', () => notifyUserEdit('number'));
    if (onChangeCallback) {
        input.addEventListener('input', onChangeCallback); // 'input' for live updates, 'change' for on blur
    }
    input.addEventListener('mousedown', (e) => e.stopPropagation()); // Prevent node drag
    return input;
}

export function createTextInput(initialValue, onChangeCallback) {
    const input = document.createElement('input');
    input.type = 'text';
    input.value = initialValue;
    input.addEventListener('input', () => notifyUserEdit('text'));
    if (onChangeCallback) {
        input.addEventListener('input', onChangeCallback);
    }
    input.addEventListener('mousedown', (e) => e.stopPropagation());
    return input;
}

export function createPillSlider(options) {
    // ... (pillWrapper, pillElement, labelElement, valueDisplayElement setup as before) ...
    const pillWrapper = document.createElement('div');
    pillWrapper.className = 'pill-slider-wrapper';

    const pillElement = document.createElement('div');
    pillElement.className = 'pill-slider';
    pillWrapper.appendChild(pillElement);

    const labelElement = document.createElement('span');
    labelElement.className = 'pill-slider-label';
    labelElement.textContent = options.labelText || '';
    pillElement.appendChild(labelElement);

    // Secondary display for note name if applicable
    const noteHintElement = document.createElement('span');
    noteHintElement.className = 'pill-slider-note-hint';
    pillElement.insertBefore(noteHintElement, labelElement.nextSibling); // Place between label and value

    const valueDisplayElement = document.createElement('span');
    valueDisplayElement.className = 'pill-slider-value';
    const precision = options.valuePrecision === undefined ? 2 : options.valuePrecision;
    // Ensure initialValue is treated as a number
    let initialNumericValue = parseFloat(options.initialValue);
    if (isNaN(initialNumericValue)) { // Could be a note string initially
        const freqFromNote = noteToFrequency(String(options.initialValue));
        if (freqFromNote !== null) {
            initialNumericValue = freqFromNote;
        } else {
            initialNumericValue = 0; // Default if not parsable
        }
    }
    valueDisplayElement.textContent = initialNumericValue.toFixed(precision);
    // Reserve room for the widest value this pill can show, so dragging never changes the node's width.
    valueDisplayElement.style.minWidth = `${valueReserveChars(options, initialNumericValue, precision)}ch`;
    pillElement.appendChild(valueDisplayElement);
    
    let currentValue = initialNumericValue; // Always store as number
    let lastCommittedText = String(options.initialValue); // Store the text that led to currentValue
    let isEditing = false;
    let isDragging = false;
    let didDragMove = false; // true if the last mousedown turned into an actual drag
    let dragStartX, dragStartValue;

    const updateNoteHint = () => {
        const freqFromLastText = noteToFrequency(lastCommittedText);
        if (freqFromLastText !== null && Math.abs(freqFromLastText - currentValue) < 0.001) {
            // Only show hint if current value matches the note interpretation of last text
            noteHintElement.textContent = `(${lastCommittedText.toUpperCase()})`;
        } else {
            noteHintElement.textContent = '';
        }
    };
    updateNoteHint(); // Initial check

    const updateValue = (newValue, commitChange = false, inputText = null) => {
        let numericValue = parseFloat(newValue); // Should already be number if from drag

        // If from text input, inputText will be provided
        if (inputText !== null) {
            numericValue = parseFloat(inputText);
            if (isNaN(numericValue)) {
                const freqFromNote = noteToFrequency(inputText);
                if (freqFromNote !== null) {
                    numericValue = freqFromNote;
                } else {
                    // Invalid text input, revert or use a default. For now, revert to currentValue.
                    numericValue = currentValue; 
                }
            }
            lastCommittedText = inputText; // Update last committed text
        }
        
        let clampedValue = numericValue; // numericValue should be valid now
        if (options.min !== undefined) clampedValue = Math.max(options.min, clampedValue);
        if (options.max !== undefined) clampedValue = Math.min(options.max, clampedValue);
        
        currentValue = clampFloat(clampedValue); // Use global clampFloat
        valueDisplayElement.textContent = currentValue.toFixed(precision);
        updateNoteHint(); // Update hint based on new value and last text

        if (commitChange && typeof options.onChange === 'function') {
            options.onChange(currentValue);
        }
        if (!commitChange && typeof options.onInput === 'function') {
            options.onInput(currentValue);
        }
    };


    const enterEditMode = () => {
        // ... (same as before: set isEditing, hide valueDisplay, create inputElement) ...
        if (isEditing || isDragging) return;
        isEditing = true;
        pillElement.classList.add('editing');
        valueDisplayElement.style.display = 'none';
        noteHintElement.style.display = 'none'; // Hide note hint during editing

        const inputElement = document.createElement('input');
        inputElement.type = 'text';
        inputElement.className = 'pill-slider-input-edit';
        inputElement.value = lastCommittedText; // Start edit with the last text, not necessarily formatted number
        pillElement.appendChild(inputElement);
        inputElement.select();
        inputElement.focus();


        const commitAndExit = () => {
            if (!isEditing) return;
            // Clear the flag BEFORE removing the input: removal fires 'blur', which calls
            // commitAndExit again and would otherwise try to remove the element twice.
            isEditing = false;
            const textVal = inputElement.value; // Get the text value

            inputElement.remove();
            valueDisplayElement.style.display = '';
            noteHintElement.style.display = ''; // Show note hint again
            pillElement.classList.remove('editing');
            // Pass textVal to updateValue for parsing
            if (textVal !== lastCommittedText) notifyUserEdit('pill-edit');
            updateValue(currentValue, true, textVal); // Pass text for parsing, current value as fallback if text is bad
        };

        inputElement.addEventListener('blur', commitAndExit);
        inputElement.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); commitAndExit(); }
            else if (e.key === 'Escape') { 
                e.preventDefault(); 
                inputElement.value = lastCommittedText; // Revert input field to last committed text
                commitAndExit(); // This will re-parse lastCommittedText
            }
        });
    };

    pillElement.addEventListener('click', (e) => {
        if (didDragMove) { didDragMove = false; return; } // Releasing a drag is not a click-to-edit
        if (e.target === labelElement || e.target === valueDisplayElement || e.target === pillElement || e.target === noteHintElement) {
            enterEditMode();
        }
    });
    pillElement.addEventListener('mousedown', (e) => { /* ... same drag logic ... */
         if (isEditing || e.button !== 0) return;
        e.stopPropagation();
        isDragging = true;
        didDragMove = false;
        dragStartX = e.clientX;
        dragStartValue = currentValue;
        document.body.classList.add('pill-dragging', 'no-select');

        const handleMouseMove = (moveEvent) => {
            if (!isDragging) return;
            const dx = moveEvent.clientX - dragStartX;
            if (!didDragMove && Math.abs(dx) < 3) return; // Ignore jitter so a plain click still edits
            if (!didDragMove) notifyUserEdit('pill-drag');
            didDragMove = true;
            let newValue;
            if (options.log && options.min > 0 && options.max > options.min) {
                // logarithmic: equal drag distance = equal ratio (frequencies, times): 80 px per ×10
                const start = Math.log(Math.min(options.max, Math.max(options.min, dragStartValue)));
                newValue = Math.exp(start + (dx * Math.LN10) / 80);
            } else {
                let sensitivityFactor = options.step || 0.01;
                if (options.max !== undefined && options.min !== undefined && (options.max - options.min) > 0) {
                    sensitivityFactor = (options.max - options.min) / 200;
                }
                newValue = dragStartValue + (dx * sensitivityFactor);
            }
            if (options.step && !options.log) newValue = Math.round(newValue / options.step) * options.step;
            // During drag, directly update numeric value and clear lastCommittedText hint if values diverge
            lastCommittedText = String(newValue.toFixed(precision)); // Update text to reflect dragged value
            updateValue(newValue, false); 
        };
        const handleMouseUp = () => {
            if (!isDragging) return;
            isDragging = false;
            document.body.classList.remove('pill-dragging', 'no-select');
            document.removeEventListener('mousemove', handleMouseMove);
            document.removeEventListener('mouseup', handleMouseUp);
            // Commit the final numeric value only if the value was actually dragged.
            if (didDragMove) updateValue(currentValue, true, lastCommittedText);
        };
        document.addEventListener('mousemove', handleMouseMove);
        document.addEventListener('mouseup', handleMouseUp);
    });
    
    // A wired input: show the value arriving on the wire (the pill's own value is used when unwired).
    let driven = false;
    pillWrapper.setDriven = (v) => {
        const isDriven = typeof v === 'number' && Number.isFinite(v);
        if (isDriven !== driven) { driven = isDriven; pillElement.classList.toggle('driven', driven); }
        if (isEditing) return;
        if (driven) valueDisplayElement.textContent = formatDriven(v, precision);
        else if (!isDragging) valueDisplayElement.textContent = currentValue.toFixed(precision);
    };

    pillWrapper.updatePillValue = (val, textRepresentation = null) => {
        if (!isEditing && !isDragging) {
            if (textRepresentation !== null) {
                lastCommittedText = textRepresentation;
            } else {
                lastCommittedText = String(val); // If no text, assume numeric
            }
            updateValue(val, false, lastCommittedText); // Update display and internal numeric value
        }
    };
    return pillWrapper;
}


function valueReserveChars(options, initial, precision) {
    const vals = [initial];
    if (Number.isFinite(options.min)) vals.push(options.min);
    if (Number.isFinite(options.max)) vals.push(options.max);
    let n = 0;
    for (const v of vals) n = Math.max(n, v.toFixed(precision).length, formatDriven(v, precision).length);
    if (vals.some((v) => v < 1)) n = Math.max(n, formatDriven(vals.some((v) => v < 0) ? -0.123 : 0.123, precision).length);
    if (!Number.isFinite(options.min) || !Number.isFinite(options.max)) n += 2; // unbounded: some headroom
    return Math.min(11, Math.max(3, n));
}

function formatDriven(v, precision) {
    const a = Math.abs(v);
    if (a >= 10000) return v.toFixed(0);
    if (a > 0 && a < 0.001) return v.toExponential(1);
    return v.toFixed(Math.max(precision, a < 1 ? 3 : precision));
}

export function createCurveEditor(options) {
    const {
        parentElement,
        initialPoints = [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }],
        width = '100%', height = '80px',
        numDiscreteMarkers = 0, colors = {},
        pointRadius = 4, tension = 0.5,
        onPointsChange, onInteractionStart, onInteractionEnd
    } = options;

    // Explicit `colors` win; otherwise colours are read from the active theme each redraw.
    const resolvedColors = {};
    const resolveColors = () => Object.assign(resolvedColors, {
        background: colors.background || MONOKAI.BG_DARKER,
        border: colors.border || MONOKAI.BORDER,
        line: colors.line || MONOKAI.PURPLE,
        point: colors.point || MONOKAI.BLUE,
        selectedPointFill: colors.selectedPointFill || MONOKAI.ACCENT,
        draggingPointFill: colors.draggingPointFill || MONOKAI.ACCENT,
        markerLine: colors.markerLine || MONOKAI.BORDER,
        pointBorder: colors.pointBorder || MONOKAI.FG
    });
    resolveColors();

    const canvasContainer = document.createElement('div');
    canvasContainer.className = 'curve-box';
    canvasContainer.style.width = width; canvasContainer.style.height = height;
    canvasContainer.style.marginTop = '8px'; canvasContainer.style.marginBottom = '5px';
    canvasContainer.style.position = 'relative';
    canvasContainer.style.contain = 'inline-size'; // the canvas's pixel buffer must never widen the node
    canvasContainer.tabIndex = 0; canvasContainer.style.outline = 'none';

    const canvas = document.createElement('canvas');
    canvas.style.width = '100%'; canvas.style.height = '100%';
    canvas.style.backgroundColor = resolvedColors.background;
    canvas.style.border = `1px solid ${resolvedColors.border}`;
    canvas.style.cursor = 'crosshair';
    canvasContainer.appendChild(canvas); parentElement.appendChild(canvasContainer);

    const ctx = canvas.getContext('2d');
    
    // State variables for the editor instance
    let editorCurrentPoints = []; // Renamed to avoid any confusion with outer scopes
    let editorSelectedPointIndex = -1;
    let editorIsDraggingPoint = false; // This is the flag that was likely causing issues if named differently before.
    let dpr = window.devicePixelRatio || 1;

    const toCanvasX = (normalizedX) => normalizedX * canvas.clientWidth;
    const toCanvasY = (normalizedY) => (1 - normalizedY) * canvas.clientHeight;
    const toNormalizedX = (canvasX) => Math.max(0, Math.min(1, canvasX / canvas.clientWidth));
    const toNormalizedY = (canvasY) => Math.max(0, Math.min(1, 1 - (canvasY / canvas.clientHeight)));

    function drawCatmullRomSpline(pointsToDraw, tensionFactor) {
        if (pointsToDraw.length < 2) { if (pointsToDraw.length === 1) { const p = pointsToDraw[0]; const x = toCanvasX(p.x); const y = toCanvasY(p.y); ctx.beginPath(); ctx.arc(x,y, pointRadius, 0, Math.PI * 2); ctx.fillStyle = resolvedColors.point; ctx.fill(); } return; }
        ctx.beginPath(); ctx.moveTo(toCanvasX(pointsToDraw[0].x), toCanvasY(pointsToDraw[0].y));
        const numSegments = 20;
        for (let i = 0; i < pointsToDraw.length - 1; i++) {
            const p0 = (i === 0) ? pointsToDraw[i] : pointsToDraw[i - 1]; const p1 = pointsToDraw[i]; const p2 = pointsToDraw[i + 1]; const p3 = (i === pointsToDraw.length - 2) ? pointsToDraw[i + 1] : pointsToDraw[i + 2];
            const p1CanvasX = toCanvasX(p1.x); const p1CanvasY = toCanvasY(p1.y); const p2CanvasX = toCanvasX(p2.x); const p2CanvasY = toCanvasY(p2.y);
            if (tensionFactor === 0 || tensionFactor === undefined) { ctx.lineTo(p2CanvasX, p2CanvasY); continue; }
            const p0CanvasX = toCanvasX(p0.x); const p0CanvasY = toCanvasY(p0.y); const p3CanvasX = toCanvasX(p3.x); const p3CanvasY = toCanvasY(p3.y);
            for (let t_loop = 0; t_loop < numSegments; t_loop++) {
                const tNormalized = t_loop / numSegments; const t2 = tNormalized * tNormalized; const t3 = t2 * tNormalized;
                const c1 = -tensionFactor * t3 + 2 * tensionFactor * t2 - tensionFactor * tNormalized; const c2 = (2 - tensionFactor) * t3 + (tensionFactor - 3) * t2 + 1; const c3 = (tensionFactor - 2) * t3 + (3 - 2 * tensionFactor) * t2 + tensionFactor * tNormalized; const c4 = tensionFactor * t3 - tensionFactor * t2;
                const x_coord = c1 * p0CanvasX + c2 * p1CanvasX + c3 * p2CanvasX + c4 * p3CanvasX; const y_coord = c1 * p0CanvasY + c2 * p1CanvasY + c3 * p2CanvasY + c4 * p3CanvasY;
                ctx.lineTo(x_coord, y_coord);
            }
        }
        ctx.stroke();
    }

    const redraw = () => {
        resolveColors();
        canvas.style.backgroundColor = resolvedColors.background;
        canvas.style.border = `1px solid ${resolvedColors.border}`;
        dpr = window.devicePixelRatio || 1;
        const displayWidth = canvas.clientWidth; const displayHeight = canvas.clientHeight;
        if (displayWidth <= 0 || displayHeight <= 0) return;
        if (canvas.width !== displayWidth * dpr || canvas.height !== displayHeight * dpr) { canvas.width = displayWidth * dpr; canvas.height = displayHeight * dpr; ctx.scale(dpr, dpr); }
        ctx.clearRect(0, 0, displayWidth, displayHeight);
        if (numDiscreteMarkers > 1) { ctx.strokeStyle = resolvedColors.markerLine; ctx.lineWidth = 0.5; for (let i = 0; i < numDiscreteMarkers; i++) { const hx = (i / (numDiscreteMarkers - 1)) * displayWidth; ctx.beginPath(); ctx.moveTo(hx, 0); ctx.lineTo(hx, displayHeight); ctx.stroke(); }}
        ctx.strokeStyle = resolvedColors.line; ctx.lineWidth = 1.5 * (dpr > 1 ? dpr : 1.5);
        drawCatmullRomSpline(editorCurrentPoints, tension);
        const scaledPointRadius = pointRadius;
        editorCurrentPoints.forEach((p, index) => {
            ctx.beginPath();
            ctx.arc(toCanvasX(p.x), toCanvasY(p.y), scaledPointRadius, 0, 2 * Math.PI);
            // Use editorIsDraggingPoint and editorSelectedPointIndex for fill
            if (editorIsDraggingPoint && index === editorSelectedPointIndex) { // Check if current point is the one being dragged
                ctx.fillStyle = resolvedColors.draggingPointFill;
            } else if (index === editorSelectedPointIndex) {
                ctx.fillStyle = resolvedColors.selectedPointFill;
            } else {
                ctx.fillStyle = resolvedColors.point;
            }
            ctx.fill();
            ctx.strokeStyle = resolvedColors.pointBorder; ctx.lineWidth = 0.5 * dpr; ctx.stroke();
        });
    };

    const findNearbyPointIndex = (canvasX, canvasY) => {
        for (let i = 0; i < editorCurrentPoints.length; i++) { const point = editorCurrentPoints[i]; const pCanvasX = toCanvasX(point.x); const pCanvasY = toCanvasY(point.y); const dist = Math.sqrt(Math.pow(pCanvasX - canvasX, 2) + Math.pow(pCanvasY - canvasY, 2)); if (dist <= pointRadius + 2) return i; }
        return -1;
    };
    
    const _updateAndNotify = (newPoints, isFinal) => {
        if (newPoints.length > 0) { newPoints[0].x = 0; if (newPoints.length > 1) { newPoints[newPoints.length - 1].x = 1; }}
        newPoints.sort((a, b) => a.x - b.x);
        
        // Only notify if points actually changed to prevent infinite loops if onPointsChange calls setPoints
        if (JSON.stringify(editorCurrentPoints) !== JSON.stringify(newPoints)) {
            editorCurrentPoints = newPoints;
            if (typeof onPointsChange === 'function') {
                onPointsChange(JSON.parse(JSON.stringify(editorCurrentPoints)), isFinal);
            }
        }
        requestAnimationFrame(redraw); // Redraw anyway for selection/drag state
    };

    const handleMouseDown = (e) => {
        if (e.button !== 0) return;
        canvasContainer.focus(); // Ensure container has focus for key events
        const rect = canvas.getBoundingClientRect();
        const canvasX = e.clientX - rect.left;
        const canvasY = e.clientY - rect.top;
        const clickedIdx = findNearbyPointIndex(canvasX, canvasY);

        if (typeof onInteractionStart === 'function') onInteractionStart();
        notifyUserEdit('curve');
        document.body.classList.add('no-select');

        if ((e.ctrlKey || e.metaKey) && e.altKey) { /* ... clear points ... */
             if (editorCurrentPoints.length > 2) { _updateAndNotify([{x:0, y:0.5}, {x:1, y:0.5}], true); editorSelectedPointIndex = -1; editorIsDraggingPoint = false; }
        } else if ((e.ctrlKey || e.metaKey) && clickedIdx !== -1) { // Delete specific point (Ctrl/Cmd + Click on point)
            if (clickedIdx > 0 && clickedIdx < editorCurrentPoints.length - 1 && editorCurrentPoints.length > 2) {
                const newPts = editorCurrentPoints.filter((_, i) => i !== clickedIdx);
                editorSelectedPointIndex = -1; editorIsDraggingPoint = false;
                _updateAndNotify(newPts, true);
            }
        } else if (clickedIdx !== -1) { // Clicked on an existing point
            editorSelectedPointIndex = clickedIdx;
            editorIsDraggingPoint = true; // Start dragging this point
        } else { // Clicked on empty space - add new point
            const normX = toNormalizedX(canvasX);
            const normY = toNormalizedY(canvasY);
            const newPoint = { x: normX, y: normY };
            let newPtsArray = [...editorCurrentPoints, newPoint];
            newPtsArray.sort((a, b) => a.x - b.x); // Sort before finding index

            editorCurrentPoints = newPtsArray; // Update internal reference
            editorSelectedPointIndex = editorCurrentPoints.indexOf(newPoint); // Find the exact new point object
            
            if (editorSelectedPointIndex !== -1) {
                editorIsDraggingPoint = true;
            }
            _updateAndNotify(editorCurrentPoints, false); // Notify (isFinal=false as we start drag)
        }
        requestAnimationFrame(redraw);
        e.stopPropagation();
    };

    const handleDocumentMouseMove_Editor = (e) => { // Renamed to avoid any external conflicts
        if (!editorIsDraggingPoint || editorSelectedPointIndex === -1 || editorSelectedPointIndex >= editorCurrentPoints.length) {
             return;
        }

        const rect = canvas.getBoundingClientRect();
        const canvasX = e.clientX - rect.left;
        const canvasY = e.clientY - rect.top;

        const pointsCopy = [...editorCurrentPoints]; // Shallow copy is enough for array of objects
        const pointToMoveOriginal = pointsCopy[editorSelectedPointIndex];
        const pointToMove = { ...pointToMoveOriginal }; // Create a copy of the point object itself

        let newNormX = toNormalizedX(canvasX);
        pointToMove.y = toNormalizedY(canvasY);

        if (editorSelectedPointIndex === 0) newNormX = 0;
        else if (editorSelectedPointIndex === pointsCopy.length - 1) newNormX = 1;
        else {
            const prevPointX = pointsCopy[editorSelectedPointIndex - 1].x;
            const nextPointX = pointsCopy[editorSelectedPointIndex + 1].x;
            newNormX = Math.max(prevPointX + 1e-5, Math.min(nextPointX - 1e-5, newNormX));
        }
        pointToMove.x = newNormX;
        
        pointsCopy[editorSelectedPointIndex] = pointToMove; // Place the modified copy back
        _updateAndNotify(pointsCopy, false);
        
        // Re-find index based on the object reference in the now potentially sorted editorCurrentPoints
        const reFoundIndex = editorCurrentPoints.indexOf(pointToMove); // This won't work if pointToMove was a deep copy
                                                                     // Let's find by coordinates as a fallback, or assume sort stability
        let foundIndexAfterUpdate = -1;
        for(let i=0; i<editorCurrentPoints.length; i++){
            if(editorCurrentPoints[i].x === pointToMove.x && editorCurrentPoints[i].y === pointToMove.y){
                //This assumes the point being dragged retains its object identity or its properties are unique enough
                //If _updateAndNotify does a deep copy and re-sort, we need to find by value.
                 //Let's assume for dragging the point object reference within editorCurrentPoints for the dragged item IS updated by _updateAndNotify or find by value
                if(editorCurrentPoints[i].x === pointToMove.x && Math.abs(editorCurrentPoints[i].y - pointToMove.y) < 1e-5) { // Find by value if object ref changed
                    foundIndexAfterUpdate = i;
                    break;
                }
            }
        }

        if (foundIndexAfterUpdate !== -1) {
            editorSelectedPointIndex = foundIndexAfterUpdate;
        } else { // Point "lost" - likely due to array recreation in _updateAndNotify. Stop drag.
             editorIsDraggingPoint = false; editorSelectedPointIndex = -1;
        }
    };

    const handleDocumentMouseUp_Editor = () => { // Renamed
        if (editorIsDraggingPoint) {
            if (typeof onInteractionEnd === 'function') onInteractionEnd();
            _updateAndNotify(JSON.parse(JSON.stringify(editorCurrentPoints)), true);
        }
        editorIsDraggingPoint = false; // Stop dragging state
        // editorSelectedPointIndex remains to indicate the last interacted point
        document.body.classList.remove('no-select');
        requestAnimationFrame(redraw);
    };

    const handleCanvasMouseMoveForCursor_Editor = (e) => { // Renamed
        if (editorIsDraggingPoint) {
            canvas.style.cursor = 'grabbing'; return;
        }
        const rect = canvas.getBoundingClientRect();
        const canvasX = e.clientX - rect.left; const canvasY = e.clientY - rect.top;
        const hoveredPointIndex = findNearbyPointIndex(canvasX, canvasY);
        canvas.style.cursor = hoveredPointIndex !== -1 ? 'grab' : 'crosshair';
    };

    const handleContainerKeyDown_Editor = (e) => { // Renamed
        if (document.activeElement !== canvasContainer) return; // Only if canvas container is focused

        if ((e.key === 'Delete' || e.key === 'Backspace') && editorSelectedPointIndex !== -1) {
            // Prevent deleting first or last point, or if only two points remain
            if (editorSelectedPointIndex > 0 && editorSelectedPointIndex < editorCurrentPoints.length - 1 && editorCurrentPoints.length > 2) {
                e.preventDefault();
                const newPts = editorCurrentPoints.filter((_, i) => i !== editorSelectedPointIndex);
                editorSelectedPointIndex = -1; editorIsDraggingPoint = false;
                _updateAndNotify(newPts, true);
            }
        }
    };

    // Initialize points (this also sorts and ensures end points)
    _updateAndNotify(JSON.parse(JSON.stringify(initialPoints)), true); // Use _updateAndNotify to set initial points

    canvas.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('mousemove', handleDocumentMouseMove_Editor);
    document.addEventListener('mouseup', handleDocumentMouseUp_Editor);
    canvas.addEventListener('mousemove', handleCanvasMouseMoveForCursor_Editor);
    canvasContainer.addEventListener('keydown', handleContainerKeyDown_Editor);

    requestAnimationFrame(redraw); // Initial draw

    const instanceApi = {
        setPoints: (newPoints, suppressNotify = false) => { _updateAndNotify(newPoints, !suppressNotify); },
        getPoints: () => JSON.parse(JSON.stringify(editorCurrentPoints)),
        redraw: () => requestAnimationFrame(redraw),
        destroy: () => { liveCurveEditors.delete(instanceApi); canvas.removeEventListener('mousedown', handleMouseDown); document.removeEventListener('mousemove', handleDocumentMouseMove_Editor); document.removeEventListener('mouseup', handleDocumentMouseUp_Editor); canvas.removeEventListener('mousemove', handleCanvasMouseMoveForCursor_Editor); canvasContainer.removeEventListener('keydown', handleContainerKeyDown_Editor); if (instanceApi.resizeObserver) instanceApi.resizeObserver.disconnect(); if (canvasContainer.parentNode) canvasContainer.parentNode.removeChild(canvasContainer); },
        getElement: () => canvasContainer
    };
    
    liveCurveEditors.add(instanceApi);
    if (typeof ResizeObserver !== 'undefined') { const resizeObserver = new ResizeObserver(() => requestAnimationFrame(redraw)); resizeObserver.observe(canvasContainer); instanceApi.resizeObserver = resizeObserver; }

    return instanceApi;
}

