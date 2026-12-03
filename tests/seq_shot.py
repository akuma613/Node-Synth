import sys, threading, http.server, functools, socketserver, json
from playwright.sync_api import sync_playwright
repo, out = sys.argv[1], sys.argv[2]
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=repo); H.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), H); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--autoplay-policy=no-user-gesture-required'])
    pg = b.new_page(viewport={'width': 1600, 'height': 960})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.goto(f'http://127.0.0.1:{port}/index.html'); pg.wait_for_function('window.appModules && window.appModules.ready')
    pg.evaluate("""async () => { const M = window.appModules; const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
        const place = (ty, x, y) => M.nodeManager.addNodeToWorkspace(ty, x - +t[1], y - +t[2]);
        const C = M.connectionManager; const link = (a, ai, b, bi) => { C.startConnectionDrawing(a.outputs[ai]); C.finaliseConnection(b.inputs[bi].element); };
        window.seq = place('beat_sequencer', 260, 30); window.seq2 = place('beat_sequencer', 760, 30);
        await new Promise(r => setTimeout(r, 100));
        seq2.updateState({ steps: 16, rows: 6 });
        const pat = [[0,0],[0,4],[1,2],[1,6],[2,1],[2,3],[2,5],[2,7],[3,0],[3,3],[3,6]];
        pat.forEach(([r, c]) => { const g = seq.state.gridData.map(x => [...x]); g[r][c] = true; seq.updateState({ gridData: g }); });
        [[0,0],[0,8],[1,4],[1,12],[2,2],[2,6],[2,10],[2,14],[3,0],[3,3],[3,6],[3,9],[3,12],[4,15],[5,7]].forEach(([r, c]) => { const g = seq2.state.gridData.map(x => [...x]); g[r][c] = true; seq2.updateState({ gridData: g }); });
        const lfo = place('lfo', 20, 300); link(lfo, 0, seq, seq.inputs.findIndex(h => h.paramKey === 'rowVal_1'));
        const o = place('output', 600, 420); link(seq, seq.outputs.findIndex(h => h._internalId === 'seq_out_2'), o, 0);
        M.transport.play(); await new Promise(r => setTimeout(r, 1600)); M.transport.pause(); }""")
    pg.wait_for_timeout(150)
    pg.screenshot(path=out, clip={'x': 210, 'y': 0, 'width': 1390, 'height': 640})
    print('errors:', errs)
    b.close()
srv.shutdown()
