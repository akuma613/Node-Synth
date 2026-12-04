import { DATA_TYPE_BOOLEAN, DATA_TYPE_FLOAT, DATA_TYPE_SIGNAL, DATA_TYPE_GENERIC, MONOKAI } from './config.js'; // <-- ADDED DATA_TYPE_GENERIC HERE

let tooltipElement = null;

export function initializeTooltip(element) {
    tooltipElement = element;
}

export function showTooltip(handle, x, y) {
    if (!tooltipElement || !handle || !handle.element) return;

    let valueText = "N/A";
    const handleName = (handle.element.dataset && handle.element.dataset.name) ? handle.element.dataset.name : handle.dataType;
    const handleValue = handle.value;

    if (Array.isArray(handleValue)) {
        const items = handleValue.map(v => parseFloat(v.toPrecision(4)));
        valueText = `[${items.slice(0, 12).join(', ')}${items.length > 12 ? ', …' : ''}] (${items.length})`;
    } else if (handleValue !== undefined) {
        if ((handle.dataType === DATA_TYPE_FLOAT || handle.dataType === DATA_TYPE_SIGNAL) && typeof handleValue === 'number') {
            valueText = parseFloat(handleValue.toPrecision(4)).toString();
        } else if (handle.dataType === DATA_TYPE_BOOLEAN || (handle.dataType === DATA_TYPE_GENERIC && (typeof handleValue === 'boolean' || handleValue === 0 || handleValue === 1 ))) { // Correct check for generic boolean
            valueText = (handleValue === 1 || handleValue === true) ? "1" : "0";
        } else if (isNaN(handleValue) && typeof handleValue === 'number') {
            valueText = "NaN";
        } else if (handle.dataType === DATA_TYPE_SIGNAL && handleValue === undefined && handle.type === 'output') {
            valueText = "Active Signal";
        } else {
            valueText = String(handleValue);
        }
    } else if (handle.dataType === DATA_TYPE_SIGNAL && handle.type === 'output') {
        valueText = "Active Signal";
    } else if (handle.type === 'input' && handle.dataType !== DATA_TYPE_SIGNAL && handleValue === undefined) {
        valueText = "N/A";
    } else if (isNaN(handleValue) && typeof handleValue === 'number') {
        valueText = "NaN";
    }


    tooltipElement.textContent = `${handleName}: ${valueText}`;
    tooltipElement.style.left = `${x + 15}px`;
    tooltipElement.style.top = `${y + 15}px`;
    tooltipElement.style.display = 'block';
    if (tooltipElement.dataset) { // Check if dataset exists
        tooltipElement.dataset.forHandle = handle.id;
    }
}

export function hideTooltip() {
    if (!tooltipElement) return;
    tooltipElement.style.display = 'none';
    if (tooltipElement.dataset) {
      tooltipElement.dataset.forHandle = '';
    }
}

export function updateTooltipPosition(x, y, forHandleId) {
    if (tooltipElement && tooltipElement.style.display === 'block' && 
        tooltipElement.dataset && tooltipElement.dataset.forHandle === forHandleId) {
        tooltipElement.style.left = `${x + 15}px`;
        tooltipElement.style.top = `${y + 15}px`;
    }
}