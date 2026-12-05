// js/projects.js — saving projects to a folder on your computer (like an Obsidian vault). No cloud.
//
// You choose a folder once (File System Access API: Chrome, Edge, Opera, Arc…). The site remembers the
// folder (its handle is kept in this browser's IndexedDB — the files themselves never leave your disk)
// and lists the projects in it: one file per project, "<name>.nsynth" (plain JSON). An open project
// autosaves a moment after every change. On the next visit the browser asks once to reconnect.
//
// Browsers without folder access (Firefox, Safari) can still open a .nsynth file and download one.
//
// File format (version 1):
//   { format: 'node-synth', version: 2, savedAt, view: { tx, ty, scale }, transport: { record },
//     nodes: [{ id, type, x, y, ...state }],
//     connections: [{ from: [nodeIndex, portKey], to: [nodeIndex, portKey], route: [tieIndex…] }],
//     ties: [{ x, y, angle, home, spacing, name, color, wires: [connectionIndex…] }],
//     groups: [group definitions used, see js/groups.js] }      (version 1 files: no ids, no groups)
// Node groups live next to the projects, in "Groups/<name>.nsgroup", shared by every project in the folder.
import * as nodeManager from './nodeManager.js';
import * as zipTies from './zipTies.js';
import * as transport from './transport.js';
import { resetWorkspaceView } from './workspaceManager.js';
import * as groups from './groups.js';
import { buildDefaultPatch } from './defaultProject.js';

export const EXT = '.nsynth';
const AUTOSAVE_MS = 1200;
export const supported = typeof window.showDirectoryPicker === 'function';

let dir = null;          // FileSystemDirectoryHandle of the projects folder
let access = 'none';     // none | granted | prompt (needs a click to reconnect)
let current = null;      // open project name (file name without extension), or null = Untitled
let savedJson = '';      // what's on disk for the open project (or the empty patch when Untitled)
let status = 'idle';     // idle | saving | saved | error
let lastError = '';
const listeners = new Set();
const emit = () => listeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

// ---------------------------------------------------------------------------------------------------
// Serialize / restore
// ---------------------------------------------------------------------------------------------------
export function serializeProject() {
    const root = groups.rootLevel(); // the top level, even while a group is being edited
    return {
        format: 'node-synth', version: 2,
        view: root.view,
        transport: { record: transport.isRecording() },
        nodes: root.nodes,
        connections: root.connections,
        ties: root.ties,
        groups: groups.usedDefinitions(root), // embedded copies; the folder's Groups/ files are the shared originals
    };
}
const contentJson = (p) => JSON.stringify({ ...p, savedAt: undefined }); // what counts as "changed"

/** Replace the workspace with a saved project. Unknown node types are skipped (reported). */
export function loadProjectData(data) {
    if (!data || data.format !== 'node-synth') throw new Error('Not a Node-Synth project file');
    groups.resetEditing();
    groups.addDefinitions(data.groups); // groups this project uses that the folder doesn't have yet
    const { skipped } = groups.loadLevel({ view: data.view, nodes: data.nodes, connections: data.connections, ties: data.ties }, { resetTransport: true });
    if (data.transport && typeof data.transport.record === 'boolean') transport.setRecording(data.transport.record);
    return { skipped };
}

// ---------------------------------------------------------------------------------------------------
// Remembering the folder (IndexedDB holds the handle; nothing else is stored)
// ---------------------------------------------------------------------------------------------------
function idb(mode, fn) {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open('node-synth', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('handles');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
            const tx = req.result.transaction('handles', mode), st = tx.objectStore('handles');
            const r = fn(st);
            tx.oncomplete = () => resolve(r?.result);
            tx.onerror = () => reject(tx.error);
        };
    });
}
const idbGet = (k) => idb('readonly', (s) => s.get(k));
const idbSet = (k, v) => idb('readwrite', (s) => s.put(v, k));

async function checkAccess(handle, ask) {
    if (!handle.queryPermission) return 'granted'; // OPFS (tests) has no permission model
    const opts = { mode: 'readwrite' };
    let p = await handle.queryPermission(opts);
    if (p !== 'granted' && ask) p = await handle.requestPermission(opts);
    return p === 'granted' ? 'granted' : 'prompt';
}

/** Restore the remembered folder at startup (and reopen the last project if access is already granted). */
// ?blank in the URL starts with an empty workspace instead of the starter patch (used by the tests).
const blankStart = new URLSearchParams(location.search).has('blank');

export async function init() {
    startAutosave();
    installShortcuts();
    if (supported) try {
        const h = await idbGet('vault');
        if (h) { dir = h; access = await checkAccess(h, false); }
    } catch (e) { console.warn('Could not restore the projects folder', e); }
    if (supported && access === 'granted') await groups.setDirectory(dir);
    if (supported && access === 'granted') await reopenLast();
    if (!current && !nodeManager.nodes.length) newProject(); // first visit / nothing to reopen: starter patch
    else emit();
}
async function reopenLast() {
    const last = localStorage.getItem('node-synth-last-project');
    if (last && (await listProjects()).some((p) => p.name === last)) {
        if (!nodeManager.nodes.length) await openProject(last);
    }
}

/** Ask the user to pick the projects folder. */
export async function chooseFolder() {
    const h = await window.showDirectoryPicker({ id: 'node-synth-projects', mode: 'readwrite' });
    await useDirectory(h);
}
/** Use a directory handle as the projects folder (also used by tests with the origin-private file system). */
export async function useDirectory(handle) {
    dir = handle;
    access = await checkAccess(handle, true);
    try { await idbSet('vault', handle); } catch (e) { console.warn('Could not remember the folder', e); }
    if (access === 'granted') await groups.setDirectory(handle);
    current = null; savedJson = contentJson(serializeProject());
    emit();
}
/** After a reload the browser needs one click to allow the folder again. */
export async function reconnect() {
    if (!dir) return;
    access = await checkAccess(dir, true);
    if (access === 'granted') { await groups.setDirectory(dir); await reopenLast(); }
    emit();
}

