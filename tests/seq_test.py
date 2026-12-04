"""Beat Sequencer: painting, layout, timing on the engine, rows/steps, copy/paste.
Usage: python3 -I tests/seq_test.py <repo>"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import open_app, errors

repo = sys.argv[1]
fails = []
def check(name, ok, detail=''):
    print(('PASS  ' if ok else 'FAIL  ') + name + (f'  {detail}' if detail else ''))
    if not ok: fails.append(name)

with open_app(repo, viewport=(1500, 900)) as (pg, logs):
    pg.evaluate("""() => {
        window.seq = T.add('beat_sequencer', 300, 40); seq.updateState({ steps: 8 });
        window.cellXY = (r, c) => { const e = seq.internalElements.gridCells[r][c].getBoundingClientRect(); return { x: e.left + e.width / 2, y: e.top + e.height / 2 }; };
        window.row = r => seq.state.gridData[r].slice(0, seq.state.steps); }""")
    pg.wait_for_timeout(100)
    pos0 = pg.evaluate("[seq.x, seq.y]")
    a = pg.evaluate("cellXY(1, 1)"); z = pg.evaluate("cellXY(1, 4)")
    pg.mouse.move(a['x'], a['y']); pg.mouse.down(); pg.mouse.move(z['x'], z['y'], steps=10); pg.mouse.up()
    check('click-drag paints a run of cells', pg.evaluate("row(1)") == [False, True, True, True, True, False, False, False], str(pg.evaluate("row(1)")))
    check('painting does not move the node', pg.evaluate("[seq.x, seq.y]") == pos0)
    a = pg.evaluate("cellXY(1, 2)"); z = pg.evaluate("cellXY(1, 3)")
    pg.mouse.move(a['x'], a['y']); pg.mouse.down(); pg.mouse.move(z['x'], z['y'], steps=5); pg.mouse.up()
    check('dragging from a lit cell erases', pg.evaluate("row(1)") == [False, True, False, False, True, False, False, False], str(pg.evaluate("row(1)")))
    a = pg.evaluate("cellXY(0, 0)"); pg.mouse.click(a['x'], a['y'])
    check('single click toggles one cell', pg.evaluate("row(0)")[0] is True)
    al = pg.evaluate("""(() => { const out = []; for (let i = 0; i < seq.state.rows; i++) {
        const cy = (r => (r.top + r.bottom) / 2)(seq.internalElements.gridCells[i][0].getBoundingClientRect());
        const ih = seq.inputs.find(h => h.key === 'rowVal_' + i).element.getBoundingClientRect();
        const oh = seq.outputs.find(h => h.key === 'row' + i).element.getBoundingClientRect();
        out.push([Math.abs((ih.top + ih.bottom) / 2 - cy), Math.abs((oh.top + oh.bottom) / 2 - cy)]); } return out; })()""")
    check("each row's input and output dots line up with its cells", max(max(x) for x in al) < 1.5, str(al))
    edges = pg.evaluate("""(() => { const n = seq.element.getBoundingClientRect(); const ih = seq.inputs.find(h => h.key === 'rowVal_0').element.getBoundingClientRect(); const oh = seq.outputs.find(h => h.key === 'row0').element.getBoundingClientRect();
        return [ (ih.left + ih.right) / 2 - n.left, n.right - (oh.left + oh.right) / 2 ]; })()""")
    check('row dots sit on the node edges', all(abs(e) < 2 for e in edges), str(edges))

    # timing: every telemetry frame, row 1's output is 1 exactly on its lit steps (1 and 4)
    vals = pg.evaluate("""async () => { window.o = T.add('output', 900, 300); T.link(seq, 'row1', o, 'in');
        T.reset(); await T.settle(150); const seen = [];
        const off = T.M.engineClient.onTelemetry(m => { if (m.mode === 'playing') seen.push([T.out(seq, 'step'), T.out(seq, 'row1'), m.n]); });
        T.play(); await new Promise(r => setTimeout(r, 1300)); T.pause(); off(); return seen; }""")
    ok = all((v == 1) == (s in (1, 4)) for s, v, n in vals)
    check('row 2 output is high exactly on its lit steps (2 and 5)', ok and any(v == 1 for s, v, n in vals) and len(vals) > 40, str(vals[:8]))
    sr = pg.evaluate("T.M.engineClient.getLatest().sr")
    exact = all(s == int(((n - 1) / sr) / (60 / 120 / 4)) % 8 for s, v, n in vals)
    check('steps advance on exact 16th notes at 120 BPM (sample-accurate)', exact, str([(s, n) for s, v, n in vals[:5]]))
    pg.wait_for_timeout(200)
    check('playhead highlights the current column', pg.evaluate("[...seq.element.querySelectorAll('.seq-step-label.playhead')].length") == 1)
    pg.evaluate("seq.updateState({ rowVal_1: 0.4 })")
    check('row value pill syncs from state', pg.evaluate("seq.internalElements.rowPills[1].querySelector('.pill-slider-value').textContent") == '0.40')
    pg.evaluate("seq.updateState({ rows: 1 })"); pg.wait_for_timeout(50)
    check('fewer rows hides lines and removes wires from hidden rows', pg.evaluate("seq.internalElements.rowLines.filter(l => l.style.display !== 'none').length") == 1 and pg.evaluate("T.M.connectionManager.connections.length") == 0)
    pg.click(f"#{pg.evaluate('seq.id')} .seq-dims .count-row:first-child .plotter-stepper button:last-child")
    check('Rows + button adds a row', pg.evaluate("seq.state.rows") == 2 and pg.evaluate("seq.element.querySelector('.seq-dims .plotter-count').textContent") == '2')
    w8 = pg.evaluate("seq.element.offsetWidth")
    pg.evaluate("seq.updateState({ steps: 16 })"); pg.wait_for_timeout(50)
    check('more steps widens the node and the grid', pg.evaluate("seq.element.offsetWidth") > w8 and pg.evaluate("seq.internalElements.gridCells[0].length") == 16)
    check('pattern kept when steps change', pg.evaluate("row(1).slice(0, 8)") == [False, True, False, False, True, False, False, False])
    # Run input wired to a toggle stops the sequencer
    r = pg.evaluate("""async () => { const t = T.add('input', 60, 500); t.updateState({ value: 0 }); T.link(t, 'out', seq, 'run');
        T.play(); await new Promise(r => setTimeout(r, 300)); const a = T.out(seq, 'step'); await new Promise(r => setTimeout(r, 300)); const b = T.out(seq, 'step'); T.pause();
        return { a, b, label: seq.internalElements.runBtn.textContent }; }""")
    check('a wired Run input (low) holds the sequencer on its step', r['a'] == r['b'] and 'Stopped' in r['label'], json.dumps(r))
    pg.evaluate("() => { const S = T.M.selectionManager; S.clearSelection(); S.updateSelectionOnNodeClick(seq.id, false); S.copySelectedNodes(); S.pasteNodes(); }")
    pg.wait_for_timeout(150)
    check('copy/paste keeps the pattern, rows and steps', pg.evaluate("(() => { const n = T.M.nodeManager.nodes.at(-1); return n.type === 'beat_sequencer' && n.state.steps === 16 && n.state.rows === 2 && n.state.gridData[1][4] === true && n.internalElements.gridCells[0].length === 16; })()"))
    for th in ['midnight', 'daylight', 'monokai']: pg.evaluate(f"T.M.theme.setTheme('{th}')")
    check('no page errors', not errors(logs), json.dumps(errors(logs)[:3]))

print('\nFAILED: ' + '; '.join(fails) if fails else '\nALL PASSED')
sys.exit(1 if fails else 0)
