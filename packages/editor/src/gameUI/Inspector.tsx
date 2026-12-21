import {useRef, useState} from 'react';
import {getLocale, t} from '@/i18n';
import {CostumePicker, SkinField, type Costume} from './Costumes';
import {Fonts, type useProjectFonts} from './Fonts';
import {type Row} from './model';

type Props = {
    host: any; stage: any; rows: Row[]; node: any; record: Row; items: Costume[];
    change: (patch: Partial<Row>) => void; fonts: ReturnType<typeof useProjectFonts>;
    replay: () => void; blocks: (target: string, close: boolean) => void;
    open: (name: string) => void; sample: number; editable: boolean;
    lists: any[]; drafts: Map<any, {value: unknown[]}>; editItem: (list: any, value: string) => void;
};

export const caption = (table: Record<string, string>, key: string) =>
    getLocale() === 'en' ? key.replace(/([A-Z])/g, ' $1') : table[key];

export const Inspector = ({host, stage, rows, node, record, items, change, fonts,
    replay, blocks, open, sample, editable, lists, drafts, editItem}: Props) => {
    const schema = host.schema;
    const p: Row = node.p;
    const [picker, pick] = useState('');
    const [target, setTarget] = useState('');
    const text = useRef<HTMLTextAreaElement>(null);
    const names = Object.values(stage.variables) as Array<{name: string; type: string; id: string}>;
    const vars = names.filter(v => !v.type);
    const control = (key: string) => {
        const value = p[key];
        const label = key === 'visible' ? t('初始显示') : caption(schema.fields, key);
        const set = (v: unknown) => change({[key]: schema.coerce(key, v, p.kind)});
        const table = schema.options[key];
        const color = ['bg', 'color', 'accent', 'stroke', 'trackColor', 'thumbColor', 'hoverColor', 'pressedColor'].includes(key);
        const suggestions = key === 'bind' ? vars : key === 'list' ? lists :
            key === 'template' ? rows.filter(r => r.unit === 'component') : null;
        return <label key={key} title={key}>
            <span>{label}</span>
            {table ? <select value={value} onChange={e => set(e.target.value)}>
                {Object.keys(table).filter(k => key !== 'layout' || p.kind !== 'list' || ['column', 'grid'].includes(k))
                    .map(k => <option key={k} value={k}>{caption(table, k)}</option>)}
            </select> : typeof value === 'boolean' ?
                <input type="checkbox" checked={value} onChange={e => set(e.target.checked)} /> :
                <div className="gui-value">
                    {color && <input type="color" value={/^#[\da-f]{6}/i.test(value) ? value.slice(0, 7) : '#ffffff'}
                        onChange={e => set(e.target.value)} />}
                    {typeof value === 'number' ? <NumberField value={value} set={set} /> :
                        <input type="text" value={value}
                            list={suggestions ? 'gui-' + key : undefined} onChange={e => set(e.target.value)} />}
                </div>}
            {suggestions && <datalist id={'gui-' + key}>
                {suggestions.map(v => <option value={v.name} key={v.id} />)}
            </datalist>}
        </label>;
    };
    const fields = (keys: string) => keys.split(' ').filter(Boolean).map(control);
    const insert = (value: string) => {
        const el = text.current!;
        const start = el.selectionStart;
        change({text: p.text.slice(0, start) + value + p.text.slice(el.selectionEnd)});
        requestAnimationFrame(() => {
            el.focus();
            el.setSelectionRange(start + value.length, start + value.length);
        });
    };
    const skin = (key: string) => {
        const base = key === 'image';
        const ref = base ? p : schema.iconRef(p[key]);
        const choice = items.find(i => i.sprite === ref?.sprite && i.image === ref?.image);
        return <SkinField key={key} label={base ? t('默认造型') : caption(schema.parts, key)}
            choice={choice} open={() => pick(key)}
            clear={() => change(base ? {sprite: '', image: ''} : {[key]: ''})} />;
    };
    const track = ['slider', 'toggle', 'progress'].includes(p.kind);
    const typed = ['button', 'label', 'input'].includes(p.kind) || p.kind === 'list' && !p.template;
    const component = rows.find(r => r.name === p.template && r.unit === 'component');
    const parents = rows.filter(r => !r.instanceOf && !r.styleFrom && r.kind === p.kind && r.name !== p.name);
    const windows = rows.filter(r => r.unit === 'window' || r.kind === 'panel' && !r.visible);
    const instance = !!node.instance;
    return <>
        {picker && <CostumePicker items={items} title={picker === 'inline' ? t('插入图标') : t('选择造型')}
            close={() => pick('')} pick={({sprite, image}) => {
                const token = schema.iconToken(sprite, image);
                if (picker === 'inline') insert(token);
                else if (picker === 'image') change({sprite, image, bg: 'transparent', radius: 0, appearance: 'auto'});
                else change({[picker]: token});
                pick('');
            }} />}
        {control('visible')}
        {p.kind === 'list' && <details open>
            <summary>{t('重复显示')}</summary>
            {fields('list template layout')}
            {p.layout === 'grid' && control('columns')}
            {fields('rowHeight gap padding scroll')}
            {component && <button className="gui-wide" onClick={() => open(component.name)}>{t('编辑公共组件')}</button>}
            <p>{sample ? t('选中第 {n} 项', {n: sample}) : t('点击格子查看列表项')}</p>
            {sample > 0 && <>
                {lists.filter(v => v.name === p.list || v.id === p.list ||
                    rows.some(row => row.text?.includes?.('{list:' + v.name + '}'))).map(v =>
                    sample <= v.value.length && <label key={v.id}>{v.name}
                        <input value={String((drafts.get(v)?.value ?? v.value)[sample - 1])}
                            onChange={e => editItem(v, e.target.value)} />
                    </label>)}
                <p>{t('点造型可更换这一项的名称。应用时同步写回列表。')}</p>
            </>}
        </details>}
        {typed && <details open={p.kind !== 'button' || !!p.text}>
            <summary>{p.kind === 'input' ? t('占位文字') : t('文字')}</summary>
            <textarea ref={text} aria-label={t('文字')} value={p.text} onChange={e => change({text: e.target.value})} />
            <div className="gui-tools">
                <button onClick={() => pick('inline')}>{t('插入图标')}</button>
                <select value="" onChange={e => { if (e.target.value) insert('{' + e.target.value + '}'); }}>
                    <option value="">{t('插入变量')}</option>
                    <option value="item">{t('列表项')}</option>
                    <option value="index">{t('项编号')}</option>
                    {lists.map(v => <option key={v.id} value={'list:' + v.name}>{v.name} · {t('同一项')}</option>)}
                    {vars.map(v => <option key={v.id} value={v.name}>{v.name}</option>)}
                </select>
            </div>
            <Fonts fonts={fonts} value={p.font} choose={font => change({font})} />
            {fields('fontSize color bold align overflow iconSize spacing leading reveal')}
        </details>}
        <details open={!typed && p.kind !== 'list' && record?.unit !== 'window' || p.kind === 'button' && !p.text}>
            <summary>{t('外观')}</summary>
            {record?.artwork && !instance && <button onClick={() => change({artwork: undefined})}>{t('移除图形')}</button>}
            {skin('image')}
            {fields('itemCostume pixelated imageFit slice appearance bg opacity radius stroke border shadow')}
            {fields('sliceLeft sliceRight sliceTop sliceBottom maskMode')}
            {p.maskMode !== 'none' && fields('maskSprite maskImage')}
            {fields('fillMode fillPercent ripple')}
            {p.ripple && fields('rippleColor rippleTime')}
            {track && fields('accent trackColor trackHeight thumbColor thumbSize')}
            <details><summary>{t('状态和部件')}</summary>
                {['hoverImage', 'pressedImage', 'focusImage', 'disabledImage'].map(skin)}
                {p.kind === 'toggle' && skin('onImage')}
                {track && ['trackImage', 'fillImage', 'thumbImage'].map(skin)}
                {fields('hoverColor pressedColor sprite image')}
            </details>
            {!instance && parents.length > 0 && <label>{t('共享外观')}<select value={record?.styleFrom ?? ''}
                onChange={e => change({styleFrom: e.target.value, localStyle: []})}>
                <option value="">{t('独立')}</option>
                {parents.map(r => <option key={r.id} value={r.name}>{r.name}</option>)}
            </select></label>}
            {record?.styleFrom && <button onClick={() => change({localStyle: []})}>{t('还原共享外观')}</button>}
        </details>
        <details open={record?.unit !== 'window'}>
            <summary>{t('位置与尺寸')}</summary>
            {fields('x y width height fit scale rotation')}
            <details><summary>{t('锚点与偏移')}</summary>
                {fields('anchorX anchorY pivotX pivotY dx dy')}
            </details>
        </details>
        {p.kind !== 'list' && <details open={record?.unit !== 'window' && ['group', 'panel', 'scroll'].includes(p.kind)}>
            <summary>{t('布局')}</summary>
            {fields('layout padding gap columns orbit clip scroll slot')}
            {fields('maxWidth maxHeight reflow parameter')}
            {p.layout === 'path' && fields('pathPoints')}
            {p.kind === 'scroll' && fields('inertia')}
        </details>}
        <details open={record?.unit === 'window' || !!p.duration}>
            <summary>{t('入场动画')}</summary>
            {fields('entrance duration easing backdropBlur')}
            {p.easing === 'back' && control('spring')}
            {p.easing === 'elastic' && fields('frequency damping')}
            <svg className="gui-curve" viewBox="0 0 200 72">
                <path d="M0 28H200" stroke="currentColor" opacity=".3" strokeDasharray="3 3" />
                <polyline stroke="var(--g-accent)" strokeWidth="2" fill="none"
                    points={Array.from({length: 101}, (_, i) => [2 * i, 65 - 37 * schema.ease(p.easing, i / 100, p)].join(',')).join(' ')} />
            </svg>
            <button className="gui-wide" disabled={!p.duration} onClick={replay}>{t('播放动效')}</button>
        </details>
        <details open={track || p.kind === 'input'}>
            <summary>{t('数据与交互')}</summary>
            {fields('value min max step bind writable enabled hit draggable follow data')}
        </details>
        {editable && windows.length > 0 && <details open>
            <summary>{t('点击事件')}</summary>
            <select className="gui-wide" value={target} onChange={e => setTarget(e.target.value)}>
                <option value="">{t('选择窗口')}</option>
                {windows.map(r => <option key={r.id} value={r.name}>{r.name}</option>)}
            </select>
            <div className="gui-tools">
                <button disabled={!target} onClick={() => blocks(target, false)}>{t('弹出窗口')}</button>
                <button disabled={!target} onClick={() => blocks(target, true)}>{t('关闭窗口')}</button>
            </div>
            <p>{t('应用界面并在当前角色添加点击积木。弹出窗口时传入本次列表项。')}</p>
        </details>}
    </>;
};

// 允许先键入负号、小数点，失焦后再用引擎归一化的值覆盖草稿。
const NumberField = ({value, set}: {value: number; set: (n: number) => void}) => {
    const [draft, edit] = useState<string | null>(null);
    return <input type="number" step="any" value={draft ?? value}
        onChange={e => {
            edit(e.target.value);
            if (Number.isFinite(e.target.valueAsNumber)) set(e.target.valueAsNumber);
        }}
        onBlur={() => edit(null)}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} />;
};
