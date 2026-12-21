// SPDX-License-Identifier: MIT
// node tests/e2e/collab-recovery.mjs — real IndexedDB, Web Locks and Yjs, no external services.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import puppeteer from 'puppeteer-core';
import {browserPath} from './lib.mjs';

const editor = new URL('../../packages/editor/', import.meta.url);
const {build} = createRequire(new URL('package.json', editor))('esbuild');
const bundle = await build({
    stdin: {
        resolveDir: fileURLToPath(editor),
        contents: "import * as Y from 'yjs'; import {PendingWrites} from './src/collab/client/pendingWrites'; " +
            'Object.assign(window, {Y, PendingWrites});'
    },
    bundle: true, write: false, platform: 'browser'
});
const browser = await puppeteer.launch({executablePath: browserPath(), headless: true});
const server = createServer((req, res) => res.end('<!doctype html><title>Test</title>'));
try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.addScriptTag({content: bundle.outputFiles[0].text});
    const log = await page.evaluate(async () => {
        const results = [];
        const open = async (doc, scope = 'room/1') =>
            PendingWrites.open(scope, doc.guid, err => results.push(String(err)));
        const join = async (scope, allow = true) => {
            const doc = new Y.Doc();
            Y.applyUpdate(doc, baseline);
            const journal = await open(doc, scope);
            let prompts = 0;
            await journal.recover(doc, () => true, () => { prompts++; return allow; },
                bytes => Y.applyUpdate(doc, bytes));
            results.push([prompts, doc.getMap('blocks').toJSON()]);
            if (allow && journal.dirty) journal.receipt()();
            journal.close();
            return doc;
        };
        const first = new Y.Doc();
        const journal = await open(first);
        first.on('update', bytes => journal.append(bytes));
        first.getMap('blocks').set('a', 1);
        let baseline = Y.encodeStateAsUpdate(first);
        const ack = journal.receipt();
        first.getMap('blocks').set('b', 2);
        ack(); // covers only the first edit
        await join('room/1'); // active writer
        journal.close();
        await join('room/2'); // different generation
        await join('room/1', false); // decline
        const restored = await join('room/1');
        baseline = Y.encodeStateAsUpdate(restored);
        const next = await open(restored);
        restored.on('update', bytes => next.append(bytes));
        restored.getMap('blocks').delete('a');
        next.close();
        const afterDelete = await join('room/1');
        const duplicate = await open(afterDelete);
        afterDelete.on('update', bytes => duplicate.append(bytes));
        afterDelete.getMap('blocks').set('c', 3);
        baseline = Y.encodeStateAsUpdate(afterDelete); // server committed but the receipt was lost
        duplicate.close();
        await join('room/1');
        await join('room/1');
        return results;
    });
    assert.deepEqual(log, [
        [0, {a: 1}], [0, {a: 1}], [1, {a: 1}], [1, {a: 1, b: 2}],
        [1, {b: 2}], [0, {b: 2, c: 3}], [0, {b: 2, c: 3}]
    ]);
    console.log('PASS pending edits, receipt boundary, active window, generation, cancel, deletion and duplicate');
} finally {
    await browser.close();
    server.close();
}
