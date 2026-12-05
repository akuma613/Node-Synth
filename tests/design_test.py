"""Designs: Studio (studio.css) and Classic, switched from the palette footer; options persist; Classic is untouched.
Usage: python3 -I tests/design_test.py <repo> [shot-dir]"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import open_app, errors

repo = sys.argv[1]; shots = sys.argv[2] if len(sys.argv) > 2 else None
fails = []
def check(name, ok, detail=''):
    print(('PASS  ' if ok else 'FAIL  ') + name + (f'  {detail}' if detail else ''))
    if not ok: fails.append(name)

PROBE = """() => { const n = document.querySelector('.node'), cs = getComputedStyle(n), r = document.documentElement;
    return { skin: r.dataset.skin, theme: r.dataset.theme, accent: r.dataset.accent, numerals: r.dataset.numerals,
        radius: cs.borderTopLeftRadius, border: cs.borderTopWidth, bg: cs.backgroundColor,
        screen: window.appModules.config?.MONOKAI?.BG || null,
        title: getComputedStyle(n.querySelector('.node-title')).textAlign,
        footer: [...document.querySelectorAll('.design-picker .dp-label')].map(e => e.textContent) }; }"""

with open_app(repo, viewport=(1400, 900)) as (pg, logs):
    pg.evaluate("T.add('oscillator', 200, 100); T.add('output', 520, 100)")
    d = pg.evaluate(PROBE)
    check('Studio is the default design (light body, orange, seven-segment numerals)', d['skin'] == 'studio' and d['theme'] == 'studio-light' and d['accent'] == 'orange' and d['numerals'] == 'segments', json.dumps(d))
    check('Studio shapes: 16px bodies, no outline, left-aligned label', d['radius'] == '16px' and d['border'] == '0px' and d['title'] == 'left', json.dumps(d))
    check('the footer offers Design, Body, Accent, Numbers', d['footer'] == ['Design', 'Body', 'Accent', 'Numbers'], json.dumps(d['footer']))
    scr = pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--screen-bg').trim()")
    check('light body keeps black screens for canvases', scr == '#0b0b0b', scr)
    r = pg.evaluate("""async () => { const b = T.add('input', 200, 420); b.updateState({ name: 'Mute' }); await T.settle(50);
        const pad = b.internalElements.pad, led = pad.querySelector('.btn-led'), lab = b.internalElements.label;
        const dot = () => getComputedStyle(led, '::after').backgroundColor, out = [];
        out.push({ dot: dot(), y: pad.getBoundingClientRect().y });
        pad.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); pad.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 }));
        await T.settle(30); out.push({ dot: dot(), y: pad.getBoundingClientRect().y, on: b.state.value });
        const body = getComputedStyle(b.element);
        return { out, labelAbove: lab.getBoundingClientRect().bottom <= pad.getBoundingClientRect().top, radius: body.borderTopLeftRadius, padding: body.paddingTop }; }""")
    check('Studio button: Slider-style body with the label on top, a key whose dot is red off / green on and sits in when on',
          r['labelAbove'] and r['radius'] == '16px' and r['padding'] == '12px' and r['out'][0]['dot'] == 'rgb(255, 59, 48)'
          and r['out'][1]['dot'] == 'rgb(31, 209, 122)' and r['out'][1]['on'] == 1 and r['out'][1]['y'] - r['out'][0]['y'] == 1, json.dumps(r))
    r = pg.evaluate("""async () => { const n = T.add('float_input', 600, 300); n.updateState({ value: -3.75, text: '-3.75' }); const v = T.add('output', 860, 300); T.link(n, 'out', v, 'in'); await T.settle(150);
        const d = v.internalElements.value, svg = d.querySelector('svg.seg-display');
        const on = d.querySelector('.seg-on'), off = d.querySelector('.seg-off');
        return { label: d.getAttribute('aria-label'), svg: !!svg, h: svg?.getBoundingClientRect().height, on: on && getComputedStyle(on).fill, off: off && getComputedStyle(off).fill, bg: getComputedStyle(d).backgroundColor, digits: d.querySelectorAll('polygon').length / 7 }; }""")
    check('Value Display: a seven-segment read-out, white on black', r['svg'] and r['label'] == '-3.75' and r['on'] == 'rgb(255, 255, 255)' and r['bg'] == 'rgb(11, 11, 11)' and r['digits'] == 4 and r['h'] >= 36, json.dumps(r))
    r = pg.evaluate("""async () => { const l = T.add('lfo', 600, 520); l.updateState({ wave: 'SQUARE', freq: 8 }); const c = T.add('counter', 860, 480); T.link(l, 'out', c, 'gate');
        window.appModules.transport.togglePlay(); await T.settle(700); window.appModules.transport.togglePlay(); await T.settle(100);
        const r = c.internalElements.readout; return { svg: !!r.querySelector('svg.seg-display'), label: r.getAttribute('aria-label'), n: String(Math.round(T.out(c, 'out'))) }; }""")
    check('Counter: the same seven-segment read-out', r['svg'] and r['label'] == r['n'] and r['n'] != '0', json.dumps(r))
    t = pg.evaluate("getComputedStyle(document.querySelector('#transport-bar .tb-time')).webkitTextFillColor")
    check('the transport timer is plain sans (never dots)', t != 'rgba(0, 0, 0, 0)', t)
    sw = pg.evaluate("""async () => { const W = window.appModules.workspaceManager, c = window.appModules.connectionManager.connections[0] || (T.link(...(() => { const a = T.add('lfo', 100, 600), b = T.add('output', 400, 600); return [a, 'out', b, 'in']; })()), window.appModules.connectionManager.connections[0]);
        const w = () => parseFloat(getComputedStyle(c.pathElement).strokeWidth); W.setView(0, 0, 1); const w1 = w(); W.setView(0, 0, 2); const w2 = w(); W.setView(0, 0, 1); return [w1, w2]; }""")
    check('wires scale with zoom like everything else (2x zoom = 2x thickness)', abs(sw[1] - 2 * sw[0]) < 0.01, json.dumps(sw))
    pg.click('.design-picker .dp-swatch[data-value="blue"]')
    pg.click('.design-picker button[data-value="studio-dark"]')
    pg.click('.design-picker button[data-value="sans"]')
    d = pg.evaluate(PROBE)
    acc = pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()")
    r = pg.evaluate("(() => ({ v: [...document.querySelectorAll('.node-value')].some(x => x.querySelector('svg')), c: !!document.querySelector('.counter-readout svg'), ctext: document.querySelector('.counter-readout').textContent }))()")
    check('Numbers › Sans swaps the segments for text (Value and Counter)', not r['v'] and not r['c'] and r['ctext'].isdigit(), json.dumps(r))
    check('footer: dark body, blue accent, sans numerals apply', d['theme'] == 'studio-dark' and acc == '#2f7bff' and d['numerals'] == 'sans', f"{d['theme']} {acc} {d['numerals']}")
    if shots: pg.screenshot(path=f'{shots}/design_dark.png')
    pg.click('.design-picker button[data-value="classic"]')
    d = pg.evaluate(PROBE)
    check('Classic: back to the original look (10px radius, outline, centred title, the theme menu)',
          d['skin'] == 'classic' and d['theme'] == 'monokai' and d['radius'] == '10px' and d['border'] == '1px' and d['title'] == 'center' and d['footer'] == ['Design', 'Theme'], json.dumps(d))
    r = pg.evaluate("(() => { const d = [...document.querySelectorAll('.node-value')].find(x => x.dataset.kind === 'number'); return { svg: !!d?.querySelector('svg'), text: d?.textContent }; })()")
    check('Classic keeps the text read-out', not r['svg'] and r['text'] == '-3.75', json.dumps(r))
    pg.reload(); pg.wait_for_function("window.appModules && window.appModules.ready", timeout=20000)
    check('the choice survives a reload', pg.evaluate("document.documentElement.dataset.skin") == 'classic')
    pg.click('.design-picker button[data-value="studio"]')
    d = pg.evaluate("({ skin: document.documentElement.dataset.skin, theme: document.documentElement.dataset.theme, accent: document.documentElement.dataset.accent })")
    check('back to Studio remembers its options', d == {'skin': 'studio', 'theme': 'studio-dark', 'accent': 'blue'}, json.dumps(d))
    errs = errors(logs)
    check('no console errors', not errs, '; '.join(errs[:3]))

print('\n' + ('ALL PASS' if not fails else f'{len(fails)} FAILED: {fails}'))
sys.exit(1 if fails else 0)
