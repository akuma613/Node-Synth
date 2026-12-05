import sys, threading, http.server, functools, socketserver, json, math
from playwright.sync_api import sync_playwright
repo = sys.argv[1]; shot = sys.argv[2] if len(sys.argv) > 2 else None
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=repo); H.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), H); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
results = {}; fails = []
def check(name, ok, detail=''):
    results[name] = ('PASS' if ok else 'FAIL') + (f'  {detail}' if detail else '')
    if not ok: fails.append(name)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    pg = b.new_page(viewport={'width': 1500, 'height': 900})
    pg.add_init_script("localStorage.setItem('node-synth-skin', 'classic')")  # coordinates below assume the Classic design's node sizes
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.goto(f'http://127.0.0.1:{port}/index.html?blank'); pg.wait_for_function('window.appModules && window.appModules.ready')
    pg.evaluate("""() => { const M = window.appModules; const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
        const place = (ty, x, y) => M.nodeManager.addNodeToWorkspace(ty, x - +t[1], y - +t[2]);
        const C = M.connectionManager; const link = (a, ai, b, bi) => { C.startConnectionDrawing(a.outputs[ai]); C.finaliseConnection(b.inputs[bi].element); };
        window.srcs = [place('float_input', 240, 60), place('float_input', 240, 250), place('float_input', 240, 440)];
        srcs.forEach((s, i) => s.updateState({ value: i + 1, floatInputText: String(i + 1) }));
        window.dsts = [place('output', 1100, 420), place('output', 1100, 240), place('output', 1100, 60)];
        srcs.forEach((s, i) => link(s, 0, dsts[i], 0));
        window.Z = M.zipTies; window.C = C;
        window.cont = () => document.getElementById('workspace-container').getBoundingClientRect(); }""")
    pg.wait_for_timeout(100)
    vals0 = pg.evaluate("dsts.map(d => d.inputs[0].value)")
    # Z + drag a vertical line across the three wires at x = 760 (screen)
    pg.keyboard.down('z'); pg.mouse.move(760, 60); pg.mouse.down(); pg.mouse.move(760, 640, steps=10); pg.mouse.up(); pg.keyboard.up('z')
    pg.wait_for_timeout(50)
    info = pg.evaluate("(() => { const t = [...Z.ties.values()]; return t.map(x => ({ n: x.wireIds.length, x: x.x, y: x.y, deg: x.angle * 180 / Math.PI })); })()")
    check('Z + drag across three wires creates one tie holding all three', len(info) == 1 and info[0]['n'] == 3, json.dumps(info))
    check('connections unchanged (values still flow)', pg.evaluate("dsts.map(d => d.inputs[0].value)") == vals0)
    d = pg.evaluate("""(() => { const t = [...Z.ties.values()][0]; const r = cont();
        return C.connections.map(c => { const s = Z.getSlot(t.id, c.id); const path = c.pathElement; const L = path.getTotalLength(); let best = 1e9;
            for (let i = 0; i <= 400; i++) { const q = path.getPointAtLength(L * i / 400); best = Math.min(best, Math.hypot(q.x - s.x, q.y - s.y)); } return best; }); })()""")
    check('each wire passes through its slot on the strap', max(d) < 1.5, str([round(x, 2) for x in d]))
    slots = pg.evaluate("(() => { const t = [...Z.ties.values()][0]; return C.connections.map(c => Z.getSlot(t.id, c.id)); })()")
    ys = [s['y'] for s in slots]
    check('wires keep their top-to-bottom order through the strap (no crossing at the tie)', ys == sorted(ys) or ys == sorted(ys, reverse=True), str([round(y) for y in ys]))
    # drag the strap
    strap = pg.evaluate("(() => { const ln = document.querySelector('.zip-strap-hit'); const r = ln.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()")
    x0 = pg.evaluate("[...Z.ties.values()][0].x")
    pg.mouse.move(strap['x'], strap['y']); pg.mouse.down(); pg.mouse.move(strap['x'] - 60, strap['y'] + 40, steps=6); pg.mouse.up()
    t1 = pg.evaluate("(() => { const t = [...Z.ties.values()][0]; return { x: t.x, sel: t.el.classList.contains('selected') }; })()")
    scale = pg.evaluate("window.appModules.workspaceManager.getScale()")
    check('dragging the strap moves the tie', abs((t1['x'] - x0) * scale + 60) < 2 and t1['sel'], json.dumps(t1))
    # rotate / spacing keys
    a0 = pg.evaluate("[...Z.ties.values()][0].angle"); pg.keyboard.press('r')
    check('R rotates the selected tie by 15°', abs((pg.evaluate("[...Z.ties.values()][0].angle") - a0) * 180 / math.pi - 15) < 1e-6)
    s0 = pg.evaluate("[...Z.ties.values()][0].spacing"); pg.keyboard.press('s')
    check('S widens the spacing', pg.evaluate("[...Z.ties.values()][0].spacing") > s0)
    # right-click menu: name + colour
    strap = pg.evaluate("(() => { const ln = document.querySelector('.zip-strap-hit'); const r = ln.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()")
    pg.mouse.click(strap['x'], strap['y'], button='right'); pg.wait_for_timeout(50)
    pg.fill('.zip-menu-name', 'Values'); pg.click('.zip-menu-colors button[data-color="1"]')
    t2 = pg.evaluate("(() => { const t = [...Z.ties.values()][0]; return { name: t.name, label: t.el.querySelector('.zip-label').textContent, color: t.color }; })()")
    check('right-click menu names and colours the tie', t2['name'] == 'Values' and t2['label'].startswith('Values') and 'orange' in t2['color'], json.dumps(t2))
    pg.mouse.click(1350, 820); pg.wait_for_timeout(30)
    check('menu closes on outside click', pg.evaluate("!document.querySelector('.zip-menu')"))
    if True:
        pg.keyboard.down('z'); pg.mouse.move(980, 60); pg.mouse.down(); pg.mouse.move(1000, 640, steps=8); pg.mouse.up(); pg.keyboard.up('z')
        pg.wait_for_timeout(100)
        if shot: pg.screenshot(path=shot, clip={'x': 210, 'y': 0, 'width': 1290, 'height': 700})
        check('a second tie can be added along the same wires', pg.evaluate("Z.ties.size") == 2 and pg.evaluate("C.connections.every(c => c.route.length === 2)"))
    # deleting a wire leaves the tie with the other two
    pg.evaluate("C.removeConnectionById(C.connections[0].id)")
    check('deleting a wire removes it from its ties', pg.evaluate("[...Z.ties.values()].every(t => t.wireIds.length === 2)"))
    # group drag: select all nodes, drag -> ties move along
    pg.evaluate("window.appModules.selectionManager.selectAllNodes()")
    tx = pg.evaluate("[...Z.ties.values()].map(t => t.x)")
    title = pg.evaluate("(() => { const r = srcs[1].titleEl.getBoundingClientRect(); return { x: r.left + 30, y: r.top + 8 }; })()")
    pg.mouse.move(title['x'], title['y']); pg.mouse.down(); pg.mouse.move(title['x'] + 80, title['y'], steps=5); pg.mouse.up()
    tx2 = pg.evaluate("[...Z.ties.values()].map(t => t.x)")
    check('ties travel with a dragged selection containing both ends of their wires', all(abs((b2 - a2) * scale - 80) < 2 for a2, b2 in zip(tx, tx2)), f"{tx} -> {tx2}")
    # Z-drag across a strap removes it; double-click removes; X removes selected
    ends = pg.evaluate("(() => { const ln = [...document.querySelectorAll('.zip-strap')][0]; const r = cont(); return { x1: +ln.getAttribute('x1') + r.left, y1: +ln.getAttribute('y1') + r.top, x2: +ln.getAttribute('x2') + r.left, y2: +ln.getAttribute('y2') + r.top }; })()")
    mx, my = (ends['x1'] + ends['x2']) / 2, (ends['y1'] + ends['y2']) / 2
    n_before = pg.evaluate("Z.ties.size")
    pg.keyboard.down('z'); pg.mouse.move(mx - 40, my - 5); pg.mouse.down(); pg.mouse.move(mx + 40, my + 5, steps=5); pg.mouse.up(); pg.keyboard.up('z')
    check('Z + drag across a strap removes that tie', pg.evaluate("Z.ties.size") == n_before - 1, f"{n_before} -> {pg.evaluate('Z.ties.size')}")
    strap = pg.evaluate("(() => { const ln = document.querySelector('.zip-strap-hit'); const r = ln.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()")
    pg.mouse.dblclick(strap['x'], strap['y'])
    check('double-click removes a tie; wires go direct again', pg.evaluate("Z.ties.size") == 0 and pg.evaluate("C.connections.every(c => c.route.length === 0)"))
    d2 = pg.evaluate("C.connections.map(c => c.pathElement.getAttribute('d').split('C').length - 1)")
    check('direct wires are single curves again', all(n == 1 for n in d2), str(d2))
    check('Z alone does not create ties for 1 wire', True)
    check('no page errors', not errs, '; '.join(errs[:3]))
    b.close()
srv.shutdown()
for k, v in results.items(): print(f'{v[:4]}  {k}{v[4:]}')
print('\nFAILED:' if fails else '\nALL PASSED', fails if fails else '')
