"""Flow & Routing (Send/Receive, Selector, Router) and wire replacement on the unified engine.
Usage: python3 -I tests/flow_test.py <repo>"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import open_app, errors

repo = sys.argv[1]
fails = []
def check(name, ok, detail=''):
    print(('PASS  ' if ok else 'FAIL  ') + name + (f'  {detail}' if detail else ''))
    if not ok: fails.append(name)

with open_app(repo) as (pg, logs):
    # ---------- wireless ----------
    r = pg.evaluate("""async () => {
        window.num = T.add('float_input', 40, 40); num.updateState({ value: 5, text: '5' });
        window.snd = T.add('send', 300, 40); window.rc1 = T.add('receive', 600, 40); window.rc2 = T.add('receive', 600, 260);
        T.link(num, 'out', snd, 'in'); await T.settle(250);
        const out = T.out(rc1, 'out'), out2 = T.out(rc2, 'out');
        num.updateState({ value: 9, text: '9' }); await T.settle(150);
        const after = T.out(rc1, 'out');
        const sStatus = snd.internalElements.statusEl.textContent, rStatus = rc1.internalElements.statusEl.textContent;
        rc2.updateState({ channel: 'b' }); await T.settle(250);
        return { out, out2, after, sStatus, rStatus, out2b: T.out(rc2, 'out'), r2Status: rc2.internalElements.statusEl.textContent, r2Title: rc2.titleEl.textContent };
    }""")
    check('Send → Receive carries a value with no wire between them', r['out'] == 5 and r['out2'] == 5, json.dumps(r))
    check('value changes reach receivers', r['after'] == 9)
    check('status lines show the link', r['sStatus'] == '→ 2 receivers' and r['rStatus'] == '← connected', json.dumps(r))
    check('switching a Receive to another channel disconnects it (channel uppercased)', r['out2b'] == 0 and 'no Send on B' in r['r2Status'] and r['r2Title'] == 'Receive · B', json.dumps(r))
    a = pg.evaluate("""async () => {
        const osc = T.add('oscillator', 40, 300), s = T.add('send', 300, 300), rc = T.add('receive', 600, 520), out = T.add('audio_out', 900, 300);
        s.updateState({ channel: 'AUD' }); rc.updateState({ channel: 'AUD' });
        T.link(osc, 'out', s, 'in'); T.link(rc, 'out', out, 'l'); T.play();
        const peak = async () => { await new Promise(r => setTimeout(r, 350)); const sc = T.M.engineClient.getReport(out.id)?.scope; let p = 0; if (sc) for (let i = 1500; i < sc.length; i++) p = Math.max(p, Math.abs(sc[i])); return p; };
        const on = await peak(); rc.updateState({ channel: 'X' }); const off = await peak(); rc.updateState({ channel: 'AUD' }); const back = await peak();
        T.pause(); return { on, off, back };
    }""")
    check('audio travels over a wireless channel, and stops when the channel changes', a['on'] > 0.2 and a['off'] < 1e-3 and a['back'] > 0.2, json.dumps(a))
    d = pg.evaluate("""async () => { T.M.nodeManager.removeNode(snd.id); await T.settle(250); return { out: T.out(rc1, 'out'), st: rc1.internalElements.statusEl.textContent }; }""")
    check('deleting the Send clears its receivers', d['out'] == 0 and 'no Send' in d['st'], json.dumps(d))
    pg.evaluate("T.M.nodeManager.clearAllNodes(); T.reset();")

    # ---------- selector / router ----------
    s = pg.evaluate("""async () => {
        const vals = [10, 20, 30].map((v, i) => { const n = T.add('float_input', 40, 40 + i * 140); n.updateState({ value: v, text: String(v) }); return n; });
        window.sel = T.add('selector', 320, 40); vals.forEach((n, i) => T.link(n, 'out', sel, 'in' + i));
        window.so = T.add('output', 620, 40); T.link(sel, 'out', so, 'in');
        await T.settle(200); const i0 = T.out(so, 'v');
        sel.updateState({ index: 2 }); await T.settle(150); const i2 = T.out(so, 'v');
        sel.updateState({ index: 7 }); await T.settle(150); const clamped = T.out(so, 'v');
        const active = sel.inputs.filter(h => h.dynamic).map(h => h.labelElement.classList.contains('flow-active'));
        sel.updateState({ count: 2 }); await T.settle(200);
        return { i0, i2, clamped, active, countAfter: sel.inputs.filter(h => h.dynamic).length, wiresToSel: T.M.connectionManager.connections.filter(c => c.toNode === sel.id).length, afterShrink: T.out(so, 'v') };
    }""")
    check('Selector passes the input chosen by Index', s['i0'] == 10 and s['i2'] == 30, json.dumps(s))
    check('Selector index is clamped to the inputs and the active input is highlighted', s['clamped'] == 30 and s['active'] == [False, False, True])
    check('Selector − removes the last input and its wire', s['countAfter'] == 2 and s['wiresToSel'] == 2 and s['afterShrink'] == 20, json.dumps(s))
    rr = pg.evaluate("""async () => {
        const v = T.add('float_input', 40, 600); v.updateState({ value: 7, text: '7' });
        const ro = T.add('router', 320, 500); T.link(v, 'out', ro, 'in');
        const outs = [0, 1, 2].map(i => { const o = T.add('output', 620, 400 + i * 120); T.link(ro, 'out' + i, o, 'in'); return o; });
        await T.settle(200); const o = outs.map(x => T.out(x, 'v'));
        ro.updateState({ index: 2 }); await T.settle(150); const o2 = outs.map(x => T.out(x, 'v'));
        ro.updateState({ count: 4 }); await T.settle(100);
        return { o, o2, count: ro.outputs.filter(h => h.dynamic).length };
    }""")
    check('Router sends the value to the chosen output, 0 elsewhere', rr['o'] == [7, 0, 0] and rr['o2'] == [0, 0, 7], json.dumps(rr))
    check('Router + adds an output', rr['count'] == 4)
    t = pg.evaluate("""async () => {
        T.M.nodeManager.clearAllNodes(); T.reset();
        const l = T.add('lfo', 40, 40), s = T.add('send', 300, 40), rc = T.add('receive', 600, 40);
        T.link(l, 'out', s, 'in'); T.play(); await new Promise(r => setTimeout(r, 1200)); T.pause(); await T.settle(200);
        const live = T.out(rc, 'out'), end = T.info().simTime;
        T.M.transport.seek(0.4); await T.settle(250); const mid = T.out(rc, 'out'), lfoMid = T.out(l, 'out');
        T.M.transport.seek(end); await T.settle(250); return { mid, lfoMid, back: T.out(rc, 'out'), live };
    }""")
    check('wireless values follow timeline scrubbing', abs(t['mid'] - t['lfoMid']) < 1e-12 and abs(t['back'] - t['live']) < 1e-12, json.dumps(t))

    # ---------- wire replacement ----------
    pg.evaluate("T.M.nodeManager.clearAllNodes(); T.reset();")
    conns = lambda: pg.evaluate("T.M.connectionManager.connections.map(c => T.M.nodeManager.getNodeById(c.fromNode).type + '>' + T.M.nodeManager.getNodeById(c.toNode).type)")
    pg.evaluate("""async () => { window.b1 = T.add('float_input', 40, 40); b1.updateState({ value: 3, text: '3' });
        window.b2 = T.add('float_input', 40, 240); b2.updateState({ value: 7, text: '7' }); window.dst = T.add('output', 500, 120); T.link(b1, 'out', dst, 'in'); await T.settle(200); }""")
    check('first wire connects', len(conns()) == 1 and pg.evaluate("T.out(dst, 'v')") == 3)
    pg.evaluate("async () => { T.link(b2, 'out', dst, 'in'); await T.settle(200); }")
    check('dropping a second wire on a connected input replaces the old one', len(conns()) == 1 and pg.evaluate("T.out(dst, 'v')") == 7)
    check('the replacement comes from the new source', pg.evaluate("T.M.connectionManager.connections[0].fromNode") == pg.evaluate("b2.id"))
    pg.evaluate("async () => { const C = T.M.connectionManager; C.startConnectionDrawing(dst.inputs[0]); C.finaliseConnection(b1.outputs[0].element); await T.settle(200); }")
    check('dragging from a connected input to another output re-routes it', len(conns()) == 1 and pg.evaluate("T.out(dst, 'v')") == 3)
    pg.evaluate("T.link(b1, 'out', dst, 'in')")
    check('dropping the same wire again is a no-op', len(conns()) == 1)
    pg.evaluate("window.dst2 = T.add('output', 500, 360); T.link(b1, 'out', dst2, 'in');")
    check('an output can still feed several inputs', len(conns()) == 2)
    m = pg.evaluate("""async () => { const mx = T.add('mixer', 800, 40); T.link(b1, 'out', mx, 'in1'); T.link(b2, 'out', mx, 'in1'); await T.settle(200);
        return { wires: T.M.connectionManager.connections.filter(c => c.toNode === mx.id).length, sum: T.out(mx, 'out') }; }""")
    check('a Mixer input accepts several wires and sums them', m['wires'] == 2 and m['sum'] == 10, json.dumps(m))
    sl = pg.evaluate("""async () => { const one = T.add('float_input', 40, 600); one.updateState({ value: 1, text: '1' }); const add = T.add('math_op', 300, 600);
        T.link(one, 'out', add, 'a'); T.link(add, 'out', add, 'b'); T.play(); await new Promise(r => setTimeout(r, 300)); T.pause(); await T.settle(150);
        return { v: T.out(add, 'out'), n: T.M.engineClient.getLatest().n }; }""")
    check('a node can feed itself (feedback with a one-sample delay: a sample counter)', sl['v'] == sl['n'], json.dumps(sl))
    check('no page errors', not errors(logs), json.dumps(errors(logs)[:3]))

print('\nFAILED: ' + '; '.join(fails) if fails else '\nALL PASSED')
sys.exit(1 if fails else 0)
