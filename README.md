# Node-Synth

A browser-based, node-graph synthesizer that works like a patch-cable modular. Drag nodes from the palette and
wire outputs to inputs. **Every wire carries the same thing: a number updated every audio sample.** An LFO, a
sequencer gate, a maths result and an oscillator are all just signals, so anything plugs into anything: an LFO
straight into Audio Out, an oscillator into a filter's cutoff, audio into a logic gate, a node into itself.

## Running locally
ES modules and AudioWorklets need to be served over HTTP (not opened as `file://`):

```
python3 -m http.server 8000
```

Then open http://localhost:8000. Browsers start audio only after a click or key press; patches still evaluate
(values show on nodes) before that.

## How it works: one per-sample engine
`js/dsp/engine.worklet.js` is the whole simulation. It runs in an AudioWorklet and, for every sample:

1. runs the nodes in dependency order (sources before the nodes that read them);
2. gives each input the value on its wire. Several wires into one input are **summed**; an unwired input uses
   the node's slider value, smoothed for audio parameters so moves don't click;
3. reads a wire that closes a loop from the previous sample, so **feedback works** (one-sample delay);
4. sends Audio Out's L/R to the master bus, which removes DC and soft-limits above −1 dB.

About 60 times a second it posts **telemetry** to the page: every output's current value, a 240 Hz series for
plots, and small per-node reports (scope buffers, recorder overviews). `js/engineClient.js` is the page side:
it sends the patch and setting changes, and receives the telemetry. Sliders on wired inputs show the value
arriving on the wire (dashed outline).

Port colours are hints only: purple = audio, yellow = control, blue = gate/trigger (high when ≥ 0.5),
grey = anything.

**Vectors** (orange square ports, thick wires) carry a list of up to 32 floats in one wire. A plain wire into a
vector input arrives as a 1-item vector; several vector wires into one input are summed item by item; a vector
into an ordinary input carries its first item. Float → Vector packs values, Vector → Float unpacks them (its
outputs follow the incoming length), the Keyboard's **Keys** output has one item per key (its frequency while
held, else 0), Vector → Colour shows three items as a colour (RGB / RGB 255 / HSL / HSV / OKLCH) or one value as a grey (B/W), and the
Value Display lists a vector's items.

## Nodes
| Group | Nodes |
|---|---|
| Sources | Oscillator (PolyBLEP saw/square + pulse width, PolyBLAMP triangle, sine; FM, sync), Noise (white/pink/brown), Harmonic Synth (16-partial additive, drawn with a curve), LFO (6 shapes, 0..1 and ±1 outputs, up to audio rate), Keyboard (computer keys, Z/X octave), Button (a red / green square; toggle or momentary), Slider (fader with range, step, log taper, ↔/↕), Number / Note |
| Control & Time | Envelope (ADSR with a draggable graph, gate/trigger modes, exponential/linear/smooth curves, click-free retrigger), Beat Sequencer, Random Walk, Sample & Hold, Counter (counts gates; Reset, optional Wrap for step sequencing), Glide / Slew, Envelope Follower, Change → Gate, Loop Recorder (full-rate, 60 s) |
| Math & Logic | Math (incl. MUL as ring-mod/VCA, comparisons), Map Range, Quantize (step or musical scale), Piano Key → Freq, Logic Gate, Latch, Switch, Float → Vector, Vector → Float |
| Effects | Filter (zero-delay-feedback state-variable: LP/HP/BP/notch, resonance, drive), 3-band EQ (RBJ biquads), Delay (stereo, ping-pong, damping, tape-style time changes), Reverb (Dattorro plate), Chorus / Flanger, Distortion (anti-aliased tanh / hard clip / wavefolder / tube), Compressor (soft knee, sidechain, GR output), Bitcrusher |
| Mix & Output | VCA, Mixer (4 ch), Panner (equal power), Audio Out (stereo, scope, spectrum, meter), Value Display, Vector → Colour, Graph Plotter |
| Flow & Routing | Send / Receive (wireless, audio too), Selector (N → 1), Router (1 → N) |

