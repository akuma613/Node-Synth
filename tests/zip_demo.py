import sys, threading, http.server, functools, socketserver
from playwright.sync_api import sync_playwright
repo, out = sys.argv[1], sys.argv[2]
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=repo); H.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), H); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--autoplay-policy=no-user-gesture-required'])
    pg = b.new_page(viewport={'width': 1600, 'height': 960})
    pg.goto(f'http://127.0.0.1:{port}/index.html'); pg.wait_for_function('window.appModules && window.appModules.ready')
    pg.evaluate("""async () => { const M = window.appModules; const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
        const place = (ty, x, y) => M.nodeManager.addNodeToWorkspace(ty, x - +t[1], y - +t[2]);
        const C = M.connectionManager; const link = (a, ai, b, bi) => { C.startConnectionDrawing(a.outputs[ai]); C.finaliseConnection(b.inputs[bi].element); };
        const lfos = [0, 1, 2, 3].map(i => { const l = place('lfo', 30, 20 + i * 205); l.updateState({ lfoFreq: 0.5 + i * 0.25, offset: i * 0.25, lfoWave: ['SINE', 'TRIANGLE', 'SINE', 'SAWTOOTH'][i] }); return l; });
        const g = place('graph_plotter', 960, 30); g.updateState({ numInputs: 4, plotWidth: 420, plotHeight: 200 });
        await new Promise(r => setTimeout(r, 80));
        [3, 2, 1, 0].forEach((li, gi) => link(lfos[li], 0, g, gi));
        const osc = place('audio_oscillator', 330, 640); const s = place('send', 590, 640); s.updateState({ channel: 'OSC' }); link(osc, 0, s, 1);
        const r = place('receive', 960, 560); r.updateState({ channel: 'OSC' }); const ao = place('audio_out', 1220, 520);
        await new Promise(r => setTimeout(r, 80)); link(r, 1, ao, 0);
        M.transport.play(); await new Promise(r => setTimeout(r, 4500)); M.transport.pause(); }""")
    pg.keyboard.down('z'); pg.mouse.move(640, 60); pg.mouse.down(); pg.mouse.move(640, 760, steps=10); pg.mouse.up(); pg.keyboard.up('z')
    pg.keyboard.down('z'); pg.mouse.move(1080, 60); pg.mouse.down(); pg.mouse.move(1090, 560, steps=8); pg.mouse.up(); pg.keyboard.up('z')
    pg.evaluate("""() => { const T = [...window.appModules.zipTies.ties.values()]; T.forEach((t, i) => { t.color = 'var(--c-blue)'; if (i === 0) t.name = 'LFOs'; });
        window.appModules.connectionManager.updateAllConnectionPaths(); window.appModules.selectionManager.clearSelection(); }""")
    pg.wait_for_timeout(200)
    pg.screenshot(path=out)
    b.close()
srv.shutdown()
