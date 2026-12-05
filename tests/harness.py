"""Shared setup for Node-Synth browser tests (Playwright + system Chrome).

    from harness import open_app
    with open_app(repo) as (page, logs):
        page.evaluate("T.add('lfo', 100, 100)")

Injects window.T helpers:
    T.add(type, x, y)                 -> node (x, y relative to the visible workspace)
    T.link(a, outKey, b, inKey)       -> wire by engine port keys (like a user drag)
    T.out(node, key)                  -> latest engine value of an output
    T.tel()                           -> promise resolving after the next telemetry message
    T.settle(ms)                      -> wait ms then a fresh telemetry
    T.play()/T.pause()/T.reset()      -> transport
"""
import contextlib, functools, http.server, socketserver, threading
from playwright.sync_api import sync_playwright

HELPERS = r"""
window.T = {
  M: window.appModules,
  // x, y are relative to the visible top-left of the workspace (so test patches are on screen)
  add(type, x = 100, y = 100, src = null) {
    const W = this.M.workspaceManager, s = W.getScale();
    return this.M.nodeManager.addNodeToWorkspace(type, (x - W.getTranslateX()) / s, (y - W.getTranslateY()) / s, src);
  },
  link(a, outKey, b, inKey) {
    const o = a.outputs.find(h => h.key === outKey), i = b.inputs.find(h => h.key === inKey);
    if (!o || !i) throw new Error(`no port ${a.type}.${outKey} -> ${b.type}.${inKey}`);
    this.M.connectionManager.startConnectionDrawing(o);
    this.M.connectionManager.finaliseConnection(i.element);
  },
  out(node, key) { return this.M.engineClient.getOutput(node.id, key); },
  tel() { return new Promise(r => { const off = this.M.engineClient.onTelemetry(m => { off(); r(m); }); }); },
  async settle(ms = 100) { await new Promise(r => setTimeout(r, ms)); await Promise.race([this.tel(), new Promise(r => setTimeout(r, 400))]); },
  play() { this.M.transport.play(); }, pause() { this.M.transport.pause(); }, reset() { this.M.transport.reset(); },
  info() { return this.M.transport.getTimelineInfo(); },
};
"""

@contextlib.contextmanager
def open_app(repo, viewport=(1600, 1000), headless=True, dpr=1, skin=None):
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    handler = functools.partial(Quiet, directory=repo)
    socketserver.TCPServer.allow_reuse_address = True
    srv = socketserver.TCPServer(('127.0.0.1', 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    logs = []
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(executable_path='/usr/bin/google-chrome', headless=headless,
                                  args=['--autoplay-policy=no-user-gesture-required', '--no-sandbox'])
            page = b.new_page(viewport={'width': viewport[0], 'height': viewport[1]}, device_scale_factor=dpr)
            if skin: page.add_init_script(f"localStorage.setItem('node-synth-skin', '{skin}')")  # 'studio' | 'classic'
            page.on('console', lambda m: logs.append((m.type, m.text)) if m.type in ('error', 'warning') else None)
            page.on('pageerror', lambda e: logs.append(('pageerror', str(e))))
            page.goto(f'http://127.0.0.1:{srv.server_address[1]}/index.html?blank')
            page.wait_for_function('window.appModules && window.appModules.ready', timeout=20000)
            page.evaluate(HELPERS)
            page.wait_for_timeout(300)
            yield page, logs
            b.close()
    finally:
        srv.shutdown()

def errors(logs):
    return [l for l in logs if l[0] in ('error', 'pageerror')]
