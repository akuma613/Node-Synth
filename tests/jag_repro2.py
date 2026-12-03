import sys, threading, http.server, functools, socketserver, json, math, collections
from playwright.sync_api import sync_playwright
repo = sys.argv[1]
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=repo); H.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), H); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--autoplay-policy=no-user-gesture-required'])
    pg = b.new_page(viewport={'width': 1500, 'height': 900})
    cdp = pg.context.new_cdp_session(pg)
    pg.goto(f'http://127.0.0.1:{port}/index.html'); pg.wait_for_function('window.appModules && window.appModules.ready')
    pg.evaluate("""() => { const M = window.appModules; const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
        const place = (ty, x, y) => M.nodeManager.addNodeToWorkspace(ty, x - +t[1], y - +t[2]);
        Object.keys(M.nodeDefinitions.nodeDefinitions).forEach((ty, i) => place(ty, 100 + i * 20, 900));  // busy patch
        window.l = place('lfo', 60, 60); l.updateState({ lfoFreq: 1 });
        window.g = place('graph_plotter', 400, 60); g.updateState({ plotWidth: 600, plotHeight: 260 });
        const C = M.connectionManager; C.startConnectionDrawing(l.outputs[0]); C.finaliseConnection(g.inputs[0].element); }""")
    cdp.send('Emulation.setCPUThrottlingRate', {'rate': 6})
    pg.click('#transport-play'); pg.wait_for_timeout(9000); pg.click('#transport-play'); pg.wait_for_timeout(200)
    cdp.send('Emulation.setCPUThrottlingRate', {'rate': 1})
    h = pg.evaluate("g.state.dataChannels[0].history.map(p => [p.time, p.value])")
    gaps = [round(h[i+1][0] - h[i][0], 3) for i in range(len(h)-1)]
    print('samples', len(h), 'dt histogram:', collections.Counter(gaps).most_common(8))
    print('non-monotonic times:', sum(1 for i in range(len(h)-1) if h[i+1][0] <= h[i][0]))
    dev = max(abs(v - (math.sin(2*math.pi*t) + 1) / 2) for t, v in h)
    print('max deviation from exact LFO value at the sample time:', dev)
    pg.screenshot(path='/home/claude/tools/jag2_live.png', clip={'x': 600, 'y': 60, 'width': 640, 'height': 340})
    pg.evaluate("window.appModules.transport.seek(4.0)"); pg.wait_for_timeout(100)
    pg.screenshot(path='/home/claude/tools/jag2_scrub.png', clip={'x': 600, 'y': 60, 'width': 640, 'height': 340})
    b.close()
srv.shutdown()
