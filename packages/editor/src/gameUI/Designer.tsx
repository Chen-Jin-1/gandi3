import React, {useLayoutEffect, useMemo, useRef, useState} from 'react';
import {useDock} from '@/dock/DockContext';
import {registerPanelCloseGuard} from '@/dock/closeGuard';
import {useScenes} from '@/scenes/useScenes';
import {useTargets} from '@/vm/useTargets';
import {BUILTIN} from '@/extensions/catalogue';
import {install} from '@/extensions/library';
import {
    LuComponent, LuDiamond, LuEyeOff, LuLayers, LuPlus,
    LuPanelLeft, LuPanelRight, LuUndo2, LuRedo2, LuRotateCcw
} from 'react-icons/lu';
import {engine} from '@/vm/engine';
import {canEdit} from '@/collab/session';
import {t} from '@/i18n';
import {AssetThumb} from '@/vm/assetThumbs';
import {buildStructure} from '@/datapanel/model';
import {writeValue, parseInput} from '@/datapanel/source';
import {Board} from './Board';
import {CostumePicker, costumeList, type Costume} from './Costumes';
import {Inspector, caption} from './Inspector';
import {PaintBoard} from './PaintBoard';
import {useProjectFonts} from './Fonts';
import {addClick, refreshElementNames} from './events';
import {type Row, changeName, containers, descendants, editRows, freshName, isUnit, units} from './model';
import './designer.css';

type Props = {stage: any; host: any; reset: () => void; back: () => void};
type Drafts = Map<any, {version: number; original: unknown[]; value: unknown[]}>;
type Snapshot = {rows: Row[]; focus: string; selection: string; drafts: Drafts};
type History = {past: Snapshot[]; future: Snapshot[]};
// 切场景、拖到另一组时面板会重新挂载。草稿跟随舞台对象，重载同名作品不会串用。
const sessions = new WeakMap<object, Snapshot & {
    initial: Row[]; history: History; fonts: ReturnType<typeof useProjectFonts>['pending'];
}>();