**Button** and **Slider** are chromeless controls for playing a patch: the node is the control. The Button is a
plain rounded square like the Colour node: red when off, green when on, its name floating underneath (drag the
Slider by its frame or label; the corner grip resizes either). Hover and click **⋯** for settings: the Button's name, Toggle /
Momentary and On / Off output values; the Slider's name, start / end, step, reset value, linear / log taper and
direction. Sliders: click or drag the track (Shift = fine), scroll to nudge, double-click to reset; arrow keys
when focused. A focused Button presses with Space / Enter.

Stereo effects take **In L** and optional **In R** (R follows L when unwired) and give **Out L / Out R**.
Hover a palette entry for a description of each node.

## Adding a node
A node is a **kernel** (DSP, in `js/dsp/engine.worklet.js`) plus a **UI definition** (in `js/nodes/*.js`,
listed in `js/nodeDefinitions.js`). The kernel:

```js
K('my_gain', {
    ins: ['in', 'gain'], outs: ['out'],      // port keys
    smooth: ['gain'],                        // unwired slider values to de-zipper
    defaults: { gain: 1 },
    init: (nd, c) => ({}),                   // per-node state: numbers / typed arrays (snapshotted for the timeline)
    tick(st, i, o, nd, c) { o[0] = i[0] * i[1]; },   // one sample: inputs i[], outputs o[]
});
```

For vector ports list keys in `vecIns` / `vecOuts` (vector outputs last in `outs`): read `nd.vi[j]` and write
`vecWrite(nd.vo[k], values, n)`; views are `[length, v0, v1, ...]`.

Use `rnd(st)` (seeded per node and per run) instead of `Math.random()` so runs replay identically.
`nd.p` holds the node's settings (selects, toggles); list the ones that matter in `params`. The UI, with
`defineNode` from `js/nodes/kit.js`:

```js
export const my_gain = defineNode({
    title: 'My Gain', category: NODE_CATEGORIES.MIX, dsp: 'my_gain',
    outputs: [{ key: 'out', name: 'Out', type: 'signal' }],
    inputs:  [{ key: 'in', name: 'In', type: 'signal', multi: true }],          // ports without a control
    params:  [{ key: 'gain', label: 'Gain', min: 0, max: 4, default: 1 }],      // slider + input port
    options: [{ key: 'mode', label: 'Mode', kind: 'select', options: ['A', 'B'], default: 'A' }],
});
```

Port keys must match the kernel's `ins` / `outs`. Optional hooks: `header`/`build` (custom UI),
`onTelemetry(node, tels)`, `display(node)`, `onState`, `onTheme`. Read live values with `out(node, key)` or
`eff(node, key)` (the wired value, else the slider's). Add `log: true` to frequency/time sliders.
Run `node tests/dsp/engine.test.mjs` to unit-test kernels.

## Simulation transport & timeline (Blender-style)
The engine owns simulation time; `js/transport.js` mirrors it and `js/transportBar.js` draws the timeline.

- **Play / Pause** (Space). The engine keeps running while paused, but outputs silence and doesn't advance
  time; editing while paused still shows the new values on the nodes.
- **Record on / off** (the **● Rec** button, or **R**; remembered). On: Play advances the timeline and caches
  it, as described below (status REC). Off: Play just runs the patch live (sound, values, plots) without
  moving the timeline or caching anything (status LIVE); Pause still works. The Graph Plotter keeps a
  separate live history. Turning Record back on continues recording from the live state, and drops whatever
  had been cached after the playhead.
- **Scale**: the ruler spans 0 → the furthest time simulated so far (at least 5 s). It stretches as a run goes
  further and is kept when you rewind. Only **Reset** shrinks it.
- **Cache**: while running at the front, the engine snapshots every node's state (every 0.1 s, thinned to stay
  within a memory budget). Scrubbing restores the nearest snapshot and re-simulates silently to the exact
  sample. ←/→ step 1/60 s (→ past the end simulates), Home/End jump to start/end.
- **Navigating**: click the track to jump, drag the ruler or playhead to scrub. Pinch, Ctrl+wheel or the wheel
  zooms; drag, middle-mouse or Shift+wheel pans; double-click or **Fit** shows the whole run.
- **Replay**: Play at an earlier point re-simulates (status REPLAY). Runs are deterministic, so it plays the
  same as before, then continues live past the end.
