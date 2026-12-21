import {type Doc, type SceneNode, type TextNode, boundsIn, emptyDoc, groupNode, nodeLabel, pathNode} from '@/paint2/model/doc';
import {rectanglePath} from '@/paint2/model/path';
import {type Mat, type Rect, apply, compose, invert, translation, scaling, IDENTITY} from '@/paint2/model/geom';
import {readSVG} from '@/paint2/io/svgIn';
import {writeSVG} from '@/paint2/io/svgOut';
import {t} from '@/i18n';
import {type Row, changeName, editRows, freshName} from './model';

// A row owns its SVG. Keep the original immutable paint node while the project is open,
// so edits and undo never round-trip through the SVG importer.
const shapes = new WeakMap<object, SceneNode | null>();
const loading = new WeakMap<object, Promise<void>>();
const controls = new WeakMap<object, Row>();
const pictures = new WeakMap<Row, {image: unknown; shape: Extract<SceneNode, {kind: 'raster'}>}>();
type Layer = {shape: SceneNode; row: Row; live: any};
export type Sheet = {doc: Doc; layers: Map<string, Layer>; pending: Promise<void>[]};
const matrix = (n: any): Mat => {
    const [a, b, c, d, e, f] = n.matrix;
    return {a, b, c, d, e, f};
};
const mid = (b: Rect) => ({x: b.x + b.width / 2, y: b.y + b.height / 2});
const boxOf = (s: SceneNode) => boundsIn(s) ?? {x: 0, y: 0, width: 1, height: 1};
const round = (v: number) => Math.round(v * 1000) / 1000;
const valid = (name: string) => name && !name.startsWith('@') && name !== '*';
const documentOf = (node: SceneNode): Doc => ({...emptyDoc(), children: [node]});

const sourceShape = (row: Row, pending: Promise<void>[]) => {
    const art = row.artwork;
    if (!art || typeof art !== 'object' || typeof art.svg !== 'string' || row.sprite) return;
    if (shapes.has(art)) return shapes.get(art);
    if (!loading.has(art)) {
        const load = readSVG(art.svg).then(doc => {
            shapes.set(art, doc.children.length ? doc.children.length === 1 ? doc.children[0] : groupNode(doc.children) : null);
        }).catch(() => { shapes.set(art, null); })
            .finally(() => loading.delete(art));
        loading.set(art, load);
    }
    pending.push(loading.get(art)!);
};

// A control (including a virtual list) remains bound to live project data. Its pixels
// are only a preview in the vector document and never become the project's artwork.
const controlShape = (tree: any, n: any, row: Row): SceneNode => {
    const width = Math.max(1, n.w);
    const height = Math.max(1, n.h);
    // Static costume layers (often the full background) survive edits to other rows.
    const reusable = n.image && n.p.kind === 'image' && !n.instance && !n.styleFrom &&
        !n.skins && !n.display && !n.art.length && n.active;
    const cached = reusable && pictures.get(row);
    if (cached && cached.image === n.image && cached.shape.width === width && cached.shape.height === height) {
        return cached.shape;
    }
    const image = document.createElement('canvas');
    const ratio = Math.min(3, 2048 / Math.max(width, height));
    image.width = Math.max(1, Math.ceil(width * ratio));
    image.height = Math.max(1, Math.ceil(height * ratio));
    tree.paintLayer(image.getContext('2d'), n, n.p.kind === 'list');
    controls.set(image, row);
    const shape: SceneNode = {kind: 'raster', id: row.id, width, height, image, transform: IDENTITY, previewOnly: true};
    if (reusable) pictures.set(row, {image: n.image, shape});
    return shape;
};

