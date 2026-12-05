"""Projects saved to a folder: save, list, open (round trip), autosave, rename, new, the project bar.
The origin-private file system stands in for a folder on disk. Usage: python3 -I tests/projects_test.py <repo> [shot.png]"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import open_app, errors, HELPERS

repo = sys.argv[1]; shot = sys.argv[2] if len(sys.argv) > 2 else None
fails = []
def check(name, ok, detail=''):
    print(('PASS  ' if ok else 'FAIL  ') + name + (f'  {detail}' if detail else ''))
    if not ok: fails.append(name)

with open_app(repo, viewport=(1300, 800)) as (pg, logs):
    P = "window.appModules.projects"
    r = pg.evaluate(f"""async () => {{
        const root = await navigator.storage.getDirectory();
        for await (const [n] of root.entries()) await root.removeEntry(n, {{ recursive: true }});
        const dir = await root.getDirectoryHandle('My Synths', {{ create: true }});
        await {P}.useDirectory(dir);
        return {P}.getState();
    }}""")
    check('folder chosen: bar shows its name, Untitled', r['folder'] == 'My Synths' and r['current'] is None and r['access'] == 'granted', json.dumps(r))
    check('project bar rendered in the palette', pg.evaluate("document.querySelector('#palette .project-bar .pb-folder')?.textContent") == 'My Synths')

    # build a patch: oscillator -> filter -> display, a slider, a zip tie on two wires, a custom view
    pg.evaluate("""async () => {
        window.o = T.add('oscillator', 80, 80); window.f = T.add('filter', 380, 80); window.d = T.add('output', 700, 80);
        window.s = T.add('slider', 80, 340); s.updateState({ name: 'Cutoff', min: 100, max: 5000, value: 1234 });
        T.link(o, 'out', f, 'in'); T.link(f, 'out', d, 'in'); T.link(s, 'out', f, 'cutoff');
        const zt = window.appModules.zipTies, cm = window.appModules.connectionManager;
        const cs = cm.connections.slice(); zt.importTies([{ x: 300, y: 200, angle: 1.2, home: 1.2, spacing: 14, name: 'pair', color: zt.TIE_COLORS[2], wires: [0, 1] }], cs, cs.map((c, i) => i < 2 ? [0] : []));
        window.appModules.workspaceManager.setView(40, 25, 0.9);
        await T.settle(150);
    }""")
    before = pg.evaluate(f"{P}.serializeProject()")
    check('Untitled patch with nodes counts as unsaved work', pg.evaluate(f"{P}.wouldLoseWork()"))
    ok = pg.evaluate(f"{P}.saveProject('Bass line')")
    files = pg.evaluate(f"{P}.listProjects().then(l => l.map(p => p.name))")
    check('save under a name writes "Bass line.nsynth"', ok and files == ['Bass line'], json.dumps(files))
    text = pg.evaluate("""async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('My Synths');
        return (await (await d.getFileHandle('Bass line.nsynth')).getFile()).text(); }""")
    data = json.loads(text)
    check('file is readable JSON in the documented format', data['format'] == 'node-synth' and data['version'] == 2 and len(data['nodes']) == 4 and len(data['connections']) == 3, f"{len(data['nodes'])} nodes")
    check('clashing name is refused', pg.evaluate(f"{P}.saveProject('Bass line').then(ok => ok)") is True and pg.evaluate(f"(async () => {{ await {P}.newProject(); return {P}.saveProject('Bass line'); }})()") is False)

    # reopen: everything comes back
    pg.evaluate(f"{P}.openProject('Bass line')"); pg.wait_for_timeout(200)
    after = pg.evaluate(f"{P}.serializeProject()")
    strip = lambda p: json.dumps({k: p[k] for k in ('nodes', 'connections', 'ties', 'view')}, sort_keys=True)
    check('open restores nodes, settings, wires, zip ties and view exactly', strip(before) == strip(after),
          f"ties {len(before['ties'])}/{len(after['ties'])} conns {len(before['connections'])}/{len(after['connections'])}")
    check('restored patch is live in the engine (slider drives the filter)', pg.evaluate("""(async () => { await T.settle(150);
        const n = window.appModules.nodeManager.nodes, sl = n.find(x => x.type === 'slider'), fl = n.find(x => x.type === 'filter');
        return Math.abs(window.appModules.engineClient.getInputValue(fl, fl.inputs.find(h => h.key === 'cutoff')) - 1234) < 1; })()"""))
    st = pg.evaluate(f"{P}.getState()")
    check('state: open project, saved', st['current'] == 'Bass line' and not st['dirty'] and st['status'] == 'saved', json.dumps(st))

    # autosave
    pg.evaluate("window.appModules.nodeManager.addNodeToWorkspace('noise', 500, 400)")
    pg.wait_for_timeout(200)
    check('an edit marks it unsaved', pg.evaluate(f"{P}.getState().dirty"))
    pg.wait_for_timeout(2200)
    n = pg.evaluate("""async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('My Synths');
        return JSON.parse(await (await (await d.getFileHandle('Bass line.nsynth')).getFile()).text()).nodes.length; }""")
    check('autosave writes the change to the file', n == 5 and not pg.evaluate(f"{P}.getState().dirty"), f"{n} nodes on disk")

    # rename via the bar
    pg.click('.project-bar .pb-name'); pg.fill('.project-bar .pb-rename', 'Bass line v2'); pg.keyboard.press('Enter'); pg.wait_for_timeout(300)
    files = pg.evaluate(f"{P}.listProjects().then(l => l.map(p => p.name).sort())")
    check('click name to rename: file renamed, old one gone', files == ['Bass line v2'] and pg.evaluate(f"{P}.getState().current") == 'Bass line v2', json.dumps(files))

    # list popover + save as via the UI (Ctrl+S on Untitled asks for a name)
    pg.evaluate(f"{P}.newProject()"); pg.evaluate("T.add('noise', 200, 200)")
    pg.mouse.click(900, 600); pg.keyboard.press('Control+s'); pg.wait_for_timeout(200)
    check('Ctrl+S on Untitled opens the list with a name field', pg.evaluate("document.activeElement?.classList.contains('pb-saveas-name')"))
    check('list shows the folder\'s projects', pg.evaluate("[...document.querySelectorAll('.pb-item-name')].map(e => e.textContent)") == ['Bass line v2'])
    if shot: pg.screenshot(path=shot)
    pg.keyboard.type('Hiss'); pg.keyboard.press('Enter'); pg.wait_for_timeout(300)
    check('naming it saves and closes the list', pg.evaluate(f"{P}.getState().current") == 'Hiss' and not pg.evaluate("!!document.querySelector('.pb-pop')"))
    pg.keyboard.press('Control+o'); pg.wait_for_timeout(200)
    pg.click(".pb-item[data-name='Bass line v2']"); pg.wait_for_timeout(300)
    check('Ctrl+O and click a project opens it', pg.evaluate(f"{P}.getState().current") == 'Bass line v2' and pg.evaluate("window.appModules.nodeManager.nodes.length") == 5)

    # Clear Workspace leaves the file alone
    pg.evaluate(f"{P}.newProject()")
    pg.wait_for_timeout(2000)
    n = pg.evaluate(f"{P}.listProjects().then(async l => l.length)")
    check('starting a new patch does not empty the open file', n == 2 and pg.evaluate(f"{P}.getState().current") is None)

    # a reload reopens the last project (folder remembered in IndexedDB)
    pg.evaluate(f"{P}.openProject('Hiss')")
    pg.reload(); pg.wait_for_function("window.appModules && window.appModules.ready", timeout=20000); pg.wait_for_timeout(300)
    st = pg.evaluate(f"{P}.getState()")
    check('after reload: folder remembered and last project reopened', st['folder'] == 'My Synths' and st['current'] == 'Hiss' and pg.evaluate("window.appModules.nodeManager.nodes.length") == 1, json.dumps(st))

    # starter patch (the harness loads with ?blank; drop it to see what users get)
    pg.evaluate("localStorage.removeItem('node-synth-last-project')")
    pg.goto(pg.url.replace('?blank', '')); pg.wait_for_function("window.appModules && window.appModules.ready", timeout=20000); pg.wait_for_timeout(400); pg.evaluate(HELPERS)
    sp = pg.evaluate(f"""({{ types: window.appModules.nodeManager.nodes.map(n => n.type), wires: window.appModules.connectionManager.connections.length,
        st: {P}.getState(), lose: {P}.wouldLoseWork(),
        onScreen: window.appModules.nodeManager.nodes.every(n => {{ const r = n.element.getBoundingClientRect(), c = document.getElementById('workspace-container').getBoundingClientRect();
            return r.left >= c.left && r.right <= c.right && r.top >= c.top && r.bottom <= c.bottom; }}) }})""")
    check('first visit opens the starter patch, all on screen, Untitled and not "unsaved work"',
          sp['types'] == ['keyboard_input', 'oscillator', 'envelope', 'filter', 'amplifier', 'audio_out'] and sp['wires'] == 6 and sp['onScreen']
          and sp['st']['current'] is None and not sp['lose'], json.dumps(sp))
    pg.evaluate(f"{P}.openProject('Hiss')"); pg.evaluate(f"{P}.newProject()"); pg.wait_for_timeout(100)
    check('New project starts from the starter patch', pg.evaluate("window.appModules.nodeManager.nodes.length") == 6 and pg.evaluate(f"{P}.getState().current") is None)
    pg.mouse.click(1250, 30); pg.evaluate('window.appModules.transport.togglePlay()'); pg.wait_for_timeout(200)
    pg.keyboard.down('a'); pg.wait_for_timeout(250)
    env = pg.evaluate("(() => { const n = window.appModules.nodeManager.nodes; return { env: T.out(n.find(x => x.type === 'envelope'), 'out'), freq: T.out(n.find(x => x.type === 'keyboard_input'), 'freq') }; })()")
    pg.keyboard.up('a'); pg.evaluate('window.appModules.transport.togglePlay()'); pg.wait_for_timeout(50)
    check('starter patch plays: a key sets the pitch and opens the envelope', env['env'] > 0.3 and abs(env['freq'] - 261.63) < 0.1, json.dumps(env))
    pg.evaluate("(() => { const b = [...document.querySelectorAll('#palette button')].find(b => /clear/i.test(b.textContent)); b && b.click(); })()"); pg.wait_for_timeout(100)
    check('Clear Workspace empties the canvas', pg.evaluate("window.appModules.nodeManager.nodes.length") == 0)
    check('the starter patch is not saved anywhere by itself', pg.evaluate(f"{P}.listProjects().then(l => l.map(p => p.name).sort())") == ['Bass line v2', 'Hiss'])

    errs = errors(logs)
    check('no console errors', not errs, '; '.join(errs[:3]))

print('\n' + ('ALL PASS' if not fails else f'{len(fails)} FAILED: {fails}'))
sys.exit(1 if fails else 0)
