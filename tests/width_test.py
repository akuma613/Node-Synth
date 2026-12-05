"""Nodes keep their width while values change (canvas redraws and long values must not widen them), at 1x and 2x pixel
density. Usage: python3 -I tests/width_test.py <repo>"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import open_app, errors

repo = sys.argv[1]
TYPES = ['eq3', 'filter', 'distortion', 'compressor', 'harmonic_synth', 'envelope', 'loop_recorder', 'audio_out', 'oscillator', 'lfo', 'math_op', 'map_range']
fails = []
for dpr in (1, 2):
    with open_app(repo, viewport=(1400, 900), dpr=dpr) as (pg, logs):
        res = pg.evaluate("""async (types) => {
            const defs = window.appModules.nodeDefinitions, out = {};
            for (const t of types) {
                const n = T.add(t, 300, 60); await T.settle(40);
                const w0 = n.element.offsetWidth, ws = [];
                const ps = defs.getNodeDefinition(t).paramSpecs || [];
                for (let k = 0; k < 4; k++) {
                    for (const p of ps) n.updateState({ [p.key]: (k % 2 ? (p.min ?? -1000) : (p.max ?? 1000)) * 0.987654 });
                    if (n.internalElements.curve) n.updateState({ curvePoints: [{ x: 0, y: k / 4 }, { x: 1, y: 0 }] });
                    await T.settle(40); ws.push(n.element.offsetWidth);
                }
                if (ws.some((w) => w !== w0)) out[t] = [w0, ...ws];
                window.appModules.nodeManager.removeNode(n.id);
            }
            return out;
        }""", TYPES)
        ok = not res and not errors(logs)
        print(('PASS  ' if ok else 'FAIL  ') + f'widths stay put at {dpr}x density' + ('' if ok else '  ' + json.dumps(res) + ' ' + '; '.join(errors(logs)[:2])))
        if not ok: fails.append(dpr)
print('\n' + ('ALL PASS' if not fails else f'FAILED at {fails}x'))
sys.exit(1 if fails else 0)
