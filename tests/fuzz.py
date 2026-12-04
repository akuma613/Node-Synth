"""Exercise every control of every node type while the transport runs; fail on any error, NaN output
or engine error. Usage: python3 -I tests/fuzz.py <repo>"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import open_app, errors

repo = sys.argv[1]
fails = []
def check(name, ok, detail=''):
    print(('PASS  ' if ok else 'FAIL  ') + name + (f'  {detail}' if detail else ''))
    if not ok: fails.append(name)

with open_app(repo) as (page, logs):
    types = page.evaluate("Object.keys(T.M.nodeDefinitions.nodeDefinitions)")
    page.evaluate("T.play()")
    bad = {}
    for t in types:
        r = page.evaluate("""async (t) => {
            const wait = ms => new Promise(r => setTimeout(r, ms));
            const lfo = T.add('lfo', 60, 60); lfo.updateState({ freq: 7 });
            const n = T.add(t, 400, 60);
            for (const h of n.inputs) { try { T.link(lfo, 'bi', n, h.key); } catch (e) {} } // drive every input with a signal
            await wait(40);
            const el = n.element;
            for (const s of el.querySelectorAll('select')) for (const o of [...s.options]) { s.value = o.value; s.dispatchEvent(new Event('change')); await wait(8); }
            for (const i of el.querySelectorAll('input[type=text]')) for (const v of ['C4', '440', 'zz', '', '-3']) { i.value = v; i.dispatchEvent(new Event('input')); await wait(4); }
            for (const b of el.querySelectorAll('button')) { b.click(); await wait(8); b.click(); }
            for (const pill of el.querySelectorAll('.pill-slider')) {
                for (const v of ['0', '1e9', '-1e9', '0.5']) {
                    pill.click(); const ed = pill.querySelector('input');
                    if (ed) { ed.value = v; ed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); }
                }
            }
            for (const cell of el.querySelectorAll('.sequencer-cell')) { cell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); break; }
            await wait(200);
            const nan = n.outputs.filter(h => { const v = T.out(n, h.key); return typeof v === 'number' && !Number.isFinite(v); }).map(h => h.key);
            T.M.transport.pause(); T.M.transport.seek(Math.max(0, T.M.transport.getSimTime() - 0.1)); T.M.transport.play(); await wait(40);
            T.M.transport.reset(); T.M.transport.play(); await wait(40);
            const n2 = T.add(t, 700, 60, n.serialize()); await wait(60);
            [n, n2, lfo].forEach(x => T.M.nodeManager.removeNode(x.id));
            await wait(30);
            return { nan, err: T.M.engineClient.getLastError() };
        }""", t)
        if r['nan'] or r['err']: bad[t] = r
    check('every control of every node type works while playing (no NaN, no engine error)', not bad, json.dumps(bad)[:400])

    # pill drag then click-to-type
    box = page.evaluate("""() => { window.__lfo = T.add('lfo', 300, 300);
        const r = __lfo.internalElements.pills.freq.querySelector('.pill-slider').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }""")
    f0 = page.evaluate("__lfo.state.freq")
    page.mouse.move(box['x'], box['y']); page.mouse.down(); page.mouse.move(box['x'] + 40, box['y'], steps=5)
    mid = page.evaluate("__lfo.state.freq"); page.mouse.up(); page.wait_for_timeout(100)
    check('dragging a slider changes the value live (log scale for Hz) and does not open the editor', mid > f0 * 1.5 and not page.evaluate("!!__lfo.element.querySelector('.pill-slider input')"), f"{f0} -> {mid}")
    page.mouse.click(box['x'], box['y']); page.wait_for_timeout(50)
    page.keyboard.type('2.5'); page.keyboard.press('Enter'); page.wait_for_timeout(50)
    check('click-to-type sets the value', page.evaluate("__lfo.state.freq") == 2.5)
    page.mouse.click(box['x'], box['y']); page.keyboard.type('A4'); page.keyboard.press('Enter'); page.wait_for_timeout(50)
    check('note names are accepted in Hz sliders', page.evaluate("__lfo.state.freq") == 440)
    check('no page errors', not errors(logs), json.dumps(errors(logs)[:4]))

print('\nFAILED: ' + '; '.join(fails) if fails else '\nALL PASSED')
sys.exit(1 if fails else 0)
