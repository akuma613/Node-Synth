import sys, threading, http.server, functools, socketserver, json
from playwright.sync_api import sync_playwright
repo = sys.argv[1]
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=repo); H.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), H); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox','--autoplay-policy=no-user-gesture-required'])
    pg = b.new_page(); pg.goto(f'http://127.0.0.1:{port}/index.html'); pg.wait_for_function('window.appModules && window.appModules.ready')
    print(json.dumps(pg.evaluate("""() => { const D = window.appModules.nodeDefinitions.nodeDefinitions;
        return Object.entries(D).filter(([k, d]) => d.onAnimate || d.timeBased).map(([k, d]) => k + ': onAnimate=' + !!d.onAnimate + ' timeBased=' + !!d.timeBased); }"""), indent=1))
    # Every node: play 1s, pause, then watch for ANY state change over 1s
    res = pg.evaluate("""async () => { const M = window.appModules; const wait = ms => new Promise(r => setTimeout(r, ms));
        const types = Object.keys(M.nodeDefinitions.nodeDefinitions); const ns = types.map((t, i) => M.nodeManager.addNodeToWorkspace(t, 2000 + i * 10, 2000));
        // feed every float input with an LFO so event-driven nodes have something to react to
        const lfo = M.nodeManager.addNodeToWorkspace('lfo', 1800, 1800); lfo.updateState({lfoWave: 'SQUARE', lfoFreq: 4});
        for (const n of ns) for (const h of n.inputs) if (h.dataType !== 'signal') { try { M.connectionManager.startConnectionDrawing(lfo.outputs[0]); M.connectionManager.finaliseConnection(h.element); } catch (e) {} }
        M.transport.play(); await wait(1200); M.transport.pause(); await wait(100);
        const snap = () => ns.map(n => JSON.stringify(n.state, (k, v) => k === 'dataChannels' ? undefined : v));
        const a = snap(); await wait(1000); const b = snap();
        return ns.map((n, i) => a[i] !== b[i] ? n.type : null).filter(Boolean); }""")
    print('state still changing while paused:', res)
    b.close()
srv.shutdown()
