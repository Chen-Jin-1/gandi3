/* Run: node src/sound2/ui/__tests__/gandi3MusicEditorPlusSession.mjs */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';
import React from 'react';

const host = new JSDOM('<main></main>', {runScripts: 'outside-only', pretendToBeVisual: true});
const {window} = host;
Object.assign(globalThis, {window, document: window.document, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true});
window.HTMLCanvasElement.prototype.getContext = () => new Proxy({measureText: () => ({width: 40})}, {
    get: (object, key) => object[key] ?? (() => {})
});
window.eval(readFileSync(new URL('../../../../public/gandi3-music-editor-plus.js', import.meta.url), 'utf8'));
const {UI, Model, Midi, Engine, Wav} = window.__GMW__;
let ui;
UI.Workshop = class extends UI.Workshop {
    constructor(options) {
        super(options);
        ui = this;
    }
};

const files = new Map();
const warnings = [];
const uploads = [];
const downloads = [];
let pickedFile;
let failWrite = false;
const originalClick = window.HTMLInputElement.prototype.click;
window.HTMLInputElement.prototype.click = function () {
    if (this.type !== 'file') return originalClick.call(this);
    Object.defineProperty(this, 'files', {value: [pickedFile]});
    this.dispatchEvent(new window.Event('change'));
};
URL.createObjectURL = blob => { downloads.push(blob); return 'blob:download'; };
URL.revokeObjectURL = () => {};
window.HTMLAnchorElement.prototype.click = () => {};

const stubs = {
    '@/embed/assetBase': {},
    '@/files/gandiFiles': {
        ROOT_PLACE: {}, currentFiles: () => [...files.values()], readFileById: id => files.get(id)?.body,
        createFile: (name, kind, body) => {
            const file = {id: `file-${files.size}`, name, kind, body};
            files.set(file.id, file);
            return file;
        },
        writeFileBytesById: (id, bytes) => {
            if (failWrite) throw new Error('write failed');
            files.get(id).body = new TextDecoder().decode(bytes);
        }
    },
    '@/vm/upload': {uploadSound: file => { uploads.push(file); }},
    '@/ui/toast': {toast: {success: () => {}, info: () => {}, warn: text => warnings.push(text)}},
    '@/i18n': {t: text => text}
};
const bundled = await build({
    entryPoints: [fileURLToPath(new URL('../Gandi3MusicEditorPlus.tsx', import.meta.url))],
    jsx: 'automatic', bundle: true, format: 'cjs', write: false,
    define: {'import.meta.env.DEV': 'false'}, external: [...Object.keys(stubs), 'react', 'react/jsx-runtime']
});
const require = createRequire(import.meta.url);
const module = {exports: {}};
Function('module', 'exports', 'require', bundled.outputFiles[0].text)(
    module, module.exports, key => stubs[key] ?? require(key)
);
const {act} = React;
const root = require('react-dom/client').createRoot(document.querySelector('main'));
const show = (sessionKey, active = true) => act(async () => {
    root.render(sessionKey ? React.createElement(module.exports.default, {targetId: 'sprite', sessionKey, active}) : null);
});

const saveAt = async timestamp => {
    const now = Date.now;
    Date.now = () => timestamp;
    try { await ui.callbacks.saveProject(); } finally { Date.now = now; }
};
const savedLabel = () => ui.projectDrawer.querySelector('.gmw-last-saved');

