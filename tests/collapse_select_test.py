"""Collapsible nodes (title button; graphics and wired ports stay) and box select (Shift+drag; zip ties included).
Usage: python3 -I tests/collapse_select_test.py <repo> [shot-dir]"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import open_app, errors

repo = sys.argv[1]; shots = sys.argv[2] if len(sys.argv) > 2 else None
fails = []
def check(name, ok, detail=''):
    print(('PASS  ' if ok else 'FAIL  ') + name + (f'  {detail}' if detail else ''))
    if not ok: fails.append(name)

PRE = """const nm = window.appModules.nodeManager, cm = window.appModules.connectionManager, sm = window.appModules.selectionManager, zt = window.appModules.zipTies;
const vis = (el) => !!el && el.offsetParent !== null && el.getBoundingClientRect().height > 0;
const center = (el) => { const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
const wireEnd = (c) => { const d = c.pathElement.getAttribute('d').trim().split(/[ ,MCL]+/).filter(Boolean).map(Number); return [d[0], d[1], d[d.length - 2], d[d.length - 1]]; };"""
def js(pg, body):
    return pg.evaluate(f"async () => {{ {PRE}\n{body} }}")

with open_app(repo, viewport=(1500, 950)) as (pg, logs):
    js(pg, """window.osc = T.add('oscillator', 60, 60); window.flt = T.add('filter', 420, 60); window.mth = T.add('math_op', 420, 470);
        window.out = T.add('output', 760, 470); window.env = T.add('envelope', 60, 420);
        T.link(osc, 'out', flt, 'in'); T.link(env, 'out', flt, 'cutoff'); T.link(env, 'out', mth, 'a'); T.link(mth, 'out', out, 'in');
        await T.settle(200);""")
    # --- collapse with the title button -----------------------------------------------------------------------
    before = js(pg, "return { h: flt.element.offsetHeight, w: flt.element.offsetWidth };")
    bx, by = js(pg, "return center(flt.collapseBtn);")
    pg.mouse.click(bx, by); pg.wait_for_timeout(250)
    r = js(pg, """const cut = flt.inputs.find(h => h.key === 'cutoff'), inn = flt.inputs.find(h => h.key === 'in'), q = flt.inputs.find(h => h.key === 'q');
        const c = cm.connections.find(c => c.toHandle === cut.id); const [, , ex, ey] = wireEnd(c);
        const svg = document.getElementById('connections-svg').getBoundingClientRect(); const [hx, hy] = center(cut.element);
        return { collapsed: flt.collapsed, h: flt.element.offsetHeight, w: flt.element.offsetWidth, screen: vis(flt.element.querySelector('canvas.response-canvas')),
            select: vis(flt.element.querySelector('select')), cut: vis(cut.element), inn: vis(inn.element), q: vis(q?.element), pill: vis(flt.internalElements.pills?.q),
            wireOff: Math.hypot(ex + svg.x - hx, ey + svg.y - hy) };""")
    check('the title button collapses a node: much shorter, same width (it has a graphic)', r['collapsed'] and r['h'] < before['h'] * 0.6 and r['w'] == before['w'], f"{before} -> h {r['h']} w {r['w']}")
    check('collapsed keeps the graphic, hides controls and unwired ports', r['screen'] and not r['select'] and not r['pill'] and not r['q'], json.dumps(r))
    check('wired ports stay, and their wires end on them', r['cut'] and r['inn'] and r['wireOff'] < 3, f"{r['wireOff']:.1f}px")
    r = js(pg, """osc.updateState({ wave: 'square' }); return { btn: osc.titleEl.contains(osc.collapseBtn), text: osc.titleTextEl.textContent };""")
    check('a title that changes keeps its collapse button', r['btn'] and 'square' in r['text'].lower(), json.dumps(r))
    r = js(pg, """mth.collapseBtn.click(); await T.settle(50); return { h: mth.element.offsetHeight, w: mth.element.offsetWidth, graphic: mth.element.classList.contains('has-graphic') };""")
    check('a node without graphics collapses to its title and port rails, narrower', not r['graphic'] and r['h'] < 80 and r['w'] < 240, json.dumps(r))
    # --- multi-select toggles together; expand restores ----------------------------------------------------------
    r = js(pg, """sm.clearSelection(); sm.updateSelectionOnNodeClick(osc.id, false); sm.updateSelectionOnNodeClick(env.id, true);
        const h0 = env.element.offsetHeight; osc.collapseBtn.click(); await T.settle(50);
        return { osc: osc.collapsed, env: env.collapsed, shorter: env.element.offsetHeight < h0, envGraphic: vis(env.element.querySelector('canvas.env-editor')) };""")
    check('with several nodes selected the button collapses them all', r['osc'] and r['env'] and r['shorter'] and r['envGraphic'], json.dumps(r))
    r = js(pg, """flt.collapseBtn.click(); await T.settle(50); return { h: flt.element.offsetHeight, w: flt.element.offsetWidth, pill: vis(flt.internalElements.pills.q), inline: flt.element.style.width };""")
    check('expanding restores the node exactly', r['h'] == before['h'] and r['w'] == before['w'] and r['pill'] and r['inline'] == '', f"{before} -> {r}")
    # --- saved with the node; copy/paste keeps it --------------------------------------------------------------
    r = js(pg, """const data = env.serialize(); sm.clearSelection(); sm.updateSelectionOnNodeClick(env.id, false); sm.copySelectedNodes(); sm.pasteNodes(); await T.settle(50);
        const pasted = nm.nodes.find(n => n.type === 'envelope' && n.id !== env.id);
        const lv = window.appModules.groups.captureLevel(); window.appModules.groups.loadLevel(lv); await T.settle(100);
        const back = nm.getNodeById(env.id);
        return { saved: data.collapsed === true, pasted: !!pasted?.collapsed, reloaded: !!back?.collapsed, w: back?.element.style.width };""")
    check('collapsed is saved with the node (copy/paste and save/load keep it)', r['saved'] and r['pasted'] and r['reloaded'] and r['w'].endswith('px'), json.dumps(r))
    # --- a wire dropped on a collapsed node's body finds a port --------------------------------------------------
    r = js(pg, """const o = nm.nodes.find(n => n.type === 'oscillator'); const lfo = T.add('lfo', 820, 60); await T.settle(50);
        if (!o.collapsed) o.setCollapsed(true); await T.settle(50);
        cm.startConnectionDrawing(lfo.outputs[0]); cm.finaliseConnection(o.element.querySelector('.canvas-fill'));
        const c = cm.connections.find(c => c.fromNode === lfo.id); const h = c && o.inputs.find(h => h.id === c.toHandle);
        await T.settle(50); return { to: h?.key, visible: vis(h?.element) };""")
    check('dropping a wire on a collapsed node connects it to a free port of the same type', r['to'] == 'freq' and r['visible'], json.dumps(r))
    if shots: pg.screenshot(path=f'{shots}/collapsed.png')

    # --- box select ------------------------------------------------------------------------------------------------
    js(pg, """nm.clearAllNodes(); zt.clearAll(); await T.settle(50);
        window.a = T.add('math_op', 80, 80); window.b = T.add('math_op', 80, 330); window.c = T.add('math_op', 520, 200); window.far = T.add('output', 1000, 600);
        T.link(a, 'out', c, 'a'); T.link(b, 'out', c, 'b'); await T.settle(100);
        const conns = cm.connections.filter(x => x.toNode === c.id).map(x => x.id);
        zt.importTies([{ x: (a.x + a.element.offsetWidth + c.x) / 2, y: (a.y + b.y + b.element.offsetHeight) / 2, angle: Math.PI / 2, spacing: 14, wires: [0, 1] }], cm.connections.filter(x => conns.includes(x.id)), [[0], [0]]);
        window.tieId = [...zt.ties.keys()][0]; await T.settle(50);""")
    box = js(pg, """const ws = document.getElementById('workspace-container').getBoundingClientRect(), W = window.appModules.workspaceManager, s = W.getScale();
        const sx = (x) => ws.x + W.getTranslateX() + x * s, sy = (y) => ws.y + W.getTranslateY() + y * s;
        const t = zt.ties.get(tieId); return { x0: sx(a.x) - 30, y0: sx(0) * 0 + sy(a.y) - 30, x1: sx(t.x) + 20, y1: sy(b.y + b.element.offsetHeight) + 20, ws };""")
    pg.keyboard.down('Shift'); pg.mouse.move(box['x0'], box['y0']); pg.mouse.down()
    pg.mouse.move((box['x0'] + box['x1']) / 2, (box['y0'] + box['y1']) / 2, steps=4)
    shown = js(pg, "return vis(document.getElementById('select-box'));")
    pg.mouse.move(box['x1'], box['y1'], steps=4); pg.mouse.up(); pg.keyboard.up('Shift'); pg.wait_for_timeout(100)
    r = js(pg, "return { nodes: sm.selectedNodeIds.map(id => nm.getNodeById(id).type).sort(), ties: zt.getSelectedTieIds().length, box: !!document.getElementById('select-box') };")
    check('Shift+drag draws a box and selects the nodes and zip ties it touches', shown and len(r['nodes']) == 2 and r['ties'] == 1 and not r['box'], json.dumps(r))
    # drag the tie: the selected nodes come along
    before = js(pg, "const t = zt.ties.get(tieId); return { a: [a.x, a.y], b: [b.x, b.y], t: [t.x, t.y], c: [c.x, c.y] };")
    moved = lambda k: [round(after[k][0] - before[k][0], 1), round(after[k][1] - before[k][1], 1)]
    hx, hy = js(pg, "const t = zt.ties.get(tieId); return center(t.el.querySelector('.zip-strap-hit'));")
    pg.mouse.move(hx, hy); pg.mouse.down(); pg.mouse.move(hx - 30, hy + 10, steps=5); pg.mouse.move(hx - 60, hy + 20, steps=5); pg.mouse.up(); pg.wait_for_timeout(100)
    after = js(pg, "const t = zt.ties.get(tieId); return { a: [a.x, a.y], b: [b.x, b.y], t: [t.x, t.y], c: [c.x, c.y], sel: sm.selectedNodeIds.length };")
    check('dragging a selected zip tie moves the selected nodes too', moved('a') == moved('t') and moved('b') == moved('t') and moved('t')[0] < -40 and after['sel'] == 2, json.dumps({k: moved(k) for k in ['a', 'b', 't', 'c']}))
    # drag one selected node: the others and the tie come too (the unselected display stays)
    before = js(pg, "const t = zt.ties.get(tieId); return { a: [a.x, a.y], b: [b.x, b.y], t: [t.x, t.y], c: [c.x, c.y] };")
    tx, ty = js(pg, "const r = a.titleEl.getBoundingClientRect(); return [r.x + r.width / 2, r.y + 10];")
    pg.mouse.move(tx, ty); pg.mouse.down(); pg.mouse.move(tx + 60, ty + 40, steps=6); pg.mouse.move(tx + 120, ty + 80, steps=6); pg.mouse.up(); pg.wait_for_timeout(100)
    after = js(pg, "const t = zt.ties.get(tieId); return { a: [a.x, a.y], b: [b.x, b.y], t: [t.x, t.y], c: [c.x, c.y] };")
    da = [after['a'][0] - before['a'][0], after['a'][1] - before['a'][1]]
    moved = lambda k: [round(after[k][0] - before[k][0], 1), round(after[k][1] - before[k][1], 1)]
    check('dragging a selected node moves the whole selection, ties included', da[0] > 50 and moved('b') == moved('a') and moved('t') == [round(da[0], 1), round(da[1], 1)] and moved('c') == [0, 0], json.dumps({k: moved(k) for k in before}))
    # plain drag on empty space still pans and clears the selection
    t0 = js(pg, "return window.appModules.workspaceManager.getTranslateX();")
    pg.mouse.move(1300, 150); pg.mouse.down(); pg.mouse.move(1250, 150, steps=4); pg.mouse.up()
    r = js(pg, "return { dx: window.appModules.workspaceManager.getTranslateX(), sel: sm.selectedNodeIds.length + zt.getSelectedTieIds().length };")
    check('a plain drag on empty space still pans (and clears the selection)', round(r['dx'] - t0) == -50 and r['sel'] == 0, json.dumps(r))
    if shots: pg.screenshot(path=f'{shots}/boxselect.png')
    errs = errors(logs)
    check('no console errors', not errs, '; '.join(errs[:3]))

print('\n' + ('ALL PASS' if not fails else f'{len(fails)} FAILED: {fails}'))
sys.exit(1 if fails else 0)
