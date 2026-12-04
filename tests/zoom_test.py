"""Timeline zoom/pan gestures. Usage: python3 -I zoom_test.py <repo> [shot.png]"""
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
    pg = b.new_page(viewport={'width': 1500, 'height': 900}, has_touch=True)
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.goto(f'http://127.0.0.1:{port}/index.html?blank'); pg.wait_for_function('window.appModules && window.appModules.ready')
    V = lambda: pg.evaluate("window.appModules.transportBar.getView()")
    T = lambda: pg.evaluate("window.appModules.transport.getTimelineInfo()")
    pg.evaluate("""() => { const M = window.appModules; const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
        M.nodeManager.addNodeToWorkspace('lfo', 300 - +t[1], 80 - +t[2]); }""")
    pg.click('#transport-play'); pg.wait_for_timeout(6500); pg.click('#transport-play'); pg.wait_for_timeout(50)
    full = T()['viewEnd']
    bx = pg.evaluate("(() => { const r = document.querySelector('.tb-timeline').getBoundingClientRect(); return {x: r.left, y: r.top, w: r.width, h: r.height}; })()")
    tx = lambda t, v: bx['x'] + 14 + ((t - v['start']) / v['span']) * (bx['w'] - 28)
    ty = bx['y'] + 32  # track area (below ruler)
    v0 = V()
    check('starts fitted to the whole scale', v0['fitted'] and abs(v0['span'] - full) < 1e-9, json.dumps(v0))

    # trackpad pinch = wheel with ctrlKey; anchor under the pointer must stay put
    ax = round(tx(3.0, v0)); anchor_t = v0['start'] + ((ax - bx['x'] - 14) / (bx['w'] - 28)) * v0['span']  # events carry whole-pixel coordinates
    pg.evaluate(f"""() => {{ const c = document.querySelector('.tb-timeline');
        for (let i = 0; i < 10; i++) c.dispatchEvent(new WheelEvent('wheel', {{ deltaY: -10, ctrlKey: true, clientX: {ax}, clientY: {ty}, bubbles: true, cancelable: true }})); }}""")
    pg.wait_for_timeout(50); v1 = V()
    anchor_after = v1['start'] + ((ax - bx['x'] - 14) / (bx['w'] - 28)) * v1['span']
    check('trackpad pinch (ctrl+wheel) zooms in', not v1['fitted'] and v1['span'] < full * 0.5, json.dumps(v1))
    check('zoom keeps the time under the pointer fixed', abs(anchor_after - anchor_t) < 1e-6, f"{anchor_after:.6f}")

    # drag in the track pans
    pg.mouse.move(bx['x'] + 700, ty); pg.mouse.down(); pg.mouse.move(bx['x'] + 400, ty, steps=6); pg.mouse.up(); pg.wait_for_timeout(30)
    v2 = V()
    expected = v1['start'] + (300 / (bx['w'] - 28)) * v1['span']
    check('drag in the track pans (and does not scrub)', abs(v2['start'] - expected) < 1e-6 and abs(v2['span'] - v1['span']) < 1e-9, f"start {v1['start']:.3f} -> {v2['start']:.3f} (exp {expected:.3f})")
    t_before = T()['simTime']
    check('pan did not move the playhead', abs(T()['simTime'] - t_before) < 1e-9)

    # click (no drag) in the track still jumps the playhead
    target = v2['start'] + v2['span'] * 0.5
    pg.mouse.click(tx(target, v2), ty); pg.wait_for_timeout(30)
    check('click in the track jumps the playhead (zoomed)', abs(T()['simTime'] - target) < 0.03, f"{T()['simTime']:.3f} vs {target:.3f}")

    # ruler drag scrubs
    v = V(); x0 = tx(T()['simTime'], v)
    pg.mouse.move(bx['x'] + 200, bx['y'] + 8); pg.mouse.down(); pg.mouse.move(bx['x'] + 500, bx['y'] + 8, steps=5); pg.mouse.up()
    exp = v['start'] + ((500 - 14) / (bx['w'] - 28)) * v['span']
    check('dragging on the ruler scrubs', abs(T()['simTime'] - exp) < 0.03 and V()['start'] == v['start'], f"{T()['simTime']:.3f} vs {exp:.3f}")

    # horizontal swipe pans, shift+wheel pans, plain wheel zooms
    v = V()
    pg.evaluate(f"() => document.querySelector('.tb-timeline').dispatchEvent(new WheelEvent('wheel', {{ deltaX: 50, clientX: {bx['x'] + 600}, clientY: {ty}, bubbles: true, cancelable: true }}))")
    check('horizontal trackpad swipe pans', V()['start'] > v['start'] and abs(V()['span'] - v['span']) < 1e-9)
    v = V()
    pg.evaluate(f"() => document.querySelector('.tb-timeline').dispatchEvent(new WheelEvent('wheel', {{ deltaY: -60, shiftKey: true, clientX: {bx['x'] + 600}, clientY: {ty}, bubbles: true, cancelable: true }}))")
    check('Shift+wheel pans', V()['start'] != v['start'] and abs(V()['span'] - v['span']) < 1e-9)
    v = V()
    pg.mouse.move(bx['x'] + 600, ty); pg.mouse.wheel(0, 200); pg.wait_for_timeout(30)
    check('plain mouse wheel zooms (out)', V()['span'] > v['span'] or V()['fitted'], json.dumps(V()))

    # middle-mouse drag pans
    pg.evaluate(f"""() => {{ const c = document.querySelector('.tb-timeline');
        for (let i = 0; i < 10; i++) c.dispatchEvent(new WheelEvent('wheel', {{ deltaY: -10, ctrlKey: true, clientX: {bx['x'] + 600}, clientY: {ty}, bubbles: true, cancelable: true }})); }}""")
    v = V()
    pg.mouse.move(bx['x'] + 600, ty); pg.mouse.down(button='middle'); pg.mouse.move(bx['x'] + 800, ty, steps=4); pg.mouse.up(button='middle')
    check('middle-mouse drag pans', V()['start'] < v['start'], f"{v['start']:.3f} -> {V()['start']:.3f}")

    # touch pinch (two pointers)
    v = V()
    pg.evaluate(f"""() => {{ const c = document.querySelector('.tb-timeline'); const y = {ty};
        const ev = (type, id, x) => c.dispatchEvent(new PointerEvent(type, {{ pointerId: id, pointerType: 'touch', clientX: x, clientY: y, bubbles: true, isPrimary: id === 11 }}));
        ev('pointerdown', 11, {bx['x'] + 600}); ev('pointerdown', 12, {bx['x'] + 700});
        for (let i = 1; i <= 5; i++) {{ ev('pointermove', 11, {bx['x'] + 600} - i * 20); ev('pointermove', 12, {bx['x'] + 700} + i * 20); }}
        ev('pointerup', 11, {bx['x'] + 500}); ev('pointerup', 12, {bx['x'] + 800}); }}""")
    check('two-finger touch pinch zooms in', V()['span'] < v['span'] * 0.6, f"{v['span']:.3f} -> {V()['span']:.3f}")
    check('touch pinch did not move the playhead', abs(T()['simTime'] - exp) < 0.03)

    # follow playhead while playing zoomed in
    pg.keyboard.press('End'); pg.wait_for_timeout(30)
    v = V(); pg.click('#transport-play'); pg.wait_for_timeout(1500)
    vf = V(); t = T()['simTime']
    check('zoomed view follows the playhead while playing (±1 frame: view redraws after the clock ticks)', vf['start'] <= t <= vf['start'] + vf['span'] + 0.04, f"t={t:.2f} view={vf['start']:.2f}..{vf['start'] + vf['span']:.2f}")
    pg.click('#transport-play'); pg.wait_for_timeout(60)
    vp = V(); tp = T()['simTime']
    check('after pausing, playhead still in view', vp['start'] <= tp <= vp['start'] + vp['span'], f"t={tp:.2f} view={vp['start']:.2f}..{vp['start'] + vp['span']:.2f}")
    if shot: pg.screenshot(path=shot, clip={'x': 230, 'y': bx['y'] - 40, 'width': 1270, 'height': 40 + bx['h']})

    # fit
    pg.mouse.dblclick(bx['x'] + 600, ty); pg.wait_for_timeout(30)
    check('double-click fits the whole timeline', V()['fitted'])
    pg.evaluate(f"() => document.querySelector('.tb-timeline').dispatchEvent(new WheelEvent('wheel', {{ deltaY: -200, ctrlKey: true, clientX: {bx['x'] + 600}, clientY: {ty}, bubbles: true, cancelable: true }}))")
    pg.click('#transport-fit'); pg.wait_for_timeout(30)
    check('Fit button fits the whole timeline', V()['fitted'])
    # zoom limits
    pg.evaluate(f"""() => {{ const c = document.querySelector('.tb-timeline');
        for (let i = 0; i < 200; i++) c.dispatchEvent(new WheelEvent('wheel', {{ deltaY: -50, ctrlKey: true, clientX: {bx['x'] + 600}, clientY: {ty}, bubbles: true, cancelable: true }})); }}""")
    check('max zoom is clamped (0.2 s visible)', abs(V()['span'] - 0.2) < 1e-9, str(V()['span']))
    pg.evaluate(f"""() => {{ const c = document.querySelector('.tb-timeline');
        for (let i = 0; i < 200; i++) c.dispatchEvent(new WheelEvent('wheel', {{ deltaY: 50, ctrlKey: true, clientX: {bx['x'] + 600}, clientY: {ty}, bubbles: true, cancelable: true }})); }}""")
    check('zooming all the way out returns to fit', V()['fitted'])
    # workspace not affected
    ws = pg.evaluate("document.getElementById('workspace').style.transform")
    pg.evaluate(f"() => document.querySelector('.tb-timeline').dispatchEvent(new WheelEvent('wheel', {{ deltaY: -100, ctrlKey: true, clientX: {bx['x'] + 600}, clientY: {ty}, bubbles: true, cancelable: true }}))")
    check('timeline gestures do not zoom/pan the node workspace', ws == pg.evaluate("document.getElementById('workspace').style.transform"))
    check('no page errors', not errs, '; '.join(errs[:3]))
    b.close()
srv.shutdown()
for k, v in results.items(): print(f'{v[:4]}  {k}{v[4:]}')
print('\nFAILED:' if fails else '\nALL PASSED', fails if fails else '')
