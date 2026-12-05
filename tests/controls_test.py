"""Button and Slider controls: interaction, hidden settings, engine output. Usage: python3 -I tests/controls_test.py <repo> [shot.png]"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import open_app, errors

repo = sys.argv[1]; shot = sys.argv[2] if len(sys.argv) > 2 else None
fails = []
def check(name, ok, detail=''):
    print(('PASS  ' if ok else 'FAIL  ') + name + (f'  {detail}' if detail else ''))
    if not ok: fails.append(name)

with open_app(repo, viewport=(1300, 800), skin='classic') as (pg, logs):  # the Classic button: a plain red/green square (Studio's is checked in design_test)
    pg.evaluate("""async () => { window.btn = T.add('input', 80, 80); window.sl = T.add('slider', 360, 100); window.vs = T.add('slider', 760, 60);
        window.d1 = T.add('output', 1000, 60); window.d2 = T.add('output', 1000, 260); T.link(btn, 'out', d1, 'in'); T.link(sl, 'out', d2, 'in');
        vs.updateState({ orient: 'V', name: 'Cutoff', min: 20, max: 20000, taper: 'log', value: 1000, reset: 1000 }); await T.settle(200); }""")
    r = pg.evaluate("({ title: getComputedStyle(btn.titleEl).display, out: btn.outputs[0].element.classList.contains('edge-out'), stitle: getComputedStyle(sl.titleEl).display })")
    check('chromeless: no header, output dot on the edge', r['title'] == 'none' and r['stitle'] == 'none' and r['out'], json.dumps(r))
    pad = pg.evaluate("(() => { const r = btn.internalElements.pad.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()")
    pos0 = pg.evaluate("[btn.x, btn.y]")
    pg.mouse.click(pad['x'], pad['y']); pg.wait_for_timeout(200)
    on = pg.evaluate("({ v: T.out(d1, 'v'), cls: btn.internalElements.pad.className })")
    pg.mouse.click(pad['x'], pad['y']); pg.wait_for_timeout(200)
    check('toggle: click on, click off; pressing does not move the node', on['v'] == 1 and 'on' in on['cls'] and pg.evaluate("T.out(d1, 'v')") == 0 and pg.evaluate("[btn.x, btn.y]") == pos0, json.dumps(on))
    # dragging the pad moves the node and leaves the state unchanged
    pg.mouse.move(pad['x'], pad['y']); pg.mouse.down(); pg.mouse.move(pad['x'] + 60, pad['y'] + 30, steps=6); pg.mouse.up(); pg.wait_for_timeout(150)
    moved = pg.evaluate("({ pos: [btn.x, btn.y], v: btn.state.value })")
    check('dragging the button moves it without pressing it', moved['pos'] != pos0 and moved['v'] == 0, json.dumps(moved))
    pad = pg.evaluate("(() => { const r = btn.internalElements.pad.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()")
    r = pg.evaluate("(() => { const n = btn.element.getBoundingClientRect(), h = btn.outputs[0].element.getBoundingClientRect(), l = btn.internalElements.label.getBoundingClientRect(); return { dy: Math.abs((h.top + h.bottom) / 2 - (n.top + n.bottom) / 2), lx: Math.abs((l.left + l.right) / 2 - (n.left + n.right) / 2), below: l.top >= n.bottom, square: Math.abs(n.width - n.height) }; })()")
    check('square node, output centred on the right edge, label centred underneath', r['dy'] < 1 and r['lx'] < 1 and r['below'] and r['square'] < 1, json.dumps(r))
    # hidden settings: momentary + custom on value
    pg.hover(f"#{pg.evaluate('btn.id')}"); pg.click(f"#{pg.evaluate('btn.id')} .ctl-more"); pg.wait_for_timeout(100)
    check('⋯ opens the settings card', pg.evaluate("!!document.querySelector('.node-popover')"))
    pg.click(".node-popover .np-seg button[data-v='true']")
    pg.fill(".node-popover input[type=number]", '440'); pg.wait_for_timeout(50)
    pg.mouse.click(1250, 760); pg.wait_for_timeout(80)
    check('settings card closes on outside click', not pg.evaluate("!!document.querySelector('.node-popover')"))
    pg.mouse.move(pad['x'], pad['y']); pg.mouse.down(); pg.wait_for_timeout(200)
    held = pg.evaluate("({ v: T.out(d1, 'v'), on: btn.internalElements.pad.classList.contains('on') })"); pg.mouse.up(); pg.wait_for_timeout(200)
    check('momentary: outputs the On value (440) only while held', held['v'] == 440 and held['on'] and pg.evaluate("T.out(d1, 'v')") == 0, json.dumps(held))
    pg.evaluate("btn.internalElements.pad.focus()"); pg.keyboard.down('Space'); pg.wait_for_timeout(150)
    kv = pg.evaluate("T.out(d1, 'v')"); pg.keyboard.up('Space'); pg.wait_for_timeout(150)
    check('Space presses a focused button (and does not toggle the transport)', kv == 440 and pg.evaluate("T.info().mode") == 'stopped', f"{kv} {pg.evaluate('T.info().mode')}")
    # slider: jump + drag, value flows
    tr = pg.evaluate("(() => { const r = sl.internalElements.track.getBoundingClientRect(); return { x: r.x, y: r.y + r.height / 2, w: r.width }; })()")
    pg.mouse.move(tr['x'] + 14 + (tr['w'] - 28) * 0.25, tr['y']); pg.mouse.down(); pg.wait_for_timeout(50)
    a = pg.evaluate("sl.state.value")
    pg.mouse.move(tr['x'] + 14 + (tr['w'] - 28) * 0.8, tr['y'], steps=5); pg.mouse.up(); pg.wait_for_timeout(250)
    b = pg.evaluate("({ v: sl.state.value, out: T.out(d2, 'v'), x: sl.x })")
    check('slider: click jumps to the pointer, dragging follows, output follows', abs(a - 0.25) < 0.02 and abs(b['v'] - 0.8) < 0.02 and abs(b['out'] - b['v']) < 1e-3, f"{a} {b}")
    pg.mouse.move(tr['x'] + 40, tr['y']); pg.mouse.wheel(0, -100); pg.wait_for_timeout(60)
    check('wheel nudges the slider up', pg.evaluate("sl.state.value") > b['v'])
    pg.mouse.dblclick(tr['x'] + 40, tr['y']); pg.wait_for_timeout(60)
    check('double-click resets', pg.evaluate("sl.state.value") == 0.5)
    pg.evaluate("sl.updateState({ min: -1, max: 1, step: 0.25 })"); pg.wait_for_timeout(50)
    pg.mouse.move(tr['x'] + 14 + (tr['w'] - 28) * 0.6, tr['y']); pg.mouse.down(); pg.mouse.up(); pg.wait_for_timeout(50)
    v = pg.evaluate("sl.state.value")
    check('range and step settings (start -1, end 1, step 0.25)', v in (0.0, 0.25) and pg.evaluate("sl.internalElements.range.textContent").startswith('-1'), str(v))
    # vertical log slider
    vt = pg.evaluate("(() => { const r = vs.internalElements.track.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y, h: r.height, w: r.width }; })()")
    check('vertical orientation: tall track', vt['h'] > 150 and vt['w'] < 40, json.dumps(vt))
    pg.mouse.click(vt['x'], vt['y'] + 14 + (vt['h'] - 28) * 0.5); pg.wait_for_timeout(60)
    mid = pg.evaluate("vs.state.value")
    check('log taper: the middle of 20 Hz – 20 kHz is ~632 Hz', 550 < mid < 720, str(mid))
    # resize
    w0 = pg.evaluate("sl.element.offsetWidth")
    g = pg.evaluate("(() => { const r = sl.element.querySelector('.node-resize-grip').getBoundingClientRect(); return { x: r.x + 6, y: r.y + 6 }; })()")
    pg.mouse.move(g['x'], g['y']); pg.mouse.down(); pg.mouse.move(g['x'] + 100, g['y'], steps=4); pg.mouse.up()
    check('corner grip lengthens the slider', pg.evaluate("sl.element.offsetWidth") > w0 + 80)
    # paste keeps settings
    pg.evaluate("(() => { const S = T.M.selectionManager; S.clearSelection(); S.updateSelectionOnNodeClick(vs.id, false); S.copySelectedNodes(); S.pasteNodes(); })()"); pg.wait_for_timeout(150)
    check('copy/paste keeps the slider settings', pg.evaluate("(() => { const n = T.M.nodeManager.nodes.at(-1); return n.type === 'slider' && n.state.orient === 'V' && n.state.taper === 'log' && n.state.name === 'Cutoff'; })()"))
    if shot:
        pg.mouse.move(pad['x'], pad['y']); pg.wait_for_timeout(150); pg.screenshot(path=shot)
    check('no page errors', not errors(logs), json.dumps(errors(logs)[:3]))

print('\nFAILED: ' + '; '.join(fails) if fails else '\nALL PASSED')
sys.exit(1 if fails else 0)
