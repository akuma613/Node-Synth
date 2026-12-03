import sys, threading, http.server, functools, socketserver, json
from playwright.sync_api import sync_playwright
repo = sys.argv[1]; out = sys.argv[2]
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
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.goto(f'http://127.0.0.1:{port}/index.html'); pg.wait_for_function('window.appModules && window.appModules.ready')
    pg.evaluate("""() => { const M = window.appModules; const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
        const place = (ty, x, y) => M.nodeManager.addNodeToWorkspace(ty, x - +t[1], y - +t[2]);
        window.g0 = place('graph_plotter', 60, 40); // empty one for the hint
        window.l1 = place('lfo', 60, 330); window.l2 = place('lfo', 60, 560); l2.updateState({ lfoWave: 'TRIANGLE', lfoFreq: 0.5 });
        window.r = place('random_value', 360, 470); r.updateState({ interpolationMode: 'COSINE', tempo: 90 });
        window.g = place('graph_plotter', 450, 40); }""")
    pg.wait_for_timeout(100)
    pg.click(f"#{pg.evaluate('g.id')} .plotter-stepper button:last-child"); pg.click(f"#{pg.evaluate('g.id')} .plotter-stepper button:last-child")
    check('+ button adds inputs (3)', pg.evaluate("g.inputs.length") == 3 and pg.evaluate("g.state.numInputs") == 3)
    pg.evaluate("""() => { const C = window.appModules.connectionManager; const link = (a, ai, b, bi) => { C.startConnectionDrawing(a.outputs[ai]); C.finaliseConnection(b.inputs[bi].element); };
        link(l1, 0, g, 0); link(l2, 0, g, 1); link(r, 0, g, 2); }""")
    # resize with the grip
    grip = pg.evaluate(f"(() => {{ const r = document.querySelector('#{pg.evaluate('g.id')} .node-resize-grip').getBoundingClientRect(); return {{x: r.left + 6, y: r.top + 6}}; }})()")
    w0 = pg.evaluate("g.element.offsetWidth"); h0 = pg.evaluate("g.internalElements.graphCanvas.offsetHeight"); x0 = pg.evaluate("g.x")
    pg.mouse.move(grip['x'], grip['y']); pg.mouse.down(); pg.mouse.move(grip['x'] + 240, grip['y'] + 110, steps=6); pg.mouse.up()
    w1 = pg.evaluate("g.element.offsetWidth"); h1 = pg.evaluate("g.internalElements.graphCanvas.offsetHeight")
    check('corner grip resizes node width and graph height', abs((w1 - w0) - 240) <= 2 and abs((h1 - h0) - 110) <= 2, f"{w0}x{h0} -> {w1}x{h1}")
    check('resizing does not move the node', pg.evaluate("g.x") == x0)
    check('size is saved in state (survives copy/paste)', pg.evaluate("g.serialize().plotWidth") == w1)
    pg.click('#transport-play'); pg.wait_for_timeout(4500); pg.click('#transport-play'); pg.wait_for_timeout(100)
    vals = pg.evaluate(f"[...document.querySelectorAll('#{pg.evaluate('g.id')} .plot-value')].map(e => e.textContent)")
    check('input rows show live values (legend merged into inputs)', all(v != '–' for v in vals), str(vals))
    check('history pruned to the window', pg.evaluate("g.state.dataChannels.every(ch => ch.history.length && ch.history[0].time >= window.appModules.transport.getSimTime() - g.state.timeWindow - 1e-9)"))
    pg.click(f"#{pg.evaluate('g.id')} .plotter-auto"); pg.wait_for_timeout(50)
    check('Auto Y off reveals the Min/Max row', pg.evaluate("g.internalElements.yRangeRow.style.display") == 'flex')
    pg.click(f"#{pg.evaluate('g.id')} .plotter-auto")
    check('Auto Y on hides it again', pg.evaluate("g.internalElements.yRangeRow.style.display") == 'none')
    pg.evaluate("window.appModules.selectionManager.clearSelection()")
    pg.screenshot(path=out, clip={'x': 210, 'y': 0, 'width': 1290, 'height': 760})
    # copy/paste keeps size, starts empty
    pg.evaluate("""() => { const S = window.appModules.selectionManager; S.updateSelectionOnNodeClick(g.id, false); S.copySelectedNodes(); S.pasteNodes(); }""")
    pg.wait_for_timeout(100)
    check('pasted plotter keeps its size and starts with an empty history', pg.evaluate("(() => { const n = window.appModules.nodeManager.nodes.at(-1); return n.type === 'graph_plotter' && n.element.offsetWidth === g.element.offsetWidth && n.state.dataChannels.every(c => c.history.length === 0); })()"))
    pg.click(f"#{pg.evaluate('g.id')} .plotter-stepper button:first-child")
    check('− button removes an input and its wire', pg.evaluate("g.inputs.length") == 2 and pg.evaluate("window.appModules.connectionManager.connections.filter(c => c.toNode === g.id).length") == 2)
    for th in ['midnight', 'daylight']:
        pg.evaluate(f"window.appModules.theme.setTheme('{th}')"); pg.wait_for_timeout(100)
    pg.screenshot(path=out.replace('.png', '-daylight.png'), clip={'x': 210, 'y': 0, 'width': 1290, 'height': 760})
    pg.evaluate("window.appModules.theme.setTheme('monokai')")
    check('no page errors', not errs, '; '.join(errs[:3]))
    b.close()
srv.shutdown()
for k, v in results.items(): print(f'{v[:4]}  {k}{v[4:]}')
print('\nFAILED:' if fails else '\nALL PASSED', fails if fails else '')