try {
    const key = 'sound:sprite:item';
    const firstSave = 1797226200000;
    const secondSave = firstSave + 120000;
    await show(key);
    ui.state.project.title = 'Saved';
    ui.state.project.master.vol = 0;
    ui.state.project.tracks[0].notes.push(Model.makeNote(0, 0, 1, 0.8));
    ui.openProjectTab('project');
    const label = savedLabel();
    assert.equal(label.textContent, '—');
    await saveAt(firstSave);
    assert.equal(ui.state.project.lastSavedAt, firstSave);
    assert.equal(JSON.parse(files.get('file-0').body).lastSavedAt, firstSave);
    assert.equal(savedLabel(), label, 'saving does not rebuild the drawer');
    assert.notEqual(label.textContent, '—');
    const firstLabel = label.textContent;
    ui.state.project.title = 'Unsaved draft';
    await show(null);
    await show(key);
    assert.equal(ui.state.project.title, 'Unsaved draft');
    ui.openProjectTab('project');
    assert.equal(savedLabel().textContent, firstLabel, 'drafts restore the last successful save time');
    assert.equal(ui.state.project.master.vol, 0);
    assert.equal(ui.state.project.tracks[0].notes[0].pitch, 0);

    // The same shape used by the previous parser must not clear a live project or its file binding.
    files.set('invalid', {id: 'invalid', kind: 'Json', name: 'GME+\u00b7Broken', body: '{"project":{"tracks":[{"notes":[]}]}}'});
    const before = ui.state.project;
    const invalidBody = files.get('invalid').body;
    assert.equal(ui.callbacks.openProjectById('invalid'), false);
    assert.equal(warnings.length, 1);
    assert.equal(ui.state.project, before);
    const beforeFailure = files.get('file-0').body;
    failWrite = true;
    await saveAt(secondSave);
    failWrite = false;
    assert.equal(warnings.length, 2);
    assert.equal(files.get('file-0').body, beforeFailure);
    assert.equal(ui.state.project.lastSavedAt, firstSave);
    assert.equal(savedLabel().textContent, firstLabel);
    await saveAt(secondSave);
    assert.equal(JSON.parse(files.get('file-0').body).lastSavedAt, secondSave);
    const secondLabel = savedLabel().textContent;
    assert.notEqual(secondLabel, firstLabel);
    assert.equal(files.get('invalid').body, invalidBody);
    assert.equal(JSON.parse(files.get('file-0').body).project.title, 'Unsaved draft');
    assert.equal(files.size, 2);

    let resolveSamples;
    let plays = 0;
    ui.engine.loadSamples = () => new Promise(resolve => { resolveSamples = resolve; });
    ui.missingSamples = () => ['unloaded'];
    ui.engine.ensure = () => {};
    ui.engine.play = () => { plays += 1; };
    ui.togglePlay();
    assert.equal(ui.callbacks.openProjectById('file-0'), true);
    ui.openProjectTab('project');
    assert.equal(ui.state.project.lastSavedAt, secondSave);
    assert.equal(savedLabel().textContent, secondLabel, 'reopening restores the persisted save time');
    await act(async () => resolveSamples({loaded: 1, total: 1}));
    assert.equal(plays, 0, 'replacing the project must cancel old playback');
    ui.togglePlay();
    await show(key, false);
    await act(async () => resolveSamples({loaded: 1, total: 1}));
    assert.equal(plays, 0, 'hiding Plus must still cancel old playback');
    await show(key, true);
    ui.togglePlay();
    await act(async () => resolveSamples({loaded: 1, total: 1}));
    assert.equal(plays, 1, 'a fresh playback request must still start normally');
    ui.togglePlay();
    for (const template of Object.keys(Model.TEMPLATES)) {
        const project = Model.applyTemplate(template);
        files.set(template, {id: template, body: Model.serialize(project)});
        assert.equal(ui.callbacks.openProjectById(template), true, `cannot reopen template ${template}`);
        assert.equal(ui.state.project.tracks.length, project.tracks.length);
    }
    await show('portable');
    const project = ui.state.project;
    const track = project.tracks[0];
    project.title = 'Portable project';
    project.master.vol = 0;
    track.notes.push(Model.makeNote(0, 0, 1, 0.8));
    while (project.tracks.length < 65) Model.addTrack(project);
    track.audio.push({id: 'clip', sampleId: 'recording-id', start: 0, dur: 1, offset: 0, gain: 1});
    track.drumSamples = {36: 'recording-id'};
    const wav = Uint8Array.from(Wav.encode([Float32Array.of(0.25, 0, -0.25)], 44100));
    ui.engine.projectSamples.set('recording-id', {bytes: wav.buffer, name: 'test.wav'});
    await ui.callbacks.saveProject();
    const saved = [...files.values()].find(file => file.name?.endsWith('Portable project'));
    assert.ok(saved, 'the project must save without a browser-only dependency');
    assert.equal(JSON.parse(saved.body).samples.length, 1, 'an audio clip and a drum pad reuse the same encoded bytes');
    await ui.callbacks.downloadProject();
    const exported = await downloads.pop().text();
    assert.equal(JSON.parse(exported).lastSavedAt, JSON.parse(saved.body).lastSavedAt, 'download does not advance the work save time');
    assert.deepEqual(JSON.parse(exported).project, JSON.parse(saved.body).project);
    assert.deepEqual(JSON.parse(exported).samples, JSON.parse(saved.body).samples);
    await show('fresh-device');
    assert.equal(await ui.engine.sampleRecord('recording-id'), null, 'no recording from the original session is available');
    assert.equal(ui.callbacks.openProjectById(saved.id), true);
    assert.deepEqual(new Uint8Array((await ui.engine.sampleRecord('recording-id')).bytes), wav);
    await show(null);
    await show('fresh-device');
    assert.deepEqual(new Uint8Array((await ui.engine.sampleRecord('recording-id')).bytes), wav, 'draft rehydration keeps portable bytes');

    pickedFile = {text: async () => exported};
    await ui.callbacks.openProject();
    assert.equal(ui.state.project.master.vol, 0);
    assert.equal(ui.state.project.tracks[0].notes[0].pitch, 0);
    assert.equal(ui.state.project.tracks.length, 65);
    assert.deepEqual(new Uint8Array((await ui.engine.sampleRecord('recording-id')).bytes), wav);
    const activeProject = ui.state.project;
    pickedFile = {text: async () => '{bad json'};
    await ui.callbacks.openProject();
    assert.equal(ui.state.project, activeProject);

    const imported = Model.createProject({bars: 200});
    const longTrack = Model.addTrack(imported);
    longTrack.notes.push(Model.makeNote(60, Model.totalBeats(activeProject) + 4, 2, 0.8));
    const midi = Uint8Array.from(Midi.write(imported));
    pickedFile = {arrayBuffer: async () => midi.buffer};
    await ui.callbacks.importMidiTracks();
    assert.ok(Model.totalBeats(activeProject) >= activeProject.tracks.at(-1).notes[0].start + 2);

    // Missing/undecodable inputs must not produce a misleadingly successful save or WAV.
    ui.engine.projectSamples.clear();
    ui.engine.render = () => assert.fail('cannot export a partial mix');
    const count = files.size;
    const warningCount = warnings.length;
    await ui.callbacks.saveProject();
    await ui.callbacks.exportWav();
    assert.equal(files.size, count);
    assert.equal(uploads.length, 0);
    assert.equal(warnings.length, warningCount + 2);

    // A drum-only project still preloads its custom pads before playback.
    activeProject.tracks[0].audio = [];
    assert.deepEqual(Array.from(Engine.sampleIds(activeProject)), ['recording-id']);
    assert.deepEqual(Array.from(ui.missingSamples()), ['recording-id']);
    let loaded = false;
    let began = false;
    ui.engine.ensureSample = async id => { loaded = id === 'recording-id'; return {}; };
    ui.beginPlay = () => { began = true; };
    ui.startPlayback(0);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(loaded && began, true);

    console.log('Gandi3 Music Editor Plus session regressions passed');
} finally {
    await act(async () => root.unmount());
    window.close();
}
