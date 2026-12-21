import {type DataBinding, type Doc, type SceneNode, boundsIn, docBounds, emptyDoc, nodeLabel} from '@/paint2/model/doc';
import {compose, IDENTITY, type Mat, type Rect, scaling} from '@/paint2/model/geom';
import {writeSVG} from '@/paint2/io/svgOut';
import {t} from '@/i18n';

export type CostumeBindings = NonNullable<Doc['costumeUI']>;
export type Binding = CostumeBindings['layers'][string] & {binding?: DataBinding};

export const withBindings = (doc: Doc, costume: any): Doc => {
    const data = costume.gandiUI;
    if (data?.version !== 1 || !data.layers || typeof data.layers !== 'object') {
        if (!doc.costumeUI) return doc;
        const copy = {...doc};
        delete copy.costumeUI;
        return copy;
    }
    // Only the SVG is shared in the asset cache. Layer names and bindings
    // can differ between two costume records using that same SVG.
    const names = new Map<string, string>();
    for (const row of Array.isArray(data.nodes) ? data.nodes : []) {
        if (typeof row?.id === 'string' && typeof row.name === 'string') names.set(row.id, row.name);
    }
    const restore = (node: SceneNode): SceneNode => {
        const name = names.get(node.id) || node.name;
        return node.kind === 'group' ? {...node, name, children: node.children.map(restore)} : {...node, name};
    };
    return {...doc, children: doc.children.map(restore), costumeUI: {manual: !!data.manual, layers: data.layers}};
};

export const bindingOf = (doc: Doc, id: string): Binding => {
    const layers = doc.costumeUI?.layers;
    return layers && Object.prototype.hasOwnProperty.call(layers, id) && layers[id] &&
        typeof layers[id] === 'object' ? layers[id] as Binding : {};
};

const center = (rect: Rect) => ({x: rect.x + rect.width / 2, y: rect.y + rect.height / 2});
const round = (v: number) => Math.round(v * 1000) / 1000;

export const layerKind = (shape: SceneNode) => shape.kind === 'group' ? 'group' :
    shape.kind === 'text' && /\{[^{}]+\}/.test(shape.text) ? 'label' : 'image';

export const layerNames = (doc: Doc) => {
    const taken = new Set<string>();
    const names = new Map<string, string>();
    const visit = (node: SceneNode) => {
        const base = node.name?.trim() || (node.kind === 'text' ? t('文字') : nodeLabel(node));
        let name = base;
        for (let i = 2; taken.has(name); i++) name = base + i;
        taken.add(name);
        names.set(node.id, name);
        if (node.kind === 'group' && !node.clip) node.children.forEach(visit);
    };
    doc.children.forEach(visit);
    return names;
};

// The SVG stays an ordinary, editable costume. Compile a separate runtime record
// only when saving a UI costume. Positions are relative to the containing group.
export const compileCostume = (doc: Doc) => {
    if (!doc.costumeUI) return;
    const names = layerNames(doc);
    const layers: CostumeBindings['layers'] = Object.create(null);
    const nodes: Record<string, unknown>[] = [];
    const k = 1 / (doc.bitmapResolution || 1);
    const bounds = docBounds(doc) ?? {x: 0, y: 0, width: 1, height: 1};
    const walk = (node: SceneNode, mat: Mat, parent: string, origin: {x: number; y: number}) => {
        const transform = compose(mat, node.transform);
        const shape = {...node, transform};
        const rect = boundsIn(shape);
        if (!rect) return;
        const mid = center(rect);
        const params = bindingOf(doc, node.id);
        if (Object.keys(params).length) layers[node.id] = params;
        const kind = params.kind || layerKind(node);
        const name = names.get(node.id)!;
        const row: Record<string, unknown> = {
            radius: 0, padding: 0, text: kind === 'list' ? '{item}' : '', bg: 'transparent', layout: 'free', shadow: 0,
            ...params, kind, name, parent, id: node.id, visible: !node.hidden,
            x: round(mid.x - origin.x), y: round(origin.y - mid.y),
            width: Math.max(1, round(rect.width)), height: Math.max(1, round(rect.height)),
            opacity: (node.opacity ?? 1) * 100
        };
        nodes.push(row);
        if (node.kind === 'group' && !node.clip) {
            for (const child of node.children) walk(child, transform, name, mid);
        } else if (node.kind === 'text' && (kind === 'label' || kind === 'button' || kind === 'input')) {
            const fill = node.fills[0];
            const size = Math.max(1, Math.round(node.size * Math.hypot(transform.c, transform.d)));
            const local = boundsIn({...node, transform: IDENTITY})!;
            Object.assign(row, {
                text: node.text, fontSize: size, font: node.font, bold: (node.weight ?? 400) >= 600,
                color: fill?.kind === 'solid' ? fill.colour : '#ffffff', align: node.align || 'left',
                leading: round(((node.lineHeight ?? 1.2) - 1) * size), spacing: node.letterSpacing || 0,
                overflow: params.overflow || (params.fit === 'content' || params.fit === 'height' ? 'wrap' : 'clip'),
                rotation: Math.atan2(transform.b, transform.a) * 180 / Math.PI,
                width: Math.max(1, Math.ceil(local.width * Math.hypot(transform.a, transform.b))),
                height: Math.max(1, Math.ceil(local.height * Math.hypot(transform.c, transform.d)))
            });
            const extra = Number(params.textWidth) - Number(row.width);
            if (extra > 0) {
                row.width = Number(params.textWidth);
                row.x = Number(row.x) + (row.align === 'left' ? extra / 2 : row.align === 'right' ? -extra / 2 : 0);
            }
        } else if (!params.controlOnly) {
            const art = {...shape, hidden: false, opacity: 1};
            row.artwork = {svg: writeSVG({...emptyDoc(), children: [art]}).svg};
        }
    };
    const mid = center(bounds);
    for (const child of doc.children) walk(child, scaling(k), '', {x: mid.x * k, y: mid.y * k});
    return {
        version: 1, manual: doc.costumeUI.manual, layers, nodes,
        width: Math.max(1, bounds.width * k), height: Math.max(1, bounds.height * k),
        pivotX: (doc.rotationCentre.x - bounds.x) * 100 / (bounds.width || 1),
        pivotY: (doc.rotationCentre.y - bounds.y) * 100 / (bounds.height || 1)
    };
};
