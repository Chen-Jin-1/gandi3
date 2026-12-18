// 从 GitHub 拉 kukemc/gandi3 的贡献者，写进 src/ui/contributors.json（设置 ›「关于」里的贡献者列表）。
//
//     node packages/editor/scripts/update-contributors.mjs
//
// 只留真人：GitHub 标成 Bot 的、名字以 [bot] 结尾的、AI 代理的账号（Claude 之类）都不列。
// 走 `gh api`（用本机 gh 的登录，没有速率限制的烦恼）；拉不到就不动原来的文件。
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '..', 'src', 'ui', 'contributors.json');

/** 不算真人的账号：机器人和 AI 代理。 */
const NOT_PEOPLE = /(\[bot\]$|^claude|^copilot|^codex|^devin|^dependabot|^github-actions|^renovate|anthropic)/i;

const raw = execFileSync('gh', ['api', '--paginate', 'repos/kukemc/gandi3/contributors?per_page=100'], {encoding: 'utf8'});
// --paginate 把几页数组首尾拼在一起：`][` 换成逗号
const list = JSON.parse(raw.replace(/\]\s*\[/g, ','));
const people = list
    .filter(item => item && item.type === 'User' && !NOT_PEOPLE.test(item.login))
    .map(item => ({login: item.login, contributions: item.contributions}));
if (!people.length) {
    console.error('一个贡献者都没拉到，原文件不动');
    process.exit(1);
}
fs.writeFileSync(out, `${JSON.stringify({updatedAt: new Date().toISOString().slice(0, 10), people}, null, 4)}\n`);
console.log(`写好了 ${path.relative(process.cwd(), out)}：${people.map(p => p.login).join('、')}`);
