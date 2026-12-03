import sys, threading, http.server, functools, socketserver, json
from playwright.sync_api import sync_playwright
repo = sys.argv[1]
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
    pg = b.new_page(viewport={'width': 1500, 'height': 900})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type in ('error', 'warning') else None)
    pg.goto(f'http://127.0.0.1:{port}/index.html'); pg.wait_for_function('window.appModules && window.appModules.ready')
    pg.evaluate("""() => { const M = window.appModules; const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
        const place = (ty, x, y) => M.nodeManager.addNodeToWorkspace(ty, x - +t[1], y - +t[2]);
        window.a = place('float_input', 260, 60); a.updateState({ value: 3, floatInputText: '3' });
        window.b2 = place('float_input', 260, 260); b2.updateState({ value: 7, floatInputText: '7' });
        window.out = place('output', 700, 160);
        window.o1 = place('audio_oscillator', 260, 450); window.o2 = place('audio_oscillator', 260, 620); o2.updateState({frequency: 220});
        window.add = place('signal_adder', 700, 450); window.ao = place('audio_out', 1000, 450); window.amp = place('amplifier', 700, 650);
        window.center = (h) => { const r = h.element.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }; }""")
    def drag(src, dst):
        s = pg.evaluate(f"center({src})"); d = pg.evaluate(f"center({dst})")
        pg.mouse.move(s['x'], s['y']); pg.mouse.down(); pg.mouse.move(d['x'], d['y'], steps=8); pg.mouse.up(); pg.wait_for_timeout(120)
    conns = lambda: pg.evaluate("window.appModules.connectionManager.connections.map(c => window.appModules.nodeManager.getNodeById(c.fromNode).type + '#' + c.fromNode.split('-')[1] + ' -> ' + window.appModules.nodeManager.getNodeById(c.toNode).type)")
    drag('a.outputs[0]', 'out.inputs[0]')
    check('first wire connects', len(conns()) == 1 and pg.evaluate("out.inputs[0].value") == 3, str(conns()))
    drag('b2.outputs[0]', 'out.inputs[0]')
    check('dropping a second wire on a connected input replaces the old one', len(conns()) == 1 and pg.evaluate("out.inputs[0].value") == 7, str(conns()))
    check('the replacement comes from the new source', pg.evaluate("window.appModules.connectionManager.connections[0].fromNode") == pg.evaluate("b2.id"))
    drag('out.inputs[0]', 'a.outputs[0]')
    check('dragging from a connected input to another output also re-routes it', len(conns()) == 1 and pg.evaluate("out.inputs[0].value") == 3, str(conns()))
    drag('a.outputs[0]', 'out.inputs[0]')
    check('dropping the same wire again is a no-op', len(conns()) == 1, str(conns()))
    # outputs keep fanning out
    pg.evaluate("window.out2 = window.appModules.nodeManager.addNodeToWorkspace('output', out.x, out.y + 120)")
    pg.wait_for_timeout(50)
    drag('a.outputs[0]', 'out2.inputs[0]')
    check('an output can still feed several inputs', len(conns()) == 2, str(conns()))
    # audio: replacing an audio input disconnects the old Web Audio route
    pg.evaluate("window.appModules.transport.play()")
    drag('o1.outputs[0]', 'amp.inputs[0]'); drag('amp.outputs[0]', 'ao.inputs[0]')
    drag('o2.outputs[0]', 'amp.inputs[0]')
    pg.wait_for_timeout(400)
    freq = pg.evaluate("""() => { const an = ao.analyserNode; const d = new Float32Array(an.frequencyBinCount); an.getFloatFrequencyData(d);
        let best = 0; for (let i = 1; i < d.length; i++) if (d[i] > d[best]) best = i; return best * an.context.sampleRate / an.fftSize; }""")
    check('replacing an audio wire reroutes the sound (only the new 220 Hz oscillator is heard)', 150 < freq < 300 and len([c for c in conns() if c.endswith('amplifier')]) == 1, f"peak {freq:.0f} Hz; {conns()}")
    # multi-input stays additive
    drag('o1.outputs[0]', 'add.inputs[0]'); drag('o2.outputs[0]', 'add.inputs[0]')
    check('Signal Adder input still accepts several wires', len([c for c in conns() if c.endswith('signal_adder')]) == 2, str(conns()))
    check('no errors or warnings', not errs, '; '.join(errs[:3]))
    b.close()
srv.shutdown()
for k, v in results.items(): print(f'{v[:4]}  {k}{v[4:]}')
print('\nFAILED:' if fails else '\nALL PASSED', fails if fails else '')
