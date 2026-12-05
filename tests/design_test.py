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
    check('Studio is the default design (light body, orange, dot numerals)', d['skin'] == 'studio' and d['theme'] == 'studio-light' and d['accent'] == 'orange' and d['numerals'] == 'dots', json.dumps(d))
    check('Studio shapes: 16px bodies, no outline, left-aligned label', d['radius'] == '16px' and d['border'] == '0px' and d['title'] == 'left', json.dumps(d))
    check('the footer offers Design, Body, Accent, Numbers', d['footer'] == ['Design', 'Body', 'Accent', 'Numbers'], json.dumps(d['footer']))
    scr = pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--screen-bg').trim()")
    check('light body keeps black screens for canvases', scr == '#0b0b0b', scr)
    pg.click('.design-picker .dp-swatch[data-value="blue"]')
    pg.click('.design-picker button[data-value="studio-dark"]')
    pg.click('.design-picker button[data-value="sans"]')
    d = pg.evaluate(PROBE)
    acc = pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()")
    check('footer: dark body, blue accent, sans numerals apply', d['theme'] == 'studio-dark' and acc == '#2f7bff' and d['numerals'] == 'sans', f"{d['theme']} {acc} {d['numerals']}")
    if shots: pg.screenshot(path=f'{shots}/design_dark.png')
    pg.click('.design-picker button[data-value="classic"]')
    d = pg.evaluate(PROBE)
    check('Classic: back to the original look (10px radius, outline, centred title, the theme menu)',
          d['skin'] == 'classic' and d['theme'] == 'monokai' and d['radius'] == '10px' and d['border'] == '1px' and d['title'] == 'center' and d['footer'] == ['Design', 'Theme'], json.dumps(d))
    pg.reload(); pg.wait_for_function("window.appModules && window.appModules.ready", timeout=20000)
    check('the choice survives a reload', pg.evaluate("document.documentElement.dataset.skin") == 'classic')
    pg.click('.design-picker button[data-value="studio"]')
    d = pg.evaluate("({ skin: document.documentElement.dataset.skin, theme: document.documentElement.dataset.theme, accent: document.documentElement.dataset.accent })")
    check('back to Studio remembers its options', d == {'skin': 'studio', 'theme': 'studio-dark', 'accent': 'blue'}, json.dumps(d))
    errs = errors(logs)
    check('no console errors', not errs, '; '.join(errs[:3]))

print('\n' + ('ALL PASS' if not fails else f'{len(fails)} FAILED: {fails}'))
sys.exit(1 if fails else 0)
