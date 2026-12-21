import {useEffect, useState} from 'react';
import {type Doc, docBounds} from '@/paint2/model/doc';
import {translation} from '@/paint2/model/geom';
import {engine, targetById} from '@/vm/engine';
import {bindingOf, compileCostume} from './costume';

type Size = {width: number; height: number};
export type PreviewHints = {sizes: Map<string, Size>; pages: Map<string, string[]>};
type Frame = {original: Doc; doc?: Doc; error?: string; hints: PreviewHints};

const inspect = (root: any): PreviewHints => {
    const sizes = new Map<string, Size>();
    const pages = new Map<string, string[]>();
    for (const [name, n] of root.partsByName) {
        if (!n.onStage || !n.repeated?.size) continue;
        if (n.binding.select) pages.set(n.binding.select, [...n.repeated.keys()]);
        const {layout, gap, padding, columns, kind, fit} = n.p;
        if (!['column', 'row', 'grid'].includes(layout) || fit !== 'fixed') continue;
        const items = n.visible.filter((child: any) => !child.p.floating);
        if (!items.length) continue;
        const widest = Math.max(...items.map((child: any) => child.w));
        const width = layout === 'grid' ? columns * widest + (columns - 1) * gap :
            layout === 'row' ? Math.max(...items.map((c: any) => c.slotX + c.w)) : widest;
        const height = Math.max(...items.map((c: any) => c.slotY + c.h));
        const w = Math.max(n.w, width + 2 * padding);
        const h = kind === 'scroll' ? n.h : Math.max(n.h, height + 2 * padding);
        if (w > n.w + 0.5 || h > n.h + 0.5) sizes.set(name, {width: Math.ceil(w), height: Math.ceil(h)});
    }
    return {sizes, pages};
};

// 在隔离的预览树里使用舞台的排版和渲染器。选区、撤销和 SVG 保存始终使用原始图层。
export const useDataPreview = (doc: Doc, targetId: string | null, enabled: boolean, page?: [string, string]) => {
    const [frame, setFrame] = useState<Frame>();
    useEffect(() => {
        if (!enabled || !targetId || !doc.costumeUI) return;
        const layers = Object.keys(doc.costumeUI.layers).map(id => bindingOf(doc, id));
        const active = layers.some(layer => layer.kind || layer.binding);
        const isTemplate = !layers.some(layer => layer.binding?.source && layer.binding.source !== 'item');
        const rt = engine.vm.runtime as any;
        const owner = active && targetById(targetId);
        const stage = rt.getEditingStage();
        if (!owner || !stage || !rt.gameUI?.previewCostume) {
            setFrame(undefined);
            return;
        }
        let timer: number;
        const start = window.setTimeout(() => {
            const rect = docBounds(doc);
            if (!rect) return;
            const {ui, root} = rt.gameUI.previewCostume(stage, owner, compileCostume(doc));
            if (!root) return;
            // 切换分类仅覆盖这棵预览树的读取结果，不改作品变量或克隆体状态。
            if (page) {
                const variable = ui.variable.bind(ui);
                const source = variable(page[0], '', owner);
                const local = {type: '', value: page[1]};
                ui.variable = (...args: unknown[]) => {
                    const v = variable(...args);
                    return source && v === source ? local : v;
                };
            }
            const measure = document.createElement('canvas');
            measure.width = measure.height = 1;
            const ctx = measure.getContext('2d');
            let lastError = '';
            const draw = () => {
                const changed = ui.step(0, ctx);
                const errors = [...ui.bindings].filter(n => n.bindingError && !(isTemplate &&
                    (!n.binding.source || n.binding.source === 'item')));
                const error = [...new Set(errors.map(n => (n.origin || n.p.name) + ' · ' + n.bindingError))].slice(0, 4).join('\n');
                if (changed || error !== lastError) {
                    lastError = error;
                    const image = document.createElement('canvas');
                    const ratio = Math.min(3, 3072 / Math.max(root.w, root.h, 1));
                    image.width = Math.max(1, Math.ceil(root.w * ratio));
                    image.height = Math.max(1, Math.ceil(root.h * ratio));
                    ui.paintLayer(image.getContext('2d'), root, true);
                    setFrame({original: doc, error, hints: inspect(root), doc: {...doc, children: [{
                        kind: 'raster', id: '@preview', image, previewOnly: true,
                        width: rect.width, height: rect.height, transform: translation(rect.x, rect.y)
                    }]}});
                }
                timer = window.setTimeout(draw, ui.waitingForImage ? 48 : 180);
            };
            draw();
        }, 45);
        return () => { window.clearTimeout(start); window.clearTimeout(timer); };
    }, [doc, enabled, targetId, page]);
    // 仅修改属性时保留上一帧，避免连续输入或拖滑杆时预览与原图、分类选择器反复切换。
    return enabled && doc.costumeUI && frame?.original.children === doc.children ? frame : undefined;
};
