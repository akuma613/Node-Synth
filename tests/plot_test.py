"""Graph Plotter on the unified engine: UI, resize, 240 Hz series, scrubbing, replay, edits, reset.
Usage: python3 -I tests/plot_test.py <repo> [shot.png]"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import open_app, errors

repo = sys.argv[1]; shot = sys.argv[2] if len(sys.argv) > 2 else None
fails = []
def check(name, ok, detail=''):
    print(('PASS  ' if ok else 'FAIL  ') + name + (f'  {detail}' if detail else ''))
    if not ok: fails.append(name)

with open_app(repo) as (pg, logs):
    pg.evaluate("""() => {
        window.l1 = T.add('lfo', 60, 330); window.l2 = T.add('lfo', 60, 600); l2.updateState({ wave: 'TRIANGLE', freq: 0.5 });
        window.r = T.add('random_value', 330, 330); r.updateState({ interp: 'COSINE', tempo: 90 });
        window.osc = T.add('oscillator', 330, 760); osc.updateState({ freq: 220, wave: 'sine' });
        window.g = T.add('graph_plotter', 600, 40); }""")
    gid = pg.evaluate('g.id')
    pg.click(f"#{gid} .plotter-stepper button:last-child"); pg.click(f"#{gid} .plotter-stepper button:last-child")
    check('+ button adds inputs (3)', pg.evaluate("g.inputs.length") == 3 and pg.evaluate("g.state.numInputs") == 3)
    pg.evaluate("T.link(l1, 'out', g, 'in0'); T.link(l2, 'out', g, 'in1'); T.link(r, 'out', g, 'in2');")
    grip = pg.evaluate(f"(() => {{ const r = document.querySelector('#{gid} .node-resize-grip').getBoundingClientRect(); return {{x: r.left + 6, y: r.top + 6}}; }})()")
    w0 = pg.evaluate("g.element.offsetWidth"); h0 = pg.evaluate("g.internalElements.canvas.offsetHeight"); x0 = pg.evaluate("g.x")
    pg.mouse.move(grip['x'], grip['y']); pg.mouse.down(); pg.mouse.move(grip['x'] + 240, grip['y'] + 110, steps=6); pg.mouse.up()
    w1 = pg.evaluate("g.element.offsetWidth"); h1 = pg.evaluate("g.internalElements.canvas.offsetHeight")
    check('corner grip resizes node width and graph height', abs((w1 - w0) - 240) <= 2 and abs((h1 - h0) - 110) <= 2, f"{w0}x{h0} -> {w1}x{h1}")
    check('resizing does not move the node', pg.evaluate("g.x") == x0)
    check('size is saved in state (survives copy/paste)', pg.evaluate("g.serialize().plotWidth") == w1)

    pg.click('#transport-play'); pg.wait_for_timeout(8200); pg.keyboard.press('Space'); pg.wait_for_timeout(250)
    vals = pg.evaluate(f"[...document.querySelectorAll('#{gid} .plot-value')].map(e => e.textContent)")
    check('input rows show live values (legend merged into inputs)', all(v != '–' for v in vals), str(vals))
    stats = pg.evaluate("""(() => { const tr = g.internalElements.traces[0], now = T.info().simTime;
        let gaps = 0; for (let k = tr.s + 1; k < tr.n; k++) if (tr.t[k] - tr.t[k - 1] > 1 / 200) gaps++;
        return { n: tr.length, first: tr.t[tr.s], last: tr.t[tr.n - 1], now, gaps }; })()""")
    check('series is dense and gap-free (~240 points/s, whole run kept)', stats['n'] > 240 * 7.5 and stats['gaps'] == 0 and stats['first'] < 0.01, json.dumps(stats))
    # exactness: every plotted LFO point equals sawtooth? (sine) value at that time
    err = pg.evaluate("""(() => { const tr = g.internalElements.traces[0], sr = T.M.engineClient.getLatest().sr; let worst = 0;
        for (let k = tr.s; k < tr.n; k += 37) { const t = tr.t[k] - 1 / sr, v = 0.5 + 0.5 * Math.sin(2 * Math.PI * t); worst = Math.max(worst, Math.abs(v - tr.v[k])); }
        return worst; })()""")
    check('plotted LFO values match the exact waveform at their sample times', err < 1e-4, f"worst {err:.2e}")

    def view(target):
        return pg.evaluate(f"""async () => {{ T.M.transport.seek({target}); await new Promise(r => setTimeout(r, 250));
            const tr = g.internalElements.traces[0], now = T.info().simTime, end = tr.indexAtOrBefore(now + 1e-9), start = tr.indexAtOrBefore(now - g.state.timeWindow);
            return {{ now, last: tr.t[end], lastVal: tr.lastValue, lfo: T.out(l1, 'out'), inWindow: end - start, legend: document.querySelector('#{gid} .plot-value').textContent }}; }}""")
    for target in (2.5, 6.0):
        v = view(target)
        check(f'scrub back to {target}s: window ends at the playhead and is full', abs(v['last'] - v['now']) < 0.006 and v['inWindow'] > 240 * min(target, 5) * 0.95, json.dumps(v))
        check(f'scrub back to {target}s: trace head and legend show the exact restored value', abs(v['lastVal'] - v['lfo']) < 1e-12 and v['legend'] != '–', json.dumps(v))
    v = view(2.0)
    pg.keyboard.press('Space'); pg.wait_for_timeout(1200)
    k = pg.evaluate("(() => { const tr = g.internalElements.traces[0]; return { last: tr.t[tr.n - 1], now: T.info().simTime, replay: T.info().replaying }; })()")
    check('replay keeps the rest of the run (identical re-simulated values do not cut the history)', k['replay'] and k['last'] > 8.0, json.dumps(k))
    pg.keyboard.press('Space'); pg.wait_for_timeout(200)
    t_edit = pg.evaluate("T.info().simTime")
    pg.evaluate("l1.updateState({ wave: 'SQUARE' })")
    pg.keyboard.press('Space'); pg.wait_for_timeout(700); pg.keyboard.press('Space'); pg.wait_for_timeout(250)
    after = pg.evaluate(f"""(() => {{ const tr = g.internalElements.traces[0], now = T.info().simTime; let sq = true, newer = 0;
        for (let k = tr.s; k < tr.n; k++) {{ if (tr.t[k] > now + 1e-6) newer++; if (tr.t[k] > {t_edit} + 0.01 && tr.t[k] <= now && tr.v[k] !== 0 && tr.v[k] !== 1) sq = false; }}
        return {{ newer, sq, now }}; }})()""")
    check('after an edit and a run, the stale future is gone and new values are plotted', after['newer'] == 0 and after['sq'], json.dumps(after))

    # audio-rate signal: min/max envelope drawing, values within range
    pg.evaluate("T.link(osc, 'out', g, 'in2')"); pg.keyboard.press('Space'); pg.wait_for_timeout(600); pg.keyboard.press('Space'); pg.wait_for_timeout(200)
    a = pg.evaluate("(() => { const tr = g.internalElements.traces[2]; let mn = 1, mx = -1; for (let k = Math.max(tr.s, tr.n - 100); k < tr.n; k++) { mn = Math.min(mn, tr.v[k]); mx = Math.max(mx, tr.v[k]); } return { mn, mx }; })()")
    check('an audio-rate oscillator plots across its full range', a['mn'] < -0.5 and a['mx'] > 0.5, json.dumps(a))
    if shot: pg.screenshot(path=shot)
    pg.click(f"#{gid} .plotter-auto"); pg.wait_for_timeout(50)
    check('Auto Y off reveals the Min/Max row', pg.evaluate("g.internalElements.yRangeRow.style.display") == 'flex')
    pg.click(f"#{gid} .plotter-auto"); pg.wait_for_timeout(50)
    check('Auto Y on hides it again', pg.evaluate("g.internalElements.yRangeRow.style.display") == 'none')
    pg.evaluate("T.M.selectionManager.clearSelection(); T.M.selectionManager.updateSelectionOnNodeClick(g.id, false); T.M.selectionManager.copySelectedNodes(); T.M.selectionManager.pasteNodes();")
    check('pasted plotter keeps its size and starts empty', pg.evaluate("(() => { const n = T.M.nodeManager.nodes.at(-1); return n.type === 'graph_plotter' && n.state.plotWidth === g.state.plotWidth && n.internalElements.traces.every(t => t.length === 0); })()"))
    pg.click(f"#{gid} .plotter-stepper button:first-child"); pg.wait_for_timeout(50)
    check('− button removes an input and its wire', pg.evaluate("g.inputs.length") == 2 and pg.evaluate("T.M.connectionManager.connections.filter(c => c.toNode === g.id).length") == 2)
    pg.click('#transport-reset'); pg.wait_for_timeout(250)
    check('reset clears the plot', pg.evaluate("g.internalElements.traces.every(t => t.length === 0)"))
    check('no page errors', not errors(logs), json.dumps(errors(logs)[:3]))

print('\nFAILED: ' + '; '.join(fails) if fails else '\nALL PASSED')
sys.exit(1 if fails else 0)
