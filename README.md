# Node-Synth

A browser-based, node-graph logic & audio synthesizer. Drag nodes from the palette, wire outputs to inputs, and build logic circuits, modulation chains and Web Audio patches.

## Running locally
ES modules and AudioWorklets need to be served over HTTP (not opened as `file://`):

```
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Layout
- `index.html`, `style.css` – page shell and styles
- `js/main.js` – startup, palette, module wiring
- `js/nodeDefinitions.js` – every node type (UI, handles, evaluate/animate hooks)
- `js/Node.js`, `js/nodeFactory.js`, `js/nodeManager.js` – node instances
- `js/connectionManager.js`, `js/evaluationEngine.js` – wiring and value propagation
- `js/audioManager.js`, `js/audio-worklet-processors.js` – Web Audio context and custom processors

## Adding a node
Each node type is an entry in `nodeDefinitions` (`js/nodeDefinitions.js`). Conventions:

- **Inputs with a slider/button** (`paramKey` on the handle) need their connection dot created in `buildUI`.
  Use the shared helpers from `js/uiBuilder.js`:
  - `createParamPillRow(node, contentEl, label, paramKey, value, min, max, step, precision)` → slider row with a dot
  - `createParamButtonRow(node, contentEl, paramKey, textFn, onClick)` → button row with a dot
  - `createControlRow(contentEl, label, control)` → label + control row with no dot (returns the control; the row is `control.parentElement`)
- **Plain inputs** (no `paramKey`) get their dot and label created automatically.
- **Audio (signal) inputs** declare where incoming audio connects with `audioTarget`, naming a property on the node instance:
  `{ name: 'Signal', dataType: DATA_TYPE_SIGNAL, audioTarget: 'gainNode' }`. Signal *outputs* use `node.audioNode`.
  Nothing in `connectionManager.js` needs editing.

## Tests
`tests/` has headless-Chrome checks (Python + Playwright):
`python3 tests/smoke.py .` (create/wire/copy/delete every node), `tests/fuzz.py .` (operate every control,
verify audio reaches Audio Out for each audio node), `tests/perf.py .`, `tests/shot.py . out.png type1,type2`.
