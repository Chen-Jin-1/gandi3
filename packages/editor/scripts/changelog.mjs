import {readFileSync, writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

export function addEntry(markdown, area, text, now = new Date()) {
    if (!area?.trim() || !text?.trim() || /[\r\n]/.test(area + text) || area.includes('**')) {
        throw new Error('请提供板块和单行更新内容，例如 pnpm changelog "瓦片地图" "修复画笔预览出现缝隙的问题"');
    }
    const date = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Shanghai'}).format(now);
    const heading = '## ' + date;
    const group = '**' + area.trim() + '**';
    const item = '- ' + text.trim();
    const lines = markdown.trimEnd().split(/\r?\n/);
    let day = lines.indexOf(heading);
    if (lines.some(line => line.startsWith('## ') && !/^## \d{4}-\d{2}-\d{2}$/.test(line))) {
        throw new Error('请先把更新日志的二级标题改为 YYYY-MM-DD 日期');
    }
    if (day < 0) {
        day = lines.findIndex(line => line.startsWith('## ') && line < heading);
        if (day < 0) {
            lines.push('');
            day = lines.length;
        }
        lines.splice(day, 0, heading, '');
    }
    let end = day + 1;
    while (end < lines.length && !lines[end].startsWith('## ')) end++;
    const section = lines.indexOf(group, day + 1);
    if (section < 0 || section >= end) {
        lines.splice(end, 0, ...(lines[end - 1] ? [''] : []), group, '', item, '');
    } else {
        let pos = section + 1;
        while (pos < end && !lines[pos].startsWith('**')) {
            if (lines[pos].trim() === item) return markdown;
            pos++;
        }
        while (pos > section + 1 && !lines[pos - 1].trim()) pos--;
        lines.splice(pos, 0, item);
    }
    return lines.join('\n').trimEnd() + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const file = new URL('../docs/CHANGELOG.md', import.meta.url);
    const source = readFileSync(file, 'utf8');
    const next = addEntry(source, process.argv[2], process.argv.slice(3).join(' '));
    if (source !== next) {
        if (readFileSync(file, 'utf8') !== source) throw new Error('更新日志刚刚被改动，请重试');
        writeFileSync(file, next);
    }
}
