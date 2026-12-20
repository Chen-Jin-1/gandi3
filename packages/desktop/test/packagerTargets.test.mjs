import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {build} from 'esbuild';
import {createPackager, createWebView2Target, createAndroidTarget, sha256, unzipFiles} from '@gandi-packager/core';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const runtime = {id: 'gandi3', async load() {
    if (!process.env.GANDI3_NATIVE_OUT) {
        const data = new TextEncoder().encode('/* test runtime */');
        const entry = {path: 'runtime.js', sha256: await sha256(data), mediaType: 'text/javascript'};
        return {manifest: {schemaVersion: 1, id: 'gandi3', version: '1.0.0', entry: entry.path, files: [entry],
            capabilities: ['scenes', 'library', 'execution-options', 'packaged-runtime', 'player-stage-dom', 'costume-preloading'],
            notices: 'test', distribution: 'review-required'}, files: [{...entry, data}]};
    }
    const manifest = JSON.parse(read('.packager-runtime/manifest.json'));
    return {manifest, files: manifest.files.map(file => ({...file, data: new Uint8Array(read(`.packager-runtime/${file.path}`))}))};
}};

// Set GANDI3_NATIVE_OUT after build:packager-runtime to feed the Rust native_e2e test.
test('package a real SB3 as unsigned IPA and prepare native WebView builds', async () => {
    const {outputFiles} = await build({
        absWorkingDir: fileURLToPath(root), entryPoints: ['src/ios/target.ts'], bundle: true, write: false,
        platform: 'node', format: 'cjs', external: ['@gandi-packager/core'], loader: {'.zip': 'dataurl'},
        plugins: [{name: 'raw', setup(builder) {
            builder.onLoad({filter: /ios-.*\.js$/}, args => ({contents: readFileSync(args.path), loader: 'text'}));
        }}]
    });
    const {createRequire} = await import('node:module');
    const module = {exports: {}};
    new Function('module', 'require', outputFiles[0].text)(module, createRequire(import.meta.url));
    const desktop = {packageName: 'GandiDemo', version: '2.1.3'};
    const ios = {orientation: 'portrait', fullscreen: false, bundleIdentifier: 'com.example.demo'};
    const buildNative = async request => {
        const files = await unzipFiles(request.site);
        assert.ok(files['index.html']);
        assert.equal(Boolean(files['game.html']), request.target === 'webview2-win64');
        if (process.env.GANDI3_NATIVE_OUT) {
            writeFileSync(`${process.env.GANDI3_NATIVE_OUT}/${request.target}.json`, JSON.stringify({
                ...request, site: Buffer.from(request.site).toString('base64')
            }));
        }
        return {filename: request.android ? 'demo.apk' : 'demo.exe', data: request.site};
    };
    const packager = createPackager({runtimes: [runtime], targets: [module.exports.createIOSTarget(desktop, ios),
        createWebView2Target({desktop, build: buildNative}), createAndroidTarget({desktop, build: buildNative})]});
    const project = await packager.inspect(new Uint8Array(read('../../tests/e2e/fixtures/two-scenes.sb3')));
    const prepared = await packager.prepare(project, {runtime: 'gandi3', player: {title: 'A & B'}});
    const artifact = await packager.export(prepared, 'ios-ipa');
    const files = await unzipFiles(artifact.data);
    const app = 'Payload/GandiDemo.app/';
    assert.ok(files[app + 'PlayerShell'].length > 10000);
    const plist = new TextDecoder().decode(files[app + 'Info.plist']);
    assert.match(plist, /A &amp; B/);
    assert.match(plist, /com\.example\.demo/);
    assert.match(plist, /UIStatusBarHidden<\/key>\s*<false\/>/);
    assert.doesNotMatch(plist, /GANDI_|Landscape/);
    assert.ok(files[app + 'www/index.html']);
    for (const id of ['webview2-win64', 'android-apk']) await packager.export(prepared, id);
});
