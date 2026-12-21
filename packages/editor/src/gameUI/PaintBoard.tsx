import React, {useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import CostumeEditor from '@/paint2/ui/CostumeEditor';
import {type Editor} from '@/paint2/ui/useEditor';
import {type Doc} from '@/paint2/model/doc';
import {toDocument} from '@/paint2/render/viewport';
import {t} from '@/i18n';
import {paintDocument, commitDocument, type Sheet} from './paintDocument';
import {type Row} from './model';

type Props = {
    rows: Row[]; tree: any; selection: string;
    select: (name: string) => void; commit: (rows: Row[], selected: string) => void;
    open: (name: string) => void; sample: (index: number) => void;
    undo: (redo?: boolean) => void; canUndo: boolean; canRedo: boolean;
    layers: HTMLElement | null; design: HTMLElement | null;
    drop: (index: number, x: number, y: number) => void; error: (message: string) => void;
};
type Link = {current: Editor | null};

// Native paint owns pointer gestures, selection, pen paths and text composition.
// Only completed edits update the VM layout. Never feed intermediate drag frames
// back through layout or they would reset the active paint gesture.
const Sync = ({editor, link, sheet, props}: {editor: Editor; link: Link; sheet: Sheet; props: Props}) => {
    link.current = editor;
    const sync = useRef<{doc: Doc; sheet: Sheet; name: string} | null>(null);
    useLayoutEffect(() => {
        const before = sync.current;
        if (editor.dragging || editor.editing || editor.pen || editor.bitmap) return;
        const selected = editor.selection;
        if (before && editor.doc !== before.doc && editor.doc !== sheet.doc) {
            try {
                const result = commitDocument(before.sheet, editor.doc, props.tree, props.rows, selected[0]);
                sync.current = {doc: editor.doc, sheet, name: result.selection};
                props.commit(result.rows, result.selection);
            } catch (e) {
                props.error(e instanceof Error ? e.message : t('无法保存图形'));
                editor.syncSheet(sheet.doc);
                sync.current = {doc: sheet.doc, sheet, name: props.selection};
            }
            return;
        }
        if (!before || before.sheet !== sheet || before.name !== props.selection) {
            if (editor.doc !== sheet.doc) editor.syncSheet(sheet.doc);
            const active = props.tree.get(props.selection)?.p;
            const id = active && (active.id || active.name);
            if (id && sheet.layers.has(id)) {
                if (!selected.includes(id)) editor.setSelection([id]);
            } else if (selected.length) editor.setSelection([]);
            sync.current = {doc: sheet.doc, sheet, name: props.selection};
        } else {
            const item = sheet.layers.get(selected[0]);
            const name = item?.live.p.name || '';
            if (name !== before.name) {
                before.name = name;
                props.select(name);
            }
        }
    }, [editor.doc, editor.selection, editor.dragging, editor.editing, editor.pen, editor.bitmap, props.selection, sheet]);
    return null;
};

export const PaintBoard = (props: Props) => {
    const {tree, rows} = props;
    const link = useRef<Editor | null>(null);
    const [tick, update] = useState(0);
    const context = useMemo(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        return canvas.getContext('2d')!;
    }, []);
    const sheet = useMemo(() => paintDocument(tree, rows, context), [tree, rows, tick, context]);
    useLayoutEffect(() => {
        let live = true;
        const refresh = () => { if (live) update(v => v + 1); };
        if (sheet.pending.length) void Promise.all(sheet.pending).then(refresh);
        const frame = tree.waitingForImage ? requestAnimationFrame(refresh) : 0;
        return () => { live = false; cancelAnimationFrame(frame); };
    }, [sheet, tree]);
    const point = (e: React.MouseEvent) => {
        const canvas = (e.target as Element).closest('.p2-canvas');
        if (!canvas || !link.current) return null;
        const box = canvas.getBoundingClientRect();
        return toDocument(link.current.view, {x: e.clientX - box.left, y: e.clientY - box.top});
    };
    return <div className="gui-paint" onPointerDownCapture={e => {
        const p = point(e);
        if (!p || link.current?.tool !== 'select') return;
        const hit = tree.pick(p.x, p.y, true);
        props.sample(hit?.virtual?.index ?? 0);
    }} onDoubleClickCapture={e => {
        const p = point(e);
        if (!p || link.current?.tool !== 'select') return;
        const hit = tree.pick(p.x, p.y, true);
        if (hit?.virtual || hit?.definition) {
            const name = hit.definition || hit.virtual.owner.p.template;
            if (name) {
                e.stopPropagation();
                props.open(name);
            }
        }
    }} onDragOverCapture={e => {
        if (e.dataTransfer.types.includes('application/x-gandi-costume')) e.preventDefault();
    }} onDropCapture={e => {
        const value = e.dataTransfer.getData('application/x-gandi-costume');
        const p = point(e);
        if (value && p) {
            e.preventDefault();
            e.stopPropagation();
            props.drop(Number(value), p.x, p.y);
        }
    }}>
        <CostumeEditor targetId={null} index={0} compactTools={false} inspectorPin={null}
            onSelectionChange={() => {}} studio={{
                initial: sheet.doc, undo: props.undo, canUndo: props.canUndo, canRedo: props.canRedo,
                render: (editor, layers, design) => <>
                    <Sync editor={editor} link={link} props={props} sheet={sheet} />
                    {props.layers && createPortal(layers, props.layers)}
                    {props.design && createPortal(design, props.design)}
                </>
            }} />
    </div>;
};
