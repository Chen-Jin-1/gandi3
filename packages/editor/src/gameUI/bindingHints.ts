import {t} from '@/i18n';
import type {DataBinding} from '@/paint2/model/doc';

export type Hint = {path: string; name: string};
type Entry = {name: string; type: string; value: unknown};
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object';
const entries = (value: unknown): unknown[] => Array.isArray(value) ? value.slice(0, 512) :
    object(value) ? Object.keys(value).slice(0, 512).map(k => value[k]) : [];
const sample = (value: unknown) => object(value) ?
    t('{n} 项', {n: Array.isArray(value) ? value.length : Object.keys(value).length}) : String(value ?? '').slice(0, 24);

// 只抽取供选择的有限样本。手写路径始终交给运行时处理。
export const bindingHints = (config: DataBinding, target: any, stage: any, costumeId: string, previewPage?: [string, string]) => {
    const variables = new Map<string, unknown>();
    for (const owner of [stage, target]) {
        for (const v of Object.values(owner?.variables ?? {}) as Entry[]) {
            if (!v.type || v.type === 'list') variables.set(v.type + '/' + v.name, v.value);
        }
    }
    if (previewPage) variables.set('/' + previewPage[0], previewPage[1]);
    const read = (b: DataBinding) => {
        const value = b.source === 'literal' ? b.name : variables.get((b.source === 'list' ? 'list' : '') + '/' + b.name);
        if (typeof value !== 'string' || !/^\s*[\[{]/.test(value) || value.length > 262144) return value;
        try { return JSON.parse(value); } catch { return undefined; }
    };
    const paths = (data: unknown, dynamic = false) => {
        const result = new Map<string, unknown>();
        const add = (path: string, value: unknown, depth: number) => {
            if (depth > 4 || result.size >= 96) return;
            result.set(path, value);
            if (!object(value)) return;
            if (dynamic && depth < 2) {
                let count = 0;
                for (const [id, v] of variables) {
                    if (!id.startsWith('/') || !v || id.includes(']') || count >= 4) continue;
                    const key = Array.isArray(value) ? String(Number(v) - 1) : String(v);
                    if (Object.prototype.hasOwnProperty.call(value, key)) {
                        count++;
                        add(path + '[$' + id.slice(1) + ']', value[key], depth + 1);
                    }
                }
            }
            const keys = Array.isArray(value) ? Object.keys(value.slice(0, 3)) : Object.keys(value).slice(0, 30);
            for (const key of keys) {
                if (!key || key.includes(']')) continue;
                const next = Array.isArray(value) ? '[' + (Number(key) + 1) + ']' :
                    /[.\[]/.test(key) ? '[' + key + ']' : (path ? '.' : '') + key;
                add(path + next, value[key], depth + 1);
            }
        };
        add('', data, 0);
        return result;
    };
    const suggestions = (map: Map<string, unknown>): Hint[] => [...map].filter(([k]) => k).map(([path, value]) =>
        ({path, name: path + '  ·  ' + sample(value)}));
    const values = (b: DataBinding, item?: unknown) => {
        const root = !b.source || b.source === 'item' ? item : read(b);
        const all = paths(root, true);
        const path = b.path === '@item' ? '' : b.path || '';
        const active = all.get(path);
        const rows = entries(active);
        // 分类切换时也列出其他页用到的组件类型。
        const section = /^\[\$[^\]]+\](.*)$/.exec(path);
        if (section && object(root)) {
            const rest = section[1].replace(/^\./, '');
            for (const page of entries(root).slice(0, 24)) {
                const content = paths(page).get(rest);
                if (content !== active && rows.length < 512) rows.push(...entries(content));
            }
        }
        return {all, active, rows: rows.slice(0, 512)};
    };
    let item: unknown;
    if (!config.source || config.source === 'item') {
        const costumes = target?.sprite?.costumes ?? [];
        const name = costumes.find((c: any) => c.id === costumeId)?.name;
        outer: for (const c of costumes) {
            for (const layer of c.gandiUI?.nodes || []) {
                const b = layer?.binding as DataBinding | undefined;
                if (!b || !name || !Array.isArray(b.cases) && b.template !== name) continue;
                const matches = Array.isArray(b.cases) ? b.cases.filter(p => p?.[1] === name) : [];
                if (!matches.length && b.template !== name) continue;
                const rows = values(b).rows;
                item = rows.find(row => !matches.length || matches.some(p => String(paths(row).get(b.by || '')) === p[0]));
                if (item !== undefined) break outer;
            }
        }
    }
    const {all, active, rows} = values(config, item);
    const fields = new Map<string, unknown>();
    const tags = new Set<string>();
    for (const row of rows) {
        const data = paths(row);
        if (fields.size < 60) for (const [k, v] of data) if (!object(v) && !fields.has(k)) fields.set(k, v);
        const tag = config.by && data.get(config.by);
        if (tag !== undefined && tag !== '' && !object(tag)) tags.add(String(tag));
    }
    const meta = [
        {path: '@item', name: t('当前数据项')}, {path: '@key', name: t('项目标识')},
        {path: '@index', name: t('项目序号')}, {path: '@selected', name: t('是否选中')},
        {path: '@parent', name: t('上一级数据')}
    ];
    return {
        paths: [{path: '', name: t('全部数据')}, ...suggestions(all)],
        fields: suggestions(fields), tags: [...tags],
        props: [...suggestions(paths(active)), ...meta],
        summary: active === undefined ? '' : sample(active)
    };
};
