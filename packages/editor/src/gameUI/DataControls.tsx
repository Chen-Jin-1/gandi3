import {useEffect, useState} from 'react';
import {LuChevronDown, LuDatabase, LuPlus, LuX} from 'react-icons/lu';
import {bindingHints, type Hint} from './bindingHints';
import type {DataBinding} from '@/paint2/model/doc';
import {getLocale, t} from '@/i18n';

type Props = {
    config?: DataBinding;
    page?: [string, string];
    target: any;
    stage: any;
    costumeId: string;
    change: (binding?: DataBinding) => void;
    variables: string[];
    lists: string[];
    templates: string[];
    schema: any;
    kind: string;
};

export const DataControls = ({config, page, change, variables, lists, templates, schema, kind, target, stage, costumeId}: Props) => {
    const [expanded, setExpanded] = useState(!!config);
    const hasRepeat = !!(config?.template || config?.by || config?.cases);
    const [repeat, setRepeat] = useState(hasRepeat);
    useEffect(() => { setRepeat(hasRepeat); }, [hasRepeat]);
    const b = config || {};
    const hints = expanded ? bindingHints(b, target, stage, costumeId, page) :
        {paths: [], fields: [], props: [], tags: [], summary: ''};
    const update = (patch: DataBinding) => change({...b, ...patch});
    const choices = (items: string[], current?: string) => <>
        <option value="">—</option>
        {[...new Set(current ? [current, ...items] : items)].map(v => <option key={v}>{v}</option>)}
    </>;
    const label = (key: string) => getLocale() === 'en' ? key : schema.fields[key];
    const pairs = Array.isArray(b.cases) ? b.cases.filter(pair => Array.isArray(pair) && pair.length === 2) : [];
    const props = b.props || {};
    const available = [...new Set(['text', 'value', 'image', 'visible', 'enabled', 'color', 'bg', 'opacity',
        'width', 'height', 'x', 'y', ...Object.keys(schema.fields)])]
        .filter(k => !['bind', 'parameter', 'writable'].includes(k) && !Object.prototype.hasOwnProperty.call(props, k));
    const missing = hints.tags.filter(tag => !pairs.some(([key]) => key === tag));
    const path = (value: string | undefined, set: (s: string) => void, hint: string, options: Hint[]) =>
        <span className="p2-path">
            <input value={value ?? ''} title={value || hint} placeholder={hint} onChange={e => set(e.target.value)}/>
            {!!options.length && <span className="p2-pick">
                <LuChevronDown size={13}/>
                <select value="" title={t('从数据中选择')} aria-label={t('从数据中选择')}
                    onChange={e => set(options[Number(e.target.value)].path)}>
                    <option disabled value="">{t('从数据中选择')}</option>
                    {options.map(({path: p, name}, i) =>
                        <option key={i} value={i}>{name}{p.startsWith('@') ? '  ·  ' + p : ''}</option>)}
                </select>
            </span>}
        </span>;
    const enums = (key: 'entrance' | 'easing', fallback: string) =>
        <label>{label(key)}<select value={b[key] || fallback} onChange={e => update({[key]: e.target.value})}>
            {Object.keys(schema.options[key]).map(k =>
                <option key={k} value={k}>{getLocale() === 'en' ? k : schema.options[key][k]}</option>)}
        </select></label>;
    const sources = {item: t('当前数据项'), variable: t('变量'), list: t('列表'), param: t('组件参数'), literal: t('直接传值')};
    return <details className="p2-data p2-section" open={expanded} onToggle={e => setExpanded(e.currentTarget.open)}>
        <summary><LuDatabase size={14}/>{t('数据绑定')}
            {config && <small>{hints.summary || b.name || t('已绑定')}</small>}</summary>
        <label>{t('数据源')}<select value={b.source || 'item'}
            onChange={e => update({source: e.target.value as DataBinding['source'], name: ''})}>
            {Object.entries(sources).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select></label>
        {(b.source === 'variable' || b.source === 'list') && <label>{t('名称')}
            <select value={b.name || ''} onChange={e => update({name: e.target.value})}>
                {choices(b.source === 'list' ? lists : variables, b.name)}
            </select></label>}
        {b.source === 'literal' && <textarea rows={3} value={b.name || ''} placeholder="JSON"
            onChange={e => update({name: e.target.value})}/>}
        {b.source === 'param' && <label>{t('参数名')}<input value={b.name || ''}
            onChange={e => update({name: e.target.value})}/></label>}
        <label>{t('数据路径')}{path(b.path, value => update({path: value}), t('留空取全部'), hints.paths)}</label>
        {b.source && b.source !== 'item' && <details className="p2-hint-line"><summary>{t('路径怎么填？')}</summary>
            <p>{t('用点读取字段，用 [1] 取第一项，用 [$变量名] 切换数据。')}</p></details>}
        {['group', 'panel', 'scroll', 'canvas'].includes(kind) && <>
            <label>{t('重复生成')}<input type="checkbox" checked={repeat} onChange={e => {
                setRepeat(e.target.checked);
                if (!e.target.checked) update({template: '', by: '', key: '', cases: undefined, select: ''});
            }}/></label>
            {repeat && <div className="p2-repeat">
                <label>{t('默认组件')}<select value={b.template || ''} onChange={e => update({template: e.target.value})}>
                    {choices(templates, b.template)}
                </select></label>
                <label>{t('标识字段')}{path(b.key, key => update({key}), t('默认用键或序号'), hints.fields)}</label>
                <label>{t('匹配字段')}{path(b.by, by => update({by}), t('按字段选组件'), hints.fields)}</label>
                {(b.by || pairs.length > 0) && <>
                    {!!missing.length && missing.length <= 32 && <button className="p2-ui-suggest" onClick={() =>
                        update({cases: [...pairs, ...missing.map((v): [string, string] => [v, templates.includes(v) ? v : ''])]})}>
                        <LuPlus size={13}/>{t('补齐 {n} 个匹配值', {n: missing.length})}</button>}
                    {pairs.map(([tag, name], i) => <div className="p2-bind-pair" key={i}>
                        <input aria-label={t('匹配值')} value={tag} placeholder={t('匹配值')} onChange={e =>
                            update({cases: pairs.map((p, j) => j === i ? [e.target.value, name] : p)})}/>
                        <select aria-label={t('组件')} value={name} onChange={e =>
                            update({cases: pairs.map((p, j) => j === i ? [tag, e.target.value] : p)})}>
                            {choices(templates, name)}
                        </select>
                        <button aria-label={t('删除')} onClick={() => update({cases: pairs.filter((_, j) => j !== i)})}><LuX size={13}/></button>
                    </div>)}
                    <button onClick={() => update({cases: [...pairs, ['', '']]})}>＋ {t('添加匹配')}</button>
                </>}
                <label>{t('选中项存入')}<select value={b.select || ''} onChange={e => update({select: e.target.value})}>
                    {choices(variables, b.select)}
                </select></label>
                <details><summary>{t('逐项入场')}</summary>
                    {enums('entrance', 'fade')}{enums('easing', 'out')}
                    <label>{t('入场秒数')}<input type="number" min={0} step={0.05} value={b.duration ?? 0}
                        onChange={e => update({duration: Number(e.target.value)})}/></label>
                    <label>{t('间隔秒数')}<input type="number" min={0} step={0.01} value={b.stagger ?? 0}
                        onChange={e => update({stagger: Number(e.target.value)})}/></label>
                </details>
            </div>}
        </>}
        {Object.entries(props).map(([k, v]) => <div className="p2-bind-pair" key={k}>
            <span title={label(k)}>{label(k)}</span>
            {path(v, value => update({props: {...props, [k]: value}}), '@item', hints.props)}
            <button aria-label={t('解除绑定')} onClick={() => {
                const next = {...props};
                delete next[k];
                update({props: next});
            }}><LuX size={13}/></button>
        </div>)}
        <select className="p2-bind-add" value="" onChange={e => update({props: {...props, [e.target.value]: '@item'}})}>
            <option value="" disabled>＋ {t('绑定属性')}</option>
            <optgroup label={t('常用')}>
                {available.slice(0, 12).map(k => <option key={k} value={k}>{label(k)}</option>)}
            </optgroup>
            <optgroup label={t('其他属性')}>
                {available.slice(12).sort((a, b) => label(a).localeCompare(label(b))).map(k =>
                    <option key={k} value={k}>{label(k)}</option>)}
            </optgroup>
        </select>
        {config && <button className="p2-ui-quiet" onClick={() => { setRepeat(false); change(undefined); }}>{t('解除数据绑定')}</button>}
    </details>;
};
