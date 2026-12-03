import sys, threading, http.server, functools, socketserver, json
from playwright.sync_api import sync_playwright
repo = sys.argv[1]
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=repo); H.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), H); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox','--autoplay-policy=no-user-gesture-required'])
    pg = b.new_page(viewport={'width':1500,'height':800})
    pg.goto(f'http://127.0.0.1:{port}/index.html'); pg.wait_for_function('window.appModules && window.appModules.ready')
    pg.evaluate("""() => { const M = window.appModules; const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
        window.l = M.nodeManager.addNodeToWorkspace('lfo', 300 - +t[1], 100 - +t[2]); }""")
    S = lambda: pg.evaluate("({mode: window.appModules.transport.getMode(), t: +window.appModules.transport.getSimTime().toFixed(3), v: +l.state.outputValue.toFixed(4), bar: document.querySelector('#transport-bar .tb-status').textContent})")
    def step(label, action, wait=500):
        action(); pg.wait_for_timeout(wait); a = S(); pg.wait_for_timeout(400); print(f'{label:38s}', a, '-> 0.4s later t =', S()['t'])
    step('mouse click play', lambda: pg.click('#transport-play'))
    step('mouse click pause', lambda: pg.click('#transport-play'))
    step('mouse click play again', lambda: pg.click('#transport-play'))
    step('Space (button still focused)', lambda: pg.keyboard.press('Space'))
    step('Space again', lambda: pg.keyboard.press('Space'))
    step('Enter (button focused)', lambda: pg.keyboard.press('Enter'))
    b.close()
srv.shutdown()
