"""Node alignment (toolbar, shortcuts, snap guides), zip-tie angles, square Colour node.
Usage: python3 -I tests/align_test.py <repo> [shot.png]"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import open_app, errors

repo = sys.argv[1]; shot = sys.argv[2] if len(sys.argv) > 2 else None
fails = []
def check(name, ok, detail=''):
    print(('PASS  ' if ok else 'FAIL  ') + name + (f'  {detail}' if detail else ''))
    if not ok: fails.append(name)

with open_app(repo, viewport=(1500, 950)) as (pg, logs):
    pg.evaluate("""() => {
        window.a = T.add('float_input', 80, 60); window.b = T.add('lfo', 420, 140); window.c = T.add('noise', 260, 420); window.d = T.add('output', 760, 300);
        window.sel = (...ns) => { const S = T.M.selectionManager; S.clearSelection(); ns.forEach(n => S.updateSelectionOnNodeClick(n.id, true)); };
        window.R = n => ({ x0: n.x, y0: n.y, x1: n.x + n.element.offsetWidth, y1: n.y + n.element.offsetHeight }); }""")
    bar = lambda: pg.evaluate("document.getElementById('align-bar').classList.contains('visible')")
    pg.evaluate("sel(a)"); pg.wait_for_timeout(80)
    check('align bar hidden with one node selected', not bar())
    pg.evaluate("sel(a, b)"); pg.wait_for_timeout(80)
    check('align bar appears with two selected; distribute disabled (needs 3)', bar() and pg.evaluate("document.querySelector('[data-align=distH]').disabled"))
    def click(kind):
        pg.click(f'[data-align="{kind}"]'); pg.wait_for_timeout(60)
    pg.evaluate("sel(a, b, c)"); pg.wait_for_timeout(80)
    click('left'); r = pg.evaluate("[a, b, c].map(n => R(n).x0)")
    check('align left', len(set(r)) == 1, str(r))
    click('right'); r = pg.evaluate("[a, b, c].map(n => R(n).x1)")
    check('align right', max(r) - min(r) < 1, str(r))
    click('hcenter'); r = pg.evaluate("[a, b, c].map(n => (R(n).x0 + R(n).x1) / 2)")
    check('align centres', max(r) - min(r) <= 1, str(r))
    click('top'); r = pg.evaluate("[a, b, c].map(n => R(n).y0)")
    check('align top', len(set(r)) == 1, str(r))
    click('bottom'); r = pg.evaluate("[a, b, c].map(n => R(n).y1)")
    check('align bottom', max(r) - min(r) < 1, str(r))
    click('vcenter'); r = pg.evaluate("[a, b, c].map(n => (R(n).y0 + R(n).y1) / 2)")
    check('align middles', max(r) - min(r) <= 1, str(r))
    pg.evaluate("a.updateState({}); updated = 0; T.M.nodeManager.updateMovedNode(a.id, a.x, 100); T.M.nodeManager.updateMovedNode(b.id, b.x, 500); T.M.nodeManager.updateMovedNode(c.id, c.x, 200);")
    click('distV')
    gaps = pg.evaluate("(() => { const s = [a, b, c].sort((p, q) => p.y - q.y); return [R(s[1]).y0 - R(s[0]).y1, R(s[2]).y0 - R(s[1]).y1]; })()")
    check('space evenly top-to-bottom gives equal gaps', abs(gaps[0] - gaps[1]) <= 1, str(gaps))
    pg.evaluate("T.M.nodeManager.updateMovedNode(a.id, 60, a.y); T.M.nodeManager.updateMovedNode(b.id, 900, b.y); T.M.nodeManager.updateMovedNode(c.id, 300, c.y);")
    pg.mouse.click(1300, 880)  # focus the page (timeline area is outside selection logic? use workspace corner)
    pg.evaluate("sel(a, b, c)")
    pg.keyboard.press('Alt+Shift+KeyH'); pg.wait_for_timeout(60)
    gaps = pg.evaluate("(() => { const s = [a, b, c].sort((p, q) => p.x - q.x); return [R(s[1]).x0 - R(s[0]).x1, R(s[2]).x0 - R(s[1]).x1]; })()")
    check('Alt+Shift+H spaces evenly left-to-right', abs(gaps[0] - gaps[1]) <= 1, str(gaps))
    t0 = pg.evaluate("T.info().simTime")
    pg.keyboard.press('Alt+Shift+ArrowLeft'); pg.wait_for_timeout(60)
    r = pg.evaluate("[a, b, c].map(n => R(n).x0)")
    check('Alt+Shift+← aligns left (and does not move the timeline)', len(set(r)) == 1 and pg.evaluate("T.info().simTime") == t0, str(r))

    # snap guides while dragging: drag d so its left edge comes within a few px of a's left edge
    pg.evaluate("""(() => { T.M.selectionManager.clearSelection(); const W = T.M.workspaceManager, s = W.getScale();
        const wx = (x) => (x - W.getTranslateX()) / s, wy = (y) => (y - W.getTranslateY()) / s;
        T.M.nodeManager.updateMovedNode(a.id, wx(100), wy(80)); T.M.nodeManager.updateMovedNode(b.id, wx(700), wy(80)); T.M.nodeManager.updateMovedNode(c.id, wx(1100), wy(80));
        T.M.nodeManager.updateMovedNode(d.id, a.x + 230, a.y + 330); })()""")
    pos = pg.evaluate("(() => { const r = d.titleEl.getBoundingClientRect(); return { x: r.x + 20, y: r.y + 8 }; })()")
    scale = pg.evaluate("T.M.workspaceManager.getScale()")
    pg.mouse.move(pos['x'], pos['y']); pg.mouse.down()
    pg.mouse.move(pos['x'] - 120, pos['y'] + 3, steps=4); pg.mouse.move(pos['x'] - (230 - 4) * scale, pos['y'] + 6, steps=6)
    mid = pg.evaluate("({ guides: document.querySelectorAll('.align-guide').length, dx: d.x - a.x })")
    pg.mouse.up(); pg.wait_for_timeout(50)
    check('dragging near another node snaps its edge and shows a guide', mid['guides'] >= 1 and abs(mid['dx']) < 1e-6, json.dumps(mid))
    check('guides disappear on release', pg.evaluate("document.querySelectorAll('.align-guide').length") == 0)
    pos = pg.evaluate("(() => { const r = d.titleEl.getBoundingClientRect(); return { x: r.x + 20, y: r.y + 8 }; })()")
    pg.keyboard.down('Alt'); pg.mouse.move(pos['x'], pos['y']); pg.mouse.down(); pg.mouse.move(pos['x'] + 40, pos['y'], steps=3); pg.mouse.move(pos['x'] + 3 * scale, pos['y'] + 50, steps=4)
    free = pg.evaluate("({ guides: document.querySelectorAll('.align-guide').length, dx: d.x - a.x })"); pg.mouse.up(); pg.keyboard.up('Alt')
    check('holding Alt drags freely (no snap)', free['guides'] == 0 and abs(free['dx'] - 3) < 0.6, json.dumps(free))

    # zip tie angles
    pg.evaluate("""() => { T.M.nodeManager.clearAllNodes();
        window.srcs = [0, 1, 2].map(i => T.add('float_input', 240, 60 + i * 190)); window.dsts = [0, 1, 2].map(i => T.add('output', 1100, 60 + i * 190));
        srcs.forEach((s, i) => T.link(s, 'out', dsts[i], 'in')); window.Z = T.M.zipTies; }""")
    pg.wait_for_timeout(100)
    pg.keyboard.down('z'); pg.mouse.move(700, 60); pg.mouse.down(); pg.mouse.move(790, 560, steps=8); pg.mouse.up(); pg.keyboard.up('z')
    ang = lambda: pg.evaluate("Z.displayAngle([...Z.ties.values()][0])")
    a0 = ang()
    check('a tie drawn at a slant has an arbitrary angle', a0 % 15 != 0, str(a0))
    pg.keyboard.down('Shift'); pg.keyboard.down('z'); pg.mouse.move(820, 40); pg.mouse.down(); pg.mouse.move(905, 580, steps=8); pg.mouse.up(); pg.keyboard.up('z'); pg.keyboard.up('Shift')
    check('holding Shift while drawing snaps the new tie to 15° steps', pg.evaluate("Z.displayAngle([...Z.ties.values()][1])") % 15 == 0, str(pg.evaluate("Z.displayAngle([...Z.ties.values()][1])")))
    strap = pg.evaluate("(() => { const ln = [...Z.ties.values()][0].el.querySelector('.zip-strap-hit'); const r = ln.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()")
    pg.mouse.click(strap['x'], strap['y']); pg.wait_for_timeout(50)
    label = pg.evaluate("[...Z.ties.values()][0].el.querySelector('.zip-label').textContent")
    check('a selected tie shows its angle', label.endswith('°'), label)
    pg.keyboard.press('q'); pg.wait_for_timeout(30)
    check('Q snaps to the nearest 45°', ang() % 45 == 0, str(ang()))
    pg.keyboard.press('r'); pg.wait_for_timeout(30); a1 = ang()
    pg.keyboard.press('Alt+r'); pg.wait_for_timeout(30)
    check('R steps to exact 15° angles; Alt+R to 5°', a1 % 15 == 0 and ang() % 5 == 0, f"{a1} {ang()}")
    order0 = pg.evaluate("(() => { const t = [...Z.ties.values()][0]; return t.wireIds.map(id => Z.getSlot(t.id, id).y); })()")
    pg.mouse.click(strap['x'], strap['y'], button='right'); pg.wait_for_timeout(80)
    pg.click('.zip-menu [data-angle="0"]'); pg.wait_for_timeout(30)
    check('menu: Horizontal', ang() == 0, str(ang()))
    pg.click('.zip-menu [data-angle="90"]'); pg.wait_for_timeout(30)
    order1 = pg.evaluate("(() => { const t = [...Z.ties.values()][0]; return t.wireIds.map(id => Z.getSlot(t.id, id).y); })()")
    check('menu: Vertical, without reversing the wire order', ang() == 90 and (order1 == sorted(order1)) == (order0 == sorted(order0)), f"{ang()} {order0} {order1}")
    pg.fill('.zip-menu-deg', '30'); pg.wait_for_timeout(30)
    check('menu: typing an exact angle', ang() == 30, str(ang()))
    if shot: pg.screenshot(path=shot)
    pg.keyboard.press('Escape')

    # colour node is a plain square
    r = pg.evaluate("""async () => { const c = T.add('vector_color', 300, 300); await T.settle(100);
        const rr = c.element.getBoundingClientRect(); return { w: rr.width, h: rr.height, title: getComputedStyle(c.titleEl).display }; }""")
    check('Colour node is a plain square with no header', abs(r['w'] - r['h']) < 1 and r['title'] == 'none', json.dumps(r))
    check('no page errors', not errors(logs), json.dumps(errors(logs)[:3]))

print('\nFAILED: ' + '; '.join(fails) if fails else '\nALL PASSED')
sys.exit(1 if fails else 0)
