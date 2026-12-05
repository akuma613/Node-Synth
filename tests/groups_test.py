"""Node groups: make (Ctrl+G), edit (Tab), sockets, ungroup, nesting, single-user copies, and the shared library in the
projects folder (Groups/*.nsgroup). The origin-private file system stands in for a folder on disk.
Usage: python3 -I tests/groups_test.py <repo> [shot-dir]"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import open_app, errors, HELPERS

repo = sys.argv[1]; shots = sys.argv[2] if len(sys.argv) > 2 else None
fails = []
def check(name, ok, detail=''):
    print(('PASS  ' if ok else 'FAIL  ') + name + (f'  {detail}' if detail else ''))
    if not ok: fails.append(name)

PRE = """const G = window.appModules.groups, nm = window.appModules.nodeManager, sm = window.appModules.selectionManager,
    cm = window.appModules.connectionManager, ec = window.appModules.engineClient, P = window.appModules.projects;
const byType = (t) => nm.nodes.find(n => n.type === t), allOf = (t) => nm.nodes.filter(n => n.type === t);
const isGroup = (n) => n.type.startsWith('group:');
const inVal = (n, k = 'in') => ec.getInputValue(n, n.inputs.find(h => h.key === k));
const select = (...ns) => { sm.clearSelection(); ns.forEach((n, i) => sm.updateSelectionOnNodeClick(n.id, i > 0)); };"""
def js(pg, body, arg=None):
    return pg.evaluate(f"async (arg) => {{ {PRE}\n{body} }}", arg)

with open_app(repo, viewport=(1500, 900)) as (pg, logs):
    js(pg, """const root = await navigator.storage.getDirectory();
        for await (const [n] of root.entries()) await root.removeEntry(n, { recursive: true });
        await P.useDirectory(await root.getDirectoryHandle('Vault', { create: true }));""")

    # --- Make Group with Ctrl+G: 3 -> [x2 +1] -> display, same value before and after -------------------------
    r = js(pg, """const v = T.add('float_input', 40, 80); v.updateState({ value: 3, text: '3' });
        const m = T.add('math_op', 330, 40); m.updateState({ operation: 'MUL', b: 2 });
        const a = T.add('math_op', 330, 300); a.updateState({ operation: 'ADD', b: 1 });
        const d = T.add('output', 660, 80);
        T.link(v, 'out', m, 'a'); T.link(m, 'out', a, 'a'); T.link(a, 'out', d, 'in');
        await T.settle(250);
        select(m, a);
        return { before: inVal(d) };""")
    pg.mouse.move(900, 600); pg.keyboard.press('Control+g'); pg.wait_for_timeout(350)
    r2 = js(pg, """await T.settle(150); const g = nm.nodes.find(isGroup), d = byType('output'); const def = [...G.library.values()][0];
        return { after: inVal(d), types: nm.nodes.map(n => n.type.split(':')[0]).sort(), name: def.name,
            ins: def.inputs.map(s => [s.name, s.type, s.default]), outs: def.outputs.map(s => s.name), sel: sm.selectedNodeIds.includes(g.id),
            inner: def.level.nodes.map(n => n.type.split(':')[0]).sort() };""")
    check('Ctrl+G groups the selection; the result is unchanged', r['before'] == 7 and r2['after'] == 7 and r2['types'] == ['float_input', 'group', 'output'], f"{r['before']} -> {r2['after']} {r2['types']}")
    check('wires crossing the selection become sockets (named after what they feed)', r2['ins'] == [['A', 'float', 0]] and r2['outs'] == ['Out'] and r2['name'] == 'NodeGroup', json.dumps(r2))
    check('inside: the nodes plus Group Input and Group Output; group node selected', r2['inner'] == ['group_input', 'group_output', 'math_op', 'math_op'] and r2['sel'])

    # --- a second copy (paste), then edit inside: both change ---------------------------------------------------
    r = js(pg, """const g = nm.nodes.find(isGroup); select(g); sm.copySelectedNodes(); sm.pasteNodes();
        const g2 = nm.nodes.filter(isGroup).find(n => n.id !== g.id); g2.updateState({ [g2.inputs[0].key]: 10 });
        const d2 = T.add('output', 660, 420); T.link(g2, g2.outputs[0].key, d2, 'in');
        await T.settle(250); return { unwired: inVal(d2), users: g.element.querySelector('.group-users')?.textContent || g2.element.querySelector('.group-users')?.textContent };""")
    check('an unwired float socket uses the group node\'s own value (10 x2 +1)', r['unwired'] == 21, json.dumps(r))
    r = js(pg, "await new Promise(r => requestAnimationFrame(r)); return nm.nodes.filter(isGroup).map(g => g.element.querySelector('.group-users')?.textContent);")
    check('both group nodes show that 2 nodes share the group', r == ['2', '2'], json.dumps(r))
    js(pg, "select(nm.nodes.find(isGroup));")
    pg.keyboard.press('Tab'); pg.wait_for_timeout(350)
    r = js(pg, """await T.settle(150); const crumbs = [...document.querySelectorAll('#group-breadcrumbs .gb-crumb')].map(b => b.textContent);
        const mul = nm.nodes.find(n => n.type === 'math_op' && n.state.operation === 'MUL');
        const gi = nm.nodes.find(n => n.type.startsWith('group_input:'));
        return { editing: G.isEditing(), crumbs, panel: !!document.querySelector('#group-panel'), live: T.out(mul, 'out'), giOut: T.out(gi, gi.outputs[0].key) };""")
    check('Tab enters the group: breadcrumbs and the Group panel show', r['editing'] and r['crumbs'] == ['Project', 'NodeGroup'] and r['panel'], json.dumps(r))
    check('inside, nodes show the values of the copy that was entered', r['live'] == 6 and r['giOut'] == 3, json.dumps(r))
    if shots: pg.screenshot(path=f'{shots}/groups_inside.png')
    js(pg, "const mul = nm.nodes.find(n => n.type === 'math_op' && n.state.operation === 'MUL'); mul.updateState({ b: 5 }); await T.settle(250);")
    r = js(pg, "const mul = nm.nodes.find(n => n.type === 'math_op' && n.state.operation === 'MUL'); return T.out(mul, 'out');")
    check('editing inside updates live', r == 15, str(r))
    pg.keyboard.press('Control+Tab'); pg.wait_for_timeout(350)
    r = js(pg, "await T.settle(200); const ds = allOf('output').sort((a, b) => a.y - b.y); return { editing: G.isEditing(), vals: ds.map(d => inVal(d)) };")
    check('Ctrl+Tab goes back; every copy of the group changed (3x5+1, 10x5+1)', not r['editing'] and r['vals'] == [16, 51], json.dumps(r))

    # --- sockets: hollow socket drag (mouse), panel edits -----------------------------------------------------------
    js(pg, "select(nm.nodes.find(isGroup)); G.enterGroup(nm.nodes.find(isGroup)); await T.settle(200);")
    hollow = js(pg, """const gi = nm.nodes.find(n => n.type.startsWith('group_input:')), add = nm.nodes.find(n => n.type === 'math_op' && n.state.operation === 'ADD');
        const h = gi.outputs.find(h => h.key === '__new__').element.getBoundingClientRect(), t = add.inputs.find(h => h.key === 'b').element.getBoundingClientRect();
        return [h.x + h.width / 2, h.y + h.height / 2, t.x + t.width / 2, t.y + t.height / 2];""")
    pg.mouse.move(hollow[0], hollow[1]); pg.mouse.down(); pg.mouse.move((hollow[0] + hollow[2]) / 2, (hollow[1] + hollow[3]) / 2, steps=5)
    pg.mouse.move(hollow[2], hollow[3], steps=5); pg.mouse.up(); pg.wait_for_timeout(300)
    r = js(pg, """await T.settle(200); const def = G.library.get(G.currentGroupId());
        return { ins: def.inputs.map(s => [s.name, s.type, s.default]), panelRows: document.querySelectorAll('#group-panel .gp-socket').length };""")
    check('dragging from the Group Input\'s hollow socket adds an input (copying the slider it feeds)', r['ins'] == [['A', 'float', 0], ['B', 'float', 1]] and r['panelRows'] == 3, json.dumps(r))
    pg.fill('#group-panel .gp-field input', 'Scale+Offset'); pg.keyboard.press('Enter'); pg.wait_for_timeout(200)
    rows = pg.locator('#group-panel .gp-section').first.locator('.gp-socket')
    rows.nth(1).locator('.gp-sname').fill('Offset'); rows.nth(1).locator('.gp-sname').press('Enter'); pg.wait_for_timeout(150)
    pg.locator('#group-panel .gp-section').first.locator('.gp-socket').nth(1).locator('button[title="Move up"]').click(); pg.wait_for_timeout(150)
    r = js(pg, """const def = G.library.get(G.currentGroupId()); return { name: def.name, ins: def.inputs.map(s => s.name),
        crumb: document.querySelector('#group-breadcrumbs .gb-crumb.current')?.textContent,
        gi: nm.nodes.find(n => n.type.startsWith('group_input:')).outputs.map(h => h.name) };""")
    check('panel: rename the group, rename and reorder sockets (Group Input follows)', r['name'] == 'Scale+Offset' and r['ins'] == ['Offset', 'A'] and r['crumb'] == 'Scale+Offset' and r['gi'][:2] == ['Offset', 'A'], json.dumps(r))
    pg.locator('#group-panel .gp-section').nth(1).locator('.gp-add').click(); pg.wait_for_timeout(150)
    r = js(pg, "return G.library.get(G.currentGroupId()).outputs.length;")
    pg.locator('#group-panel .gp-section').nth(1).locator('.gp-socket').nth(1).locator('button[title="Remove"]').click(); pg.wait_for_timeout(150)
    r2 = js(pg, "return G.library.get(G.currentGroupId()).outputs.length;")
    check('panel: add and remove an output', r == 2 and r2 == 1, f'{r} -> {r2}')
    pg.click('#group-breadcrumbs .gb-crumb >> nth=0'); pg.wait_for_timeout(300)
    r = js(pg, """await T.settle(250); const gs = nm.nodes.filter(isGroup); const ds = allOf('output').sort((a, b) => a.y - b.y);
        return { editing: G.isEditing(), titles: gs.map(g => g.titleEl.firstChild.textContent), pills: gs.map(g => Object.keys(g.internalElements.pills || {}).length), vals: ds.map(d => inVal(d)) };""")
    check('breadcrumb "Project" goes back; group nodes show the new name and sockets', not r['editing'] and r['titles'] == ['Scale+Offset', 'Scale+Offset'] and r['pills'] == [2, 2], json.dumps(r))
    check('the new Offset input (default 1, unwired) feeds the inside', r['vals'] == [16, 51], json.dumps(r['vals']))

    # --- engine state survives entering/leaving (ids are stable) ----------------------------------------------------
    r = js(pg, """const lfo = T.add('lfo', 40, 560); lfo.updateState({ wave: 'SQUARE', freq: 20 }); const ct = T.add('counter', 330, 560); T.link(lfo, 'out', ct, 'gate');
        window.appModules.transport.togglePlay(); await T.settle(700); const c0 = T.out(ct, 'out');
        G.enterGroup(nm.nodes.find(isGroup)); await T.settle(200); G.exitGroup(); await T.settle(300);
        const c1 = T.out(nm.nodes.find(n => n.type === 'counter'), 'out'); window.appModules.transport.togglePlay(); return [c0, c1];""")
    check('entering and leaving a group doesn\'t reset running nodes', r[0] > 5 and r[1] >= r[0], json.dumps(r))

    # --- single-user copy, nesting, recursion guard -----------------------------------------------------------------
    r = js(pg, """const [g1, g2] = nm.nodes.filter(isGroup).sort((a, b) => a.y - b.y); const copy = G.makeSingleUser(g2); await T.settle(250);
        const ds = allOf('output').sort((a, b) => a.y - b.y);
        return { lib: [...G.library.values()].map(d => d.name).sort(), types: new Set(nm.nodes.filter(isGroup).map(n => n.type)).size, vals: ds.map(d => inVal(d)) };""")
    check('make single-user copy: a second definition, same result', r['lib'] == ['Scale+Offset', 'Scale+Offset.001'] and r['types'] == 2 and r['vals'] == [16, 51], json.dumps(r))
    r = js(pg, """const g1 = nm.nodes.filter(isGroup).sort((a, b) => a.y - b.y)[0]; const outerType = g1.type;
        G.enterGroup(g1); await T.settle(150);
        const self = nm.addNodeToWorkspace(outerType, 100, 100);                    // itself: refused
        const inner = nm.nodes.filter(n => n.type === 'math_op'); select(...inner); const nested = G.makeGroup(); await T.settle(150);
        const nestedType = nested.type;
        G.enterGroup(nested); await T.settle(150);
        const loop = nm.addNodeToWorkspace(outerType, 100, 100);                    // its parent: refused
        const crumbs = [...document.querySelectorAll('#group-breadcrumbs .gb-crumb')].map(b => b.textContent);
        G.exitGroup(Infinity); await T.settle(300);
        const ds = allOf('output').sort((a, b) => a.y - b.y);
        return { self: !!self, loop: !!loop, crumbs, vals: ds.map(d => inVal(d)) };""")
    check('groups nest (breadcrumbs show the path) and keep working', r['crumbs'] == ['Project', 'Scale+Offset', 'NodeGroup'] and r['vals'] == [16, 51], json.dumps(r))
    check('a group can\'t contain itself (directly or through a nested group)', not r['self'] and not r['loop'])

    # --- ungroup ------------------------------------------------------------------------------------------------------
    r = js(pg, """const g2 = nm.nodes.filter(isGroup).sort((a, b) => a.y - b.y)[1]; select(g2); await T.settle(50); return g2.id;""")
    pg.keyboard.press('Control+Alt+g'); pg.wait_for_timeout(300)
    r = js(pg, """await T.settle(250); const ds = allOf('output').sort((a, b) => a.y - b.y);
        return { groups: nm.nodes.filter(isGroup).length, maths: allOf('math_op').length, vals: ds.map(d => inVal(d)), sel: sm.selectedNodeIds.length };""")
    check('Ctrl+Alt+G ungroups in place: same result, the group node\'s values kept', r['groups'] == 1 and r['maths'] == 2 and r['vals'] == [16, 51] and r['sel'] == 2, json.dumps(r))

    # --- library files in the folder, shared by projects --------------------------------------------------------------
    r = js(pg, """await P.saveProject('Song A'); await G.saveLibrary();
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Vault');
        const g = await dir.getDirectoryHandle('Groups'); const files = []; for await (const [n] of g.entries()) files.push(n);
        const proj = JSON.parse(await (await (await dir.getFileHandle('Song A.nsynth')).getFile()).text());
        return { files: files.sort(), embedded: proj.groups.map(d => d.name).sort(), version: proj.version };""")
    check('each group is a file in Groups/ next to the projects', r['files'] == ['NodeGroup.nsgroup', 'Scale+Offset.001.nsgroup', 'Scale+Offset.nsgroup'], json.dumps(r['files']))
    check('the project file embeds the groups it uses (nested ones too)', r['embedded'] == ['NodeGroup', 'Scale+Offset'] and r['version'] == 2, json.dumps(r['embedded']))
    r = js(pg, """G.renameGroup([...G.library.values()].find(d => d.name === 'Scale+Offset.001').id, 'Spare'); await G.saveLibrary();
        const g = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('Vault')).getDirectoryHandle('Groups');
        const files = []; for await (const [n] of g.entries()) files.push(n);
        const refused = G.deleteGroup([...G.library.values()].find(d => d.name === 'Scale+Offset').id);
        return { files: files.sort(), refused };""")
    check('renaming a group renames its file; deleting a group in use is refused', r['files'] == ['NodeGroup.nsgroup', 'Scale+Offset.nsgroup', 'Spare.nsgroup'] and r['refused'] is False, json.dumps(r))
    pg.reload(); pg.wait_for_function("window.appModules && window.appModules.ready", timeout=20000); pg.wait_for_timeout(400); pg.evaluate(HELPERS)
    r = js(pg, """await T.settle(300); const ds = allOf('output').sort((a, b) => a.y - b.y);
        return { cur: P.getState().current, lib: [...G.library.values()].map(d => d.name).sort(), vals: ds.map(d => inVal(d)),
            palette: [...document.querySelectorAll('#palette-groups .pg-name')].map(e => e.textContent) };""")
    check('after a reload: library read from the folder, project reopens with working groups', r['cur'] == 'Song A' and r['lib'] == ['NodeGroup', 'Scale+Offset', 'Spare'] and r['vals'] == [16, 51], json.dumps(r))
    check('the palette lists the library\'s groups', r['palette'] == ['NodeGroup', 'Scale+Offset', 'Spare'], json.dumps(r['palette']))
    r = js(pg, """P.newProject({ blank: true }); await T.settle(100);
        const spare = [...G.library.values()].find(d => d.name === 'Spare'); const g = T.add('group:' + spare.id, 300, 200);
        const v = T.add('float_input', 40, 200); v.updateState({ value: 4, text: '4' }); const d = T.add('output', 640, 200);
        T.link(v, 'out', g, g.inputs.find(h => h.name === 'A').key); T.link(g, g.outputs[0].key, d, 'in');
        await T.settle(250); const ok = await P.saveProject('Song B'); return { val: inVal(d), ok };""")
    check('another project in the folder uses a library group', r['val'] == 21 and r['ok'], json.dumps(r))
    r = js(pg, """const spare = [...G.library.values()].find(d => d.name === 'Spare');
        nm.nodes.filter(isGroup).forEach(n => nm.removeNode(n.id)); const del = G.deleteGroup(spare.id); await G.saveLibrary();
        const g = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('Vault')).getDirectoryHandle('Groups');
        const files = []; for await (const [n] of g.entries()) files.push(n); return { del, files: files.sort() };""")
    check('deleting an unused group removes its file', r['del'] and r['files'] == ['NodeGroup.nsgroup', 'Scale+Offset.nsgroup'], json.dumps(r))
    js(pg, """const gdir = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('Vault')).getDirectoryHandle('Groups');
        await gdir.removeEntry('Scale+Offset.nsgroup'); await gdir.removeEntry('NodeGroup.nsgroup');""")
    pg.reload(); pg.wait_for_function("window.appModules && window.appModules.ready", timeout=20000); pg.wait_for_timeout(400); pg.evaluate(HELPERS)
    r = js(pg, """const gdir = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('Vault')).getDirectoryHandle('Groups');
        const libBefore = G.library.size;
        await P.openProject('Song A'); await T.settle(300); const ds = allOf('output').sort((a, b) => a.y - b.y);
        await G.saveLibrary(); const files = []; for await (const [n] of gdir.entries()) files.push(n);
        return { vals: ds.map(d => inVal(d)), files: files.sort(), libBefore };""")
    check('a project still opens from its embedded copies when the library lacks its groups (and restores them)', r['vals'] == [16, 51] and {'NodeGroup.nsgroup', 'Scale+Offset.nsgroup'} <= set(r['files']), json.dumps(r))

    if shots:
        js(pg, "G.enterGroup(nm.nodes.find(isGroup)); await T.settle(200);")
        pg.screenshot(path=f'{shots}/groups_panel.png')
        js(pg, "G.exitGroup(Infinity); await T.settle(200);")
        pg.screenshot(path=f'{shots}/groups_outside.png')
    errs = errors(logs)
    check('no console errors', not errs, '; '.join(errs[:3]))

print('\n' + ('ALL PASS' if not fails else f'{len(fails)} FAILED: {fails}'))
sys.exit(1 if fails else 0)
