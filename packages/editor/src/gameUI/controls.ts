import {engine} from '@/vm/engine';
import {BUILTIN} from '@/extensions/catalogue';
import {install} from '@/extensions/library';
import {t} from '@/i18n';
import {docBounds, pathNode, solid, type Doc} from '@/paint2/model/doc';
import {rectanglePath} from '@/paint2/model/path';
import {layerNames, type Binding} from './costume';

export const ensureGameUI = async () => {
    if (!engine.vm.extensionManager.isExtensionLoaded('gandiUI')) {
        await install(BUILTIN.find(e => e.id === 'gandiUI')!);
    }
};

// 快捷添加仍创建普通矢量图层，位置、轮廓和绑定作为同一次编辑撤销。
export const createControl = (doc: Doc, kind: string, title: string) => {
    const styles: Record<string, [number, number, string, Binding]> = {
        button: [136, 40, '#435cca', {text: title, ripple: true, fontSize: 15, bold: true}],
        input: [196, 38, '#263249', {text: t('请输入'), padding: 10, fontSize: 14}],
        slider: [176, 24, '#354462', {controlOnly: true, trackHeight: 5, thumbSize: 16, accent: '#7298ff'}],
        toggle: [48, 26, '#354462', {controlOnly: true, value: 1, accent: '#547cf7'}],
        group: [184, 184, '#24324a', {layout: 'column', padding: 8}],
        scroll: [288, 184, '#172237', {layout: 'column', padding: 8, clip: true, inertia: true}]
    };
    const [w, h, colour, style] = styles[kind];
    const box = docBounds(doc);
    const k = doc.bitmapResolution || 1;
    const beside = box && box.width < box.height * 1.6 && (kind === 'group' || kind === 'scroll');
    const x = box ? box.x + (beside ? box.width + 12 * k : (box.width - w * k) / 2) : doc.rotationCentre.x - w * k / 2;
    const y = box ? box.y + (beside ? 0 : box.height + 10 * k) : doc.rotationCentre.y - h * k / 2;
    const taken = new Set(layerNames(doc).values());
    let name = title;
    for (let i = 2; taken.has(name); i++) name = title + i;
    const shape = {...pathNode(rectanglePath(x, y, w * k, h * k), [solid(colour)]), name, cornerRadius: 8 * k};
    const ui = doc.costumeUI ?? {layers: {}, manual: false};
    const next = {...doc, children: [...doc.children, shape], costumeUI: {
        ...ui, layers: {...ui.layers, [shape.id]: {kind, ...style}}
    }};
    return {doc: next, id: shape.id};
};
