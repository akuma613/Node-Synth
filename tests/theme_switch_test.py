"""Every theme: all tokens defined and distinct per theme, canvases repaint, choice survives reload.
Usage: python3 -I tests/theme_switch_test.py <repo>"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import open_app, errors

fails = []
def check(name, ok, detail=''):
    print(('PASS  ' if ok else 'FAIL  ') + name + (f'  {detail}' if detail else ''))
    if not ok: fails.append(name)

TOKENS = ['--bg', '--bg-deep', '--surface', '--surface-raised', '--control', '--control-hover', '--border', '--text', '--text-dim',
          '--accent', '--on-accent', '--grid-dot', '--c-green', '--c-red', '--c-blue', '--c-purple', '--c-orange', '--c-yellow',
          '--type-bool', '--type-float', '--type-signal', '--type-generic', '--type-vector', '--state-true', '--state-false',
          '--cat-source', '--cat-control', '--cat-math', '--cat-effect', '--cat-mix', '--cat-flow',
          '--key-white', '--key-black', '--key-label-white', '--key-label-black']
with open_app(sys.argv[1]) as (pg, logs):
    r = pg.evaluate("""async (tokens) => {
        Object.keys(T.M.nodeDefinitions.nodeDefinitions).forEach((t, i) => T.add(t, 2000 + i * 30, 2000));
        const res = {};
        for (const th of T.M.theme.THEMES.map(t => t.id)) {
            T.M.theme.setTheme(th); await new Promise(r => setTimeout(r, 80));
            const cs = getComputedStyle(document.documentElement);
            res[th] = { missing: tokens.filter(k => !cs.getPropertyValue(k).trim()), bg: T.M.config.MONOKAI.BG, accent: T.M.config.MONOKAI.ACCENT,
                        body: getComputedStyle(document.body).backgroundColor, undef: Object.entries(T.M.config.MONOKAI).filter(([k, v]) => !v || v === 'undefined').map(([k]) => k) };
        }
        T.M.theme.setTheme('nord');
        return { res, options: [...document.getElementById('theme-select').options].map(o => o.value), select: document.getElementById('theme-select').value };
    }""", TOKENS)
    themes = list(r['res'].keys())
    check(f'{len(themes)} themes offered in the palette selector', len(themes) >= 8 and r['options'] == themes, str(r['options']))
    for th, v in r['res'].items():
        check(f'theme {th}: every token defined, canvas colours follow', not v['missing'] and not v['undef'], json.dumps(v))
    check('every theme has its own background and accent', len({(v['body'], v['accent']) for v in r['res'].values()}) == len(themes))
    check('selector follows setTheme', r['select'] == 'nord')
    pg.reload(); pg.wait_for_function('window.appModules && window.appModules.ready')
    check('choice survives reload', pg.evaluate("document.documentElement.dataset.theme") == 'nord' and pg.evaluate("document.getElementById('theme-select').value") == 'nord')
    check('no page errors', not errors(logs), json.dumps(errors(logs)[:3]))

print('\nFAILED: ' + '; '.join(fails) if fails else '\nALL PASSED')
sys.exit(1 if fails else 0)
