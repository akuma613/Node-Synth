import sys, threading, http.server, functools, socketserver, json
from playwright.sync_api import sync_playwright
repo = sys.argv[1]
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=repo); H.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), H); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(); pg = ctx.new_page()
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.goto(f'http://127.0.0.1:{port}/index.html'); pg.wait_for_function('window.appModules && window.appModules.ready')
    r = pg.evaluate("""async () => { const M = window.appModules; const out = {};
        Object.keys(M.nodeDefinitions.nodeDefinitions).forEach((t, i) => M.nodeManager.addNodeToWorkspace(t, 2000 + i * 30, 2000));
        for (const th of ['midnight', 'daylight', 'monokai', 'midnight']) { M.theme.setTheme(th); await new Promise(r => setTimeout(r, 120));
            out[th] = { bg: M.config.MONOKAI.BG, accent: M.config.MONOKAI.ACCENT, cssBg: getComputedStyle(document.body).backgroundColor }; }
        const undef = Object.entries(M.config.MONOKAI).filter(([k, v]) => !v || v === 'undefined').map(([k]) => k);
        return { out, undef, select: document.getElementById('theme-select').value }; }""")
    print(json.dumps(r))
    pg.reload(); pg.wait_for_function('window.appModules && window.appModules.ready')
    print('after reload theme =', pg.evaluate("document.documentElement.dataset.theme"), '| select =', pg.evaluate("document.getElementById('theme-select').value"), '| MONOKAI.BG =', pg.evaluate("window.appModules.config.MONOKAI.BG"))
    print('errors:', errs)
    b.close()
srv.shutdown()
