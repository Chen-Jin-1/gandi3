import {t} from '@/i18n';

export type Row = {name: string; kind: string; parent: string; id: string; [field: string]: any};
export const containers = ['group', 'panel', 'scroll', 'canvas', 'button', 'toggle', 'slider', 'progress'];

export const descendants = (rows: Row[], name: string) => {
    const names = new Set([name]);
    for (const key of names) {
        for (const row of rows) if (row.parent === key) names.add(row.name);
    }
    return names;
};
export const freshName = (rows: Row[], base: string) => {
    let name = base;
    let index = 1;
    while (rows.some(n => n.name === name)) name = base + ++index;
    return name;
};


export const units = () => [
    ['screen', t('界面')], ['window', t('窗口')], ['component', t('组件')]
];

export const isUnit = (r: Row) => r.unit || r.kind === 'panel' || (!r.parent && r.kind === 'group');

export const editRows = (rows: Row[], node: any, values: Partial<Row>, styleKeys: string[]): Row[] => {
    const key = node.instance || node.p.name;
    return rows.map(r => {
        if (r.name !== key) return r;
        if (node.instance) {
            const part = node.partKey;
            const patches = {...r.patches, [part]: {...r.patches?.[part], ...values}};
            return {...r, patches};
        }
        const next = {...r, ...values};
        if (r.styleFrom && !('localStyle' in values)) {
            next.localStyle = [...new Set([...(r.localStyle ?? []), ...Object.keys(values).filter(k => styleKeys.includes(k))])];
        }
        return next;
    });
};

export const changeName = (rows: Row[], old: string, name: string) => rows.map(r => {
    const next = {...r};
    for (const key of ['name', 'parent', 'instanceOf', 'template', 'styleFrom']) {
        if (r[key] === old) next[key] = name;
    }
    return next;
});
