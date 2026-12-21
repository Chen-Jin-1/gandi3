import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {readFileSync} from 'node:fs';
import {transform} from 'esbuild';

const {code} = await transform(readFileSync(new URL('./snapshots.ts', import.meta.url), 'utf8'),
    {loader: 'ts', format: 'esm'});
const {subscribe, publisher} = await import('data:text/javascript,' + encodeURIComponent(code));

for (const isolated of [false, true]) {
    test(isolated ? 'atomic exchange' : 'transfer with backpressure', async t => {
        Object.defineProperty(globalThis, 'crossOriginIsolated', {value: isolated, configurable: true});
        t.after(() => { delete globalThis.crossOriginIsolated; });
        const reader = subscribe(['sprite'], true);
        assert.equal(Boolean(reader.request.shared), isolated);
        let sprite = {x: 2, y: 3, direction: 90, size: 100, currentCostume: 1, visible: true};
        const writer = publisher(reader.request, id => id === 'sprite' ? sprite : undefined);
        t.after(() => { reader.close(); writer.close(); });
        const until = async step => {
            const end = performance.now() + 2000;
            do {
                const frame = reader.read();
                if (frame?.[0] === step) return frame;
                await setImmediate();
            } while (performance.now() < end);
            assert.fail('No frame for step ' + step);
        };
        assert.equal(reader.read(), null);
        writer.publish();
        const first = await until(1);
        assert.equal(reader.read(), null);
        for (let i = 2; i <= 200; i++) {
            sprite.x = i;
            writer.publish();
        }
        await setImmediate();
        assert.deepEqual([...first.subarray(2)], [1, 2, 3, 90, 100, 1, 1]);
        assert.equal((await until(200))[3], 200);
        sprite = undefined;
        writer.publish();
        assert.deepEqual([...((await until(201)).subarray(2))], [0, 0, 0, 0, 0, 0, 0]);
    });
}
