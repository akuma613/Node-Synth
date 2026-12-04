"""Screenshot a demo patch on the unified engine. Usage: python3 -I tests/shot_engine.py <repo> <out_prefix> [theme]"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import open_app, errors

repo, prefix = sys.argv[1], sys.argv[2]
theme = sys.argv[3] if len(sys.argv) > 3 else None
with open_app(repo, viewport=(1700, 1050)) as (page, logs):
    if theme: page.evaluate(f"T.M.theme.setTheme('{theme}')")
    page.evaluate("""async () => {
        const seq = T.add('beat_sequencer', 20, 20), osc = T.add('oscillator', 20, 380), env = T.add('envelope', 500, 20);
        const vca = T.add('amplifier', 260, 420), lfo = T.add('lfo', 20, 650), flt = T.add('filter', 750, 20);
        const map = T.add('map_range', 260, 600), rev = T.add('reverb', 1000, 20), dly = T.add('delay', 750, 380);
        const out = T.add('audio_out', 1250, 20), plot = T.add('graph_plotter', 1000, 430);
        const grid = seq.state.gridData.map(r => [...r]);
        [0, 3, 6, 10, 12].forEach(c => grid[0][c] = true); [4, 12].forEach(c => grid[1][c] = true);
        seq.updateState({ gridData: grid, rows: 2, steps: 16, tempo: 128 });
        osc.updateState({ freq: 110 }); lfo.updateState({ freq: 0.5 }); map.updateState({ outMin: 400, outMax: 4000 });
        flt.updateState({ q: 4 }); env.updateState({ decay: 0.18, sustain: 0.2, release: 0.15 });
        plot.updateState({ numInputs: 3, timeWindow: 2 });
        T.link(seq, 'row0', env, 'gate'); T.link(osc, 'out', vca, 'in'); T.link(env, 'out', vca, 'cv');
        T.link(vca, 'out', flt, 'in'); T.link(lfo, 'out', map, 'in'); T.link(map, 'out', flt, 'cutoff');
        T.link(flt, 'out', dly, 'in'); T.link(dly, 'out', rev, 'in'); T.link(dly, 'outR', rev, 'inR');
        T.link(rev, 'out', out, 'l'); T.link(rev, 'outR', out, 'r');
        T.link(env, 'out', plot, 'in0'); T.link(lfo, 'out', plot, 'in1'); T.link(flt, 'out', plot, 'in2');
        T.play();
        await new Promise(r => setTimeout(r, 2600));
    }""")
    page.screenshot(path=f'{prefix}_patch.png')
    print('errors:', errors(logs)[:5])
