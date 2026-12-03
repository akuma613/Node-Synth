import sys, threading, http.server, functools, socketserver, json
from playwright.sync_api import sync_playwright
repo = sys.argv[1]
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=repo); H.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), H); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox','--autoplay-policy=no-user-gesture-required'])
    pg = b.new_page(viewport={'width':1600,'height':1000})
    pg.goto(f'http://127.0.0.1:{port}/index.html'); pg.wait_for_function('window.appModules && window.appModules.ready', timeout=15000)
    print(json.dumps(pg.evaluate("""async () => {
      const M = window.appModules; const add = M.nodeManager.addNodeToWorkspace; const C = M.connectionManager;
      const link = (a, ai, b, bi) => { C.startConnectionDrawing(a.outputs[ai]); C.finaliseConnection(b.inputs[bi].element); };
      const types = Object.keys(M.nodeDefinitions.nodeDefinitions);
      window.appModules.transport.play(); types.forEach((t, i) => add(t, 2000 + (i%6)*400, 2000 + Math.floor(i/6)*600));
      // chain of 20 math ops fed by an lfo
      let prev = add('lfo', 1500, 1500);
      for (let i = 0; i < 20; i++) { const m = add('math_op', 1500 + i*10, 1600); link(prev, 0, m, 0); link(prev, 0, m, 1); prev = m; }
      const frames = []; let last = performance.now();
      await new Promise(res => { let n = 0; const f = () => { const now = performance.now(); frames.push(now - last); last = now; if (++n < 120) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
      frames.sort((a,b)=>a-b);
      // time one evaluation directly
      const E = M.evaluationEngine; let t0 = performance.now(); for (let i=0;i<20;i++){ E.triggerEvaluation(); E.evaluateCircuitIfDirty(); } const evalMs = (performance.now()-t0)/20;
      return { nodes: M.nodeManager.nodes.length, conns: C.connections.length, medianFrameMs: frames[60].toFixed(1), p95FrameMs: frames[114].toFixed(1), evalMs: evalMs.toFixed(2) };
    }""")))
    b.close()
srv.shutdown()
