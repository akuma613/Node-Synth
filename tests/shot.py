"""Render given node types side-by-side. Usage: python3 -I shot.py <repo> <out.png> type1,type2,..."""
import sys, threading, http.server, functools, socketserver
from playwright.sync_api import sync_playwright
repo, out, types = sys.argv[1], sys.argv[2], sys.argv[3].split(',')
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=repo); H.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), H); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox','--autoplay-policy=no-user-gesture-required'])
    pg = b.new_page(viewport={'width':1700,'height':1000})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(f'http://127.0.0.1:{port}/index.html'); pg.wait_for_function('window.appModules && window.appModules.ready', timeout=15000)
    pg.evaluate("""(types) => {
      const M = window.appModules; const ws = M.workspaceManager;
      const x0 = M.workspaceManager.lastMousePositionInWorkspace; // unused
      // place nodes in current viewport: invert transform
      const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
      const tx = +t[1], ty = +t[2];
      let x = 20, y = 20, rowH = 0;
      for (const type of types) {
        const n = M.nodeManager.addNodeToWorkspace(type, x - tx, y - ty);
        const r = n.element.getBoundingClientRect();
        rowH = Math.max(rowH, r.height);
        x += r.width + 40; if (x > 1250) { x = 20; y += rowH + 40; rowH = 0; }
      }
      M.evaluationEngine.triggerEvaluation();
    }""", types)
    pg.wait_for_timeout(700)
    pg.screenshot(path=out)
    if errs: print('ERRORS', errs)
    b.close()
srv.shutdown()
