import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const {outputFiles} = await build({
    entryPoints: ['src/writeFileAtomic.ts'], bundle: true, write: false, format: 'esm'
});
const {writeFileAtomic} = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

function mockInvoke(t, invoke) {
    globalThis.window = {__TAURI_INTERNALS__: {invoke}};
    t.after(() => { delete globalThis.window; });
}

test('large exports send bounded binary views in order including the last partial chunk', async t => {
    const bytes = new Uint8Array(170 * 1024 * 1024 + 13).subarray(7);
    let offset = 0;
    let committed = false;
    mockInvoke(t, async (command, args, options) => {
        if (command === 'begin_save') {
            assert.deepEqual(args, {path: '作品.zip', size: bytes.length});
            return 42;
        }
        if (command === 'append_save') {
            assert.equal(options.headers['x-save-id'], '42');
            assert.ok(args instanceof Uint8Array && args.length <= 2 * 1024 * 1024);
            assert.equal(args.buffer, bytes.buffer);
            assert.equal(args.byteOffset, bytes.byteOffset + offset);
            await Promise.resolve();
            offset += args.length;
            return;
        }
        assert.equal(command, 'finish_save');
        assert.equal(offset, bytes.length);
        assert.deepEqual(args, {id: 42, commit: true});
        committed = true;
    });
    await writeFileAtomic('作品.zip', bytes);
    assert.ok(committed);
});

test('a failed write aborts the temporary file and reports the original error', async t => {
    let finish;
    mockInvoke(t, async (command, args) => {
        if (command === 'begin_save') return 7;
        if (command === 'append_save') throw new Error('disk full');
        finish = args;
    });
    await assert.rejects(writeFileAtomic('test.sb3', new Uint8Array(1)), /disk full/);
    assert.deepEqual(finish, {id: 7, commit: false});
});

test('overlapping snapshots of one path commit in request order', async t => {
    const events = [];
    mockInvoke(t, async (command, args) => {
        if (command === 'begin_save') {
            events.push('begin');
            return args.size;
        }
        if (command === 'finish_save') events.push(args.id);
    });
    await Promise.all([
        writeFileAtomic('test.sb3', new Uint8Array(5 * 1024 * 1024)),
        writeFileAtomic('test.sb3', new Uint8Array(0))
    ]);
    assert.deepEqual(events, ['begin', 5 * 1024 * 1024, 'begin', 0]);
});
