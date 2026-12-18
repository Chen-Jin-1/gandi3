const assert = require('assert').strict;
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');

(async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer('test/fixtures/default.sb3'));
    const sprite = vm.runtime.targets.find(t => !t.isStage);
    sprite.extensionStorage['gandi3.engine'] = {v: 1, objects: {
        'costume:only': {data: {material: {receive: 50}}, items: {emitter: [{asset: 'rain'}], hull: [{source: 'box'}]}}
    }};
    const json = JSON.parse(vm.toJSON());
    for (const id of ['gandiParticles', 'gandiPhysics', 'gandiLighting']) {
        assert.ok(json.extensions.includes(id), `rig-only dependency ${id}`);
    }
    sprite.extensionStorage['gandi3.engine'] = {v: 1, objects: {'': {items: {emitter: [], hull: [], light: []}}}};
    const empty = JSON.parse(vm.toJSON());
    assert.ok(!empty.extensions.includes('gandiParticles'), 'empty layers do not add a dependency');
    // #827：卸载粒子后作品里只剩格式标记 {v: 2}，不能再把扩展当依赖装回来；有效果时照旧算
    sprite.extensionStorage['gandi3.engine'] = {v: 1, objects: {}};
    vm.runtime.gandi.configs = {gandiParticles: {v: 2}};
    assert.ok(!JSON.parse(vm.toJSON()).extensions.includes('gandiParticles'), 'a bare particles version marker is not a dependency');
    vm.runtime.gandi.configs = {'gandiParticles': {v: 2}, 'gandiParticles/fx1': {name: 'fire', layers: []}};
    assert.ok(JSON.parse(vm.toJSON()).extensions.includes('gandiParticles'), 'a saved effect still is');
    vm.runtime.gandi.configs = {witcatParticles: {assets: {}}};
    assert.ok(JSON.parse(vm.toJSON()).extensions.includes('gandiParticles'), 'a legacy particles block still is');
    console.log('装配专用扩展与空层序列化依赖测试通过');
    process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
