"""Render a demo patch in every theme. Usage: python3 -I theme_shots.py <repo> <outdir>"""
import sys, threading, http.server, functools, socketserver, json
from playwright.sync_api import sync_playwright
repo, outdir = sys.argv[1], sys.argv[2]
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=repo); H.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), H); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--autoplay-policy=no-user-gesture-required'])
    pg = b.new_page(viewport={'width': 1600, 'height': 960}, device_scale_factor=1)
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.goto(f'http://127.0.0.1:{port}/index.html'); pg.wait_for_function('window.appModules && window.appModules.ready')
    pg.evaluate("""async () => {
        const M = window.appModules; const C = M.connectionManager;
        const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
        const place = (ty, x, y) => M.nodeManager.addNodeToWorkspace(ty, x - +t[1], y - +t[2]);
        const link = (a, ai, b, bi) => { C.startConnectionDrawing(a.outputs[ai]); C.finaliseConnection(b.inputs[bi].element); };
        const inA = place('input', 30, 30); inA.updateState({ value: 1 });
        const inB = place('input', 30, 175);
        const gate = place('gate', 300, 30);
        const out = place('output', 300, 230);
        link(inA, 0, gate, 0); link(inB, 0, gate, 1); link(gate, 0, out, 0);
        const lfo = place('lfo', 570, 30); const lfo2 = place('lfo', 570, 240); lfo2.updateState({ offset: 0.25, lfoWave: 'TRIANGLE' });
        const plot = place('graph_plotter', 840, 30); plot.updateState({ numInputs: 2 });
        await new Promise(r => setTimeout(r, 50));
        link(lfo, 0, plot, 0); link(lfo2, 0, plot, 1);
        const osc = place('audio_oscillator', 30, 420);
        const lpf = place('lowpass_filter', 300, 420);
        const ao = place('audio_out', 570, 450);
        link(osc, 0, lpf, 0); link(lpf, 0, ao, 0);
        const seq = place('beat_sequencer', 1160, 30);
        await new Promise(r => setTimeout(r, 100));
        // a few active steps
        [[0,0],[0,4],[1,2],[1,6],[2,1],[2,3],[2,5],[2,7],[3,0],[3,7]].forEach(([r,c]) => seq.internalElements.gridCells[r][c].dispatchEvent(new MouseEvent('mousedown')));
        M.transport.reset();
        M.transport.play(); await new Promise(r => setTimeout(r, 3200)); M.transport.pause();
        M.selectionManager.updateSelectionOnNodeClick(lfo.id, false);
        window.__demo = true;
    }""")
    pg.wait_for_timeout(200)
    for th in ['monokai', 'midnight', 'daylight']:
        pg.evaluate(f"window.appModules.theme.setTheme('{th}')"); pg.wait_for_timeout(300)
        pg.screenshot(path=f'{outdir}/theme-{th}.png')
        print('shot', th)
    pg.evaluate("window.appModules.theme.setTheme('monokai')")
    print('errors:', errs)
    b.close()
srv.shutdown()
