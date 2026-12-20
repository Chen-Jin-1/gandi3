import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';

const {outputFiles} = await build({
    entryPoints: ['src/saveNativeOutput.ts'], bundle: true, write: false, format: 'esm',
    plugins: [{name: 'labels', setup(builder) {
        builder.onResolve({filter: /^@\/i18n$/}, () => ({path: 'labels', namespace: 'mock'}));
        builder.onLoad({filter: /.*/, namespace: 'mock'}, () => ({contents: 'export const t = text => text'}));
    }}]
});
const {saveNativeOutput} = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

for (const scenario of ['retry', 'discard', 'cancel picker']) {
    test(`native save failure: ${scenario}`, async t => {
        const calls = [];
        const paths = ['busy/demo.apk', scenario === 'cancel picker' ? null : 'other/demo.apk'];
        const invoke = async (command, args) => {
            if (command === 'plugin:dialog|save') return paths.shift();
            if (command === 'plugin:dialog|message') {
                assert.match(args.message, /disk full/);
                return scenario === 'discard' ? '放弃保存' : '重新选择保存位置';
            }
            assert.equal(command, 'packager_native_take');
            calls.push(args);
            if (calls.length === 1) throw 'disk full'; // Rust Result::Err(String)
        };
        globalThis.window = {__TAURI_INTERNALS__: {invoke}};
        t.after(() => { delete globalThis.window; });
        const result = await saveNativeOutput('original', {}, new AbortController().signal);
        const expected = scenario === 'retry' ? 'other/demo.apk' : null;
        assert.equal(result, expected);
        assert.deepEqual(calls, [
            {token: 'original', dest: 'busy/demo.apk'},
            {token: 'original', dest: expected}
        ]);
        assert.equal(paths.length, scenario === 'discard' ? 1 : 0);
    });
}