export const paintDocument = (tree: any, rows: Row[], context: CanvasRenderingContext2D): Sheet => {
    const layers = new Map<string, Layer>();
    const pending: Promise<void>[] = [];
    const records = new Map(rows.map(r => [r.name, r]));
    // Hidden layers still need geometry in the Layers panel; use native visibility
    // for drawing. Only a window being edited in isolation is forcibly visible.
    for (const n of tree.nodes.values()) if (!n.p.visible) tree.revealed.add(n);
    tree.dirty = true;
    tree.step(0, context);
    const scope = tree.scope;
    const width = scope ? scope.w : tree.width;
    const height = scope ? scope.h : tree.height;
    const frame = {x: (tree.width - width) / 2, y: (tree.height - height) / 2, width, height,
        layerId: scope ? scope.p.id || scope.p.name : undefined};
    const doc: Doc = {children: [], frame, rotationCentre: mid(frame)};
    const walk = (n: any, into: SceneNode[], hidden: boolean) => {
        const row = records.get(n.instance || n.p.name);
        if (!row || !n.matrix) return;
        const p = n.p;
        const off = n !== scope && !p.visible;
        const m = matrix(n);
        const id = p.id || p.name;
        const common = {id, name: p.name, locked: !!row.paintLocked, hidden: hidden || off};
        let shape: SceneNode;
        if (row.paintGroup && n !== scope && !n.instance) {
            const children: SceneNode[] = [];
            for (const child of n.children) walk(child, children, false);
            shape = {...groupNode(children), ...common, opacity: p.opacity / 100};
        } else {
            const vector = !n.instance && sourceShape(row, pending);
            if (vector) {
                const b = boxOf(vector);
                const fit = compose(scaling(n.w / (b.width || 1), n.h / (b.height || 1)), translation(-b.x, -b.y));
                shape = {...vector, ...common, transform: compose(m, compose(fit, vector.transform)), opacity: p.opacity / 100};
            } else if (!n.instance && !row.artwork && !p.sprite && !p.text && !n.parts && !p.border &&
                p.bg !== 'transparent' && ['button', 'panel', 'canvas', 'group'].includes(p.kind)) {
                shape = {...pathNode(rectanglePath(0, 0, n.w, n.h), [{kind: 'solid', colour: p.bg}]),
                    ...common, transform: m, cornerRadius: p.radius, opacity: p.opacity / 100};
            } else if (!n.icons && p.kind === 'label' && !p.sprite && p.bg === 'transparent' && n.display &&
                (row.paintText || n.metrics?.lines?.length === 1 && n.metrics.lines[0] === n.display)) {
                const text: TextNode = {...common, kind: 'text', transform: IDENTITY, text: n.display,
                    size: p.fontSize, weight: p.bold ? 700 : 400, font: p.font, align: p.align,
                    lineHeight: (p.fontSize + p.leading) / p.fontSize, letterSpacing: p.spacing,
                    fills: [{kind: 'solid', colour: p.color}], strokes: [], opacity: p.opacity / 100};
                const b = boxOf(text);
                const x = p.align === 'center' ? n.w / 2 : p.align === 'right' ? n.w : 0;
                shape = {...text, transform: compose(m, translation(x, (n.h - b.height) / 2 - b.y))};
            } else {
                shape = {...controlShape(tree, n, row), ...common, transform: m};
            }
        }
        layers.set(id, {shape, row, live: n});
        into.push(shape);
        if (shape.kind !== 'group' || !row.paintGroup || n === scope) {
            for (const child of n.children) walk(child, into, hidden || off);
        }
    };
    for (const n of tree.root.children) walk(n, doc.children, false);
    // The preview's hit test must not pick a hidden dialog in front of the list.
    tree.revealed.clear();
    if (scope) tree.revealed.add(scope);
    tree.dirty = true;
    tree.ensure();
    return {doc, layers, pending};
};

const flatten = (nodes: SceneNode[], layers: Sheet['layers']) => {
    const items: {shape: SceneNode; parent: string; group: boolean}[] = [];
    const walk = (node: SceneNode, m: Mat, parent: string) => {
        const shape = m === IDENTITY ? node : {...node, transform: compose(m, node.transform)};
        const group = shape.kind === 'group' && !shape.clip && !layers.get(shape.id)?.row.artwork;
        items.push({shape, parent, group});
        if (group && shape.kind === 'group') {
            for (const child of shape.children) walk(child, shape.transform, shape.id);
        }
    };
    for (const node of nodes) walk(node, IDENTITY, '');
    return items;
};

