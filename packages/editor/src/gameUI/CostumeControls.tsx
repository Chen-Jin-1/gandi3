import {useEffect, useMemo, useRef, useState} from 'react';
import {useDock} from '@/dock/DockContext';
import {canEdit} from '@/collab/session';
import {engine, targetById} from '@/vm/engine';
import {LuBox, LuComponent, LuLayoutGrid, LuLink2, LuList, LuMousePointerClick, LuPalette, LuPanelsTopLeft,
    LuPlus, LuSettings2, LuSlidersHorizontal, LuSparkles, LuTextCursorInput, LuToggleRight} from 'react-icons/lu';
import {createControl, ensureGameUI} from './controls';
import {t, getLocale} from '@/i18n';
import {toast} from '@/ui/toast';
import {boundsIn, findNode, matrixTo, updateNode, type Doc} from '@/paint2/model/doc';
import {ColourField, SliderField} from '@/paint2/ui/bits';
import {type Editor} from '@/paint2/ui/useEditor';
import {flushEditors} from '@/paint2/ui/editorSync';
import {bindingOf, layerKind, layerNames, type Binding} from './costume';
import {addClick} from './events';
import {DataControls} from './DataControls';
import {scaling} from '@/paint2/model/geom';
import {scaleSelection, selectionBounds} from '@/paint2/model/transform';
import type {PreviewHints} from './useDataPreview';
import './costume.css';

type Props = {editor: Editor; targetId: string; costumeId: string; scene?: () => void;
    onAdded: (doc: Doc) => void; error?: string;
    hints?: PreviewHints; page?: [string, string]; onPage: (page?: [string, string]) => void;
    saveGroup?: (doc: Doc, name: string) => Promise<void>};

