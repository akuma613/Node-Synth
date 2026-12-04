"""Vector type and nodes: Float → Vector, Vector → Float (auto outputs), keyboard key vector, Vector → Colour.
Usage: python3 -I tests/vector_test.py <repo> [shot.png]"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import open_app, errors

repo = sys.argv[1]; shot = sys.argv[2] if len(sys.argv) > 2 else None
fails = []
def check(name, ok, detail=''):
    print(('PASS  ' if ok else 'FAIL  ') + name + (f'  {detail}' if detail else ''))
    if not ok: fails.append(name)

with open_app(repo, viewport=(1500, 950)) as (pg, logs):
    r = pg.evaluate("""async () => {
        window.r = T.add('lfo', 30, 30); window.g = T.add('float_input', 30, 330); window.b = T.add('float_input', 30, 500);
        r.updateState({ freq: 0.3 }); g.updateState({ value: 0.4, text: '0.4' }); b.updateState({ value: 0.9, text: '0.9' });
        window.fv = T.add('float_to_vector', 300, 30); window.col = T.add('vector_color', 560, 30); window.sp = T.add('vector_split', 300, 330);
        window.disp = T.add('output', 820, 30);
        T.link(r, 'out', fv, 'in0'); T.link(g, 'out', fv, 'in1'); T.link(b, 'out', fv, 'in2');
        T.link(fv, 'out', col, 'in'); T.link(fv, 'out', sp, 'in'); T.link(fv, 'out', disp, 'in');
        await T.settle(300);
        const wire = T.M.connectionManager.connections.find(c => c.fromNode === fv.id).pathElement.className.baseVal;
        return { inputs: fv.inputs.length, outs: sp.outputs.filter(h => h.dynamic).length, items: [0, 1, 2].map(i => T.out(sp, 'out' + i)),
                 color: col.internalElements.swatch.style.backgroundColor, disp: disp.internalElements.value.textContent, wire,
                 handleClass: fv.outputs[0].element.className };
    }""")
    check('Float → Vector has one input per item (3)', r['inputs'] == 3)
    check('Vector → Float grows to the incoming length automatically', r['outs'] == 3 and abs(r['items'][1] - 0.4) < 1e-9 and abs(r['items'][2] - 0.9) < 1e-9, json.dumps(r))
    check('vector wires and ports are styled as vectors', 'connection-vector' in r['wire'] and 'vector' in r['handleClass'], json.dumps(r))
    check('Value Display lists the vector items', r['disp'].startswith('[') and '0.4' in r['disp'] and '0.9' in r['disp'], r['disp'])
    check('Vector → Colour paints RGB from the first three items', r['color'].startswith('rgb(') and ' 102, 230)' in r['color'], r['color'])
    c = pg.evaluate("""async () => { const out = {};
        for (const m of ['HSL', 'HSV', 'OKLCH', 'RGB255']) { col.updateState({ mode: m }); await T.settle(60); out[m] = col.internalElements.swatch.style.backgroundColor; }
        col.updateState({ mode: 'HSV' }); return out; }""")
    check('colour modes reinterpret the channels', len(set(c.values())) == 4 and c['HSL'].startswith(('hsl', 'rgb')) and 'oklch' in c['OKLCH'], json.dumps(c))
    bw = pg.evaluate("""async () => { const n = T.add('float_input', 30, 700); n.updateState({ value: 0.5, text: '0.5' });
        const c2 = T.add('vector_color', 300, 650); c2.updateState({ mode: 'BW' }); T.link(n, 'out', c2, 'in'); await T.settle(250);
        const a = c2.internalElements.swatch.style.backgroundColor, txt = c2.internalElements.value.textContent;
        n.updateState({ value: 1, text: '1' }); await T.settle(200);
        return { a, txt, b: c2.internalElements.swatch.style.backgroundColor }; }""")
    check('B/W mode turns a single float into a grey', bw['a'] == 'rgb(128, 128, 128)' and bw['b'] == 'rgb(255, 255, 255)' and bw['txt'] == '0.5', json.dumps(bw))
    r2 = pg.evaluate("""async () => { fv.updateState({ count: 5 }); await T.settle(250); const n5 = sp.outputs.filter(h => h.dynamic).length;
        fv.updateState({ count: 3 }); await T.settle(250); return { n5, n3: sp.outputs.filter(h => h.dynamic).length, len: T.out(sp, 'len') }; }""")
    check('Vector → Float follows length changes (5 then 3)', r2['n5'] == 5 and r2['n3'] == 3 and r2['len'] == 3, json.dumps(r2))
    # keyboard key vector into Vector → Float
    pg.evaluate("window.kb = T.add('keyboard_input', 820, 330); window.sp2 = T.add('vector_split', 1160, 330); T.link(kb, 'keys', sp2, 'in');")
    pg.wait_for_timeout(300)
    pg.mouse.click(1300, 900); pg.keyboard.down('h'); pg.keyboard.down('a'); pg.wait_for_timeout(250)
    k = pg.evaluate("({ n: sp2.outputs.filter(h => h.dynamic).length, a: T.out(sp2, 'out0'), h: T.out(sp2, 'out9'), w: T.out(sp2, 'out1'), tip: (() => { const h = kb.outputs.find(x => x.key === 'keys'); return Array.isArray(h.value) ? h.value.length : null; })() })")
    pg.keyboard.up('h'); pg.keyboard.up('a'); pg.wait_for_timeout(250)
    k['after'] = pg.evaluate("T.out(sp2, 'out9')")
    check('keyboard Keys vector: 18 items, held keys = their frequency, others 0', k['n'] == 18 and abs(k['a'] - 261.63) < 0.01 and abs(k['h'] - 440) < 1e-6 and k['w'] == 0 and k['after'] == 0 and k['tip'] == 18, json.dumps(k))
    pg.evaluate("T.play()"); pg.wait_for_timeout(1200)
    moving = pg.evaluate("col.internalElements.swatch.style.backgroundColor")
    pg.wait_for_timeout(700)
    check('the colour animates while playing (LFO drives the hue)', moving != pg.evaluate("col.internalElements.swatch.style.backgroundColor"))
    # paste keeps the vector wires; resize grip
    w0 = pg.evaluate("col.element.offsetWidth")
    grip = pg.evaluate("(() => { const r = col.element.querySelector('.node-resize-grip').getBoundingClientRect(); return { x: r.left + 6, y: r.top + 6 }; })()")
    pg.mouse.move(grip['x'], grip['y']); pg.mouse.down(); pg.mouse.move(grip['x'] + 80, grip['y'] + 80, steps=5); pg.mouse.up()
    sw = pg.evaluate("(() => { const r = col.internalElements.swatch.getBoundingClientRect(); return [r.width, r.height]; })()")
    check('the corner grip resizes the swatch (stays square)', pg.evaluate("col.element.offsetWidth") > w0 + 60 and abs(sw[0] - sw[1]) < 1, f"{w0} -> {sw}")
    if shot:
        pg.mouse.move(700, 150); pg.wait_for_timeout(200); pg.screenshot(path=shot)
        c = pg.evaluate("(() => { const r = col.internalElements.swatch.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()")
        pg.mouse.move(c['x'], c['y']); pg.wait_for_timeout(300); pg.screenshot(path=shot.replace('.png', '_hover.png'), clip={'x': c['x'] - 220, 'y': c['y'] - 220, 'width': 440, 'height': 440})
    check('no page errors', not errors(logs), json.dumps(errors(logs)[:3]))

print('\nFAILED: ' + '; '.join(fails) if fails else '\nALL PASSED')
sys.exit(1 if fails else 0)
