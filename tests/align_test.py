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

with open_app(repo, viewport=(1500, 950), skin='classic') as (pg, logs):  # positions assume the Classic node sizes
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

    # zip ties use the same alignment: align bar for 2+ ties, snapping while dragging a strap
    pg.keyboard.press('Escape'); pg.mouse.click(1350, 820); pg.wait_for_timeout(50)
    for x, y0, y1 in [(800, 40, 640), (1100, 120, 640)]:
        pg.keyboard.down('Shift'); pg.keyboard.down('z'); pg.mouse.move(x, y0); pg.mouse.down(); pg.mouse.move(x + 5, y1, steps=8); pg.mouse.up(); pg.keyboard.up('z'); pg.keyboard.up('Shift')
    ids = pg.evaluate("[...Z.ties.keys()]")
    check('setup: four ties', len(ids) == 4, str(ids))
    pg.evaluate("Z.clearTieSelection(); T.M.selectionManager.clearSelection();")
    def strap_pt(i):
        return pg.evaluate(f"(() => {{ const t = [...Z.ties.values()][{i}], r = t.el.querySelector('.zip-strap-hit').getBoundingClientRect(); return {{ x: r.left + r.width / 2, y: r.top + r.height / 2 }}; }})()")
    for i in range(4):
        p = strap_pt(i); pg.keyboard.down('Shift'); pg.mouse.click(p['x'], p['y']); pg.keyboard.up('Shift')
    pg.wait_for_timeout(80)
    check('align bar appears for 2+ selected ties', bar() and pg.evaluate("document.querySelector('#align-bar .align-count').textContent") == '4 ties')
    TR = "[...Z.ties.values()].map(t => Z.tieRect(t))"
    click('top'); r = pg.evaluate(f"{TR}.map(r => r.y0)")
    check('ties: align top', max(r) - min(r) < 1e-6, str(r))
    click('hcenter'); r = pg.evaluate(f"{TR}.map(r => (r.x0 + r.x1) / 2)")
    check('ties: align centres', max(r) - min(r) < 1e-6, str(r))
    pg.evaluate("[...Z.ties.values()].forEach((t, i) => Z.moveTieBy(t.id, [0, 300, 90, 700][i], 0))")
    click('distH')
    gaps = pg.evaluate(f"(() => {{ const rs = {TR}.sort((a, b) => a.x0 - b.x0); return rs.slice(1).map((r, i) => r.x0 - rs[i].x1); }})()")
    check('ties: space evenly left to right', max(gaps) - min(gaps) < 1e-6, str(gaps))
    pg.keyboard.press('Alt+Shift+ArrowDown'); pg.wait_for_timeout(50)
    r = pg.evaluate(f"{TR}.map(r => r.y1)")
    check('ties: Alt+Shift+↓ aligns bottoms', max(r) - min(r) < 1e-6, str(r))
    # drag one tie so its centre lands a few px from another tie's centre line -> snaps
    pg.keyboard.press('Escape'); pg.evaluate("Z.clearTieSelection()")
    pg.evaluate("Z.moveTieBy([...Z.ties.values()][0].id, 0, -150)")
    info = pg.evaluate("(() => { const t = [...Z.ties.values()], s = T.M.workspaceManager.getScale(); return { dx: (t[1].x - t[0].x) * s }; })()")
    p = strap_pt(0)
    pg.mouse.move(p['x'], p['y']); pg.mouse.down(); pg.mouse.move(p['x'] + 30, p['y'] + 5, steps=3); pg.mouse.move(p['x'] + info['dx'] - 4, p['y'] + 10, steps=6)
    mid = pg.evaluate("""(() => { const t = [...Z.ties.values()], lines = (r) => [r.x0, (r.x0 + r.x1) / 2, r.x1];
        const mine = lines(Z.tieRect(t[0])), others = [...t.slice(1).map(Z.tieRect), ...T.M.nodeManager.nodes.map(n => ({ x0: n.x, x1: n.x + n.element.offsetWidth }))].flatMap(lines);
        return { guides: document.querySelectorAll('.align-guide').length, lined: mine.some(a => others.some(b => Math.abs(a - b) < 1e-6)) }; })()""")
    pg.mouse.up(); pg.wait_for_timeout(50)
    check('dragging a tie snaps it into line with other ties / nodes (guide shown)', mid['guides'] >= 1 and mid['lined'], json.dumps(mid))

    # drop a node onto a wire to insert it
    pg.evaluate("T.M.nodeManager.clearAllNodes(); Z.clearAll();")
    pg.evaluate("window.osc = T.add('oscillator', 60, 120); window.ao = T.add('audio_out', 1150, 120); window.flt = T.add('filter', 500, 560); T.link(osc, 'out', ao, 'l');")
    pg.wait_for_timeout(100)
    def drag_to_wire(node, alt=False, wire='T.M.connectionManager.connections[0]'):
        p0 = pg.evaluate(f"(() => {{ const r = {node}.titleEl.getBoundingClientRect(); return {{ x: r.x + r.width / 2, y: r.y + 10 }}; }})()")
        mid = pg.evaluate("(() => { const p = " + wire + ".pathElement, q = p.getPointAtLength(p.getTotalLength() / 2), r = document.getElementById('workspace-container').getBoundingClientRect(); return { x: q.x + r.left, y: q.y + r.top }; })()")
        h = pg.evaluate(f"{node}.element.offsetHeight / 2 - 10")
        if alt: pg.keyboard.down('Alt')
        pg.mouse.move(p0['x'], p0['y']); pg.mouse.down(); pg.mouse.move(p0['x'] + 20, p0['y'] - 20, steps=3)
        pg.mouse.move(mid['x'], mid['y'] - h, steps=8)
        hl = pg.evaluate("T.M.connectionManager.connections.some(c => c.pathElement.classList.contains('connection-insert'))")
        pg.mouse.up()
        if alt: pg.keyboard.up('Alt')
        pg.wait_for_timeout(150)
        return hl
    wires = lambda: pg.evaluate("T.M.connectionManager.connections.map(c => { const f = T.M.nodeManager.getNodeById(c.fromNode), t = T.M.nodeManager.getNodeById(c.toNode); return f.type + '.' + f.outputs.find(h => h.id === c.fromHandle).key + '>' + t.type + '.' + t.inputs.find(h => h.id === c.toHandle).key; }).sort()")
    hl = drag_to_wire('flt', alt=True)
    check('holding Alt: dragging over a wire does not insert', not hl and wires() == ['oscillator.out>audio_out.l'], str(wires()))
    hl = drag_to_wire('flt')
    check('dragging an unconnected node over a wire highlights it', hl)
    check('dropping it inserts the node between the two (audio in -> audio out)', wires() == ['filter.out>audio_out.l', 'oscillator.out>filter.in'], str(wires()))
    pg.evaluate("window.dly = T.add('delay', 900, 620);")
    hl = drag_to_wire('dly', wire="T.M.connectionManager.connections.find(c => c.toNode === ao.id)")
    check('inserting into a chain again: filter -> delay -> audio out', wires() == ['delay.out>audio_out.l', 'filter.out>delay.in', 'oscillator.out>filter.in'], str(wires()))
    n_before = wires()
    hl = drag_to_wire('flt')
    check('a node that already has wires is not inserted', not hl and wires() == n_before, str(wires()))

    # colour node is a plain square
    r = pg.evaluate("""async () => { const c = T.add('vector_color', 300, 300); await T.settle(100);
        const rr = c.element.getBoundingClientRect(); return { w: rr.width, h: rr.height, title: getComputedStyle(c.titleEl).display }; }""")
    check('Colour node is a plain square with no header', abs(r['w'] - r['h']) < 1 and r['title'] == 'none', json.dumps(r))
    check('no page errors', not errors(logs), json.dumps(errors(logs)[:3]))

print('\nFAILED: ' + '; '.join(fails) if fails else '\nALL PASSED')
sys.exit(1 if fails else 0)