- **Edits invalidate the future**: changing a setting or the wiring behind the end discards what was simulated
  after now (grey dotted "stale" span; the scale is kept).
- **Reset** returns to t = 0: every node restarts, random nodes reseed, the cache and scale are cleared.
  Settings are kept.
- **Offsets** (LFO phase, Random Walk start, Sequencer start step) set where a node starts at t = 0.

## Designs and themes
The bottom of the palette has a **Design** switch with two looks. Your choice and each design's options are
remembered.
- **Studio** (default, `studio.css`): every node is a small device, inspired by analogue gear, tape, Teenage
  Engineering and Apple. Bodies are softly rounded with no outline. Labels are quiet, uppercase and mono, with a
  category "LED". Anything a node can show (graphs, scopes, values, the sequencer pads) sits on a black **screen**.
  Audio wires and ports are ink. Control values are blue, vectors yellow, and gates turn green while high. One bold
  **accent** marks what's live: the playhead, the firing step, a held key, the selection.
  - Ports are patch-bay jacks.
  - The Slider is a tape-machine fader with a tick ruler. The Button is its sibling: the same body and label,
    holding one chunky recorder key whose round cap has a status dot (red when off, green when on). The key sits
    pressed in while on. Classic keeps the plain red/green square.
  - The Keyboard has Teenage-Engineering-style keys.
  - The transport is a recorder: chunky keys, tape reels that turn while it plays, a big timer, a speaker grille,
    and the timeline as a screen strip.
  - The Loop Recorder is a cassette whose reels turn while it rolls.
  Options: **Body** (Light, an aluminium device with black screens; or Dark), **Accent** (orange, red, yellow, green,
  blue) and **Numbers**. The Numbers option picks either a classic seven-segment read-out (white on black, with
  faintly lit unused segments, drawn as SVG by `js/sevenSegment.js`) or light sans, for the Value Display and the
  Counter. The transport timer is always sans. Everything follows
  one grid: a 4 px unit, 8/12/16 spacing, 28 px controls, 10 px screen corners and 16 px body corners.
- **Classic**: the original look, with its themes (Monokai, Midnight, Daylight, Dracula, Nord, Solarized Dark,
  Synthwave, Paper).

How it works: the design is a set of attributes on `<html>`: `data-skin` (studio | classic), `data-theme`,
`data-accent` and `data-numerals`. They're applied before the first paint and switched by `js/theme.js`. Classic
is `style.css` alone. Every Studio rule lives in `studio.css`, scoped to `html[data-skin="studio"]`, so removing
that one `<link>` from `index.html` removes Studio entirely. Colours are CSS custom properties. Canvas code reads
them through `MONOKAI` in `js/config.js` (refreshed on every switch) and draws with the `--screen-*` tokens, which
equal the theme's own colours in Classic.

## Zip ties (tidying large networks)
Bundle wires into movable straps, inspired by [Node Zip Ties for Blender](https://github.com/danielmoreink/Zip-ties-for-Blender):

| Action | How |
|---|---|
| Tie wires | Hold **Z** and drag a line across 2+ wires |
| Remove a tie | Hold **Z** and drag across its strap, double-click it, or select it and press **X** / Delete |
| Move | Drag the strap; ties also travel with a dragged selection containing both ends of their wires |
| Select | Click; Shift/Ctrl/Cmd-click toggles; Escape deselects |
| Rotate / spacing | **R** / Shift+R rotates to the next exact 15° (Alt: 5°); **S** / Shift+S widens / narrows |
| Align | Dragged straps snap to nodes and other straps (Alt: free); with 2+ ties selected the align bar aligns / spaces them like nodes (same shortcuts) |
| Perfect angles | **Q** snaps to the nearest 45° (Shift+Q: 15°); hold **Shift** while drawing a tie to snap it; the right-click menu has horizontal / vertical / diagonal buttons and an exact-degrees field. A selected tie shows its angle. Snapping never reverses the wire order. |
| Name, colour | Right-click the strap |

## Node groups (custom nodes, Blender-style)
A group packs several nodes into one reusable custom node, like a function. Change what's inside a group and every
group node that uses it changes.
- **Ctrl+G** (Make Group) moves the selected nodes into a new group (named "NodeGroup", "NodeGroup.001", …) and puts
  one group node in their place. Wires that crossed the selection become the group's sockets. An input socket copies
  the slider it feeds: its name, range and current value.
- **Tab** (or ⤵ on the group node, or double-click its title) opens the group for editing; Tab again goes back up,
  and **Ctrl+Tab** always goes back. Breadcrumbs at the top left show where you are (Project › Group › …); click
  one to jump up. While you're editing, the nodes inside show live values for the group node you opened.
- Inside, **Group Input** and **Group Output** stand for the group node's inputs and outputs. Drag a wire to their
  hollow socket to add a socket.
- The **Group panel**, shown while editing, holds the group's name and description and its sockets. You can rename
  a socket, change its type (float, signal, boolean, vector, generic), set default / min / max, reorder it (↑ ↓) or
  remove it (×). A float input shows as a slider on the group node, and the slider's value is used whenever nothing
  is wired to that input.
- **Ctrl+Alt+G** (Ungroup) puts a group node's contents back in its place, keeping the wiring and its slider values.
- The group node's **⋯** menu offers: rename, edit, ungroup, **make single-user copy** (a separate copy of the
  group, so this node can change on its own), or switch to another group. Sockets are matched by name. A number on
  the title shows how many group nodes share the group.
