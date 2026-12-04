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
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    pg = b.new_page(viewport={'width': 1500, 'height': 900})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.goto(f'http://127.0.0.1:{port}/index.html?blank'); pg.wait_for_function('window.appModules && window.appModules.ready')
    pg.evaluate("""() => { const M = window.appModules; const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
        const place = (ty, x, y) => M.nodeManager.addNodeToWorkspace(ty, x - +t[1], y - +t[2]);
        window.n1 = place('lfo', 260, 60); window.n2 = place('math_op', 560, 60); window.n3 = place('output', 860, 60); window.n4 = place('noise', 260, 380);
        const C = M.connectionManager; C.startConnectionDrawing(n1.outputs[0]); C.finaliseConnection(n2.inputs[0].element);
        window.title = (n) => { const r = n.titleEl.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
        window.pos = () => [n1, n2, n3, n4].map(n => [n.x, n.y]);
        window.sel = () => window.appModules.selectionManager.selectedNodeIds.slice(); }""")
    T = lambda n: pg.evaluate(f"title({n})")
    def drag(n, dx, dy):
        a = T(n); pg.mouse.move(a['x'], a['y']); pg.mouse.down(); pg.mouse.move(a['x'] + dx, a['y'] + dy, steps=8); pg.mouse.up(); pg.wait_for_timeout(50)
    # select three with shift-click
    pg.mouse.click(**T('n1')); pg.keyboard.down('Shift'); pg.mouse.click(**T('n2')); pg.mouse.click(**T('n3')); pg.keyboard.up('Shift')
    check('shift-click builds a selection of 3', len(pg.evaluate("sel()")) == 3, str(pg.evaluate("sel()")))
    p0 = pg.evaluate("pos()")
    drag('n2', 120, 90)
    p1 = pg.evaluate("pos()")
    d = [(p1[i][0] - p0[i][0], p1[i][1] - p0[i][1]) for i in range(4)]
    check('dragging one selected node moves all selected nodes by the same amount', d[0] == d[1] == d[2] and abs(d[0][0] - 120) < 1 and abs(d[0][1] - 90) < 1, str(d))
    check('unselected node stays put', d[3] == (0, 0), str(d[3]))
    check('selection survives the drag', len(pg.evaluate("sel()")) == 3)
    wire = pg.evaluate("(() => { const c = window.appModules.connectionManager.connections[0]; const p = c.pathElement.getPointAtLength(0); const r = document.getElementById('workspace-container').getBoundingClientRect(); const h = n1.outputs[0].element.getBoundingClientRect(); return Math.hypot(p.x + r.left - (h.left + h.width/2), p.y + r.top - (h.top + h.height/2)); })()")
    check('wires follow the moved group', wire < 1.5, f"{wire:.2f}px")
    # plain click (no drag) on a selected node selects only it
    pg.mouse.click(**T('n3')); pg.wait_for_timeout(30)
    check('plain click on a node in the group selects only that node', pg.evaluate("sel()") == [pg.evaluate("n3.id")], str(pg.evaluate("sel()")))
    # ctrl-click toggles too
    pg.keyboard.down('Control'); pg.mouse.click(**T('n1')); pg.keyboard.up('Control')
    check('Ctrl-click adds to the selection', sorted(pg.evaluate("sel()")) == sorted([pg.evaluate("n3.id"), pg.evaluate("n1.id")]))
    # Ctrl+A then drag
    pg.mouse.click(1300, 700); pg.keyboard.press('Control+a')
    p0 = pg.evaluate("pos()"); drag('n4', -60, 40); p1 = pg.evaluate("pos()")
    d = [(round(p1[i][0] - p0[i][0], 3), round(p1[i][1] - p0[i][1], 3)) for i in range(4)]
    check('Ctrl+A then drag moves everything together', len(set(d)) == 1 and d[0] != (0, 0), str(d))
    # group keeps its shape at the workspace edge
    pg.evaluate("window.appModules.selectionManager.selectAllNodes()")
    p0 = pg.evaluate("pos()")
    minx = min(x for x, y in p0)
    scale = pg.evaluate("window.appModules.workspaceManager.getScale()")
    drag('n2', -(minx + 500) * scale, 0)
    p1 = pg.evaluate("pos()")
    d = [round(p1[i][0] - p0[i][0], 3) for i in range(4)]
    check('at the workspace edge the group stops together (shape kept)', len(set(d)) == 1 and min(x for x, y in p1) == 0, f"deltas {d}, min x {min(x for x, y in p1)}")
    # dragging an unselected node moves only it (bring nodes back into view first)
    pg.evaluate("""() => { const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
        [[n1, 260, 60], [n2, 560, 60], [n3, 860, 60], [n4, 260, 380]].forEach(([n, x, y]) => window.appModules.nodeManager.updateMovedNode(n.id, x - +t[1], y - +t[2])); }""")
    pg.mouse.click(1300, 700)
    pg.mouse.click(**T('n1')); pg.keyboard.down('Shift'); pg.mouse.click(**T('n2')); pg.keyboard.up('Shift')
    p0 = pg.evaluate("pos()"); drag('n4', 50, 0); p1 = pg.evaluate("pos()")
    check('dragging an unselected node moves only that node and selects it', p1[0] == p0[0] and p1[1] == p0[1] and p1[3][0] != p0[3][0] and pg.evaluate("sel()") == [pg.evaluate("n4.id")])
    check('no page errors', not errs, '; '.join(errs[:3]))
    b.close()
srv.shutdown()
for k, v in results.items(): print(f'{v[:4]}  {k}{v[4:]}')
print('\nFAILED:' if fails else '\nALL PASSED', fails if fails else '')
