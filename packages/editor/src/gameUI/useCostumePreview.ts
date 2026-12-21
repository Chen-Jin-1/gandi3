import {useEffect, useMemo, useState} from 'react';
import {type Doc, type SceneNode} from '@/paint2/model/doc';
import {targetById, engine} from '@/vm/engine';
import {bindingOf, layerKind} from './costume';

// Draw resolved labels without replacing the editable template. Double-click
// always edits the original text, including tokens that resolve to empty strings.
export const useCostumePreview = (doc: Doc, targetId: string | null, editing: string | null) => {
    const [revision, redraw] = useState(0);
    const target = doc.costumeUI && targetId ? targetById(targetId) : null;
    const labels = useMemo(() => {
        const list = new Map<string, string>();
        if (!target) return list;
        const visit = (n: SceneNode) => {
            if (n.kind === 'group' && !n.clip) n.children.forEach(visit);
            if (n.kind !== 'text' || !n.text.includes('{')) return;
            const kind = bindingOf(doc, n.id).kind || layerKind(n);
            if (kind === 'label' || kind === 'button' || kind === 'input') list.set(n.id, n.text);
        };
        doc.children.forEach(visit);
        return list;
    }, [doc, target]);
    const values = useMemo(() => {
        const read = () => {
            const variables = new Map<string, string>();
            const stage = engine.vm.runtime.getEditingStage();
            for (const owner of [stage, target]) {
                for (const v of Object.values(owner?.variables ?? {}) as any[]) {
                    if (!v.type) variables.set(v.name, String(v.value));
                }
            }
            return [...labels.values()].map(text => text.replace(/\{([^{}]+)\}/g,
                (token, key) => variables.get(key) ?? token));
        };
        return labels.size ? {read, last: read()} : null;
    }, [labels, target]);
    useEffect(() => {
        if (!values) return;
        const timer = window.setInterval(() => {
            const next = values.read();
            if (values.last.some((text, i) => text !== next[i])) {
                values.last = next;
                redraw(v => v + 1);
            }
        }, 160);
        return () => window.clearInterval(timer);
    }, [values]);
    return useMemo(() => {
        if (!values) return doc;
        let i = 0;
        const visit = (node: SceneNode): SceneNode => {
            if (node.kind === 'group' && !node.clip) return {...node, children: node.children.map(visit)};
            if (node.kind !== 'text' || !labels.has(node.id)) return node;
            const text = values.last[i++];
            return node.id === editing || node.text === text ? node : {...node, text};
        };
        return {...doc, children: doc.children.map(visit)};
    }, [doc, editing, labels, values, revision]);
};