- Groups can contain groups, but never themselves.
- **Library:** every group is a file, `Groups/<name>.nsgroup` (JSON), in the projects folder, so all projects in
  that folder share it. The palette's **Groups** section lists them: drag one onto the workspace, or × to delete an
  unused one.
- Each project file also embeds the groups it uses. A project copied to another folder, or opened without its
  library, still works, and its groups are added to that folder's library.
- Under the hood, the audio engine runs the project flattened. Each group node becomes its own copy of the group's
  contents, with ids prefixed by the group node's id (`node-7/node-3`), and wires traced through the sockets. Node
  ids are kept when you enter or leave a group, so running sounds, counters and recordings carry on uninterrupted.

## Saving projects (a folder on your computer)
No cloud and no account. Like an Obsidian vault, you pick a folder once, and every project is a plain file in it.
- **Choose projects folder** at the top of the palette. The site remembers the folder: only the browser's permission
  handle is kept, in this browser's IndexedDB. On your next visit, one click (**Reconnect**) lets the site use it
  again, and the last project reopens.
- Each project is `<name>.nsynth`, readable JSON. You can back these files up, sync them with your own tools
  (Dropbox, git, Syncthing…), or share them by hand.
- An open project **autosaves** about a second after each change. The dot next to the name shows the state:
  green means saved, yellow means unsaved.
- **Ctrl/Cmd+S** saves; on an Untitled patch it asks for a name. **Ctrl/Cmd+O** (or ▾) lists the folder's projects,
  with search, Save as, New project and Change folder. Click the project name to rename its file.
- **New project** (and a first visit) opens a small starter synth: Keyboard → Oscillator → Filter → VCA → Audio Out,
  with an Envelope on the VCA gated by the keyboard. Press Play, then the A–L keys. Change it in `js/defaultProject.js`.
  Until you edit it, it doesn't count as unsaved work.
- **Clear Workspace** empties the canvas into a fresh Untitled patch. Like New project, it leaves the open project's
  file untouched.
- Folder access needs a Chromium browser (Chrome, Edge, Opera, Arc, Brave). In Firefox and Safari the bar offers
  **Open file…** and **Download** instead.
- File format v2: `{ format: 'node-synth', version: 2, savedAt, view, transport: { record }, nodes: [{ id, type, x, y,
  ...state }], connections: [{ from: [nodeIndex, portKey], to: [nodeIndex, portKey], route: [tieIndex…] }],
  ties: [{ x, y, angle, home, spacing, name, color, wires: [connectionIndex…] }], groups: [definitions] }` (v1 files,
  without ids or groups, still open). Unknown node types are skipped
  on load, and the app says which ones.

