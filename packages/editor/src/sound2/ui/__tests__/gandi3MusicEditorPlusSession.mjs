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
const {UI, Model} = window.__GMW__;
let ui;
UI.Workshop = class extends UI.Workshop {
    constructor(options) {
        super(options);
        ui = this;
    }
};

const files = new Map();
const warnings = [];
const stubs = {
    '@/embed/assetBase': {},
    '@/files/gandiFiles': {
        ROOT_PLACE: {}, currentFiles: () => [...files.values()], readFileById: id => files.get(id)?.body,
        createFile: (name, kind, body) => {
            const file = {id: `file-${files.size}`, name, kind, body};
            files.set(file.id, file);
            return file;
        },
        writeFileBytesById: (id, bytes) => { files.get(id).body = new TextDecoder().decode(bytes); }
    },
    '@/vm/upload': {},
    '@/ui/toast': {toast: {success: () => {}, warn: text => warnings.push(text)}},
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

try {
    const key = 'sound:sprite:item';
    await show(key);
    ui.state.project.title = 'Saved';
    ui.state.project.master.vol = 0;
    ui.state.project.tracks[0].notes.push(Model.makeNote(0, 0, 1, 0.8));
    ui.callbacks.saveProject();
    ui.state.project.title = 'Unsaved draft';
    await show(null);
    await show(key);
    assert.equal(ui.state.project.title, 'Unsaved draft');
    assert.equal(ui.state.project.master.vol, 0);
    assert.equal(ui.state.project.tracks[0].notes[0].pitch, 0);

    // The same shape used by the previous parser must not clear a live project or its file binding.
    files.set('invalid', {id: 'invalid', kind: 'Json', name: 'GME+\u00b7Broken', body: '{"project":{"tracks":[{"notes":[]}]}}'});
    const before = ui.state.project;
    const invalidBody = files.get('invalid').body;
    assert.equal(ui.callbacks.openProjectById('invalid'), false);
    assert.equal(warnings.length, 1);
    assert.equal(ui.state.project, before);
    ui.callbacks.saveProject();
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
    await act(async () => resolveSamples());
    assert.equal(plays, 0, 'replacing the project must cancel old playback');
    ui.togglePlay();
    await show(key, false);
    await act(async () => resolveSamples());
    assert.equal(plays, 0, 'hiding Plus must still cancel old playback');
    await show(key, true);
    ui.togglePlay();
    await act(async () => resolveSamples());
    assert.equal(plays, 1, 'a fresh playback request must still start normally');
    ui.togglePlay();
    for (const template of Object.keys(Model.TEMPLATES)) {
        const project = Model.applyTemplate(template);
        files.set(template, {id: template, body: Model.serialize(project)});
        assert.equal(ui.callbacks.openProjectById(template), true, `cannot reopen template ${template}`);
        assert.equal(ui.state.project.tracks.length, project.tracks.length);
    }
    console.log('Gandi3 Music Editor Plus session regressions passed');
} finally {
    await act(async () => root.unmount());
    window.close();
}
