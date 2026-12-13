/* Run: node src/sound2/ui/__tests__/gandi3MusicEditorPlusDraft.mjs */
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const bundled = await build({
    entryPoints: [path.join(here, '../gandi3MusicEditorPlusDraft.ts')],
    bundle: true, write: false, format: 'esm', platform: 'node'
});
const mod = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);

mod.savePlusDraft('song:a', {json: 'A', fileId: 'fa'});
mod.savePlusDraft('song:b', {json: 'B', fileId: null});
assert.equal(mod.loadPlusDraft('song:a')?.json, 'A');
assert.equal(mod.loadPlusDraft('song:b')?.json, 'B');
assert.equal(mod.hasPlusDraft('song:a'), true);
assert.equal(mod.hasPlusDraft('song:missing'), false);

// 新建 Plus：旧 key 的草稿清掉，且下一次卸载不许把它写回。
mod.resetPlusDraft('song:a');
assert.equal(mod.hasPlusDraft('song:a'), false);
assert.equal(mod.shouldSkipPlusCache('song:a'), true);
assert.equal(mod.shouldSkipPlusCache('song:a'), false);
assert.equal(mod.hasPlusDraft('song:b'), true);

const soundKey = mod.plusSoundSessionKey('sprite', 'saved-item-id');
mod.savePlusDraft(soundKey, {json: 'edited', fileId: 'project-file'});
assert.deepEqual(mod.loadPlusDraft(mod.plusSoundSessionKey('sprite', 'saved-item-id')),
    {json: 'edited', fileId: 'project-file'});
assert.equal(mod.loadPlusDraft(mod.plusSoundSessionKey('sprite', 'other-item-id')), undefined);
assert.equal(mod.plusSoundSessionKey('sprite', null), 'target:sprite');
assert.notEqual(mod.newPlusDraftKey('sprite'), mod.newPlusDraftKey('sprite'));

console.log('Gandi3 音乐编辑器 Plus 会话草稿测试通过');
