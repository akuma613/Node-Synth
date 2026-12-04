"""Wire selection + transport + Blender-style timeline on the unified engine.
Usage: python3 -I tests/transport_test.py <repo>"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import open_app, errors

repo = sys.argv[1]
fails = []
def check(name, ok, detail=''):
    print(('PASS  ' if ok else 'FAIL  ') + name + (f'  {detail}' if detail else ''))
    if not ok: fails.append(name)

with open_app(repo) as (pg, logs):
    I = lambda: pg.evaluate("T.info()")
    # ---------- wires ----------
    mid = pg.evaluate("""() => { const a = T.add('float_input', 300, 150), b = T.add('output', 800, 330); T.link(a, 'out', b, 'in');
        const path = T.M.connectionManager.connections[0].pathElement, pt = path.getPointAtLength(path.getTotalLength() / 2);
        const r = document.getElementById('workspace-container').getBoundingClientRect(); return { x: pt.x + r.left, y: pt.y + r.top }; }""")
    cls = lambda: pg.evaluate("T.M.connectionManager.connections[0]?.pathElement.className.baseVal || 'GONE'")
    pg.mouse.move(mid['x'], mid['y'] + 4); pg.wait_for_timeout(50)
    check('wire: hover highlights (4px off the line)', 'connection-hover' in cls(), cls())
    pg.mouse.click(mid['x'], mid['y']); pg.wait_for_timeout(50)
    check('wire: click selects, does not delete', 'connection-selected' in cls(), cls())
    pg.keyboard.press('Escape'); pg.wait_for_timeout(30)
    check('wire: Escape deselects', 'connection-selected' not in cls() and cls() != 'GONE', cls())
    pg.mouse.click(mid['x'], mid['y']); pg.keyboard.press('Delete'); pg.wait_for_timeout(50)
    check('wire: Delete removes the selected wire only', cls() == 'GONE' and pg.evaluate("T.M.nodeManager.nodes.length") == 2)
    pan = pg.evaluate("document.getElementById('workspace').style.transform")
    pg.mouse.move(1200, 700); pg.mouse.down(); pg.mouse.move(1260, 740, steps=4); pg.mouse.up()
    check('workspace: empty-space drag still pans', pan != pg.evaluate("document.getElementById('workspace').style.transform"))
    pg.evaluate("T.M.nodeManager.clearAllNodes(); T.reset();")

    # ---------- stopped ----------
    pg.evaluate("""async () => {
        window.l1 = T.add('lfo', 260, 40); window.l2 = T.add('lfo', 520, 40); window.l3 = T.add('lfo', 780, 40);
        [l1, l2, l3].forEach(l => l.updateState({ wave: 'SAWTOOTH' })); l3.updateState({ offset: 0.5 });
        window.s1 = T.add('beat_sequencer', 260, 330); window.s2 = T.add('beat_sequencer', 760, 330);
        s1.updateState({ steps: 8 }); s2.updateState({ steps: 8, offset: 2 });
        window.r1 = T.add('random_value', 1040, 40); r1.updateState({ tempo: 300, interp: 'LINEAR' });
        window.lat = T.add('latch', 1300, 40); window.i1 = T.add('input', 1300, 300); i1.updateState({ value: 1 });
        T.link(i1, 'out', lat, 'd'); T.link(i1, 'out', lat, 's');
        window.l4 = T.add('lfo', 1040, 600); l4.updateState({ wave: 'SQUARE', freq: 3 });
        window.env = T.add('envelope', 1300, 600); window.pul = T.add('float_to_gate', 780, 600);
        T.link(l4, 'out', env, 'gate'); T.link(r1, 'out', pul, 'in');
        await T.settle(300);
        window.samples = [];
        T.M.engineClient.onTelemetry(m => { if (m.mode === 'playing' && !window.stopRec) samples.push({
            n: m.n, t: m.n / m.sr, replay: m.n < m.cacheEnd,
            l1: T.out(l1, 'out'), l2: T.out(l2, 'out'), l3: T.out(l3, 'out'), s1: T.out(s1, 'step'), s2: T.out(s2, 'step'),
            r: T.out(r1, 'out'), env: T.out(env, 'out'), pul: T.out(pul, 'out') }); });
    }""")
    st = pg.evaluate("({ mode: T.info().mode, t: T.info().simTime, l1: T.out(l1, 'out'), l3: T.out(l3, 'out'), s2: T.out(s2, 'step'), latch: T.out(lat, 'q') })")
    check('stopped: values are shown at t = 0 (LFO offset 0.5 starts half a cycle in)', st['mode'] == 'stopped' and st['t'] == 0 and abs(st['l1']) < 1e-9 and abs(st['l3'] - 0.5) < 1e-6, json.dumps(st))
    check('stopped: sequencer with offset 2 starts on step 2', st['s2'] == 2, json.dumps(st))
    check('stopped: logic evaluates (latch S=1, D=1 -> 1)', st['latch'] == 1)
    pg.wait_for_timeout(300)
    check('stopped: nothing advances', I()['simTime'] == 0)

    # ---------- playing ----------
    pg.click('#transport-play'); pg.wait_for_timeout(1400)
    S = pg.evaluate("samples")
    check('playing: clock advances', S and S[-1]['t'] > 1.0, f"t={S[-1]['t']:.3f}" if S else 'no telemetry')
    check('sync: two LFOs with offset 0 identical in every frame', all(s['l1'] == s['l2'] for s in S))
    check('sync: offset 0.5 LFO is exactly half a cycle ahead', all(abs(((s['l3'] - s['l1']) % 1) - 0.5) < 1e-6 for s in S))
    check('sync: LFO phase == sim time × rate (sample-accurate)', all(abs(s['l1'] - ((s['n'] - 1) / 48000) % 1) < 1e-6 or abs(s['l1'] - ((s['n'] - 1) / 44100) % 1) < 1e-6 for s in S), f"last {S[-1]['l1']:.5f} t={S[-1]['t']:.4f}")
    check('sync: sequencers stay exactly 2 steps apart', all((s['s2'] - s['s1']) % 8 == 2 for s in S))

    # ---------- pause / rewind ----------
    pg.keyboard.press('Space'); pg.wait_for_timeout(250)
    a = I(); pg.wait_for_timeout(300); b = I()
    check('pause (Space): clock freezes', a['mode'] == 'paused' and a['simTime'] == b['simTime'], f"{a['simTime']} {b['simTime']}")
    pg.evaluate("window.stopRec = true")
    picks = S[3::max(1, len(S) // 12)][:12]
    mism = []
    for s in picks:
        got = pg.evaluate(f"""async () => {{ T.M.transport.seek({s['n']} / T.M.engineClient.getLatest().sr); await new Promise(r => setTimeout(r, 120));
            return {{ n: T.M.engineClient.getLatest().n, l1: T.out(l1, 'out'), r: T.out(r1, 'out'), env: T.out(env, 'out'), pul: T.out(pul, 'out'), s1: T.out(s1, 'step') }}; }}""")
        for k in ('l1', 'r', 'env', 'pul', 's1'):
            if got['n'] != s['n'] or abs(got[k] - s[k]) > 1e-9: mism.append((s['n'], k, s[k], got[k], got['n']))
    check('rewind: scrubbing restores LFO / sequencer / random / envelope / pulse exactly', not mism, json.dumps(mism[:3]))
    check('envelope actually moved during the run', len(set(round(x['env'], 4) for x in S)) > 3)

    info_before = I()
    pg.evaluate(f"T.M.transport.seek({S[len(S) // 3]['t']})"); pg.wait_for_timeout(150)
    pg.evaluate("window.samples = []; window.stopRec = false;")
    pg.click('#transport-play'); pg.wait_for_timeout(300)
    i_rep = I()
    check('play from a rewound point replays (cache and scale kept)', i_rep['replaying'] and i_rep['maxReached'] == info_before['maxReached'], json.dumps(i_rep))
    pg.wait_for_timeout(1300)
    i_live = I()
    check('replay reaches the end of the cache and continues live', i_live['cacheEnd'] > info_before['cacheEnd'] and not i_live['replaying'], json.dumps(i_live))

    # ---------- edit during replay ----------
    pg.keyboard.press('Space'); pg.wait_for_timeout(200)
    pg.evaluate("T.M.transport.seek(0.5)"); pg.wait_for_timeout(150)
    scale = I()['maxReached']
    pg.click('#transport-play'); pg.wait_for_timeout(200)
    t_edit = pg.evaluate("(() => { l4.updateState({ freq: 7 }); return T.info().simTime; })()")
    pg.wait_for_timeout(250)
    i5 = I()
    check('edit during replay: the cache is cut at the edit, scale kept, continues live', abs(i5['cacheEnd'] - i5['simTime']) < 0.05 and i5['cacheEnd'] < scale and i5['maxReached'] == scale and not i5['replaying'], json.dumps(i5))
    pg.keyboard.press('Space'); pg.wait_for_timeout(200)

    # ---------- keys ----------
    pg.keyboard.press('Home'); pg.wait_for_timeout(150)
    check('Home jumps to the start', I()['simTime'] == 0)
    pg.keyboard.press('ArrowRight'); pg.wait_for_timeout(150); t_step = I()['simTime']
    check('→ steps forward one display frame', abs(t_step - 1 / 60) < 2e-3, f"{t_step:.4f}")
    pg.keyboard.press('ArrowRight'); pg.keyboard.press('ArrowLeft'); pg.wait_for_timeout(150)
    check('← steps back', abs(I()['simTime'] - t_step) < 2e-3, f"{I()['simTime']:.4f}")
    pg.keyboard.press('End'); pg.wait_for_timeout(150)
    check('End jumps to the end of the cache', abs(I()['simTime'] - I()['cacheEnd']) < 1e-3)
    pg.evaluate("T.M.transport.seek(0.8)"); pg.wait_for_timeout(150)
    pg.evaluate("T.M.connectionManager.removeConnectionById(T.M.connectionManager.connections.find(c => c.toNode === env.id).id)"); pg.wait_for_timeout(200)
    i7 = I()
    check('paused edit (removing a wire) discards the future', abs(i7['cacheEnd'] - 0.8) < 1e-3 and i7['maxReached'] == scale, json.dumps(i7))

    # ---------- reset ----------
    rv_before = pg.evaluate("T.out(r1, 'out')")
    pg.click('#transport-reset'); pg.wait_for_timeout(300)
    st = pg.evaluate("({ i: T.info(), l1: T.out(l1, 'out'), l3: T.out(l3, 'out'), s1: T.out(s1, 'step'), s2: T.out(s2, 'step'), r: T.out(r1, 'out'), rate: l1.state.freq, latch: T.out(lat, 'q') })")
    check('reset: back to t=0, timeline cleared', st['i']['simTime'] == 0 and st['i']['mode'] == 'stopped' and st['i']['maxReached'] == 0 and st['i']['cacheEnd'] == 0, json.dumps(st['i']))
    check('reset: LFO phases restart, offsets applied', abs(st['l1']) < 1e-9 and abs(st['l3'] - 0.5) < 1e-6)
    check('reset: sequencers back to their offset steps', st['s1'] == 0 and st['s2'] == 2)
    check('reset: settings kept (LFO rate) and latch re-evaluates from live inputs', st['rate'] == 1 and st['latch'] == 1)
    pg.click('#transport-play'); pg.wait_for_timeout(500); pg.keyboard.press('Space'); pg.wait_for_timeout(200)
    r_new = pg.evaluate("T.out(r1, 'out')")
    check('reset: random walk rolls new values on the next run', r_new != rv_before, f"{rv_before} -> {r_new}")

    # ---------- timeline scale ----------
    pg.click('#transport-reset'); pg.wait_for_timeout(200)
    pg.click('#transport-play'); pg.wait_for_timeout(1800)
    i1 = I()
    check('first run: below 5 s the scale is the 5 s minimum', i1['viewEnd'] == 5 and i1['maxReached'] > 1.2, json.dumps(i1))
    pg.wait_for_timeout(4200)
    i2 = I()
    check('past 5 s the timeline stretches with the simulation', i2['viewEnd'] > 5.3 and abs(i2['viewEnd'] - i2['simTime']) < 0.3, json.dumps(i2))
    pg.keyboard.press('Space'); pg.wait_for_timeout(250)
    i2 = I()
    box = pg.evaluate("(() => { const r = document.querySelector('.tb-timeline').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()")
    target = 2.0
    x = box['x'] + 14 + (target / i2['viewEnd']) * (box['w'] - 28)
    pg.mouse.click(x, box['y'] + box['h'] / 2); pg.wait_for_timeout(300)
    i3 = I()
    check('click on the timeline scrubs there', abs(i3['simTime'] - target) < 0.06, f"{i3['simTime']:.3f}")
    check('rewinding keeps the scale and the cache', i3['viewEnd'] == i2['viewEnd'] and i3['cacheEnd'] == i2['cacheEnd'], json.dumps(i3))
    pg.mouse.move(x, box['y'] + 8); pg.mouse.down(); pg.mouse.move(x + 200, box['y'] + 8, steps=6); pg.mouse.up(); pg.wait_for_timeout(300)
    check('dragging on the ruler scrubs', I()['simTime'] > i3['simTime'] + 0.3, f"{I()['simTime']:.3f}")
    # ---------- record off ----------
    if I()['mode'] == 'playing': pg.keyboard.press('Space'); pg.wait_for_timeout(250)
    before = I()
    pg.click('#transport-record'); pg.wait_for_timeout(150)
    check('Rec button turns recording off', not pg.evaluate("T.M.transport.isRecording()") and 'active' not in pg.evaluate("document.getElementById('transport-record').className"))
    v0 = pg.evaluate("T.out(l1, 'out')")
    pg.click('#transport-play'); pg.wait_for_timeout(900)
    live = pg.evaluate("({ i: T.info(), v: T.out(l1, 'out'), status: document.querySelector('.tb-status').textContent, info: document.querySelector('.tb-info').textContent })")
    check('record off: Play runs the patch live without moving the timeline or caching',
          live['i']['mode'] == 'playing' and abs(live['i']['simTime'] - before['simTime']) < 1e-3 and abs(live['i']['cacheEnd'] - before['cacheEnd']) < 1e-3 and live['v'] != v0 and live['i']['liveTime'] > 0.5 and live['status'] == 'LIVE',
          json.dumps(live))
    pg.keyboard.press('Space'); pg.wait_for_timeout(250)
    p1 = pg.evaluate("({ i: T.info(), v: T.out(l1, 'out') })"); pg.wait_for_timeout(300); p2 = pg.evaluate("T.out(l1, 'out')")
    check('record off: Pause still works (values freeze)', p1['i']['mode'] == 'paused' and p1['v'] == p2)
    pg.mouse.click(900, 600); pg.keyboard.press('r'); pg.wait_for_timeout(150)
    check('R toggles recording back on', pg.evaluate("T.M.transport.isRecording()"))
    pg.click('#transport-play'); pg.wait_for_timeout(500); pg.keyboard.press('Space'); pg.wait_for_timeout(250)
    after = I()
    check('recording resumes from the live state: timeline advances again, old future dropped', after['simTime'] > before['simTime'] + 0.3 and abs(after['cacheEnd'] - after['simTime']) < 0.02, json.dumps(after))
    check('no page errors', not errors(logs), json.dumps(errors(logs)[:3]))

print('\nFAILED: ' + '; '.join(fails) if fails else '\nALL PASSED')
sys.exit(1 if fails else 0)