export const CostumeControls = ({editor, targetId, costumeId, saveGroup, scene, onAdded, error, hints, page, onPage}: Props) => {
    const dock = useDock();
    const [busy, setBusy] = useState(false);
    const [adding, setAdding] = useState<boolean>();
    const [setup, setSetup] = useState(false);
    const rt = engine.vm.runtime as any;
    const stage = rt.getEditingStage();
    const target = targetById(targetId);
    const {doc, selection} = editor;
    const current = useRef(editor);
    current.current = editor;
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    useEffect(() => { setAdding(undefined); }, [selection.length === 0]);
    const ui = doc.costumeUI;
    const node = selection.length === 1 ? findNode(doc, selection[0]) : null;
    const group = node?.kind === 'group' && !node.clip && saveGroup;
    const writable = canEdit('edit.costumes') && canEdit('edit.engine');
    const host = rt.gameUI;
    const schema = host?.schema;
    const enable = async (copy: boolean) => {
        setBusy(true);
        try {
            await ensureGameUI();
            if (!mounted.current || targetById(targetId) !== target || !target?.getCostumeById(costumeId) ||
                current.current.doc !== doc || !canEdit('edit.costumes')) return;
            const bindings = ui ?? {layers: {}, manual: false};
            if (copy && group && node) {
                const shape = {...node, transform: matrixTo(doc, node.id)};
                const box = boundsIn(shape);
                if (!box) return;
                await group({...doc, children: [shape], costumeUI: bindings,
                    rotationCentre: {x: box.x + box.width / 2, y: box.y + box.height / 2}},
                node.name || t('界面'));
            } else {
                editor.setDoc({...doc, costumeUI: bindings});
            }
        } catch (e) {
            toast.error(String(e));
        } finally {
            setBusy(false);
        }
    };
    const props: Binding = node ? bindingOf(doc, node.id) : {};
    const names = useMemo(() => ui && layerNames(doc), [doc]);
    const name = node ? names?.get(node.id) : '';
    const kind = node ? String(props.kind || layerKind(node)) : '';
    const update = (patch: Binding) => {
        if (!ui || !node || !writable || busy) return;
        editor.setDoc({...doc, costumeUI: {...ui, layers: {...ui.layers, [node.id]: {...props, ...patch}}}});
    };
    const fields = (names: string) => {
        if (!schema) return null;
        const values = {...schema.create(kind, name), bg: 'transparent', radius: 0, layout: 'free', padding: 0, ...props};
        const caption = (table: Record<string, string>, key: string) => getLocale() === 'en' ? key : table[key];
        return names.split(' ').map(key => {
            const value = values[key];
            const options = schema.options[key];
            if (key === 'value' && kind === 'toggle') {
                return <label key={key}>{caption(schema.fields, key)}
                    <input type="checkbox" checked={!!Number(value)} onChange={e => update({value: e.target.checked ? 1 : 0})}/>
                </label>;
            }
            if (key === 'value' && ['slider', 'progress'].includes(kind) && Number(values.max) > Number(values.min)) {
                return <SliderField key={key} disabled={busy || !writable} label={caption(schema.fields, key)} value={Number(value)}
                    min={Number(values.min)} max={Number(values.max)} step={Number(values.step) || 0.01}
                    onChange={next => update({value: next})}/>;
            }
            if (['color', 'bg', 'accent', 'thumbColor', 'trackColor', 'rippleColor'].includes(key)) {
                return <div className="p2-field" key={key}>
                    <span className="p2-field-label">{caption(schema.fields, key)}</span>
                    <ColourField disabled={busy || !writable} value={value === 'transparent' ? '#00000000' : value || values.color}
                        onChange={next => update({[key]: next})}/>
                </div>;
            }
            return <label key={key}>{caption(schema.fields, key)}
                {options ? <select value={value} onChange={e => update({[key]: e.target.value})}>
                    {Object.keys(options).map(v => <option key={v} value={v}>{caption(options, v)}</option>)}
                </select> : typeof value === 'boolean' ?
                    <input type="checkbox" checked={value} onChange={e => update({[key]: e.target.checked})} /> :
                    <input type={typeof value === 'number' ? 'number' : 'text'} step="any" value={value}
                        onChange={e => update({[key]: schema.coerce(key, e.target.value, kind)})} />}
            </label>;
        });
    };
    const variables = ui && node ? [...new Set([...Object.values(target?.variables ?? {}), ...Object.values(stage?.variables ?? {})]
        .filter((v: any) => !v.type).map((v: any) => String(v.name)))] : [];
    const lists = ui && node ? [...new Set([...Object.values(target?.variables ?? {}), ...Object.values(stage?.variables ?? {})]
        .filter((v: any) => v.type === 'list').map((v: any) => String(v.name)))] : [];
    const templates = ui && node ? [
        ...(target?.sprite?.costumes || []).filter((c: any) => c.id !== costumeId && c.gandiUI?.nodes?.length).map((c: any) => c.name),
        ...(host?.records(stage) || []).filter((n: any) => n.unit === 'component').map((n: any) => n.name)
    ] : [];
    const click = async () => {
        if (!name || !node || engine.vm.editingTarget?.id !== targetId) return;
        try {
            flushEditors();
            dock.openBeside('blocks', 'costumes', {activate: true});
            await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
            await addClick(stage, name, '', false, [], {costumeId, id: node.id, targetId});
        } catch (e) {
            toast.error(String(e));
        }
    };
    const controlTypes = [
        {id: 'button', title: t('按钮'), Icon: LuMousePointerClick},
        {id: 'input', title: t('输入框'), Icon: LuTextCursorInput},
        {id: 'slider', title: t('滑杆'), Icon: LuSlidersHorizontal},
        {id: 'toggle', title: t('开关'), Icon: LuToggleRight},
        {id: 'group', title: t('容器'), Icon: LuBox},
        {id: 'scroll', title: t('滚动区'), Icon: LuList}
    ];
    const add = (type: string, title: string) => {
        if (!ui || !writable || editor.editing || editor.bitmap) return;
        const result = createControl(doc, type, title);
        editor.setTool('select');
        editor.setDoc(result.doc, [result.id]);
        setAdding(undefined);
        onAdded(result.doc);
    };
    const changeKind = (next: string) => {
        const defaultArea = ['toggle', 'slider', 'progress'].includes(next);
        const lastArea = ['toggle', 'slider', 'progress'].includes(kind);
        update({kind: next, ...(next === 'scroll' && !props.layout ? {layout: 'column'} : {}),
            ...(node?.kind === 'path' && (props.controlOnly === undefined || props.controlOnly === lastArea)
                ? {controlOnly: defaultArea} : {})});
    };
    const saveAs = group && <button type="button" disabled={busy || !writable} onClick={() => enable(true)}>
        <LuComponent size={14}/>{t('将选中组另存为界面造型')}</button>;
    if (!target || target.isStage || !stage) return scene ? <div className="p2-ui-controls">
        <button onClick={scene}><LuLayoutGrid size={14}/>{t('场景布局')}</button></div> : null;
    if (!ui) return <div className="p2-ui-controls p2-ui-start">
        <button disabled={busy || !writable} onClick={() => enable(false)}>
            <LuPanelsTopLeft size={15}/>{t('存为界面')}</button>
        {saveAs}
    </div>;
    if (!schema) return null;
    const containers = ['group', 'panel', 'scroll', 'canvas'];
    const layout = String(props.layout || 'free');
    const controls = ['slider', 'input', 'toggle', 'progress'];
    const Role = controlTypes.find(c => c.id === kind)?.Icon || LuComponent;
    const iconSize = 14;
    const size = node?.kind === 'path' && name ? hints?.sizes.get(name) : undefined;
    const fitContent = () => {
        const bounds = selectionBounds(doc, selection);
        if (!size || !bounds?.width || !bounds.height) return;
        const k = doc.bitmapResolution || 1;
        const next = scaleSelection(doc, selection, scaling(size.width * k / bounds.width, size.height * k / bounds.height, bounds));
        editor.setDoc(next);
        onAdded(next);
    };
    const showControls = adding ?? !selection.length;

    const settings = <div className="p2-ui-settings">
        <label>{t('显示方式')}<select value={ui.manual ? 'manual' : 'sprite'}
            onChange={e => editor.setDoc({...doc, costumeUI: {...ui, manual: e.target.value === 'manual'}})}>
            <option value="sprite">{t('跟随角色和克隆体')}</option>
            <option value="manual">{t('用积木创建')}</option>
        </select></label>
        <p>{ui.manual ? t('用「显示造型界面」创建独立实例。角色仍显示普通造型。') :
            t('换到这张造型时，界面随角色一起显示。')}</p>
        <button className="p2-ui-quiet" onClick={() => {
            if (window.confirm(t('保留绘制内容，移除这张造型的界面设置和数据绑定？'))) {
                editor.setDoc({...doc, costumeUI: undefined});
            }
        }}>{t('恢复普通造型')}</button>
    </div>;
    return <div className="p2-ui-controls">
        <fieldset disabled={busy || !writable}>
            <div className="p2-ui-row">
                <button aria-expanded={showControls} className="p2-ui-accent" onClick={() => setAdding(!showControls)}>
                    <LuPlus size={15}/>{t('添加控件')}</button>
                <button aria-label={t('界面设置')} title={t('界面设置')} aria-expanded={setup}
                    onClick={() => setSetup(!setup)}><LuSettings2 size={15}/></button>
            </div>
            {setup && settings}
            {showControls && <div className="p2-control-grid">
                {controlTypes.map(({id, title, Icon}) => <button key={id} disabled={!!editor.editing || !!editor.bitmap}
                    onClick={() => add(id, title)}><Icon size={17}/>{title}</button>)}
            </div>}
            {hints && (hints.pages.size > 0 || page) && <label className="p2-preview-page">{t('预览分类')}
                <select value={page ? JSON.stringify(page) : ''} onChange={e => onPage(e.target.value ?
                    JSON.parse(e.target.value) : undefined)}>
                    <option value="">{t('跟随变量')}</option>
                    {[...hints.pages].map(([variable, keys]) => <optgroup label={variable} key={variable}>
                        {keys.map(key => <option key={key} value={JSON.stringify([variable, key])}>{key}</option>)}
                    </optgroup>)}
                </select></label>}
            {error && <p role="status" className="p2-binding-error">{error}</p>}
            {node && name ? <>
                <div className="p2-layer-head">
                    <Role size={15}/>
                    <input aria-label={t('名称')} key={node.id + name} defaultValue={name}
                        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur(); }}
                        onBlur={e => {
                            const text = e.target.value.trim();
                            if (text && text !== name) editor.renameNode(node.id, text);
                            else e.target.value = name;
                        }}/>
                </div>
                <label>{t('用作')}<select value={kind} onChange={e => changeKind(e.target.value)}>
                    {Object.keys(schema.kinds).filter(k => node.kind === 'text' || k !== 'label').map(k =>
                        <option key={k} value={k}>{getLocale() === 'en' ? k : schema.kinds[k]}</option>)}
                </select></label>
                {node.kind !== 'text' && (kind === 'button' || kind === 'input') &&
                    <label>{kind === 'button' ? t('按钮文字') : t('占位文字')}<input value={String(props.text ?? '')}
                        placeholder={t('可留空')} onChange={e => update({text: e.target.value})}/></label>}
                {node.kind === 'text' && <>
                    <label>{t('插入变量')}<select value="" onChange={e => {
                        if (!e.target.value) return;
                        const next = updateNode(doc, node.id, n => ({...n, text: node.text + '{' + e.target.value + '}'}));
                        editor.setDoc({...next, costumeUI: {...ui, layers: {...ui.layers,
                            [node.id]: {...props, kind: kind === 'image' ? 'label' : kind}}}});
                    }}><option value="">＋</option>{variables.map(v => <option key={v}>{v}</option>)}</select></label>
                </>}
                {controls.includes(kind) && <>
                    {props.binding?.props?.value === undefined && !props.bind && fields('value')}
                    {['slider', 'progress'].includes(kind) && <details><summary>{t('数值范围')}</summary>
                        {fields('min max step')}</details>}
                </>}
                {kind === 'list' && fields('list template rowHeight columns gap')}
                {kind === 'button' && <button className="p2-ui-action" disabled={engine.vm.editingTarget?.id !== targetId}
                    onClick={click}><LuMousePointerClick size={14}/>{t('生成点击积木')}</button>}
                {saveAs}
                {size && <div className="p2-fit-hint">
                    <p>{t('内容需要 {w} × {h}', {w: size.width, h: size.height})}</p>
                    <button onClick={fitContent}>{t('扩展容器')}</button>
                </div>}
                <DataControls key={node.id} page={hints ? page : undefined} config={props.binding} variables={variables} lists={lists}
                    target={target} stage={stage} costumeId={costumeId} templates={templates} schema={schema} kind={kind}
                    change={binding => update({binding, ...(!props.layout && (binding?.by || binding?.template) ?
                        {layout: 'column'} : {}), ...(node.kind === 'text' && kind === 'image' &&
                        binding?.props?.text !== undefined ? {kind: 'label'} : {})})}/>
                {controls.includes(kind) && <details className="p2-section">
                    <summary><LuLink2 size={iconSize}/>{t('数值同步')}</summary>
                    {props.binding?.props?.value === undefined ? <>
                        <label>{t('关联变量')}<select value={String(props.bind || '')} onChange={e => update({bind: e.target.value})}>
                            <option value="">—</option>{variables.map(v => <option key={v}>{v}</option>)}</select></label>
                        {fields('parameter')}
                    </> : <p>{t('数值由数据绑定提供。')}</p>}
                    {fields('writable')}
                </details>}
                <details className="p2-section"><summary><LuLayoutGrid size={iconSize}/>{t('布局')}
                    {(containers.includes(kind) || node.kind === 'group') && <small>
                        {getLocale() === 'en' ? layout : schema.options.layout[layout]}</small>}</summary>
                    {(node.kind === 'group' || containers.includes(kind)) && <>
                        <div className="p2-layout-picker">
                            {Object.keys(schema.options.layout).map(v => <button key={v} aria-pressed={v === layout}
                                onClick={() => update({layout: v})}>{getLocale() === 'en' ? v : schema.options.layout[v]}</button>)}
                        </div>
                        {layout !== 'free' && fields('gap')}
                        {layout === 'grid' && fields('columns')}
                        {layout === 'radial' && fields('orbit')}
                        {layout === 'path' && fields('pathPoints')}
                        {fields('padding clip')}
                        {['column', 'row', 'wrap', 'grid'].includes(layout) && fields('reflow')}
                    </>}
                    {['scroll', 'list'].includes(kind) && fields('inertia')}
                    {fields('fit maxWidth maxHeight floating')}
                    {!containers.includes(kind) && node.kind !== 'group' && fields('padding')}
                    {node.kind === 'text' && <>
                        {fields('overflow')}
                        <label>{t('预留文字宽度')}<input type="number" min={0} value={Number(props.textWidth || 0)}
                            onChange={e => update({textWidth: Number(e.target.value)})}/></label>
                    </>}
                </details>
                <details className="p2-section"><summary><LuPalette size={iconSize}/>{t('外观')}</summary>
                    {node.kind !== 'text' && node.kind !== 'group' &&
                        <label>{t('只用图形范围')}<input type="checkbox" checked={!!props.controlOnly}
                            onChange={e => update({controlOnly: e.target.checked})}/></label>}
                    {['button', 'input'].includes(kind) && node.kind !== 'text' && fields('color fontSize bold align')}
                    {['slider', 'progress', 'toggle'].includes(kind) && fields('accent trackColor')}
                    {['slider', 'toggle'].includes(kind) && fields('thumbColor')}
                    {kind === 'slider' && fields('thumbSize trackHeight')}
                    {props.controlOnly && fields('bg radius')}
                    <details><summary>{t('蒙版与填充')}</summary>
                        {fields('maskMode')}
                        {props.maskMode && props.maskMode !== 'none' && fields('maskSprite maskImage')}
                        {fields('fillMode fillPercent imageFit slice sliceLeft sliceRight sliceTop sliceBottom')}
                    </details>
                </details>
                <details className="p2-section"><summary><LuSparkles size={iconSize}/>{t('入场动画')}</summary>
                    {fields('entrance duration easing backdropBlur')}
                    {props.easing === 'elastic' && fields('frequency damping')}
                    {props.easing === 'back' && fields('spring')}</details>
                <details className="p2-section"><summary><LuMousePointerClick size={iconSize}/>{t('交互')}</summary>
                    {fields('enabled hit draggable data ripple')}
                    {props.ripple && fields('rippleColor rippleTime')}</details>
            </> : <p>{selection.length > 1 ? t('选中单个图层设置交互，或先将多个图层编组。') :
                t('直接画图形或添加控件。选中图层后，可将它用作按钮、容器等。')}</p>}
            {!node && !setup && <div className="p2-scope-info">
                <LuComponent size={14}/>{ui.manual ? t('用积木创建') : t('跟随角色和克隆体')}
            </div>}
        </fieldset>
    </div>;
};
