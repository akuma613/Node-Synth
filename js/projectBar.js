// js/projectBar.js — the project bar at the top of the palette, and its project list.
//
//   ● Song idea ▾          name (click to rename) · menu with the folder's projects
//   folder · Saved         where it lives, and whether it's saved
//
// Ctrl/Cmd+S saves (asks for a name if Untitled), Ctrl/Cmd+O opens the list.
import * as projects from './projects.js';

let bar = null, pop = null;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function ago(ms) {
    if (!ms) return '';
    const s = (Date.now() - ms) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return new Date(ms).toLocaleDateString();
}
const errText = (e) => (e?.name === 'AbortError' ? null : String(e?.message || e));

export function initProjectBar(palette) {
    if (bar) { const h = palette.querySelector('h2'); h ? h.after(bar) : palette.prepend(bar); return; }
    bar = document.createElement('div');
    bar.className = 'project-bar';
    const h2 = palette.querySelector('h2');
    h2 ? h2.after(bar) : palette.prepend(bar);
    projects.onChange(render);
    window.addEventListener('node-synth:save', () => saveShortcut());
    window.addEventListener('node-synth:open', () => openList());
    render();
}

function render() {
    if (!bar) return;
    const st = projects.getState();
    const name = st.current || 'Untitled';
    const statusText = st.status === 'saving' ? 'Saving…' : st.status === 'error' ? 'Save failed' : st.current ? (st.dirty ? 'Unsaved' : 'Saved') : (st.dirty ? 'Not saved' : '');
    const dotCls = st.status === 'error' ? 'err' : st.current && !st.dirty ? 'ok' : st.dirty ? 'dirty' : '';
    let sub;
    if (!st.supported) sub = `<button class="pb-link" data-act="openfile">Open file…</button><button class="pb-link" data-act="download">Download</button>`;
    else if (!st.folder) sub = `<button class="pb-primary" data-act="choose">Choose projects folder</button>`;
    else if (st.access !== 'granted') sub = `<button class="pb-primary" data-act="reconnect" title="The browser needs your OK once per visit">Reconnect “${esc(st.folder)}”</button>`;
    else sub = `<span class="pb-folder" title="Projects folder">${esc(st.folder)}</span>${statusText ? `<span class="pb-status ${dotCls}">${statusText}</span>` : ''}`;
    bar.innerHTML = `
        <div class="pb-row">
            <span class="pb-dot ${dotCls}"></span>
            <span class="pb-name" title="${st.current ? 'Click to rename' : 'Untitled — save to name it'}">${esc(name)}</span>
            <button class="pb-menu" data-act="list" title="Projects (Ctrl/Cmd+O)" aria-label="Projects">▾</button>
        </div>
        <div class="pb-sub">${sub}</div>`;
    bar.querySelector('[data-act=list]').addEventListener('click', (e) => { e.stopPropagation(); pop ? closeList() : openList(); });
    bar.querySelector('.pb-name').addEventListener('click', () => (st.current ? startRename() : openList({ saveAs: true })));
    bar.querySelector('[data-act=choose]')?.addEventListener('click', () => projects.chooseFolder().then(() => openList()).catch(report));
    bar.querySelector('[data-act=reconnect]')?.addEventListener('click', () => projects.reconnect().catch(report));
    bar.querySelector('[data-act=download]')?.addEventListener('click', () => projects.downloadProject());
    bar.querySelector('[data-act=openfile]')?.addEventListener('click', pickFile);
    if (pop) refreshList();
}
function report(e) { const t = errText(e); if (t) { console.error(e); flash(t); } }
function flash(text) {
    const n = document.createElement('div');
    n.className = 'pb-toast'; n.textContent = text;
    bar.appendChild(n);
    setTimeout(() => n.remove(), 3500);
}

function startRename() {
    const nameEl = bar.querySelector('.pb-name');
    const input = document.createElement('input');
    input.className = 'pb-rename'; input.value = projects.getState().current;
    nameEl.replaceWith(input); input.focus(); input.select();
    let done = false;
    const finish = async (commit) => {
        if (done) return; done = true;
        if (commit && input.value.trim()) {
            try { if (!(await projects.renameProject(input.value))) flash('A project with that name already exists'); } catch (e) { report(e); }
        }
        render();
    };
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
    input.addEventListener('blur', () => finish(true));
}

function saveShortcut() {
    const st = projects.getState();
    if (!st.supported) { projects.downloadProject(); return; }
    if (!st.folder) { projects.chooseFolder().then(() => openList({ saveAs: true })).catch(report); return; }
    if (st.access !== 'granted') { projects.reconnect().catch(report); return; }
    if (st.current) projects.saveProject().catch(report);
    else openList({ saveAs: true });
}

