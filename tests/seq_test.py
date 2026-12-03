import sys, threading, http.server, functools, socketserver, json
from playwright.sync_api import sync_playwright
repo = sys.argv[1]
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=repo); H.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), H); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
results = {}; fails = []
def check(name, ok, detail=''):
    results[name] = ('PASS' if ok else 'FAIL') + (f'  {detail}' if detail else '')
    if not ok: fails.append(name)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--autoplay-policy=no-user-gesture-required'])
    pg = b.new_page(viewport={'width': 1500, 'height': 900})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type in ('error', 'warning') else None)
    pg.goto(f'http://127.0.0.1:{port}/index.html'); pg.wait_for_function('window.appModules && window.appModules.ready')
    pg.evaluate("""() => { const M = window.appModules; const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
        window.place = (ty, x, y) => M.nodeManager.addNodeToWorkspace(ty, x - +t[1], y - +t[2]);
        const C = M.connectionManager; window.link = (a, ai, b, bi) => { C.startConnectionDrawing(a.outputs[ai]); C.finaliseConnection(b.inputs[bi].element); };
        window.seq = place('beat_sequencer', 300, 40);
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
    # handles line up with their grid rows
    al = pg.evaluate("""(() => { const out = []; for (let i = 0; i < seq.state.rows; i++) {
        const cy = (r => (r.top + r.bottom) / 2)(seq.internalElements.gridCells[i][0].getBoundingClientRect());
        const ih = seq.inputs.find(h => h.paramKey === 'rowVal_' + i).element.getBoundingClientRect();
        const oh = seq.outputs.find(h => h._internalId === 'seq_out_' + i).element.getBoundingClientRect();
        out.push([Math.abs((ih.top + ih.bottom) / 2 - cy), Math.abs((oh.top + oh.bottom) / 2 - cy)]); } return out; })()""")
    check("each row's input and output dots line up with its cells", max(max(x) for x in al) < 1.5, str(al))
    edges = pg.evaluate("""(() => { const n = seq.element.getBoundingClientRect(); const ih = seq.inputs.find(h => h.paramKey === 'rowVal_0').element.getBoundingClientRect(); const oh = seq.outputs.find(h => h._internalId === 'seq_out_0').element.getBoundingClientRect();
        return [ (ih.left + ih.right) / 2 - n.left, n.right - (oh.left + oh.right) / 2 ]; })()""")
    check('row dots sit on the node edges', all(abs(e) < 2 for e in edges), str(edges))
    # outputs during play
    pg.evaluate("""async () => { const out = place('output', 900, 300); window.o = out;
        link(seq, seq.outputs.findIndex(h => h._internalId === 'seq_out_1'), out, 0); }""")
    vals = pg.evaluate("""async () => { const M = window.appModules; M.transport.reset(); M.transport.play(); const seen = [];
        for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 45)); seen.push([seq.state.currentStep, o.inputs[0].value]); }
        M.transport.pause(); return seen; }""")
    ok = all((v == 1) == (s in (1, 4)) for s, v in vals)
    check('row 2 output fires exactly on its lit steps (2 and 5)', ok and any(v == 1 for s, v in vals), str(vals[:12]))
    fired = pg.evaluate("[...seq.element.querySelectorAll('.sequencer-cell.firing')].length")
    check('playhead highlights the current column', pg.evaluate("[...seq.element.querySelectorAll('.seq-step-label.playhead')].length") == 1)
    # value pill drives output value
    pg.evaluate("seq.updateState({ rowVal_1: 0.4 })")
    check('row value pill syncs from state', pg.evaluate("seq.internalElements.rowUIs[1].pillWidget.querySelector('.pill-slider-value').textContent") == '0.40')
    # rows -: hidden row's wire removed
    pg.evaluate("seq.updateState({ rows: 1 })"); pg.wait_for_timeout(50)
    check('fewer rows hides lines and removes wires from hidden rows', pg.evaluate("seq.internalElements.rowLines.filter(l => l.style.display !== 'none').length") == 1 and pg.evaluate("window.appModules.connectionManager.connections.length") == 0)
    pg.click(f"#{pg.evaluate('seq.id')} .seq-dims .count-row:first-child .plotter-stepper button:last-child")
    check('Rows + button adds a row', pg.evaluate("seq.state.rows") == 2 and pg.evaluate("seq.element.querySelector('.seq-dims .plotter-count').textContent") == '2')
    w8 = pg.evaluate("seq.element.offsetWidth")
    pg.evaluate("seq.updateState({ steps: 16 })"); pg.wait_for_timeout(50)
    check('more steps widens the node and the grid', pg.evaluate("seq.element.offsetWidth") > w8 and pg.evaluate("seq.internalElements.gridCells[0].length") == 16, f"{w8} -> {pg.evaluate('seq.element.offsetWidth')}")
    check('pattern kept when steps change', pg.evaluate("row(1).slice(0, 8)") == [False, True, False, False, True, False, False, False])
    # copy / paste keeps the pattern
    pg.evaluate("""() => { const S = window.appModules.selectionManager; S.updateSelectionOnNodeClick(seq.id, false); S.copySelectedNodes(); S.pasteNodes(); }""")
    pg.wait_for_timeout(150)
    check('copy/paste keeps the pattern, rows and steps', pg.evaluate("(() => { const n = window.appModules.nodeManager.nodes.at(-1); return n.type === 'beat_sequencer' && n.state.steps === 16 && n.state.rows === 2 && n.state.gridData[1][4] === true && n.internalElements.gridCells[0].length === 16; })()"))
    for th in ['midnight', 'daylight', 'monokai']: pg.evaluate(f"window.appModules.theme.setTheme('{th}')")
    check('no page errors or warnings', not errs, '; '.join(errs[:3]))
    b.close()
srv.shutdown()
for k, v in results.items(): print(f'{v[:4]}  {k}{v[4:]}')
print('\nFAILED:' if fails else '\nALL PASSED', fails if fails else '')
