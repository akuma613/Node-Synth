"""Graph Plotter while scrubbing/replaying. Usage: python3 -I plot_scrub_test.py <repo> [shot.png]"""
import sys, threading, http.server, functools, socketserver, json
from playwright.sync_api import sync_playwright
repo = sys.argv[1]; shot = sys.argv[2] if len(sys.argv) > 2 else None
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=repo); H.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), H); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
results = {}; fails = []
def check(name, ok, detail=''):
    results[name] = ('PASS' if ok else 'FAIL') + (f'  {detail}' if detail else '')
    if not ok: fails.append(name)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--autoplay-policy=no-user-gesture-required'])
    pg = b.new_page(viewport={'width': 1500, 'height': 900})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.goto(f'http://127.0.0.1:{port}/index.html'); pg.wait_for_function('window.appModules && window.appModules.ready')
    pg.evaluate("""() => { const M = window.appModules; const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
        const place = (ty, x, y) => M.nodeManager.addNodeToWorkspace(ty, x - +t[1], y - +t[2]);
        window.l = place('lfo', 60, 60); l.updateState({ lfoFreq: 0.5 });
        window.g = place('graph_plotter', 400, 60); g.updateState({ timeWindow: 3 });
        const C = M.connectionManager; C.startConnectionDrawing(l.outputs[0]); C.finaliseConnection(g.inputs[0].element);
        // What the plot shows: the points inside [now - window, now]
        window.visible = () => { const now = M.transport.getSimTime(), w = g.state.timeWindow;
            const pts = g.state.dataChannels[0].history.filter(p => p.time >= now - w - 1e-9 && p.time <= now + 1e-9);
            return { now, n: pts.length, first: pts[0]?.time, last: pts.at(-1)?.time, lastVal: pts.at(-1)?.value,
                     legend: g.element.querySelector('.plot-value').textContent, lfo: l.state.outputValue }; }; }""")
    pg.click('#transport-play'); pg.wait_for_timeout(8000); pg.click('#transport-play'); pg.wait_for_timeout(100)
    end = pg.evaluate("visible()")
    check('live: window full of points', end['n'] > 120, json.dumps(end))
    for target in [5.0, 2.0, 0.6]:
        pg.evaluate(f"window.appModules.transport.seek({target})"); pg.wait_for_timeout(80)
        v = pg.evaluate("visible()")
        expect_span = min(3, v['now'])
        check(f'scrub back to {target}s: graph shows the {expect_span:.1f}s before the playhead',
              v['n'] > expect_span * 40 and abs(v['last'] - v['now']) < 0.02 and v['first'] <= max(0, v['now'] - 3) + 0.05, json.dumps(v))
        check(f'scrub back to {target}s: latest point and legend match the restored value', abs(v['lastVal'] - v['lfo']) < 1e-9 and v['legend'] != '–', json.dumps(v))
    if shot:
        pg.evaluate("window.appModules.transport.seek(5.0)"); pg.wait_for_timeout(100)
        pg.screenshot(path=shot, clip={'x': 210, 'y': 0, 'width': 1290, 'height': 420})
    pg.evaluate("window.appModules.transport.seek(7.5)"); pg.wait_for_timeout(80)
    v = pg.evaluate("visible()")
    check('scrub forward again: graph shows the window before 7.5s', v['n'] > 120 and abs(v['last'] - v['now']) < 0.02, json.dumps(v))
    # replay from 2s: graph keeps a full window while the playhead moves forward
    pg.evaluate("window.appModules.transport.seek(2.0)"); pg.click('#transport-play'); pg.wait_for_timeout(1500); pg.click('#transport-play'); pg.wait_for_timeout(50)
    v = pg.evaluate("visible()")
    check('replay: window stays full while playing back', v['n'] > 120 and abs(v['last'] - v['now']) < 0.03, json.dumps(v))
    # edit behind the cache end then play live: old future must not linger in the plot
    pg.evaluate("window.appModules.transport.seek(3.0)"); pg.wait_for_timeout(50)
    pg.evaluate("() => { const s = l.element.querySelector('select'); s.value = 'SQUARE'; s.dispatchEvent(new Event('change')); }")
    pg.click('#transport-play'); pg.wait_for_timeout(1200); pg.click('#transport-play'); pg.wait_for_timeout(50)
    after = pg.evaluate("(() => { const now = window.appModules.transport.getSimTime(); const h = g.state.dataChannels[0].history; return { now, newer: h.filter(p => p.time > now + 1e-9).length, sq: h.filter(p => p.time > 3.05 && p.time <= now).every(p => p.value === 0 || p.value === 1) }; })()")
    check('after an edit + live run, stale future points are gone and new values plotted', after['newer'] == 0 and after['sq'], json.dumps(after))
    pg.click('#transport-reset'); pg.wait_for_timeout(50)
    check('reset clears the plot (only the t=0 value remains)', pg.evaluate("g.state.dataChannels[0].history.length") <= 1)
    check('no page errors', not errs, '; '.join(errs[:3]))
    b.close()
srv.shutdown()
for k, v in results.items(): print(f'{v[:4]}  {k}{v[4:]}')
print('\nFAILED:' if fails else '\nALL PASSED', fails if fails else '')
