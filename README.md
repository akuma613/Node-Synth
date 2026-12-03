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
