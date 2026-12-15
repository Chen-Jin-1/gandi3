import assert from 'node:assert/strict';
import {register} from 'node:module';
import test from 'node:test';

register('./hooks.mjs', import.meta.url);
const {ParticleRenderer} = await import('../src/renderer.js');

const layer = (x, blend = 'alpha') => {
    const config = {order: {}, appearance: {blend, primitive: 'disc'}, lighting: {}};
    const data = new Float32Array(16);
    data.set([x, 0, 1, 1]);
    data[11] = 1;
    return {simulation: {config}, data, revision: 1, count: 1, views: []};
};

test('相邻同材质粒子保留层序，复用静止数据，前层被剔除后重排后层', () => {
    const renderer = Object.create(ParticleRenderer.prototype);
    renderer.viewSerial = 0;
    renderer.registry = {getCapability: () => null};
    renderer.prepare = () => {};
    const projection = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const draws = [];
    renderer.draw = (entry, matrix, pass, options, view) => {
        draws.push(Array.from({length: view.count}, (_, i) => view.data[i * 16]));
    };
    const entries = [layer(0), layer(0.25), layer(0.5, 'additive'), layer(0.75)];
    const render = () => {
        draws.length = 0;
        renderer.drawRun(entries, projection, {});
        return draws;
    };
    assert.deepEqual(render(), [[0, 0.25], [0.5], [0.75]]);
    const key = renderer.batchView.uploadKey;
    assert.deepEqual(render(), [[0, 0.25], [0.5], [0.75]]);
    assert.equal(renderer.batchView.uploadKey, key);
    entries[0].data[0] = 2;
    entries[0].revision++;
    assert.deepEqual(render(), [[0.25], [0.5], [0.75]]);
    assert.notEqual(renderer.batchView.uploadKey, key);
});