const Designer = ({stage, host, reset, back}: Props) => {
    const dock = useDock();
    const schema = host.schema;
    const [saved] = useState(() => sessions.get(stage));
    const [initial, setInitial] = useState<Row[]>(() => saved?.initial ?? host.records(stage));
    const [rows, setRows] = useState<Row[]>(saved?.rows ?? initial);
    const [selection, select] = useState(saved?.selection ?? '');
    const [focus, setFocus] = useState(saved?.focus ?? '');
    const [left, showLeft] = useState<boolean>();
    const [right, showRight] = useState<boolean>();
    const [mode, setMode] = useState<'design' | 'play' | 'inspect'>('design');
    const [error, setError] = useState('');
    const [layers, mountLayers] = useState<HTMLDivElement | null>(null);
    const [design, mountDesign] = useState<HTMLDivElement | null>(null);
    const [appearance, showAppearance] = useState(false);
    const [replay, setReplay] = useState(0);
    const [sample, sampleItem] = useState(0);
    const [source, setSource] = useState('');
    const [example, setExample] = useState(1);
    const [drafts, setDrafts] = useState<Drafts>(() => saved?.drafts ?? new Map());
    const [picker, pick] = useState(false);
    const [busy, setBusy] = useState(false);
    const [, refresh] = useState(0);
    const history = useRef<History>(saved?.history ?? {past: [], future: []});
    const fonts = useProjectFonts(host, saved?.fonts);
    const [revision, reload] = useState(0);
    useLayoutEffect(() => {
        const update = () => reload(v => v + 1);
        const events = ['PROJECT_CHANGED', 'PROJECT_START', 'PROJECT_RUN_STOP'];
        for (const event of events) host.runtime.on(event, update);
        return () => { for (const event of events) host.runtime.off(event, update); };
    }, [host]);
    const items = useMemo(() => costumeList(host, stage), [host, stage, revision]);
    const editing = mode === 'design';
    const inspect = mode === 'inspect';
    const scope = inspect ? '' : focus;
    const lists = (Object.values(stage.variables) as any[]).filter(v => v.type === 'list');
    const root = rows.find(r => r.name === scope);
    const sampleList = lists.find(v => v.name === source) ||
        lists.find(v => rows.some(r => r.template === scope && r.list === v.name)) || lists[0];
    const samples = drafts.get(sampleList)?.value || sampleList?.value || [];
    const preview = !!root && (root.unit === 'component' || root.unit === 'window' || root.visible === false);
    const tree = useMemo(() => {
        if (inspect) return host.tree(stage);
        const view = host.preview(stage, rows, scope);
        view.previewLists = drafts;
        if (preview && view.scope && samples.length) {
            const index = Math.min(example, samples.length);
            view.scope.itemContext = {item: samples[index - 1], index};
        }
        return view;
    }, [stage, host, rows, mode, scope, drafts, source, example, revision, initial]);
    const node = tree.get(selection);
    const painting = editing && !replay;
    useLayoutEffect(() => {
        if (!replay) return;
        const timer = window.setTimeout(() => setReplay(0), (node?.p.duration || 0) * 1000 + 420);
        return () => clearTimeout(timer);
    }, [replay]);
    const selected: Row | undefined = node?.p;
    const record = rows.find(r => r.name === (node?.instance || selection));
    const forbidden = useMemo(() => descendants(rows, selection), [rows, selection]);
    const definitions = rows.filter(r => r.unit === 'component');
    const inDefinition = (r?: Row) => {
        const seen = new Set<Row>();
        while (r && !seen.has(r)) {
            if (r.unit === 'component') return true;
            seen.add(r);
            const parent: string = r.parent;
            r = rows.find(row => row.name === parent);
        }
        return false;
    };
    const changed = rows !== initial || drafts.size > 0;
    useLayoutEffect(() => {
        if (!changed) sessions.delete(stage);
        else sessions.set(stage, {initial, rows, selection, focus, drafts, history: history.current, fonts: fonts.pending});
    }, [stage, changed, initial, rows, selection, focus, drafts, fonts.pending]);
    useLayoutEffect(() => registerPanelCloseGuard(id => {
        if (id !== 'costumes') return true;
        if (busy || fonts.busy) return false;
        if (!sessions.has(stage)) return true;
        if (!window.confirm(t('放弃未应用的界面修改？'))) return false;
        sessions.delete(stage);
        return true;
    }), [stage, busy, fonts.busy]);
    const commit = (next: Row[], before = rows) => {
        history.current.past = [...history.current.past.slice(-79), {rows: before, focus, selection, drafts}];
        history.current.future = [];
        setRows(next);
        setError('');
    };
    const undo = (redo = false) => {
        const {past, future} = history.current;
        const next = (redo ? future : past).pop();
        if (!next) return;
        (redo ? past : future).push({rows, focus, selection, drafts});
        setDrafts(next.drafts);
        setRows(next.rows);
        setFocus(next.focus);
        select(next.selection);
        setError('');
    };
    const open = (name: string) => {
        if (name && !rows.some(r => r.name === name)) return;
        setFocus(name);
        showAppearance(false);
        select(name);
        sampleItem(0);
        setMode('design');
        setError('');
    };
    const change = (values: Partial<Row>) => commit(editRows(rows, node, values, host.styleKeys));
    const editItem = (list: any, value: string) => {
        if (!sample || !list || sample > list.value.length) return;
        const next = new Map(drafts);
        const previous = drafts.get(list);
        const values = (previous?.value ?? list.value).slice();
        values[sample - 1] = parseInput(value);
        next.set(list, {original: previous?.original ?? list.value, version: previous?.version ?? list.version, value: values});
        commit(rows);
        setDrafts(next);
    };
    const rename = (name: string) => {
        if (selection === name || !editing) return;
        if (!name || name.startsWith('@ui:') || name.startsWith('@design:') || name === '*' ||
            tree.get(name) || rows.some(r => r.name === name)) {
            setError(t('请使用未占用的元素名'));
            return;
        }
        commit(changeName(rows, selection, name));
        if (focus === selection) setFocus(name);
        select(name);
    };
    const parentName = () => {
        if (node?.instance) return record?.parent || '';
        return selected && (selection === scope || containers.includes(selected.kind)) ?
            selection : selected?.parent || scope;
    };
    const add = (kind: string, values: Partial<Row> = {}, parent = parentName()) => {
        showAppearance(false);
        const name = freshName(rows, caption(schema.kinds, kind));
        const row = schema.create(kind, name, parent, crypto.randomUUID());
        if (kind === 'label' && parent) {
            row.color = '#f8fafc';
            row.width = Math.min(row.width, tree.get(parent)?.p.width || row.width);
        }
        commit([...rows, {...row, ...values}]);
        select(name);
    };
    const addUnit = (unit: string, title: string) => {
        showAppearance(false);
        const name = freshName(rows, title);
        const isWindow = unit === 'window';
        const row = schema.create(isWindow ? 'panel' : 'group', name, '', crypto.randomUUID());
        const props = isWindow ? {visible: false, duration: 0.5, easing: 'elastic'} :
            unit === 'screen' ? {width: tree.width, height: tree.height} : {width: 76, height: 76};
        commit([...rows, {...row, ...props, unit, layout: 'free', padding: 0}]);
        setFocus(name);
        select(name);
    };
    const insert = (source: Row, list: boolean) => {
        if (inDefinition(root) || inDefinition(record)) return;
        if (list) {
            const width = Math.max(8, source.width || 76);
            const height = Math.max(8, source.height || 76);
            add('list', {template: source.name, layout: 'grid', columns: 4, gap: 6, padding: 0,
                width: width * 4 + 18, height: height * 3 + 12, rowHeight: height, bg: 'transparent',
                list: (Object.values(stage.variables) as any[]).find(v => v.type === 'list')?.name || ''});
        } else {
            const name = freshName(rows, source.name);
            commit([...rows, {name, id: crypto.randomUUID(), parent: parentName(),
                instanceOf: source.name, kind: source.kind}]);
            select(name);
        }
    };
    const makeComponent = () => {
        if (!record || rows.some(r => forbidden.has(r.name) && r.instanceOf)) {
            setError(t('组件内暂不支持嵌套实例'));
            return;
        }
        const name = freshName(rows, record.name + t('组件'));
        const def = {...record, name, id: crypto.randomUUID(), unit: 'component', parent: '', x: 0, y: 0,
            visible: true, dx: 0, dy: 0};
        // 原地保留实例的名字和定位。子层继续使用原有 ID，改名后覆盖仍能找到对应层。
        const instance = {name: record.name, id: record.id, parent: record.parent, instanceOf: name, kind: record.kind,
            x: record.x, y: record.y, visible: record.visible, patches: {[def.id]: {dx: record.dx, dy: record.dy}}};
        commit([...rows.map(r => r === record ? instance : r.parent === record.name ? {...r, parent: name} : r), def]);
        if (scope === selection) setFocus('');
        select(instance.name);
    };
    const duplicate = () => {
        const copy: Row[] = [];
        const mapping = new Map<string, string>();
        for (const key of forbidden) {
            const source = rows.find(r => r.name === key);
            if (!source) continue;
            const name = freshName([...rows, ...copy], key);
            mapping.set(key, name);
            copy.push({...source, name, parent: mapping.get(source.parent) ?? source.parent,
                id: crypto.randomUUID()});
        }
        if (!copy.length) return;
        commit([...rows, ...copy]);
        if (selection === focus) setFocus(copy[0].name);
        select(copy[0].name);
    };
    const remove = () => {
        if (rows.some(r => !forbidden.has(r.name) && [r.template, r.instanceOf, r.styleFrom].some(key => forbidden.has(key)))) {
            setError(t('仍有元素引用它，请先解除关联'));
            return;
        }
        commit(rows.filter(r => !forbidden.has(r.name)));
        if (forbidden.has(focus)) setFocus('');
        select(record?.parent || '');
    };
    const move = (by: number) => {
        const index = rows.findIndex(r => r.name === selection);
        let dest = index + by;
        while (rows[dest] && rows[dest].parent !== record?.parent) dest += by;
        if (!rows[dest]) return;
        const next = rows.slice();
        [next[index], next[dest]] = [next[dest], next[index]];
        commit(next);
    };
    const addImage = (item: Costume) => {
        if (!item) return;
        if (selected?.kind === 'list' && sample) {
            editItem(lists.find(v => v.name === selected.list || v.id === selected.list), item.image);
            pick(false);
            return;
        }
        const values = {sprite: item.sprite, image: item.image, imageFit: 'contain', radius: 0};
        if (selected?.kind === 'image') change(values);
        else add('image', {...values, width: 54, height: 54});
        pick(false);
    };
    const apply = async (target?: string, dismiss = false) => {
        if (!canEdit('edit.engine') || busy || fonts.busy || host.runtime.getEditingStage() !== stage) return;
        if (host.records(stage) !== initial && (initial.length || host.records(stage).length)) {
            setError(t('布局已在别处修改，请重新打开'));
            return;
        }
        const entries = drafts.size ? [...buildStructure().byKey.values()] : [];
        const updates = [...drafts].map(([list, draft]) => ({
            list, draft, entry: entries.find(e => e.varId === list.id && e.ownerId === stage.id)
        }));
        if (updates.some(({list, draft, entry}) => !entry || stage.variables[list.id] !== list ||
            list.version !== draft.version || list.value !== draft.original)) {
            setError(t('列表已在别处修改，请重新打开'));
            return;
        }
        // Blockly resolves design IDs to the current element names when it creates the dropdown.
        if (changed) {
            for (const {draft, entry} of updates) writeValue(entry!, draft.value, stage);
            fonts.install();
            host.save(stage, rows);
            setInitial(rows);
            refreshElementNames(stage);
            if (drafts.size) {
                setDrafts(new Map());
                history.current = {past: [], future: []};
            }
        }
        if (target) {
            setBusy(true);
            try {
                dock.openBeside('blocks', 'costumes', {activate: true});
                await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
                await addClick(stage, selection, target, dismiss, rows);
            } catch (e) {
                dock.activate('costumes');
                setBusy(false);
                setError(String(e));
                return;
            }
            setBusy(false);
        }
        setError('');
    };
    const discard = () => {
        if (!window.confirm(t('放弃未应用的界面修改？'))) return;
        sessions.delete(stage);
        reset();
    };

    const showTree = (parent: any, level: number): React.ReactNode => parent.children.map((n: any) =>
        <React.Fragment key={n.p.name}>
            <button className={selection === n.p.name ? 'selected' : ''}
                style={{paddingLeft: 8 + 13 * level}} onClick={() => { select(n.p.name); sampleItem(0); }}>
                {n.instance && <LuDiamond />}
                <span>{n.p.name}</span>
                {n.p.visible ? <small>{caption(schema.kinds, n.p.kind)}</small> : <LuEyeOff />}
            </button>
            {showTree(n, level + 1)}
        </React.Fragment>);
    const unitRows = rows.filter(r => isUnit(r) && !r.instanceOf && !inDefinition(r));
    const mutable = !node?.instance || selection === node.instance;
    const canInsert = !inDefinition(root) && !inDefinition(record);

    const toggleSide = (button: HTMLButtonElement, side: 'left' | 'right') => {
        const root = button.closest('.gui-designer')!;
        const panel = root.querySelector<HTMLElement>(side === 'left' ? '.gui-tree' : '.gui-inspector')!;
        const show = !panel.offsetWidth;
        (side === 'left' ? showLeft : showRight)(show);
        if (show && root.clientWidth < 850) (side === 'left' ? showRight : showLeft)(false);
    };
    return <div className="gui-designer" data-left={left} data-right={right} data-dirty={changed}
        role="region" aria-label={t('游戏界面')} tabIndex={-1}
        onKeyDown={e => {
            if (!editing || (e.target as HTMLElement).closest('input,select,textarea,.p2,.gui-paint,.gui-design-host,.gui-native-layers')) return;
            if (e.ctrlKey || e.metaKey) {
                if (e.code === 'KeyZ') { e.stopPropagation(); e.preventDefault(); undo(e.shiftKey); }
                return;
            }
            e.stopPropagation();
            if (e.key === 'Delete' && selected && mutable) remove();
        }}>
        {picker && <CostumePicker items={items} title={t('选择造型')} pick={addImage} close={() => pick(false)} />}
        <header className="gui-controls">
            <button onClick={back}>{t('← 返回造型')}</button>
            <button title={t('界面库')} onClick={e => toggleSide(e.currentTarget, 'left')}><LuPanelLeft /></button>
            <div className="gui-tabs">
                {([['design', t('设计')], ['play', t('试交互')], ['inspect', t('运行检查')]] as const)
                    .map(([key, title]) => <button key={key} className={mode === key ? 'selected' : ''}
                        onClick={() => { setMode(key); }}>{title}</button>)}
            </div>
            <div className="gui-tools">
                <small>{changed ? t('已修改，尚未应用') : t('已应用')}</small>
                <button title={t('撤销')} disabled={!editing || !history.current.past.length} onClick={() => undo()}><LuUndo2 /></button>
                <button title={t('重做')} disabled={!editing || !history.current.future.length} onClick={() => undo(true)}><LuRedo2 /></button>
                <button title={t('放弃修改')} disabled={!changed || busy || fonts.busy} onClick={discard}><LuRotateCcw /></button>
                <button className="gui-apply" disabled={!changed || busy || fonts.busy || !canEdit('edit.engine')}
                    onClick={() => apply()}>{t('应用到舞台')}</button>
                <button title={t('属性')} onClick={e => toggleSide(e.currentTarget, 'right')}><LuPanelRight /></button>
            </div>
        </header>
        <aside className="gui-tree">
            <div className="gui-library gui-controls">
                {!inspect && <>
                    <h3>{t('界面库')}</h3>
                    {editing && <div className="gui-create">{units().map(([unit, title]) =>
                        <button key={unit} data-unit={unit} onClick={() => addUnit(unit, title)}><LuPlus />{title}</button>)}</div>}
                    <button className={!scope ? 'selected' : ''} onClick={() => open('')}>
                        <LuLayers /> <span>{t('场景总览')}</span>
                    </button>
                    {unitRows.map(r => <button key={r.name} className={scope === r.name ? 'selected' : ''}
                        onClick={() => open(r.name)}>
                        <span>{r.name}</span>{r.visible === false && <LuEyeOff />}
                    </button>)}
                    <h3><LuComponent />{t('组件')}</h3>
                    {definitions.map(r => <div className="gui-unit" key={r.name}>
                        <button className={scope === r.name ? 'selected' : ''} onClick={() => open(r.name)}>
                            <LuDiamond /><span>{r.name}</span>
                        </button>
                        {editing && canInsert && <>
                            <button title={t('插入实例')} onClick={() => insert(r, false)}><LuPlus /></button>
                            <button title={t('按列表重复')} onClick={() => insert(r, true)}>{t('列表')}</button>
                        </>}
                    </div>)}
                    {!definitions.length && <p>{t('新建组件，或选中一组图层做成组件。')}</p>}
                </>}
                {!painting && <h3>{t('图层')}</h3>}
                {!scope && <button className={!selected ? 'selected' : ''} onClick={() => select('')}>
                    <span>{t('舞台')}</span><small>{tree.nodes.size}</small>
                </button>}
                {!painting && showTree(tree.root, 0)}
            </div>
            {painting && <div className="gui-native-layers" ref={mountLayers} />}
        </aside>
        <main>
            <div className="gui-path gui-controls">
                <button onClick={() => open('')}>{t('场景总览')}</button>
                {scope && <b> /　{scope}</b>}
                {preview && sampleList && <>
                    <select aria-label={t('预览列表')} value={sampleList.name} onChange={e => {
                        setSource(e.target.value);
                        setExample(1);
                    }}>
                        {lists.map(v => <option key={v.id}>{v.name}</option>)}
                    </select>
                    <input aria-label={t('预览项')} type="number" min="1" max={Math.max(1, samples.length)}
                        value={Math.min(example, samples.length || 1)}
                        onChange={e => setExample(Math.max(1, Math.floor(Number(e.target.value))))} />
                    <span>{String(samples[Math.min(example, samples.length) - 1] ?? '')}</span>
                </>}
                {(root?.visible === false || selected?.visible === false) && <small>{t('运行时默认隐藏')}</small>}
                {editing && <div className="gui-palette">
                    <button onClick={() => pick(true)}>{t('选择造型')}</button>
                    <select aria-label={t('添加元素')} value="" onChange={e => { if (e.target.value) add(e.target.value); }}>
                        <option value="">＋ {t('添加元素')}</option>
                        {Object.keys(schema.kinds).map(k => <option key={k} value={k}>{caption(schema.kinds, k)}</option>)}
                    </select>
                </div>}
            </div>
            {painting ? <PaintBoard key={scope} tree={tree} rows={rows} selection={selection}
                layers={layers} design={design} undo={undo} error={setError}
                canUndo={!!history.current.past.length} canRedo={!!history.current.future.length}
                open={open} sample={sampleItem} select={name => {
                    select(name);
                    const row = rows.find(r => r.name === name);
                    showAppearance(!!row?.artwork || !!row?.paintText);
                }}
                commit={(next, name) => {
                    const row = next.find(r => r.name === name);
                    if (row && !rows.some(r => r.id === row.id)) showAppearance(!!row.artwork || !!row.paintText);
                    if (root) setFocus(next.find(r => r.id === root.id)?.name || '');
                    commit(next);
                    select(name);
                }}
                drop={(index, x, y) => {
                    const item = items[index];
                    if (!item) return;
                    add('image', {sprite: item.sprite, image: item.image, radius: 0, imageFit: 'contain',
                        width: 54, height: 54, x: Math.round(x - tree.width / 2), y: Math.round(tree.height / 2 - y)}, scope);
                }} /> :
                <Board host={host} tree={tree} node={node} mode={mode} scope={scope} replay={replay}
                    select={name => { select(name); sampleItem(0); }} onTick={() => refresh(v => v + 1)} />}
            {editing && <div className="gui-shelf gui-controls">
                <div><b>{t('作品造型')}</b><small>{t('点选或拖入画板')}</small></div>
                <div className="gui-assets">
                    {items.slice(0, 48).map((item, i) =>
                        <button key={i} draggable title={item.sprite + ' / ' + item.image}
                            onDragStart={e => e.dataTransfer.setData('application/x-gandi-costume', String(i))}
                            onClick={() => addImage(item)}>
                            <AssetThumb asset={item.asset} size={64} /><small>{item.image}</small>
                        </button>)}
                    {items.length > 48 && <button onClick={() => pick(true)}>{t('更多')}</button>}
                </div>
            </div>}
            <footer className="gui-controls">
                <span>{tree.width} × {tree.height}</span>
                {error ? <b>{error}</b> : inspect ? t('查看运行中的元素，修改请回到设计或积木。') :
                    editing ? t('双击实例编辑组件，选中图层后可设置用途和交互。') : t('仅预览控件交互，不执行作品脚本。')}
            </footer>
        </main>
        <aside className="gui-inspector">
            {painting && <div className="gui-controls gui-properties">
                <div className="gui-tabs">
                    <button className={appearance ? 'selected' : ''} onClick={() => showAppearance(true)}>{t('绘制')}</button>
                    <button className={!appearance ? 'selected' : ''} onClick={() => showAppearance(false)}>{t('数据与交互')}</button>
                </div>
                {selected && !node.instance && selected.kind !== 'list' &&
                    <label>{t('用作')}<select value={selected.kind} onChange={e => {
                        change({kind: e.target.value, hit: 'auto'});
                        showAppearance(false);
                    }}>
                        {Object.keys(schema.kinds).filter(k => k !== 'list').map(k =>
                            <option key={k} value={k}>{caption(schema.kinds, k)}</option>)}
                    </select></label>}
            </div>}
            {painting && <div className="gui-design-host" ref={mountDesign} hidden={!appearance} />}
            <div className="gui-controls" hidden={painting && appearance}>
                {!selected ? <p>{t('选择元素以编辑属性')}</p> : <>
                    <h3>{caption(schema.kinds, selected.kind)}</h3>
                    <fieldset disabled={!editing || busy}>
                        <label>{t('名称')}<input key={selection} defaultValue={selection} disabled={!mutable}
                            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                            onBlur={e => {
                                const v = e.target.value.trim();
                                e.target.value = selection;
                                rename(v);
                            }} /></label>
                        {mutable && record && selection !== scope && !record.unit &&
                            <label>{t('父元素')}<select value={record.parent}
                                onChange={e => commit(rows.map(r => r === record ? {...r, parent: e.target.value} : r))}>
                                {!scope && <option value="">{t('舞台')}</option>}
                                {rows.filter(r => tree.get(r.name) && !r.instanceOf && !forbidden.has(r.name))
                                    .map(r => <option key={r.name} value={r.name}>{r.name}</option>)}
                            </select></label>}
                        {editing && mutable && <div className="gui-tools">
                            <button onClick={() => move(-1)}>{t('上移')}</button>
                            <button onClick={() => move(1)}>{t('下移')}</button>
                            <button onClick={duplicate}>{t('复制')}</button>
                            <button onClick={remove}>{t('删除')}</button>
                        </div>}
                        {node.instance && record ? <>
                            <button className="gui-wide" onClick={() => open(node.definition)}>{t('编辑公共组件')} · {node.definition}</button>
                            <button className="gui-wide" onClick={() => {
                                const patches = {...record.patches};
                                delete patches[node.partKey];
                                commit(rows.map(r => r === record ? {...r, patches} : r));
                            }}>{t('还原本层覆盖')}</button>
                        </> : editing && !inDefinition(record) && <button className="gui-wide" onClick={makeComponent}>
                            <LuComponent />{t('做成组件')}
                        </button>}
                        {inspect && <p>{node.ref} · {Array.from(node.tracks.keys()).join(', ')}</p>}
                        <Inspector key={selection} node={node} host={host} rows={rows} record={record!} stage={stage}
                            lists={lists} drafts={drafts} editItem={editItem}
                            fonts={fonts} change={change} open={open} items={items} editable={editing}
                            replay={() => setReplay(v => v + 1)} blocks={apply} sample={sample} />
                    </fieldset>
                </>}
            </div>
        </aside>
    </div>;
};