## Selecting, moving, wiring
Click a node to select it; Shift/Ctrl/Cmd-click adds; Ctrl/Cmd+A selects all; drag to move the selection.
Drag an unconnected node over a wire (it highlights) and drop it to insert the node: A → B becomes
A → node → B, using the node's matching audio/control ports (hold **Alt** to skip).
While dragging, nodes snap to the edges and centres of nearby nodes (a guide line shows the match; hold
**Alt** to drag freely). With 2+ nodes selected, a toolbar at the top aligns left / centre / right /
top / middle / bottom, or spaces 3+ nodes evenly (Alt+Shift+←/→/↑/↓ align edges, Alt+Shift+H / V space evenly).
Copy/paste (Ctrl/Cmd+C, V) keeps the wires between the copied nodes; wires to nodes outside the selection
are not copied.
Hover a wire to highlight it, click to select it, Delete removes it. Dropping a wire on a connected input
replaces the old wire (Mixer and effect inputs accept several, which are summed).
Wires and zip ties scale with zoom like everything else: same thickness and curve shape relative to the nodes at
any zoom level.

**Box select:** Shift+drag on empty space draws a box. The nodes and zip ties it touches are added to the
selection. Dragging any selected node, or a selected zip tie, moves everything selected together. A plain drag on
empty space still pans, and a plain click clears the selection.

**Collapse (like Blender's):** the ▾ button at the top left of a node collapses it to a compact form, and ▸ expands
it again. With several nodes selected, the button collapses or expands them all. A collapsed node keeps its
graphics (the filter/EQ curve, envelope, scope, wave icon, Value and Counter read-outs, keyboard, sequencer grid,
plotter and cassette), and keeps the same width so they don't shrink. Controls, labels and unwired ports are
hidden. Wired ports stay as thin rails on the edges, so every wire still lands on its port; hover one to see its
name. Drop a wire anywhere on a collapsed node's body and it connects to a free port of the same type. A node with
no graphics shrinks to its title. Collapsed state is saved with the project, groups and copy/paste.

## Deploying (cache-busting)
`index.html` loads every module (including `js/nodes/` and the worklet) through an import map with content
hashes. **After changing anything in `js/` or `style.css`, run before committing:**

```
python3 tools/stamp_versions.py
```

The palette footer shows the build id so you can confirm which version a browser runs.

## Layout
- `js/dsp/engine.worklet.js`: the engine (graph, per-sample loop, transport/snapshots, all DSP kernels)
- `js/engineClient.js`: page ↔ engine bridge; `js/transport.js`, `js/transportBar.js`: timeline
- `js/nodes/*.js`: node UIs (`kit.js` = `defineNode` + helpers); `js/nodeDefinitions.js`: palette order
- `js/Node.js`, `js/nodeManager.js`, `js/connectionManager.js`, `js/zipTies.js`: patch editing
- `js/uiBuilder.js`: sliders, selects, curve editor
- `js/projects.js`: project files, folder access, autosave; `js/projectBar.js`: the palette's project bar; `js/defaultProject.js`: the starter patch
- `studio.css`: the Studio design (only applies with `<html data-skin="studio">`)
- `js/groups.js`: node groups: the library, make/ungroup/edit, sockets, flattening for the engine, Groups/ files

## Tests
- `node tests/dsp/engine.test.mjs`: engine unit tests (aliasing, filter/EQ response vs analytic, feedback, envelope,
  sequencer timing, delay/reverb/compressor/distortion behaviour, deterministic seek, snapshot budget, speed).
- Headless Chrome (`python3 -I tests/<name>.py .`): `smoke` (every node; LFO → Audio Out; a full effects chain),
  `transport_test` (wires, sync, sample-exact rewind, replay, edit invalidation, keys, reset, scale),
  `plot_test`, `seq_test`, `flow_test` (wireless, selector/router, wire replacement, self-feedback),
  `fuzz` (every control of every node while playing), `perf`, `zoom_test`, `zip_test`, `group_drag_test`,
  `theme_switch_test`, `vector_test`, `align_test`, `controls_test`, `groups_test` (make/edit/ungroup/nest, sockets, the Groups/ library), `width_test` (nodes keep their width as values change, 1x and 2x density), `design_test` (Studio/Classic switch and options), `collapse_select_test` (collapsing, box select, moving a selection), `projects_test` (uses the origin-private file system as the folder; also checks the starter patch). The harness loads `index.html?blank`, which skips the starter patch; `shot_engine . out [theme]` screenshots a demo patch.
