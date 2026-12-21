import assert from 'node:assert/strict';
import test from 'node:test';
import {addEntry} from './changelog.mjs';

test('跨 UTC+8 午夜后新建日期，同日追加到原板块，完全重复的内容跳过', () => {
    const before = new Date('2026-12-19T15:59:59Z');
    const after = new Date('2026-12-19T16:00:00Z');
    const first = addEntry('# 更新日志\n', '地图', '旧记录', before);
    const second = addEntry(first, '地图', '新记录', after);
    const third = addEntry(second, '舞台', '运行', after);
    const result = addEntry(third, '地图', '预览', after);
    assert.equal(result, '# 更新日志\n\n## 2026-12-20\n\n**地图**\n\n- 新记录\n- 预览\n\n**舞台**\n\n- 运行\n\n## 2026-12-19\n\n**地图**\n\n- 旧记录\n');
    assert.equal(addEntry(result, '地图', '预览', after), result);
    assert.throws(() => addEntry(result, '地图', '第一行\n第二行'));
});