// ---------------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------------
export function cleanName(name) { return String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80); }
const fileName = (name) => name + EXT;

export async function listProjects() {
    if (!dir || access !== 'granted') return [];
    const out = [];
    for await (const [n, h] of dir.entries()) {
        if (h.kind !== 'file' || !n.toLowerCase().endsWith(EXT)) continue;
        let modified = 0;
        try { modified = (await h.getFile()).lastModified; } catch (_) { /* ignore */ }
        out.push({ name: n.slice(0, -EXT.length), modified });
    }
    return out.sort((a, b) => b.modified - a.modified);
}
async function exists(name) { try { await dir.getFileHandle(fileName(name)); return true; } catch (_) { return false; } }
async function writeFile(name, json) {
    const fh = await dir.getFileHandle(fileName(name), { create: true });
    const w = await fh.createWritable();
    await w.write(json);
    await w.close();
}

export async function openProject(name) {
    const fh = await dir.getFileHandle(fileName(name));
    const data = JSON.parse(await (await fh.getFile()).text());
    const res = loadProjectData(data);
    current = name;
    savedJson = contentJson(serializeProject());
    localStorage.setItem('node-synth-last-project', name);
    status = 'saved';
    emit();
    return res;
}

/** Save the open project (or save the patch under a new name: `as`). Returns false if the name is taken. */
export async function saveProject(as = null, { overwrite = false } = {}) {
    if (!dir || access !== 'granted') throw new Error('Choose a projects folder first');
    const name = cleanName(as ?? current);
    if (!name) throw new Error('Give the project a name');
    if (as !== null && name !== current && !overwrite && (await exists(name))) return false;
    status = 'saving'; emit();
    try {
        const p = serializeProject();
        await writeFile(name, JSON.stringify({ ...p, savedAt: new Date().toISOString() }, null, 1));
        current = name;
        savedJson = contentJson(p);
        localStorage.setItem('node-synth-last-project', name);
        status = 'saved';
    } catch (e) { status = 'error'; lastError = String(e?.message || e); emit(); throw e; }
    emit();
    return true;
}

/** Rename the open project's file. Returns false if the name is taken. */
export async function renameProject(newName) {
    const name = cleanName(newName);
    if (!current || !name || name === current) return true;
    if (await exists(name)) return false;
    const old = current;
    if (!(await saveProject(name))) return false;
    try { await dir.removeEntry(fileName(old)); } catch (e) { console.warn('Could not remove the old file', e); }
    emit();
    return true;
}

/** Start a new, untitled project with the starter patch (js/defaultProject.js); `blank` leaves it empty. */
export function newProject({ blank = false } = {}) {
    groups.resetEditing();
    transport.reset();
    zipTies.clearAll();
    nodeManager.clearAllNodes();
    resetWorkspaceView();
    if (!blank && !blankStart) buildDefaultPatch();
    current = null;
    savedJson = contentJson(serializeProject());
    localStorage.removeItem('node-synth-last-project');
    status = 'idle';
    emit();
}

export function isDirty() { return contentJson(serializeProject()) !== savedJson; }
/** True when leaving the current patch would lose work (an Untitled patch with something in it). */
export function wouldLoseWork() { return !current && nodeManager.nodes.length > 0 && isDirty(); }

export function getState() {
    return { supported, folder: dir?.name || null, access, current, status, lastError, dirty: isDirty() };
}

// Fallback for browsers without folder access: download / open a single file.
export function downloadProject(name = current || 'Untitled') {
    const blob = new Blob([JSON.stringify({ ...serializeProject(), savedAt: new Date().toISOString() }, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = fileName(cleanName(name) || 'Untitled');
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    savedJson = contentJson(serializeProject()); emit();
}
export async function openFile(file) {
    const res = loadProjectData(JSON.parse(await file.text()));
    current = null; savedJson = contentJson(serializeProject()); emit();
    return res;
}

// ---------------------------------------------------------------------------------------------------
// Autosave: an open project is written a moment after it changes
// ---------------------------------------------------------------------------------------------------
let autosaveTimer = null, wasDirty = false;
function startAutosave() {
    if (autosaveTimer) return;
    autosaveTimer = setInterval(async () => {
        const dirty = isDirty();
        if (dirty !== wasDirty) { wasDirty = dirty; emit(); }
        if (dir && access === 'granted') groups.saveLibrary().catch((e) => console.error('Saving groups failed', e));
        if (!dirty || !current || !dir || access !== 'granted' || status === 'saving') return;
        try { await saveProject(); } catch (e) { console.error('Autosave failed', e); }
    }, AUTOSAVE_MS);
    window.addEventListener('beforeunload', (e) => {
        if (wouldLoseWork() || (!supported && isDirty() && nodeManager.nodes.length)) { e.preventDefault(); e.returnValue = ''; }
    });
}

function installShortcuts() {
    document.addEventListener('keydown', (e) => {
        if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
        if (e.code === 'KeyS') { e.preventDefault(); window.dispatchEvent(new CustomEvent('node-synth:save')); }
        else if (e.code === 'KeyO') { e.preventDefault(); window.dispatchEvent(new CustomEvent('node-synth:open')); }
    }, true);
}
