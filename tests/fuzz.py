"""Exercise every control of every node type; check audio + value flow. Usage: python3 -I fuzz.py <repo_dir>"""
import sys, threading, http.server, functools, socketserver, json
from playwright.sync_api import sync_playwright

repo = sys.argv[1]
Handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=repo)
Handler.log_message = lambda *a, **k: None
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), Handler)
port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()

logs = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome',
                          args=['--autoplay-policy=no-user-gesture-required', '--no-sandbox'])
    page = b.new_page(viewport={'width': 1600, 'height': 1000})
    page.on('console', lambda m: logs.append((m.type, m.text)) if m.type in ('error', 'warning') else None)
    page.on('pageerror', lambda e: logs.append(('pageerror', str(e) + ' @ ' + (e.stack or '').split('\n')[1:3].__str__())))
    page.on('requestfailed', lambda r: logs.append(('reqfail', r.url)))
    page.on('response', lambda r: logs.append(('404', r.url)) if r.status >= 400 else None)
    page.goto(f'http://127.0.0.1:{port}/index.html')
    page.wait_for_function('window.appModules && window.appModules.ready', timeout=15000)
    page.wait_for_timeout(300)
    types = page.evaluate("Object.keys(window.appModules.nodeDefinitions.nodeDefinitions)")
    page.evaluate("window.appModules.transport.play()")  # time-based nodes animate during the control pass
    for t in types:
        logs.append(('phase', 'controls:' + t))
        page.evaluate("""async (t) => {
            const M = window.appModules;
            const n = M.nodeManager.addNodeToWorkspace(t, 2400, 2400);
            const wait = ms => new Promise(r => setTimeout(r, ms));
            await wait(50);
            const el = n.element;
            for (const s of el.querySelectorAll('select')) {
                for (const o of [...s.options]) { s.value = o.value; s.dispatchEvent(new Event('change')); await wait(10); }
            }
            for (const i of el.querySelectorAll('input[type=number]')) { i.value = '3'; i.dispatchEvent(new Event('input')); i.dispatchEvent(new Event('change')); }
            for (const i of el.querySelectorAll('input[type=text]')) { for (const v of ['C4','440','zz','']) { i.value = v; i.dispatchEvent(new Event('input')); i.dispatchEvent(new Event('change')); await wait(5);} }
            for (const btn of el.querySelectorAll('button')) { btn.click(); await wait(10); btn.click(); }
            for (const pill of el.querySelectorAll('.pill-slider')) {
                pill.click(); const ed = pill.querySelector('input');
                if (ed) { ed.value = '0.5'; ed.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter'})); }
            }
            for (const cell of el.querySelectorAll('.sequencer-cell')) { cell.dispatchEvent(new MouseEvent('mousedown', {bubbles: true})); break; }
            M.evaluationEngine.triggerEvaluation();
            await wait(150);
            // transport round trip while this node exists
            M.transport.pause(); M.transport.seek(Math.max(0, M.transport.getSimTime() - 0.1)); M.transport.play(); await wait(50);
            M.transport.reset(); M.transport.play(); await wait(50);
            // serialize -> recreate round trip
            const data = n.serialize();
            const n2 = M.nodeManager.addNodeToWorkspace(t, 2400, 2400, data);
            await wait(80);
            M.nodeManager.removeNode(n.id); M.nodeManager.removeNode(n2.id);
            M.evaluationEngine.triggerEvaluation();
            await wait(50);
        }""", t)

    logs.append(('phase', 'pill-drag'))
    pg = page
    box = pg.evaluate("""() => { const M = window.appModules; const t = document.getElementById('workspace').style.transform.match(/translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/);
        const n = M.nodeManager.addNodeToWorkspace('lfo', 300 - +t[1], 300 - +t[2]); window.__lfo = n;
        const r = n.element.querySelector('.pill-slider').getBoundingClientRect(); return {x: r.x + r.width/2, y: r.y + r.height/2}; }""")
    pg.mouse.move(box['x'], box['y']); pg.mouse.down(); pg.mouse.move(box['x'] + 40, box['y'], steps=5); pg.mouse.up()
    pg.wait_for_timeout(100)
    print('after drag: editing=', pg.evaluate("!!window.__lfo.element.querySelector('.pill-slider input')"), 'lfoFreq=', pg.evaluate("window.__lfo.state.lfoFreq"))
    pg.mouse.click(box['x'], box['y']); pg.wait_for_timeout(50)
    print('after click: editing=', pg.evaluate("!!window.__lfo.element.querySelector('.pill-slider input')"))
    pg.keyboard.type('2.5'); pg.keyboard.press('Enter'); pg.wait_for_timeout(50)
    print('after enter: editing=', pg.evaluate("!!window.__lfo.element.querySelector('.pill-slider input')"), 'lfoFreq=', pg.evaluate("window.__lfo.state.lfoFreq"))
    logs.append(('phase', 'flow'))
    res = page.evaluate("""async () => {
        const M = window.appModules; const C = M.connectionManager; const add = M.nodeManager.addNodeToWorkspace;
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const link = (a, ai, b, bi) => { C.startConnectionDrawing(a.outputs[ai]); C.finaliseConnection(b.inputs[bi].element); };
        M.transport.play(); await M.audioManager.getAudioContext().resume();
        const osc = add('audio_oscillator', 2300, 2300), lpf = add('lowpass_filter', 2600, 2300), out = add('audio_out', 2900, 2300);
        link(osc, 0, lpf, 0); link(lpf, 0, out, 0);
        const fi = add('float_input', 2300, 2700), mo = add('math_op', 2600, 2700), disp = add('output', 2900, 2700);
        fi.updateState({value: 3, floatInputText: '3'});
        const fi2 = add('float_input', 2300, 2900); fi2.updateState({value: 4, floatInputText: '4'});
        link(fi, 0, mo, 0); link(fi2, 0, mo, 1); link(mo, 0, disp, 0);
        await wait(600);
        const td = new Uint8Array(out.analyserNode.fftSize); out.analyserNode.getByteTimeDomainData(td);
        let dev = 0; for (const v of td) dev = Math.max(dev, Math.abs(v - 128));
        return { ctxState: M.audioManager.getAudioContext().state, audioPeakDeviation: dev,
                 mathDisplay: disp.element.querySelector('.node-value')?.textContent, mathOut: mo.getOutputValue(mo.outputs[0].id) };
    }""")
    print(json.dumps(res))
    logs.append(('phase', 'audio-routing'))
    routing = page.evaluate("""async () => {
        const M = window.appModules; const C = M.connectionManager; const add = M.nodeManager.addNodeToWorkspace;
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const link = (a, ai, b, bi) => { C.startConnectionDrawing(a.outputs[ai]); C.finaliseConnection(b.inputs[bi].element); };
        const peak = (out) => { const td = new Uint8Array(out.analyserNode.fftSize); out.analyserNode.getByteTimeDomainData(td); let d = 0; for (const v of td) d = Math.max(d, Math.abs(v-128)); return d; };
        M.transport.play(); await M.audioManager.getAudioContext().resume();
        const defs = M.nodeDefinitions.nodeDefinitions; const res = {};
        for (const t of Object.keys(defs)) {
            const n = add(t, 2000, 2000);
            const sigOut = n.outputs.findIndex(h => h.dataType === 'signal');
            const sigIn = n.inputs.findIndex(h => h.dataType === 'signal');
            if (sigOut < 0 && sigIn < 0) { M.nodeManager.removeNode(n.id); continue; }
            const out = t === 'audio_out' ? n : add('audio_out', 2400, 2000);
            let osc = null;
            if (sigIn >= 0) { osc = add('audio_oscillator', 1600, 2000); link(osc, 0, n, sigIn); }
            if (sigOut >= 0 && t !== 'audio_out') link(n, sigOut, out, 0);
            await wait(400);
            res[t] = peak(out);
            // disconnect check: removing the wire should silence the output
            if (sigOut >= 0 && t !== 'audio_out') { const c = C.connections.find(c => c.toNode === out.id); C.removeConnectionById(c.id); await wait(300); res[t] = res[t] + ' -> after unplug ' + peak(out); }
            [n, out, osc].forEach(x => x && M.nodeManager.getNodeById(x.id) && M.nodeManager.removeNode(x.id));
        }
        return res;
    }""")
    print('audio peak per node (0 = silent):', json.dumps(routing))
    b.close()
srv.shutdown()

cur = None; seen = {}
for t, m in logs:
    if t == 'phase': cur = m; continue
    key = (cur, t, m[:220]); seen[key] = seen.get(key, 0) + 1
for (ph, t, m), c in seen.items():
    print(f'{ph} [{t}]{" x"+str(c) if c > 1 else ""} {m}')
