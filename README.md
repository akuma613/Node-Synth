# Node-Synth

A browser-based, node-graph logic & audio synthesizer. Drag nodes from the palette, wire outputs to inputs, and build logic circuits, modulation chains and Web Audio patches.

## Running locally
ES modules and AudioWorklets need to be served over HTTP (not opened as `file://`):

```
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Themes
Pick a theme at the bottom of the node palette (Monokai, Midnight, Daylight); the choice is remembered.
All colours are role-based CSS custom properties defined per theme at the top of `style.css`
(`--bg`, `--surface`, `--control`, `--text`, `--accent`, `--type-float`, `--cat-signal`, ...).
To add a theme, copy one `:root[data-theme="..."]` block, change the values, and add it to `THEMES`
in `js/theme.js`. Canvas drawing reads the same tokens through `MONOKAI` in `js/config.js` (refreshed
on every switch), so use `MONOKAI.X` at draw time, or `var(--token)` in inline styles, never hex values.
Nodes with canvases that only redraw on demand can define `onThemeChange(node)`.

## Deploying (cache-busting)
GitHub Pages lets browsers cache files for ~10 minutes, which can mix old and new modules right after a
deploy. `index.html` therefore loads everything through an import map with content hashes. **After changing
anything in `js/` or `style.css`, run this before committing:**

```
python3 tools/stamp_versions.py
```

The palette footer shows the build id (`build xxxxxxxx`) so you can confirm which version a browser is running.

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

## Simulation transport & timeline (Blender-style)
The timeline docked at the bottom of the workspace controls one simulation clock (`js/transport.js`, UI in `js/transportBar.js`):

- **Play / Pause** (Space). Time-based nodes only advance while playing; audio only runs while playing.
- **Fixed-rate simulation**: the simulation steps at exactly 120 Hz (`SIM_STEP` in `transport.js`), running several
  steps per display frame when frames are slow. Recorded data is evenly sampled and runs are reproducible
  regardless of the machine's frame rate.
- **Scale**: the ruler spans 0 → the furthest time simulated so far (at least 5 s). It stretches as a run goes
  further and is kept when you rewind. Only **Reset** shrinks it.
- **Cache**: every live frame is recorded (purple bar). ←/→ step one frame, Home/End (or Shift+←/→) jump to start/end.
- **Navigating the timeline**: click in the track to jump; drag on the ruler or the playhead to scrub.
  Pinch (trackpad or touch), Ctrl+wheel or the mouse wheel zooms around the pointer; drag in the track,
  middle-mouse drag, horizontal swipe or Shift+wheel pans. Double-click or **Fit** shows the whole run again.
  While zoomed in, the view follows the playhead during playback; a yellow strip shows where you are.
- **Replay**: pressing Play at an earlier point replays the recorded run (status REPLAY, blue playhead), then
  continues simulating live (status LIVE, green playhead) once it passes the end of the cache.
- **Edits invalidate the future**: changing a control, wiring, or adding/removing nodes while behind the end of
  the cache discards the cache after the current time (shown as a grey dotted "stale" span; the scale is kept)
  and simulation continues live from there.
- **Reset** returns to t = 0: time-varying values go back to their starting values (random nodes roll new
  values), the cache and scale are cleared. Settings you changed are kept.
- **Offset** (LFO: fraction of a cycle; Random Value: fraction of a beat; Beat Sequencer: steps) sets where a
  node starts when Play begins from Reset, so nodes run in sync unless deliberately offset.

User-facing controls report edits through `notifyUserEdit()` (`js/editEvents.js`); the uiBuilder helpers
already do this. Custom controls in a node should call it too.

Making a node time-based (fields on its definition):
```js
timeBased: true,                       // onAnimate(node, simTime, dt) runs only while playing, once per 1/120 s step
timeState: ['phase', 'outputValue'],   // values that change over time: recorded, restored on scrub, reset to defaultState on Reset
onTransportReset(node) { ... },        // optional extra work on Reset (apply offset, roll new random values)
```
Use `getSimTime()` from `transport.js` for "now" outside `onAnimate`. Integrate with `dt`
(e.g. `phase += rate * dt`) rather than reading wall-clock time, so runs are reproducible.

## Zip ties (tidying large networks)
Bundle wires into movable straps, inspired by [Node Zip Ties for Blender](https://github.com/danielmoreink/Zip-ties-for-Blender):

| Action | How |
|---|---|
| Tie wires | Hold **Z** and drag a line across 2+ wires (the strap appears along your line) |
| Remove a tie | Hold **Z** and drag across its strap, double-click it, or select it and press **X** / Delete |
| Move | Drag the strap (selected ties move together); ties also travel with a dragged node selection that contains both ends of their wires |
| Select | Click; Shift/Ctrl/Cmd-click toggles; Escape deselects |
| Rotate / spacing | **R** / Shift+R rotates 15° (Alt: 5°); **S** / Shift+S widens / narrows |
| Name, colour | Right-click the strap |

Ties are purely visual: connections and values are unchanged. Deleting a wire removes it from its ties;
a tie with no wires left disappears. Copy/paste does not copy ties.

## Flow & Routing nodes
- **Send / Receive**: wireless links by channel name (case-insensitive). Carries values (Value) and audio
  (Signal) to every Receive on the same channel; status lines show the link. Several Sends on one channel:
  the first is used and the others are flagged.
- **Selector (N → 1)**: outputs the input chosen by Index (2–8 inputs, active input highlighted).
- **Router (1 → N)**: sends the input to the output chosen by Index; the other outputs give 0.

## Selecting and moving nodes
Click a node to select it; Shift-, Ctrl- or Cmd-click adds/removes nodes; Ctrl/Cmd+A selects all.
Drag any selected node to move the whole selection together (it keeps its shape at the workspace edge).
A click without dragging on a node in the selection selects just that node.

## Wires
Hover a wire to highlight it, click to select it (orange), then press Delete/Backspace to remove it.
Escape or clicking elsewhere deselects. Dropping a wire onto an input that is already connected replaces the old
wire (inputs that accept several wires, like Signal Adder, add instead); outputs can always feed many inputs.

## Tests
`tests/` has headless-Chrome checks (Python + Playwright):
`python3 tests/smoke.py .` (create/wire/copy/delete every node), `tests/fuzz.py .` (operate every control,
verify audio reaches Audio Out for each audio node), `tests/perf.py .`, `tests/shot.py . out.png type1,type2`,
`tests/transport_test.py .` (wire selection, sync/offsets, pause, rewind accuracy, reset),
`tests/timeline_test.py .` (scale growth/preservation, replay exactness, edit invalidation, scrubbing, keys),
`tests/zoom_test.py .` (pinch/wheel zoom, drag/swipe/middle-mouse pan, touch pinch, follow, fit),
`tests/zip_test.py .` (zip ties), `tests/flow_test.py .` (Send/Receive, Selector, Router).
