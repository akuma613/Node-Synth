"""Blender-style timeline behaviour. Usage: python3 -I timeline_test.py <repo> [shot.png]"""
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
    I = lambda: pg.evaluate("window.appModules.transport.getTimelineInfo()")
    pg.evaluate("""() => { const M = window.appModules; const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
        const place = (ty, x, y) => M.nodeManager.addNodeToWorkspace(ty, x - +t[1], y - +t[2]);
        window.l = place('lfo', 300, 80); window.r = place('random_value', 600, 80); r.updateState({ tempo: 240, interpolationMode: 'LINEAR' });
        window.g = place('graph_plotter', 900, 80);
        const C = M.connectionManager; C.startConnectionDrawing(l.outputs[0]); C.finaliseConnection(g.inputs[0].element);
        window.rec = []; window.recOn = false;
        M.transport.onTransportChange(() => { if (window.recOn) rec.push({ t: M.transport.getSimTime(), l: l.state.outputValue, r: r.state.currentOutputValue, replay: M.transport.isReplaying() }); }); }""")

    # 1. first run: scale stretches
    pg.evaluate("window.recOn = true"); pg.click('#transport-play'); pg.wait_for_timeout(2000)
    i1 = I()
    check('first run: below 5s the scale is the 5s minimum', i1['viewEnd'] == 5 and i1['maxReached'] > 1.5, json.dumps(i1))
    pg.wait_for_timeout(4200)
    i2 = I()
    check('first run: past 5s the timeline stretches with the sim (viewEnd == maxReached)', i2['viewEnd'] > 5.5 and abs(i2['viewEnd'] - i2['simTime']) < 0.05, json.dumps(i2))
    px_at_end = pg.evaluate("""() => { const c = document.querySelector('.tb-timeline'); const r = c.getBoundingClientRect(); return r.width; }""")
    pg.click('#transport-play'); pg.evaluate("window.recOn = false"); pg.wait_for_timeout(50)
    i2 = I()  # reference scale/cache, taken after pausing
    live = pg.evaluate("rec.filter(x => !x.replay)")

    # 2. rewind with a mouse click on the timeline: scale preserved
    box = pg.evaluate("(() => { const r = document.querySelector('.tb-timeline').getBoundingClientRect(); return {x: r.left, y: r.top, w: r.width, h: r.height}; })()")
    target = 2.0
    x = box['x'] + 14 + (target / i2['viewEnd']) * (box['w'] - 28)
    pg.mouse.click(x, box['y'] + box['h'] / 2); pg.wait_for_timeout(100)
    i3 = I()
    check('mouse click on timeline scrubs there', abs(i3['simTime'] - target) < 0.05, f"{i3['simTime']:.3f}")
    check('rewind keeps the scale and the cache', i3['viewEnd'] == i2['viewEnd'] and i3['cacheEnd'] == i2['cacheEnd'], json.dumps(i3))
    # drag scrub
    pg.mouse.move(x, box['y'] + 8); pg.mouse.down(); pg.mouse.move(x + 200, box['y'] + 8, steps=6); pg.mouse.up()
    check('dragging on the ruler scrubs', I()['simTime'] > i3['simTime'] + 0.3, f"{I()['simTime']:.3f}")
    pg.mouse.click(x, box['y'] + box['h'] / 2)

    # 3. play from rewound point = replay of identical values, playhead moving forward
    pg.evaluate("rec.length = 0; window.recOn = true"); pg.keyboard.press('Space'); pg.wait_for_timeout(1500); pg.keyboard.press('Space'); pg.evaluate("window.recOn = false")
    rep = pg.evaluate("rec.filter(x => x.replay)")
    # Compare at identical simulation steps: replay restores the recorded step at or before t, so every
    # replay sample taken exactly on a step that was also sampled live must match it exactly.
    import math
    STEP = 1 / 120
    live_by_step = {round(s['t'] / STEP): s for s in live}
    matched = 0; bad = []
    step_of = lambda t: math.floor((t + 1e-6) / STEP)   # same tolerance the transport uses
    for s in rep:
        k = step_of(s['t'])
        if k not in live_by_step: continue
        ref = live_by_step[k]; matched += 1
        if abs(s['l'] - ref['l']) > 1e-9 or abs(s['r'] - ref['r']) > 1e-9: bad.append((s['t'], s['l'], ref['l']))
    off = [s for s in rep if abs(s['l'] - (math.sin(2 * math.pi * (step_of(s['t']) * STEP)) + 1) / 2) > 1e-6]
    check('replay: playhead moves forward through existing time', len(rep) > 20 and rep[-1]['t'] > rep[0]['t'] + 1.0, f"{len(rep)} frames {rep[0]['t']:.2f}->{rep[-1]['t']:.2f}" if rep else 'none')
    check('replay: values identical to the original run at the same steps (incl. random)', matched > 5 and not bad, f"{matched} matched; " + json.dumps(bad[:3]))
    check('replay: LFO value always equals the recorded step at or before the playhead', not off, json.dumps(off[:2]))
    i4 = I()
    check('replay: cache and scale untouched', i4['cacheEnd'] == i2['cacheEnd'] and i4['viewEnd'] == i2['viewEnd'])

    # 4. edit during replay -> cache after now discarded, scale kept, continues live
    pg.keyboard.press('Space'); pg.wait_for_timeout(300)
    t_edit = I()['simTime']
    pg.evaluate("""() => { const sel = l.element.querySelector('select'); sel.value = 'SQUARE'; sel.dispatchEvent(new Event('change')); }""")
    i5 = I()
    check('edit during replay: cache cut at the edit, scale kept', abs(i5['cacheEnd'] - t_edit) < 0.05 and i5['maxReached'] == i2['maxReached'] and not i5['replaying'], json.dumps(i5))
    pg.wait_for_timeout(500)
    i6 = I()
    check('edit during replay: continues live from there', i6['cacheEnd'] > i5['cacheEnd'] + 0.3 and not i6['replaying'] and i6['viewEnd'] == i2['viewEnd'], json.dumps(i6))
    pg.keyboard.press('Space')
    check('square wave now in effect after the edit', l_out := pg.evaluate("l.state.outputValue") in (0, 1), str(pg.evaluate("l.state.outputValue")))

    # 5. pause + edit at an earlier point also invalidates the future
    pg.keyboard.press('Home'); pg.wait_for_timeout(50)
    check('Home jumps to start', I()['simTime'] == 0)
    pg.keyboard.press('ArrowRight'); pg.keyboard.press('ArrowRight'); pg.wait_for_timeout(50)
    t_step = I()['simTime']
    check('→ steps forward one recorded frame at a time', 0 < t_step < 0.1, f"{t_step:.4f}")
    pg.keyboard.press('ArrowLeft'); pg.wait_for_timeout(30)
    check('← steps back', 0 < I()['simTime'] < t_step, f"{I()['simTime']:.4f}")
    pg.keyboard.press('End'); pg.wait_for_timeout(30)
    check('End jumps to the end of the cache', abs(I()['simTime'] - I()['cacheEnd']) < 1e-9)
    pg.mouse.click(x, box['y'] + box['h'] / 2); pg.wait_for_timeout(30)
    pg.evaluate("() => { const C = window.appModules.connectionManager; C.removeConnectionById(C.connections[0].id); }")
    i7 = I()
    check('paused edit (removing a wire) also discards the future', abs(i7['cacheEnd'] - i7['simTime']) < 1e-9 and i7['maxReached'] == i2['maxReached'], json.dumps(i7))
    if shot:
        pg.screenshot(path=shot, clip={'x': 230, 'y': 760, 'width': 1270, 'height': 140})
    # 6. reset clears scale
    pg.click('#transport-reset'); pg.wait_for_timeout(50)
    i8 = I()
    check('reset: scale back to minimum, nothing cached', i8['viewEnd'] == 5 and i8['maxReached'] == 0 and i8['cacheEnd'] == 0 and i8['simTime'] == 0, json.dumps(i8))
    check('no page errors', not errs, '; '.join(errs[:3]))
    b.close()
srv.shutdown()
for k, v in results.items(): print(f'{v[:4]}  {k}{v[4:]}')
print('\nFAILED:' if fails else '\nALL PASSED', fails if fails else '')
