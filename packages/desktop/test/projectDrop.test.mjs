import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {transform} from 'esbuild';

const source = await readFile(new URL('../src/launcher/projectDrop.ts', import.meta.url), 'utf8');
const {code} = await transform(source, {loader: 'ts', format: 'esm'});
const {listenForProjectDrop} = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));

test('launcher enables native file drops on startup', async () => {
    const config = JSON.parse(await readFile(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
    assert.equal(config.app.windows.find(w => w.label === 'launcher').dragDropEnabled, true);
});

test('drop uses the original project path once and ignores events after cleanup', async () => {
    let emit, hint, unlistened = false;
    const launcher = {onDragDropEvent: async fn => {
        emit = (type, paths) => fn({payload: {type, paths}});
        return () => { unlistened = true; };
    }};
    const opened = [], notices = [];
    const stop = listenForProjectDrop(launcher, value => { hint = value; },
        async path => { opened.push(path); }, value => notices.push(value));
    const path = 'D:\\我的作品\\面包 游戏.SB3';
    emit('enter', [path]);
    emit('over');
    assert.ok(hint);
    emit('leave');
    assert.equal(hint, null);
    assert.equal(opened.length, 0);
    for (const paths of [[], ['a.sb3.zip'], ['a.sb3', 'b.sb3']]) emit('drop', paths);
    assert.equal(notices.length, 3);
    emit('drop', [path]);
    emit('drop', [path]);
    await Promise.resolve();
    emit('drop', ['another.sb3']);
    stop();
    await Promise.resolve();
    assert.equal(unlistened, true);
    emit('drop', ['closed.sb3']);
    assert.deepEqual(opened, [path, 'another.sb3']);
    assert.equal(hint, null);
});