function pickFile() {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = `${projects.EXT},.json,application/json`;
    input.addEventListener('change', async () => {
        const f = input.files?.[0];
        if (!f) return;
        if (projects.wouldLoseWork() && !confirm('Discard the current untitled patch?')) return;
        try { const r = await projects.openFile(f); if (r.skipped.length) flash(`Skipped unknown nodes: ${[...new Set(r.skipped)].join(', ')}`); } catch (e) { report(e); }
    });
    input.click();
}

// ---------------------------------------------------------------------------------------------------
// Project list popover
// ---------------------------------------------------------------------------------------------------
function closeList() { pop?.remove(); pop = null; document.removeEventListener('pointerdown', outside, true); }
function outside(e) { if (pop && !pop.contains(e.target) && !bar.contains(e.target)) closeList(); }

async function openList({ saveAs = false } = {}) {
    const st = projects.getState();
    if (!st.supported) { pickFile(); return; }
    if (!st.folder) { try { await projects.chooseFolder(); } catch (e) { report(e); return; } }
    if (projects.getState().access !== 'granted') { try { await projects.reconnect(); } catch (e) { report(e); return; } }
    closeList();
    pop = document.createElement('div');
    pop.className = 'pb-pop';
    pop.innerHTML = `
        <div class="pb-pop-head"><span>Projects in <b>${esc(projects.getState().folder)}</b></span></div>
        <input class="pb-search" type="text" placeholder="Search projects" aria-label="Search projects">
        <div class="pb-list" role="listbox"></div>
        <form class="pb-saveas">
            <input class="pb-saveas-name" type="text" placeholder="New project name" aria-label="Project name" maxlength="80">
            <button type="submit">${projects.getState().current ? 'Save as' : 'Save'}</button>
        </form>
        <div class="pb-saveas-err" role="alert"></div>
        <div class="pb-pop-foot">
            <button data-act="new">New project</button>
            <button data-act="folder">Change folder…</button>
        </div>`;
    document.body.appendChild(pop);
    const r = bar.getBoundingClientRect();
    pop.style.left = `${r.left}px`; pop.style.top = `${r.bottom + 6}px`; pop.style.width = `${Math.max(250, r.width)}px`;
    for (const evt of ['mousedown', 'wheel', 'keydown']) pop.addEventListener(evt, (e) => e.stopPropagation());
    pop.querySelector('.pb-search').addEventListener('input', refreshList);
    pop.querySelector('[data-act=new]').addEventListener('click', () => {
        if (projects.wouldLoseWork() && !confirm('Discard the current untitled patch?')) return;
        projects.newProject(); closeList();
    });
    pop.querySelector('[data-act=folder]').addEventListener('click', () => projects.chooseFolder().then(refreshList).catch(report));
    const form = pop.querySelector('.pb-saveas'), nameIn = form.querySelector('input'), err = pop.querySelector('.pb-saveas-err');
    nameIn.addEventListener('input', () => { err.textContent = ''; });
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = projects.cleanName(nameIn.value);
        if (!name) { err.textContent = 'Enter a name first'; return; }
        try {
            if (!(await projects.saveProject(name))) { err.textContent = 'A project with that name already exists'; return; }
            closeList();
        } catch (ex) { err.textContent = errText(ex) || ''; }
    });
    setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
    await refreshList();
    (saveAs ? nameIn : pop.querySelector('.pb-search')).focus();
}

async function refreshList() {
    if (!pop) return;
    const list = pop.querySelector('.pb-list'), q = pop.querySelector('.pb-search').value.trim().toLowerCase();
    const items = (await projects.listProjects()).filter((p) => !q || p.name.toLowerCase().includes(q));
    const cur = projects.getState().current;
    list.innerHTML = items.length
        ? items.map((p) => `<button class="pb-item${p.name === cur ? ' current' : ''}" data-name="${esc(p.name)}" role="option"><span class="pb-item-name">${esc(p.name)}</span><span class="pb-item-date">${ago(p.modified)}</span></button>`).join('')
        : `<div class="pb-empty">${q ? 'No matching projects' : 'No projects here yet. Name this patch below to save it.'}</div>`;
    list.querySelectorAll('.pb-item').forEach((b) => b.addEventListener('click', async () => {
        const name = b.dataset.name;
        if (name === cur) { closeList(); return; }
        if (projects.wouldLoseWork() && !confirm('Discard the current untitled patch?')) return;
        try {
            const r = await projects.openProject(name);
            closeList();
            if (r.skipped.length) flash(`Skipped unknown nodes: ${[...new Set(r.skipped)].join(', ')}`);
        } catch (e) { report(e); }
    }));
}