export const commitDocument = (sheet: Sheet, doc: Doc, tree: any, rows: Row[], selected: string) => {
    const {layers} = sheet;
    const items = flatten(doc.children, layers);
    const keys = new Set(items.map(i => i.shape.id));
    const removed = new Set([...layers].filter(([id]) => !keys.has(id)).map(([, v]) => v.live.p.name));
    if (rows.some(r => !removed.has(r.name) && [r.template, r.instanceOf, r.styleFrom].some(k => removed.has(k)))) {
        throw new Error(t('仍有元素引用它，请先解除关联'));
    }
    let next = rows.filter(r => !removed.has(r.name));
    const names = new Map<string, string>();
    const groups = new Map<string, Rect>();
    const order: string[] = [];
    const scope = tree.scope ? tree.scope.p.name : '';
    const frame = doc.frame!;
    const schema = tree.host.schema;
    for (const {shape, parent, group} of items) {
        const before = layers.get(shape.id);
        const n = before?.live;
        const source = shape.kind === 'raster' ? controls.get(shape.image) : undefined;
        const original = before?.row ?? source;
        const isProxy = !!source;
        const b = boxOf(shape);
        let name: string = n?.p.name || '';
        if (!name) {
            const label = shape.name || (shape.kind === 'text' ? t('文字') : nodeLabel(shape));
            name = freshName(next, valid(label) ? label : t('图形'));
        } else if (shape.name && shape.name !== name && !n.instance) {
            if (!valid(shape.name) || next.some(r => r.name === shape.name)) throw new Error(t('请使用未占用的元素名'));
            next = changeName(next, name, shape.name);
            name = shape.name;
        }
        names.set(shape.id, name);
        if (group) groups.set(shape.id, b);
        if (!n?.instance || n.instance === name) order.push(name);
        const previous = next.find(r => r.name === (n?.instance || name));
        let owner = names.get(parent) || previous?.parent || (n === tree.scope ? '' : scope);
        if (!parent && previous && (removed.has(previous.parent) ||
            rows.find(r => r.name === previous.parent)?.paintGroup && previous.parent !== scope)) owner = scope;
        const base = previous || original || schema.create(group ? 'group' : shape.kind === 'text' ? 'label' : 'image', name, owner, shape.id);
        const patch: Partial<Row> = {};
        if (!n?.instance) {
            patch.parent = owner;
            if (!!base.paintLocked !== !!shape.locked) patch.paintLocked = !!shape.locked;
        }
        if (!before || !!shape.hidden !== !!before.shape.hidden) patch.visible = !shape.hidden;
        // Renaming, hiding or locking a layer must not convert a styled panel
        // to an SVG or replace a dynamic label with its current display value.
        const prior = before?.shape;
        const changed = !prior || shape !== prior && [...new Set([...Object.keys(prior), ...Object.keys(shape)])]
            .some(key => !['name', 'hidden', 'locked'].includes(key) && Reflect.get(shape, key) !== Reflect.get(prior, key));
        const oldBox = before && boxOf(before.shape);
        const bound = groups.get(parent);
        const parentChanged = owner !== previous?.parent || !!bound || oldBox &&
            (Math.abs(oldBox.x - b.x) + Math.abs(oldBox.y - b.y) + Math.abs(oldBox.width - b.width) + Math.abs(oldBox.height - b.height) > 0.001);
        if ((changed || parentChanged) && n !== tree.scope) {
            const liveParent = tree.get(owner);
            const parentMat = bound ? translation(bound.x, bound.y) : liveParent ? matrix(liveParent) : IDENTITY;
            const inverse = invert(parentMat) || IDENTITY;
            const center = apply(inverse, mid(b));
            const pos = bound ?? (liveParent ? {width: liveParent.w, height: liveParent.h} :
                {width: tree.width || frame.width, height: tree.height || frame.height});
            let width = b.width, height = b.height;
            if (isProxy && shape.kind === 'raster') {
                const a = compose(inverse, shape.transform);
                const scale = (n?.p.scale ?? base.scale ?? 100) / 100 || 1;
                width = shape.width * Math.hypot(a.a, a.b) / scale;
                height = shape.height * Math.hypot(a.c, a.d) / scale;
                patch.rotation = round(Math.atan2(a.b, a.a) * 180 / Math.PI);
            } else if (shape.kind === 'text') {
                const a = compose(inverse, shape.transform);
                const local = boxOf({...shape, transform: IDENTITY});
                width = local.width * Math.hypot(a.a, a.b);
                height = local.height * Math.hypot(a.c, a.d);
                patch.rotation = round(Math.atan2(a.b, a.a) * 180 / Math.PI);
                patch.scale = 100;
                patch.fontSize = Math.max(1, Math.round(shape.size * Math.hypot(a.c, a.d)));
            } else if (!group) {
                patch.rotation = 0;
                patch.scale = 100;
            }
            if (n && !bound && previous?.parent === owner && oldBox) {
                const old = apply(inverse, mid(oldBox));
                const key = liveParent && liveParent.p.layout !== 'free' ? 'dx' : 'x';
                const yKey = key === 'x' ? 'y' : 'dy';
                patch[key] = round(n.p[key] + center.x - old.x + (n.p.pivotX / 100 - 0.5) * (width - n.w));
                patch[yKey] = round(n.p[yKey] - center.y + old.y - (n.p.pivotY / 100 - 0.5) * (height - n.h));
            } else {
                Object.assign(patch, {x: round(center.x - pos.width / 2), y: round(pos.height / 2 - center.y),
                    anchorX: 50, anchorY: 50, pivotX: 50, pivotY: 50, dx: 0, dy: 0});
            }
            patch.width = Math.max(1, round(width));
            patch.height = Math.max(1, round(height));
        }
        if (group) {
            Object.assign(patch, {paintGroup: true, bg: 'transparent', radius: 0, opacity: (shape.opacity ?? 1) * 100});
        } else if (changed && !isProxy) {
            if (shape.kind === 'text') {
                const fill = shape.fills[0];
                const size = patch.fontSize ?? shape.size;
                Object.assign(patch, {paintText: true, font: shape.font, fontSize: size, bold: (shape.weight || 400) >= 600,
                    color: fill?.kind === 'solid' ? fill.colour : base.color, align: shape.align || 'left',
                    leading: round(((shape.lineHeight ?? 1.2) - 1) * size), spacing: shape.letterSpacing || 0, overflow: 'clip',
                    text: before?.shape.kind === 'text' && before.shape.text === shape.text ? base.text : shape.text,
                    radius: 0, opacity: (shape.opacity ?? 1) * 100});
            } else {
                const raw = {...shape, hidden: false, locked: false, opacity: 1};
                const artwork = {svg: writeSVG(documentOf(raw)).svg};
                shapes.set(artwork, raw);
                Object.assign(patch, {artwork, sprite: '', image: '', radius: 0, bg: 'transparent', imageFit: 'stretch',
                    opacity: (shape.opacity ?? 1) * 100});
            }
        }
        if (n?.instance) {
            if (Object.keys(patch).length) next = editRows(next, n, patch, tree.host.styleKeys);
        } else if (previous) {
            if (Object.entries(patch).some(([key, value]) => previous[key] !== value)) {
                next[next.indexOf(previous)] = {...previous, ...patch};
            }
        } else {
            next.push({...base, ...patch, id: shape.id, name, parent: owner});
        }
    }
    const byName = new Map(next.map(r => [r.name, r]));
    const ordered = order.map(key => byName.get(key)).filter((r): r is Row => !!r);
    const inView = new Set(ordered);
    let i = 0;
    next = next.map(r => inView.has(r) ? ordered[i++] : r);
    return {rows: next, selection: names.get(selected) || (removed.has(scope) ? '' : scope)};
};