const entry = BUILTIN.find(e => e.id === 'gandiUI')!;
const SceneLayout = ({back}: {back: () => void}) => {
    useScenes();
    useTargets();
    const rt = engine.vm.runtime;
    const stage = rt.getEditingStage();
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [, refresh] = useState(0);
    const [generation, reset] = useState(0);
    const key = useMemo(() => crypto.randomUUID(), [stage, generation]);
    useLayoutEffect(() => {
        const update = () => refresh(v => v + 1);
        const events = ['PROJECT_LOADED', 'EXTENSION_ADDED', 'EXTENSION_DELETED'];
        for (const event of events) rt.on(event, update);
        return () => { for (const event of events) rt.off(event, update); };
    }, [rt]);
    const start = async () => {
        setLoading(true);
        try {
            await install(entry);
        } catch (e) {
            setError(String(e));
        } finally {
            setLoading(false);
        }
    };
    const host = (rt as any).gameUI;
    return <div className="gui-panel">
        {stage && host && engine.vm.extensionManager.isExtensionLoaded('gandiUI') ?
            <Designer key={key} host={host} stage={stage} back={back} reset={() => reset(v => v + 1)} /> :
            <div className="gui-start">
                <button onClick={back}>{t('← 返回造型')}</button>
                <img src={entry.iconURL} alt="" />
                <h2>{t(entry.name)}</h2>
                <p>{error || t(entry.description)}</p>
                <button disabled={!stage || loading || !canEdit('edit.engine')} onClick={start}>
                    {loading ? t('加载中…') : t('为作品添加扩展')}
                </button>
            </div>}
    </div>;
};
export default SceneLayout;
