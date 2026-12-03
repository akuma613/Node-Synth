"""Smoke test for Node-Synth: load page, create every node, exercise core flows, report errors.
Usage: python3 -I smoke.py <repo_dir> [--shot out.png]
"""
import sys, threading, http.server, functools, socketserver, json, time
from playwright.sync_api import sync_playwright

repo = sys.argv[1]
shot = sys.argv[sys.argv.index('--shot') + 1] if '--shot' in sys.argv else None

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
    page.on('pageerror', lambda e: logs.append(('pageerror', str(e))))
    page.goto(f'http://127.0.0.1:{port}/index.html')
    page.wait_for_function('window.appModules && window.appModules.ready', timeout=15000)
    page.wait_for_timeout(500)
    phase = lambda name: logs.append(('phase', name))

    phase('create-each')
    result = page.evaluate("""async () => {
        const M = window.appModules; const out = {};
        const types = Object.keys(M.nodeDefinitions.nodeDefinitions);
        let i = 0;
        for (const t of types) {
            try {
                const n = M.nodeManager.addNodeToWorkspace(t, 60 + (i % 6) * 420, 60 + Math.floor(i / 6) * 650);
                out[t] = n ? {ins: n.inputs.map(h => h.name + ':' + h.dataType), outs: n.outputs.map(h => h.name + ':' + h.dataType)} : 'null';
            } catch (e) { out[t] = 'THROW ' + e.message + ' ' + (e.stack||'').split('\\n')[1]; }
            i++;
        }
        M.evaluationEngine.triggerEvaluation();
        await new Promise(r => setTimeout(r, 800));
        return out;
    }""")
    print(json.dumps(result, indent=1))
    if shot:
        page.screenshot(path=shot)

    phase('wire')
    page.evaluate("""async () => {
        const M = window.appModules; const N = M.nodeManager.nodes; const C = M.connectionManager;
        const byType = t => N.find(n => n.type === t);
        const link = (a, ai, b, bi) => {
            const o = a.outputs[ai], i = b.inputs[bi];
            if (!o || !i) { console.error('LINK MISSING', a.type, ai, b.type, bi); return; }
            C.startConnectionDrawing(o); C.finaliseConnection(i.element);
        };
        // signal chain
        link(byType('audio_oscillator'), 0, byType('lowpass_filter'), 0);
        link(byType('lowpass_filter'), 0, byType('amplifier'), 0);
        link(byType('amplifier'), 0, byType('audio_out'), 0);
        // control
        link(byType('lfo'), 0, byType('audio_oscillator'), 0);
        link(byType('float_input'), 0, byType('math_op'), 0);
        link(byType('lfo'), 0, byType('math_op'), 1);
        link(byType('math_op'), 0, byType('output'), 0);
        link(byType('input'), 0, byType('gate'), 0);
        link(byType('input'), 0, byType('gate'), 1);
        link(byType('gate'), 0, byType('latch'), 0);
        console.warn('CONNECTIONS', C.connections.length);
        await new Promise(r => setTimeout(r, 800));
        // reverse-direction drag (input -> output)
        const out = byType('output'); C.startConnectionDrawing(out.inputs[0]); C.finaliseConnection(byType('lfo').outputs[0].element);
        console.warn('CONNECTIONS after reverse', C.connections.length);
    }""")

    phase('copy-paste-delete')
    page.evaluate("""async () => {
        const M = window.appModules; const S = M.selectionManager;
        S.selectAllNodes(); S.copySelectedNodes(); S.pasteNodes();
        await new Promise(r => setTimeout(r, 600));
        console.warn('NODES after paste', M.nodeManager.nodes.length);
        S.deleteSelectedNodes();
        await new Promise(r => setTimeout(r, 300));
        console.warn('NODES after delete', M.nodeManager.nodes.length);
    }""")

    phase('clear')
    page.click('#clearWorkspaceMainPalette')
    page.wait_for_timeout(400)
    page.evaluate("""() => console.warn('NODES after clear', window.appModules.nodeManager.nodes.length,
        'conns', window.appModules.connectionManager.connections.length,
        'dom nodes', document.querySelectorAll('#workspace .node').length)""")
    b.close()
srv.shutdown()

print('\n==== LOG ====')
seen = {}
for t, m in logs:
    key = (t, m[:200])
    seen[key] = seen.get(key, 0) + 1
for (t, m), c in seen.items():
    print(f'[{t}]{" x"+str(c) if c > 1 else ""} {m}')
