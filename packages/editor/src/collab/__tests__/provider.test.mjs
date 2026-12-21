// Real provider + Yjs over a deterministic in-memory socket. No live rooms.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
const require = createRequire(import.meta.url);
const Y = require('yjs');
const sync = require('y-protocols/sync');
const encoding = require('lib0/encoding');

const result = await build({
    entryPoints: [fileURLToPath(new URL('../client/provider.ts', import.meta.url))],
    platform: 'node', format: 'cjs', bundle: true, write: false,
    external: ['yjs', 'lib0/*', 'y-protocols/*'],
    plugins: [{name: 'local-ticket', setup (b) {
        b.onResolve({filter: /^\.\/api$/}, () => ({path: 'api', namespace: 'test'}));
        b.onLoad({filter: /.*/, namespace: 'test'}, () => ({
            contents: 'export const api = {ticket: async () => "test"}; export const collabBase = () => "http://localhost";'
        }));
    }}]
});
const mod = {};
new Function('module', 'require', result.outputFiles[0].text)(mod, createRequire(import.meta.url));
const {CollabProvider} = mod.exports;
let socket;
let timeout;
globalThis.window = {
    addEventListener () {}, removeEventListener () {}, clearTimeout,
    setTimeout (fn, ms) {
        if (ms === 30000) { timeout = fn; return 0; }
        return setTimeout(fn, ms);
    }
};
class MockSocket {
    url;
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor (url) { this.url = url; socket = this; }
    send (bytes) { this.sent.push(bytes); }
    close () { this.readyState = 3; }
    receive (type, write) {
        const e = encoding.createEncoder();
        encoding.writeVarUint(e, type);
        write(e);
        this.onmessage({data: encoding.toUint8Array(e)});
    }
    greet (generation, uid = 'user') {
        this.receive(101, e => encoding.writeVarString(e, JSON.stringify({room: 'room', uid, generation, perms: [], commitBarrier: true})));
    }
}
globalThis.WebSocket = MockSocket;

for (const mode of ['same', 'changed', 'account', 'full', 'timeout', 'destroy']) {
    const doc = new Y.Doc();
    const provider = new CollabProvider('room', doc, 1);
    try {
        await Promise.resolve();
        const first = socket;
        first.onopen();
        assert.match(first.url, /generation=1$/);
        if (mode === 'full' || mode === 'timeout' || mode === 'destroy') {
            if (mode === 'full') first.onclose({code: 4409, reason: 'full'});
            if (mode === 'timeout') timeout();
            if (mode === 'destroy') provider.destroy();
            await assert.rejects(provider.whenSynced(), /full|join-timeout|cancelled/);
            continue;
        }
        first.greet(1);
        first.receive(0, e => sync.writeSyncStep2(e, new Y.Doc()));
        await provider.whenSynced();
        const commit = provider.confirmWrites();
        first.receive(104, e => encoding.writeVarString(e, '1'));
        assert.equal(await commit, true);
        assert.equal(await provider.confirmWrites(5), false, 'missing receipt times out');
        const racing = provider.confirmWrites();
        doc.getMap('meta').set('edited', true);
        first.receive(104, e => encoding.writeVarString(e, '3'));
        assert.equal(await racing, false, 'receipt does not cover a later edit');
        const interrupted = provider.confirmWrites();
        first.onclose({code: 1006});
        assert.equal(await interrupted, false, 'no stale receipts across sockets');
        clearTimeout(provider.retryTimer);
        await provider.connect();
        socket.onopen();
        doc.getMap('targets').set('offline', true);
        const step1 = e => sync.writeSyncStep1(e, new Y.Doc());
        first.receive(0, step1);
        assert.equal(socket.sent.length, 1, 'only auth before welcome');
        socket.greet(mode === 'changed' ? 2 : 1, mode === 'account' ? 'other' : 'user');
        socket.receive(0, step1);
        if (mode !== 'same') {
            assert.equal(provider.fatal.code, mode === 'changed' ? 4410 : 4401);
            assert.equal(socket.sent.length, 1, 'no old update on the new generation');
            assert.ok(doc.getMap('targets').has('offline'));
        } else {
            assert.equal(socket.sent.length, 3, 'same generation still exchanges both sync steps');
            assert.equal(provider.fatal, null);
        }
    } finally {
        if (mode !== 'destroy') provider.destroy();
    }
}
console.log('provider: 6/6 passed');
