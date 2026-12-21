import React, {useLayoutEffect, useRef, useState} from 'react';
import {LuMaximize, LuMinus, LuPlus} from 'react-icons/lu';
import {t} from '@/i18n';

type Props = {
    host: any; tree: any; node: any; mode: string; replay: number; scope: string;
    select: (name: string) => void; onTick: () => void;
};

const viewOf = (tree: any) => tree.view ?? {x: 0, y: 0, width: tree.width, height: tree.height};
export const Board = ({host, tree, node, mode, replay, scope, select, onTick}: Props) => {
    const canvas = useRef<HTMLCanvasElement>(null);
    const [zoom, setZoom] = useState(1);
    const [scale, setScale] = useState(1);
    const previous = useRef(0);
    const inspect = mode === 'inspect';
    const editing = mode === 'design';
    const scoped = !!scope && !inspect;

    useLayoutEffect(() => { setZoom(1); }, [scope, inspect]);
    useLayoutEffect(() => {
        const el = canvas.current!;
        const area = el.parentElement!;
        const ctx = el.getContext('2d')!;
        let frame = 0;
        let last = 0;
        let stamp = 0;
        const play = previous.current !== replay;
        previous.current = replay;
        if (editing) {
            tree.revealed.clear();
            if (tree.scope) tree.revealed.add(tree.scope);
            for (let n = node; n && n !== tree.root; n = n.parent) tree.revealed.add(n);
            tree.dirty = true;
            if (play && node) tree.appear(node);
        }
        if (mode === 'play') {
            for (const n of tree.nodes.values()) if (n.p.duration > 0) tree.appear(n);
        }
        const render = (now: number) => {
            cancelAnimationFrame(frame);
            if (inspect) {
                const surface = host.ctx?.canvas;
                ctx.clearRect(0, 0, el.width, el.height);
                if (surface && tree === host.current) ctx.drawImage(surface, 0, 0, el.width, el.height);
                if (now - stamp > 150) {
                    onTick();
                    stamp = now;
                }
            } else {
                tree.repaint = true;
                tree.step(last ? now - last : 0, ctx);
            }
            last = now;
            if (mode !== 'play' && node?.onStage && !node.tracks.size) {
                const v = viewOf(tree);
                ctx.save();
                ctx.scale(el.width / v.width, el.height / v.height);
                ctx.translate(-v.x, -v.y);
                ctx.transform(...node.matrix as [number, number, number, number, number, number]);
                const px = v.width / el.width * devicePixelRatio * 100 / Math.max(1, Math.abs(node.p.scale));
                ctx.lineWidth = 1.5 * px;
                ctx.strokeStyle = '#9374ff';
                ctx.strokeRect(0, 0, node.w, node.h);
                ctx.fillStyle = '#fff';
                for (const x of [0, node.w]) for (const y of [0, node.h]) {
                    ctx.fillRect(x - 3 * px, y - 3 * px, 6 * px, 6 * px);
                    ctx.strokeRect(x - 3 * px, y - 3 * px, 6 * px, 6 * px);
                }
                ctx.restore();
            }
            if (!editing || tree.waitingForImage || node?.tracks.size) frame = requestAnimationFrame(render);
        };
        const resize = () => {
            cancelAnimationFrame(frame);
            if (!area.clientWidth || !area.clientHeight) {
                last = 0;
                return;
            }
            const root = tree.scope;
            const w = Math.max(1, area.clientWidth - 32);
            const h = Math.max(1, area.clientHeight - 32);
            let width = tree.width;
            let height = tree.height;
            if (root) {
                width = Math.max(40, root.p.width * 1.35);
                height = Math.max(40, root.p.height * 1.35);
            }
            const k = Math.min(w / width, h / height) * zoom;
            if (!inspect) {
                width = scoped ? w / k : width / zoom;
                height = scoped ? h / k : height / zoom;
                tree.view = {x: (tree.width - width) / 2, y: (tree.height - height) / 2, width, height};
            }
            const cssW = scoped ? w : Math.min(w, h * tree.width / tree.height);
            const cssH = scoped ? h : cssW * tree.height / tree.width;
            const dpr = Math.min(devicePixelRatio, 4096 / Math.max(cssW, cssH));
            el.style.width = cssW + 'px';
            el.style.height = cssH + 'px';
            el.width = Math.max(1, Math.round(cssW * dpr));
            el.height = Math.max(1, Math.round(cssH * dpr));
            setScale(k);
            render(performance.now());
        };
        const observer = new ResizeObserver(resize);
        observer.observe(area);
        resize();
        return () => { observer.disconnect(); cancelAnimationFrame(frame); };
    }, [tree, node, mode, host, zoom, replay]);

    const xy = (event: React.PointerEvent | React.WheelEvent | React.MouseEvent) => {
        const r = canvas.current!.getBoundingClientRect();
        const v = viewOf(tree);
        return {x: v.x + (event.clientX - r.left) * v.width / r.width,
            y: v.y + (event.clientY - r.top) * v.height / r.height};
    };
    const pointer = (event: React.PointerEvent<HTMLCanvasElement>, action: string) => {
        const {x, y} = xy(event);
        if (action === 'down') event.currentTarget.setPointerCapture(event.pointerId);
        if (mode === 'play') tree.pointer(action, x, y);
        if (inspect && action === 'down') {
            const hit = tree.pick(x, y, true);
            select((hit?.virtual?.owner ?? hit)?.p.name || '');
        }
    };
    return <div className={'gui-surface' + (scoped ? ' scoped' : '')}>
        <canvas ref={canvas} tabIndex={-1}
            onPointerDown={e => pointer(e, 'down')} onPointerMove={e => pointer(e, 'move')}
            onPointerUp={e => pointer(e, 'up')} onPointerCancel={e => pointer(e, 'cancel')}
            onWheel={e => {
                if (mode === 'play') tree.wheel(xy(e).x, xy(e).y, e.deltaY);
            }} />
        {!tree.nodes.size && <p>{t('从左侧新建界面或组件，也可以直接添加元素')}</p>}
        {!inspect && <div className="gui-zoom">
            <button title={t('缩小')} onClick={() => setZoom(v => Math.max(0.25, v / 1.25))}><LuMinus /></button>
            <button title={t('适应画布')} onClick={() => setZoom(1)}>{Math.round(scale * 100)}% <LuMaximize /></button>
            <button title={t('放大')} onClick={() => setZoom(v => Math.min(8, v * 1.25))}><LuPlus /></button>
        </div>}
    </div>;
};
