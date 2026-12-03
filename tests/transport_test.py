"""Transport + wire selection checks. Usage: python3 -I transport_test.py <repo> [shot.png]"""
import sys, threading, http.server, functools, socketserver, json
from playwright.sync_api import sync_playwright
repo = sys.argv[1]; shot = sys.argv[2] if len(sys.argv) > 2 else None
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=repo); H.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), H); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
results = {}; fails = []
def check(name, ok, detail=''):
    results[name] = ('PASS' if ok else 'FAIL') + (f'  {detail}' if detail else '')
    if not ok: fails.append(name)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox', '--autoplay-policy=no-user-gesture-required'])
    pg = b.new_page(viewport={'width': 1600, 'height': 1000})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.goto(f'http://127.0.0.1:{port}/index.html'); pg.wait_for_function('window.appModules && window.appModules.ready')
    # place helper: node at viewport coords
    pg.evaluate("""() => { window.place = (type, x, y) => { const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
        return window.appModules.nodeManager.addNodeToWorkspace(type, x - +t[1], y - +t[2]); };
        window.link = (a, ai, b, bi) => { const C = window.appModules.connectionManager; C.startConnectionDrawing(a.outputs[ai]); C.finaliseConnection(b.inputs[bi].element); };
        window.wait = ms => new Promise(r => setTimeout(r, ms)); }""")

    # ---------- wires ----------
    mid = pg.evaluate("""() => { const a = place('float_input', 300, 150), b = place('output', 800, 330); window.wa = a; window.wb = b; link(a, 0, b, 0);
        const C = window.appModules.connectionManager; const path = C.connections[0].pathElement; const pt = path.getPointAtLength(path.getTotalLength() / 2);
        const r = document.getElementById('workspace-container').getBoundingClientRect(); return {x: pt.x + r.left, y: pt.y + r.top}; }""")
    pg.mouse.move(mid['x'], mid['y'] + 4); pg.wait_for_timeout(50)
    cls = lambda: pg.evaluate("window.appModules.connectionManager.connections[0]?.pathElement.className.baseVal || 'GONE'")
    check('wire: hover highlights (4px off the line)', 'connection-hover' in cls(), cls())
    pg.mouse.click(mid['x'], mid['y']); pg.wait_for_timeout(50)
    check('wire: click selects, does not delete', 'connection-selected' in cls(), cls())
    pg.keyboard.press('Escape'); pg.wait_for_timeout(30)
    check('wire: Escape deselects', 'connection-selected' not in cls() and cls() != 'GONE', cls())
    pg.mouse.click(mid['x'], mid['y']); pg.keyboard.press('Delete'); pg.wait_for_timeout(50)
    check('wire: Delete removes selected wire only', cls() == 'GONE' and pg.evaluate("window.appModules.nodeManager.nodes.length") == 2)
    pan = pg.evaluate("document.getElementById('workspace').style.transform")
    pg.mouse.move(1200, 700); pg.mouse.down(); pg.mouse.move(1260, 740, steps=4); pg.mouse.up()
    check('workspace: empty-space drag still pans', pan != pg.evaluate("document.getElementById('workspace').style.transform"))
    pg.evaluate("window.appModules.nodeManager.clearAllNodes(); window.appModules.transport.reset(); window.appModules.workspaceManager.resetWorkspaceView()")

    # ---------- transport ----------
    pg.evaluate("""() => { window.l1 = place('lfo', 260, 40); window.l2 = place('lfo', 520, 40); window.l3 = place('lfo', 780, 40);
        l3.updateState({ offset: 0.5 });
        window.s1 = place('beat_sequencer', 260, 330); window.s2 = place('beat_sequencer', 520, 330); s2.updateState({ offset: 2 });
        window.r1 = place('random_value', 1040, 40); window.lat = place('latch', 1300, 40);
        window.i1 = place('input', 1300, 300); i1.updateState({value: 1}); link(i1, 0, lat, 0); link(i1, 0, lat, 1);
        window.l4 = place('lfo', 1040, 600); l4.updateState({ lfoWave: 'SQUARE', lfoFreq: 3 });
        window.env = place('envelope_generator', 1300, 600); window.pul = place('signal_trigger_pulse', 780, 600);
        const gateIdx = env.inputs.findIndex(h => h.name === 'Gate/Trig'); link(l4, 0, env, gateIdx);
        const sigIdx = pul.inputs.findIndex(h => h.name === 'Signal'); link(l4, 0, pul, sigIdx); }""")
    pg.wait_for_timeout(200)
    st = pg.evaluate("({ out1: l1.state.outputValue, out3: l3.state.outputValue, t: window.appModules.transport.getSimTime(), mode: window.appModules.transport.getMode(), seq2: s2.state.currentStep, audio: window.appModules.audioManager.getAudioContext().state })")
    check('stopped: LFOs frozen at t=0, offset 0.5 shows half-cycle value', st['mode'] == 'stopped' and abs(st['out1'] - 0.5) < 1e-9 and abs(st['out3'] - 0.5) < 1e-9 and st['t'] == 0, json.dumps(st))
    check('stopped: sequencer with offset 2 starts on step 2', st['seq2'] == 2, json.dumps(st))
    check('stopped: audio suspended', st['audio'] != 'running', st['audio'])
    frozen1 = pg.evaluate("l1.state.outputValue"); pg.wait_for_timeout(300)
    check('stopped: nothing advances', pg.evaluate("l1.state.outputValue") == frozen1)

    pg.click('#transport-play')
    samples = pg.evaluate("""async () => { const T = window.appModules.transport; const out = [];
        for (let i = 0; i < 25; i++) { await wait(60); out.push({ t: T.getSimTime(), l1: l1.state.outputValue, l2: l2.state.outputValue, l3: l3.state.outputValue, ph: l1.state.phase,
            s1: s1.state.currentStep, s2: s2.state.currentStep, r1: r1.state.currentOutputValue, env: env.state.currentLevel, pul: pul.state._outputGateValue }); } return out; }""")
    check('playing: clock advances', samples[-1]['t'] > 1.0, f"t={samples[-1]['t']:.3f}")
    check('playing: audio running', pg.evaluate("window.appModules.audioManager.getAudioContext().state") == 'running')
    check('sync: two LFOs with offset 0 identical every frame', all(s['l1'] == s['l2'] for s in samples))
    import math
    ok = all(abs(s['l3'] - (math.sin(((s['ph'] + 0.5) % 1) * 2 * math.pi) + 1) / 2) < 1e-9 for s in samples)
    check('sync: offset 0.5 LFO is exactly half a cycle ahead', ok)
    check('sync: LFO phase == simTime * rate', all(abs(s['ph'] - (s['t'] % 1)) < 1e-6 for s in samples), f"last ph={samples[-1]['ph']:.4f} t={samples[-1]['t']:.4f}")
    check('sync: sequencers stay exactly 2 steps apart', all((s['s2'] - s['s1']) % 8 == 2 for s in samples))

    pg.keyboard.press('Space'); pg.wait_for_timeout(50)
    a = pg.evaluate("({ t: window.appModules.transport.getSimTime(), v: l1.state.outputValue, mode: window.appModules.transport.getMode(), audio: window.appModules.audioManager.getAudioContext().state })")
    pg.wait_for_timeout(300)
    b2 = pg.evaluate("({ t: window.appModules.transport.getSimTime(), v: l1.state.outputValue })")
    check('pause (Space): clock and values freeze', a['mode'] == 'paused' and a['t'] == b2['t'] and a['v'] == b2['v'], json.dumps([a, b2]))
    check('pause: audio suspended', a['audio'] != 'running', a['audio'])

    # rewind: every sampled moment must restore exactly
    mism = pg.evaluate("""(samples) => { const T = window.appModules.transport; const bad = [];
        for (const s of samples) { T.seek(s.t); const got = { l1: l1.state.outputValue, l3: l3.state.outputValue, s1: s1.state.currentStep, s2: s2.state.currentStep, r1: r1.state.currentOutputValue, env: env.state.currentLevel, pul: pul.state._outputGateValue };
            for (const k of Object.keys(got)) if (Math.abs(got[k] - s[k]) > 1e-9) bad.push([s.t, k, got[k], s[k]]); }
        return bad; }""", samples)
    check('rewind: scrubbing restores LFO/sequencer/random/envelope/pulse values exactly', not mism, json.dumps(mism[:3]))
    check('envelope actually moved during the run', len(set(round(x['env'], 4) for x in samples)) > 3, str([round(x['env'],3) for x in samples[:12]]))

    mid_t = samples[10]['t']
    pg.evaluate(f"window.appModules.transport.seek({mid_t})")
    info_before = pg.evaluate("window.appModules.transport.getTimelineInfo()")
    pg.click('#transport-play'); pg.wait_for_timeout(250)
    info_replay = pg.evaluate("window.appModules.transport.getTimelineInfo()")
    check('play from rewound point: replays forward through existing time, cache + scale kept',
          info_replay['replaying'] and info_replay['simTime'] > mid_t and info_replay['cacheEnd'] == info_before['cacheEnd'] and info_replay['maxReached'] == info_before['maxReached'],
          json.dumps({k: info_replay[k] for k in ('simTime', 'cacheEnd', 'maxReached', 'replaying')}))
    pg.wait_for_timeout(1200)
    check('replay reaches the end of the cache and continues live', pg.evaluate("window.appModules.transport.getTimelineInfo()")['cacheEnd'] > info_before['cacheEnd'] + 0.2)
    if shot:
        pg.evaluate("window.appModules.transport.pause()"); pg.wait_for_timeout(100)
        pg.evaluate(f"window.appModules.transport.seek({samples[16]['t']})"); pg.wait_for_timeout(150)
        pg.screenshot(path=shot)

    rv_before = pg.evaluate("[r1.state.currentBeatValue, r1.state.nextBeatValue]")
    pg.click('#transport-reset'); pg.wait_for_timeout(100)
    st = pg.evaluate("({ t: window.appModules.transport.getSimTime(), mode: window.appModules.transport.getMode(), rng: window.appModules.transport.getCacheRange(), l1: l1.state.outputValue, ph: l1.state.phase, l3: l3.state.outputValue, s1: s1.state.currentStep, s2: s2.state.currentStep, rv: [r1.state.currentBeatValue, r1.state.nextBeatValue], latch: lat.state.storedValue, rate: l1.state.lfoFreq, audio: window.appModules.audioManager.getAudioContext().state, maxReached: window.appModules.transport.getTimelineInfo().maxReached })")
    check('reset: back to t=0, timeline cleared', st['t'] == 0 and st['mode'] == 'stopped' and st['rng']['end'] == 0 and st['maxReached'] == 0, json.dumps(st))
    check('reset: LFO phase 0, offsets applied', st['ph'] == 0 and abs(st['l1'] - 0.5) < 1e-9 and abs(st['l3'] - 0.5) < 1e-9)
    check('reset: sequencers back to their offset steps', st['s1'] == 0 and st['s2'] == 2, f"{st['s1']},{st['s2']}")
    check('reset: random value rolls new values', st['rv'] != rv_before, f"{rv_before} -> {st['rv']}")
    check('reset: settings kept (LFO rate)', st['rate'] == 1)
    check('reset: latch re-latches from live inputs (S=1,D=1)', st['latch'] == 1, str(st['latch']))
    check('no page errors', not errs, '; '.join(errs[:3]))
    b.close()
srv.shutdown()
for k, v in results.items(): print(f'{v[:4]}  {k}{v[4:]}')
print('\nFAILED:' if fails else '\nALL PASSED', fails if fails else '')
