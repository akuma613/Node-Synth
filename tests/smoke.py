"""Smoke test: create every node, wire LFO -> Audio Out and an effects chain, play, check values,
paste, delete, reset. Fails on any console error. Usage: python3 -I tests/smoke.py <repo> [--shot out.png]"""
import sys, json, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import open_app, errors

repo = sys.argv[1]
shot = sys.argv[sys.argv.index('--shot') + 1] if '--shot' in sys.argv else None
fails = []
def check(cond, msg):
    print(('ok   ' if cond else 'FAIL ') + msg)
    if not cond: fails.append(msg)

with open_app(repo) as (page, logs):
    made = page.evaluate("""async () => {
        const types = Object.keys(T.M.nodeDefinitions.nodeDefinitions), res = {};
        types.forEach((t, i) => {
            try { const n = T.add(t, 40 + (i % 8) * 330, 40 + Math.floor(i / 8) * 560); res[t] = n ? n.outputs.map(h => h.key).join(',') : 'null'; }
            catch (e) { res[t] = 'THROW ' + e.message; }
        });
        await T.settle(300);
        return res;
    }""")
    bad = {k: v for k, v in made.items() if v == 'null' or str(v).startswith('THROW')}
    check(not bad, f'created all {len(made)} node types {bad if bad else ""}')
    if shot: page.screenshot(path=shot)
    check(not errors(logs), f'no errors after creating nodes {errors(logs)[:5]}')

    r = page.evaluate("""async () => {
        T.M.nodeManager.clearAllNodes();
        const lfo = T.add('lfo', 100, 100), out = T.add('audio_out', 500, 100);
        lfo.updateState({ freq: 440 });
        T.link(lfo, 'bi', out, 'l');
        T.play();
        await new Promise(r => setTimeout(r, 600));
        const rep = T.M.engineClient.getReport(out.id);
        let pk = 0; if (rep) for (const v of rep.scope) pk = Math.max(pk, Math.abs(v));
        return { peak: pk, t: T.info().simTime, mode: T.info().mode };
    }""")
    check(r['peak'] > 0.2, f"LFO plugged straight into Audio Out is audible (scope peak {r['peak']:.3f})")
    check(r['t'] > 0.3 and r['mode'] == 'playing', f"transport runs ({r['t']:.2f}s, {r['mode']})")

    r = page.evaluate("""async () => {
        T.reset(); T.M.nodeManager.clearAllNodes();
        const osc = T.add('oscillator', 50, 50), env = T.add('envelope', 50, 400), seq = T.add('beat_sequencer', 400, 450);
        const vca = T.add('amplifier', 350, 50), flt = T.add('filter', 600, 50), dly = T.add('delay', 850, 50), rev = T.add('reverb', 1100, 50);
        const comp = T.add('compressor', 1350, 50), out = T.add('audio_out', 1600, 50), lfo = T.add('lfo', 350, 300), map = T.add('map_range', 600, 350);
        const grid = seq.state.gridData.map(r => [...r]); grid[0][0] = grid[0][4] = grid[0][8] = grid[0][12] = true;
        seq.updateState({ gridData: grid, tempo: 140 });
        T.link(seq, 'row0', env, 'gate'); T.link(osc, 'out', vca, 'in'); T.link(env, 'out', vca, 'cv');
        T.link(vca, 'out', flt, 'in'); T.link(lfo, 'out', map, 'in'); map.updateState({ outMin: 300, outMax: 3000 });
        T.link(map, 'out', flt, 'cutoff'); T.link(flt, 'out', dly, 'in'); T.link(dly, 'out', rev, 'in'); T.link(dly, 'outR', rev, 'inR');
        T.link(rev, 'out', comp, 'in'); T.link(rev, 'outR', comp, 'inR'); T.link(comp, 'out', out, 'l'); T.link(comp, 'outR', out, 'r');
        T.play();
        await new Promise(r => setTimeout(r, 1500));
        const rep = T.M.engineClient.getReport(out.id);
        let pk = 0; for (const v of rep.scope) pk = Math.max(pk, Math.abs(v));
        const cutPill = flt.internalElements.pills.cutoff.querySelector('.pill-slider');
        return { peak: pk, cutoffDriven: cutPill.classList.contains('driven'), cutoffShown: cutPill.textContent, gr: T.out(comp, 'gr'), envOut: T.out(env, 'out') };
    }""")
    check(r['peak'] > 0.02, f"sequenced synth -> filter (LFO-mapped cutoff) -> delay -> reverb -> compressor is audible (peak {r['peak']:.3f})")
    check(r['cutoffDriven'], f"wired cutoff slider shows the incoming value ({r['cutoffShown']})")
    if shot: page.screenshot(path=shot.replace('.png', '_chain.png'))

    # keyboard, momentary button, loop recorder buttons, harmonic synth
    page.evaluate("T.reset(); T.M.nodeManager.clearAllNodes(); window.kb = T.add('keyboard_input', 40, 40); window.btn = T.add('input', 400, 40); btn.updateState({ momentary: true });")
    page.wait_for_timeout(200)
    page.mouse.click(900, 700)  # focus the page, not an input
    page.keyboard.down('h'); page.wait_for_timeout(250)
    k = page.evaluate("({ f: T.out(kb, 'freq'), g: T.out(kb, 'gate'), pressed: kb.internalElements.keys.h.classList.contains('pressed'), info: kb.internalElements.info.textContent })")
    page.keyboard.up('h'); page.wait_for_timeout(250)
    k['gUp'] = page.evaluate("T.out(kb, 'gate')")
    check(abs(k['f'] - 440) < 0.01 and k['g'] == 1 and k['gUp'] == 0 and k['pressed'] and 'A4' in k['info'], f"keyboard: H plays A4 while held ({k})")
    b = page.evaluate("(() => { const r = btn.internalElements.pad.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()")
    page.mouse.move(b['x'], b['y']); page.mouse.down(); page.wait_for_timeout(200)
    held = page.evaluate("T.out(btn, 'out')"); page.mouse.up(); page.wait_for_timeout(200)
    check(held == 1 and page.evaluate("T.out(btn, 'out')") == 0, 'momentary button is 1 only while held')
    # envelope editor: drag the peak (attack) and knee (decay + sustain); segmented mode buttons
    page.evaluate("window.env = T.add('envelope', 700, 40);"); page.wait_for_timeout(150)
    def env_handle(i):
        return page.evaluate(f"""(() => {{ const c = env.internalElements.canvas, r = c.getBoundingClientRect(), W = c.clientWidth, H = c.clientHeight;
            const pw = W - 16, lane = pw / 4, ph = H - 26, f = t => Math.log(t / 0.0005) / Math.log(20000);
            const pts = [[8 + f(env.state.attack) * lane, 10], [8 + lane + f(env.state.decay) * lane, 10 + (1 - env.state.sustain) * ph]];
            const p = pts[{i}]; return {{ x: r.left + p[0], y: r.top + p[1], lane }}; }})()""")
    a0 = page.evaluate("env.state.attack"); h = env_handle(0)
    page.mouse.move(h['x'], h['y']); page.mouse.down(); page.mouse.move(h['x'] + h['lane'] * 0.3, h['y'], steps=5); page.mouse.up()
    a1 = page.evaluate("env.state.attack")
    h = env_handle(1)
    page.mouse.move(h['x'], h['y']); page.mouse.down(); page.mouse.move(h['x'] - 20, h['y'] + 25, steps=5); page.mouse.up()
    st = page.evaluate("({ d: env.state.decay, s: env.state.sustain, moved: env.x })")
    check(a1 > a0 * 3 and st['d'] < 0.2 and st['s'] < 0.6, f"envelope: dragging graph points sets attack / decay / sustain ({a0} -> {a1}, {st})")
    page.click(f"#{page.evaluate('env.id')} .segmented button[data-value='TRIGGER']"); page.wait_for_timeout(80)
    check(page.evaluate("env.state.mode") == 'TRIGGER' and page.evaluate("env.internalElements.paramRows.hold.style.display") != 'none', 'envelope: segmented Gate/Trig switch (Trig shows Hold)')
    # keyboard keeps working after changing a dropdown setting (focus does not stay on the select)
    page.evaluate("window.osc2 = T.add('oscillator', 700, 400);"); page.wait_for_timeout(80)
    page.select_option(f"#{page.evaluate('osc2.id')} select", 'square'); page.wait_for_timeout(80)
    page.keyboard.down('j'); page.wait_for_timeout(200)
    kj = page.evaluate("({ g: T.out(kb, 'gate'), wave: osc2.state.wave, focus: document.activeElement.tagName })"); page.keyboard.up('j')
    check(kj['g'] == 1 and kj['wave'] == 'square' and kj['focus'] != 'SELECT', f"keyboard still plays after changing a dropdown ({kj})")
    r = page.evaluate("""async () => {
        const lfo = T.add('lfo', 40, 400), lr = T.add('loop_recorder', 400, 300); lfo.updateState({ freq: 4, wave: 'TRIANGLE' }); T.link(lfo, 'out', lr, 'in');
        T.play(); lr.internalElements.recBtn.click(); await new Promise(r => setTimeout(r, 600)); lr.internalElements.recBtn.click();
        lr.internalElements.playBtn.click(); await new Promise(r => setTimeout(r, 400));
        const rep = lr.internalElements.report, outV = T.out(lr, 'out');
        const hs = T.add('harmonic_synth', 800, 300), ao = T.add('audio_out', 1150, 300); T.link(hs, 'out', ao, 'l');
        await new Promise(r => setTimeout(r, 500)); const sc = T.M.engineClient.getReport(ao.id).scope; let pk = 0; for (const v of sc) pk = Math.max(pk, Math.abs(v));
        T.pause(); return { len: rep?.len, play: rep?.play, overview: !!lr.internalElements.overview, outV, info: lr.internalElements.info.textContent, harmPeak: pk };
    }""")
    check(r['len'] and 0.45 < r['len'] < 0.75 and r['play'] and r['overview'] and 0 <= r['outV'] <= 1, f"loop recorder: Rec/Play buttons record a take and loop it ({r})")
    check(r['harmPeak'] > 0.1, f"harmonic synth is audible (peak {r['harmPeak']:.3f})")

    r = page.evaluate("""async () => {
        const N = T.M.nodeManager.nodes, S = T.M.selectionManager;
        S.clearSelection(); N.slice(0, 3).forEach(n => S.updateSelectionOnNodeClick(n.id, true));
        S.copySelectedNodes(); S.pasteNodes();
        const before = N.length; S.deleteSelectedNodes();
        await T.settle(200);
        return { before, after: T.M.nodeManager.nodes.length };
    }""")
    check(r['before'] - r['after'] == 3, f"copy/paste/delete ({r})")
    r = page.evaluate("""async () => {
        T.M.nodeManager.clearAllNodes();
        const l = T.add('lfo', 40, 40), m = T.add('map_range', 330, 40), f = T.add('filter', 620, 40), o = T.add('audio_out', 900, 40), ext = T.add('noise', 40, 400);
        T.link(l, 'out', m, 'in'); T.link(m, 'out', f, 'cutoff'); T.link(ext, 'out', f, 'in'); T.link(f, 'out', o, 'l');
        const S = T.M.selectionManager; S.clearSelection(); [l, m, f].forEach(n => S.updateSelectionOnNodeClick(n.id, true));
        S.copySelectedNodes(); S.pasteNodes(); await T.settle(150);
        const [l2, m2, f2] = T.M.nodeManager.nodes.slice(-3), C = T.M.connectionManager.connections;
        const has = (a, b) => C.some(c => c.fromNode === a.id && c.toNode === b.id);
        return { types: [l2.type, m2.type, f2.type], internal: has(l2, m2) && has(m2, f2), noExternal: !C.some(c => c.toNode === f2.id && c.fromNode === ext.id) && !C.some(c => c.fromNode === f2.id),
                 originals: has(l, m) && has(m, f) && has(ext, f) && has(f, o), selected: S.selectedNodeIds.length, driven: f2.internalElements.pills.cutoff.querySelector('.pill-slider').classList.contains('driven') };
    }""")
    check(r['types'] == ['lfo', 'map_range', 'filter'] and r['internal'] and r['noExternal'] and r['originals'] and r['selected'] == 3,
          f"pasting several nodes keeps the wires between them (not wires to outside nodes) ({r})")
    check(r['driven'], 'pasted wires carry signal (pasted filter cutoff is driven)')
    check(page.evaluate("T.M.nodeManager.nodes.every(n => !n._removed)"), 'deleted nodes are gone from the patch')
    r = page.evaluate("""async () => { T.reset(); await T.settle(200); return T.info(); }""")
    check(r['mode'] == 'stopped' and r['simTime'] == 0 and r['maxReached'] == 0, f"reset ({r['mode']}, {r['simTime']})")
    check(not errors(logs), f'no console errors {errors(logs)[:5]}')

print('\nFAILED: ' + '; '.join(fails) if fails else '\nALL OK')
sys.exit(1 if fails else 0)
