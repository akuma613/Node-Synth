"""UI frame times and engine headroom with every node type plus a long chain, while playing.
Usage: python3 -I tests/perf.py <repo>"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import open_app, errors

with open_app(sys.argv[1]) as (pg, logs):
    r = pg.evaluate("""async () => {
        const types = Object.keys(T.M.nodeDefinitions.nodeDefinitions);
        types.forEach((t, i) => T.add(t, 2000 + (i % 6) * 400, 2000 + Math.floor(i / 6) * 600));
        let prev = T.add('lfo', 1500, 1500);
        for (let i = 0; i < 20; i++) { const m = T.add('math_op', 1500 + i * 10, 1600); T.link(prev, 'out', m, 'a'); T.link(prev, 'out', m, 'b'); prev = m; }
        T.play(); await new Promise(r => setTimeout(r, 500));
        const frames = []; let last = performance.now();
        await new Promise(res => { let n = 0; const f = () => { const now = performance.now(); frames.push(now - last); last = now; if (++n < 180) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
        frames.sort((a, b) => a - b);
        // audio-thread headroom: simulated time should keep up with wall-clock time
        const t0 = T.info().simTime, w0 = performance.now(); await new Promise(r => setTimeout(r, 2000));
        const ratio = (T.info().simTime - t0) / ((performance.now() - w0) / 1000);
        return { nodes: T.M.nodeManager.nodes.length, wires: T.M.connectionManager.connections.length,
                 medianFrameMs: +frames[90].toFixed(1), p95FrameMs: +frames[171].toFixed(1), simSpeedVsRealtime: +ratio.toFixed(3),
                 engineError: T.M.engineClient.getLastError() };
    }""")
    print(json.dumps(r))
    ok = r['simSpeedVsRealtime'] > 0.97 and not r['engineError'] and not errors(logs)
    print('ALL PASSED' if ok else 'FAILED')
    sys.exit(0 if ok else 1)
