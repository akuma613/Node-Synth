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
    pg = b.new_page(viewport={'width': 1600, 'height': 960})
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type in ('error', 'warning') else None)
    pg.goto(f'http://127.0.0.1:{port}/index.html'); pg.wait_for_function('window.appModules && window.appModules.ready')
    pg.evaluate("""() => { const M = window.appModules; const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
        window.place = (ty, x, y) => M.nodeManager.addNodeToWorkspace(ty, x - +t[1], y - +t[2]);
        const C = M.connectionManager; window.link = (a, ai, b, bi) => { C.startConnectionDrawing(a.outputs[ai]); C.finaliseConnection(b.inputs[bi].element); };
        window.wait = ms => new Promise(r => setTimeout(r, ms));
        window.flowStatus = n => n.element.querySelector('.flow-status').textContent; }""")
    # --- values over a channel ---
    r = pg.evaluate("""async () => {
        window.v = place('float_input', 20, 20); v.updateState({ value: 5, floatInputText: '5' });
        window.snd = place('send', 260, 20); link(v, 0, snd, 0);
        window.rcv = place('receive', 760, 20); window.out = place('output', 1010, 20); link(rcv, 0, out, 0);
        window.rcv2 = place('receive', 760, 220); window.out2 = place('output', 1010, 220); link(rcv2, 0, out2, 0);
        await wait(150);
        const a = { out: out.inputs[0].value, out2: out2.inputs[0].value, sStatus: flowStatus(snd), rStatus: flowStatus(rcv), title: snd.titleEl.textContent };
        v.updateState({ value: 9, floatInputText: '9' }); await wait(80);
        a.after = out.inputs[0].value;
        rcv2.element.querySelector('.channel-input').value = 'b'; rcv2.element.querySelector('.channel-input').dispatchEvent(new Event('input')); await wait(80);
        a.out2b = out2.inputs[0].value; a.r2Status = flowStatus(rcv2); a.r2Title = rcv2.titleEl.textContent; a.sStatus2 = flowStatus(snd);
        return a; }""")
    check('Send → Receive carries a value with no wire between them', r['out'] == 5 and r['out2'] == 5, json.dumps(r))
    check('value changes propagate through the channel in the same evaluation', r['after'] == 9)
    check('status lines show the link ("→ 2 receivers", "← connected")', r['sStatus'] == '→ 2 receivers' and r['rStatus'] == '← connected', json.dumps(r))
    check('switching a Receive to another channel disconnects it (uppercased channel in title)', r['out2b'] is None and 'no Send on B' in r['r2Status'] and r['r2Title'] == 'Receive · B' and r['sStatus2'] == '→ 1 receiver', json.dumps(r))
    # --- audio over a channel ---
    a = pg.evaluate("""async () => {
        const M = window.appModules; M.transport.play(); await M.audioManager.getAudioContext().resume();
        window.osc = place('audio_oscillator', 20, 420); window.sa = place('send', 260, 420); sa.updateState({ channel: 'AUDIO' });
        link(osc, 0, sa, 1);
        window.ra = place('receive', 760, 420); ra.updateState({ channel: 'AUDIO' }); window.ao = place('audio_out', 1010, 420);
        await wait(80); link(ra, 1, ao, 0); await wait(400);
        const peak = () => { const an = ao.analyserNode; const d = new Uint8Array(an.fftSize); an.getByteTimeDomainData(d); let m = 0; for (const x of d) m = Math.max(m, Math.abs(x - 128)); return m; };
        const on = peak();
        ra.updateState({ channel: 'OTHER' }); await wait(400); const off = peak();
        ra.updateState({ channel: 'AUDIO' }); await wait(400); const back = peak();
        return { on, off, back }; }""")
    check('audio travels over a wireless channel, and stops when the channel changes', a['on'] > 20 and a['off'] == 0 and a['back'] > 20, json.dumps(a))
    # --- delete the send ---
    d = pg.evaluate("""async () => { window.appModules.nodeManager.removeNode(snd.id); await wait(100); return { out: out.inputs[0].value, st: flowStatus(rcv) }; }""")
    check('deleting the Send clears its receivers', d['out'] is None and 'no Send' in d['st'], json.dumps(d))
    # --- selector ---
    sres = pg.evaluate("""async () => {
        const vals = [1, 2, 3].map((n, i) => { const f = place('float_input', 20, 620 + i * 110); f.updateState({ value: n * 10, floatInputText: String(n * 10) }); return f; });
        window.sel = place('selector', 300, 640); await wait(50);
        const ins = sel.inputs.filter(h => h.dynamic); vals.forEach((f, i) => link(f, 0, sel, sel.inputs.indexOf(ins[i])));
        window.sout = place('output', 560, 640); link(sel, 0, sout, 0); await wait(80);
        const r = { i0: sout.inputs[0].value };
        sel.updateState({ index: 2 }); await wait(80); r.i2 = sout.inputs[0].value;
        sel.updateState({ index: 7 }); await wait(80); r.clamped = sout.inputs[0].value;
        r.active = sel.inputs.filter(h => h.dynamic).map(h => h.labelElement.classList.contains('flow-active'));
        sel.element.querySelector('.plotter-stepper button:first-child').click(); await wait(80);
        r.countAfter = sel.inputs.filter(h => h.dynamic).length; r.wiresToSel = window.appModules.connectionManager.connections.filter(c => c.toNode === sel.id).length;
        r.afterShrink = sout.inputs[0].value;
        return r; }""")
    check('Selector passes the input chosen by Index', sres['i0'] == 10 and sres['i2'] == 30, json.dumps(sres))
    check('Selector index is clamped to the inputs and the active input is highlighted', sres['clamped'] == 30 and sres['active'] == [False, False, True])
    check('Selector − removes the last input and its wire', sres['countAfter'] == 2 and sres['wiresToSel'] == 2 and sres['afterShrink'] == 20, json.dumps(sres))
    # --- router ---
    rr = pg.evaluate("""async () => {
        const f = place('float_input', 820, 640); f.updateState({ value: 7, floatInputText: '7' });
        window.rt = place('router', 1060, 640); await wait(50); link(f, 0, rt, 0); await wait(80);
        const outs = rt.outputs.filter(h => h.dynamic);
        const r = { o: outs.map(h => rt.getOutputValue(h.id)) };
        rt.updateState({ index: 2 }); await wait(80); r.o2 = outs.map(h => rt.getOutputValue(h.id));
        rt.element.querySelector('.plotter-stepper button:last-child').click(); await wait(80);
        r.count = rt.outputs.filter(h => h.dynamic).length;
        return r; }""")
    check('Router sends the value to the chosen output, 0 elsewhere', rr['o'] == [7, 0, 0] and rr['o2'] == [0, 0, 7], json.dumps(rr))
    check('Router + adds an output', rr['count'] == 4)
    # --- timeline replay with wireless ---
    t = pg.evaluate("""async () => {
        const M = window.appModules; M.transport.reset();
        const l = place('lfo', 20, 1000); const s = place('send', 260, 1000); s.updateState({ channel: 'MOD' }); link(l, 0, s, 0);
        const rv = place('receive', 760, 1000); rv.updateState({ channel: 'MOD' });
        M.transport.play(); await wait(1200); M.transport.pause();
        const at = M.transport.getSimTime(); const live = rv.state.value;
        M.transport.seek(0.5); await wait(50); const mid = rv.state.value; const lfoMid = l.state.outputValue;
        M.transport.seek(at); await wait(50);
        return { live, back: rv.state.value, mid, lfoMid }; }""")
    check('wireless values follow timeline scrubbing', abs(t['mid'] - t['lfoMid']) < 1e-9 and abs(t['back'] - t['live']) < 1e-9, json.dumps(t))
    if shot:
        pg.evaluate("window.appModules.workspaceManager.resetWorkspaceView()"); pg.wait_for_timeout(100)
        pg.screenshot(path=shot)
    check('no page errors or warnings', not errs, '; '.join(errs[:3]))
    b.close()
srv.shutdown()
for k, v in results.items(): print(f'{v[:4]}  {k}{v[4:]}')
print('\nFAILED:' if fails else '\nALL PASSED', fails if fails else '')
