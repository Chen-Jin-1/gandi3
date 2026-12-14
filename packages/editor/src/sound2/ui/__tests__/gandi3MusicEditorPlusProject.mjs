/* Run: node src/sound2/ui/__tests__/gandi3MusicEditorPlusProject.mjs */
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const bundled = await build({
    entryPoints: [path.join(here, '../gandi3MusicEditorPlusProject.ts')],
    bundle: true, write: false, format: 'esm', platform: 'node'
});
const mod = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);

assert.equal(mod.projectFileName('The Reply'), 'GME+·The Reply');
assert.equal(mod.projectFileName('   '), 'GME+·未命名工程');
assert.equal(mod.isProjectFile({kind: 'Json', name: 'GME+·A'}), true);
assert.equal(mod.isProjectFile({kind: 'Json', name: '其它·A'}), false);
assert.equal(mod.isProjectFile({kind: 'File', name: 'GME+·A'}), false);
assert.equal(mod.projectTitleOf({kind: 'Json', name: 'GME+·甲'}), '甲');

// 标题里的文件名非法字符必须被清掉，不能生成错误路径。
const dirty = mod.safeFileTitle('A/B:C*?"<>| D');
assert.equal(/[\\/:*?"<>|]/.test(dirty), false, '标题里不能留下文件名非法字符');
assert.equal(mod.safeFileTitle('   '), '未命名工程');
assert.equal(mod.safeFileTitle('..'), '未命名工程');
assert.ok(mod.safeFileTitle('x'.repeat(200)).length <= 60, '文件名标题要有长度上限');

// exportProject 是 {project:{...}} 外层；恢复必须解包，不能把外层塞给 Workshop。
const track = {
    id: 't', name: 'Piano', color: '#ffffff', inst: 'piano', vol: 0.8, pan: 0, send: 0.1,
    eq: {low: 0, mid: 0, high: 0}, fx: [], notes: [{id: 'n', pitch: 0, start: 0, dur: 1, vel: 0.8}]
};
const project = {
    title: 'Song', author: '', bpm: 120, bars: 8, beatsPerBar: 4, key: {root: 0, mode: 'major'},
    master: {vol: 0, pan: 0, fx: []}, tracks: Array.from({length: 65}, (_, i) => ({...track, id: 't' + i}))
};
assert.deepEqual(mod.parseProjectPayload(JSON.stringify({app: 'x', version: 1, project})), project);
assert.deepEqual(mod.parseProjectPayload(JSON.stringify(project)), project);
for (const invalid of [
    [], {project: {}}, {project: {tracks: [{notes: []}]}}, {...project, master: null},
    {...project, tracks: [{...track, notes: [null]}]}, {...project, tracks: [{...track, eq: null}]},
    {...project, tracks: [{...track, audio: [null]}]}
]) assert.throws(() => mod.parseProjectPayload(JSON.stringify(invalid)), /Invalid Plus project structure/);

const files = [
    {id: 'a', kind: 'Json', name: 'GME+·同名'},
    {id: 'b', kind: 'Json', name: 'GME+·同名'}
];
assert.equal(mod.reuseProjectFile(files, 'a')?.id, 'a');
assert.equal(mod.reuseProjectFile(files, 'b')?.id, 'b');
// 同名但 id 不同时绝不能复用/覆盖。
assert.equal(mod.reuseProjectFile([{id: 'b', kind: 'Json', name: 'GME+·同名'}], 'a'), null);
assert.equal(mod.reuseProjectFile(files, null), null);
assert.equal(mod.uniqueProjectName('同名', files), 'GME+·同名 2');
assert.equal(mod.uniqueProjectName('新曲', files), 'GME+·新曲');

assert.deepEqual(mod.exportRangeFor(false, {on: true, start: 4, end: 8}, 32), {from: 0, to: 32});
assert.deepEqual(mod.exportRangeFor(true, {on: true, start: 4, end: 8}, 32), {from: 4, to: 8, loopOnly: true});
assert.deepEqual(mod.exportRangeFor(true, {on: false, start: 4, end: 8}, 32), {from: 0, to: 32});
assert.deepEqual(mod.exportRangeFor(true, {on: true, start: 8, end: 4}, 32), {from: 0, to: 32});
assert.deepEqual(mod.exportRangeFor(true, {on: true, start: 4, end: 99}, 32), {from: 4, to: 32, loopOnly: true});

assert.deepEqual(mod.exportRangeFor(true, {on: true, start: 48, end: 64}, 32), {from: 0, to: 32});
const sample = Uint8Array.of(0, 127, 128, 255);
const encoded = mod.encodeProjectDocument(JSON.stringify({app: 'x', version: 1, project}),
    new Map([['imported', {name: 'sample.wav', bytes: sample.buffer}]]));
const reopened = mod.parseProjectDocument(encoded);
assert.deepEqual(reopened.project, project);
assert.equal(reopened.samples.get('imported').name, 'sample.wav');
assert.deepEqual(new Uint8Array(reopened.samples.get('imported').bytes), sample);
const stamp = 1797226200000;
const savedJson = mod.encodeProjectDocument(encoded, new Map(), stamp);
assert.equal(JSON.parse(savedJson).lastSavedAt, stamp);
assert.equal(mod.parseProjectDocument(savedJson).project.lastSavedAt, stamp);
assert.equal(mod.parseProjectPayload(savedJson).lastSavedAt, stamp);
assert.deepEqual(JSON.parse(savedJson).samples, JSON.parse(encoded).samples);
assert.equal(mod.parseProjectPayload(JSON.stringify({...project, lastSavedAt: stamp})).lastSavedAt, stamp);
assert.deepEqual(mod.parseProjectPayload(JSON.stringify({project, lastSavedAt: 0})), project);
assert.equal(mod.parseProjectDocument(JSON.stringify({project})).samples.size, 0);
assert.throws(() => mod.parseProjectDocument(JSON.stringify({project, samples: [{id: 'bad', name: '', data: '!'}]})));

console.log('Gandi3 音乐编辑器 Plus 工程/导出测试通过');
