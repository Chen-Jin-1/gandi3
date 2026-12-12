import {parseHTML, DOMParser, Node, Element, HTMLElement, HTMLInputElement, HTMLTextAreaElement} from 'linkedom/worker';

// Extensions often create menus, parse markup, or attach CSS during construction.
// Keep those nodes in the Worker's detached document. No markup or scripts are
// copied into the host document. WebGL/2D drawing uses native OffscreenCanvas.
export const installExtensionDocument = (canvas: OffscreenCanvas): void => {
    const {document: tree} = parseHTML('<!doctype html><html><head></head><body></body></html>');
    const storage = new Map<string, string>();
    const localStorage: Storage = {
        get length() { return storage.size; },
        key: index => Array.from(storage.keys())[index] ?? null,
        getItem: key => storage.get(String(key)) ?? null,
        setItem: (key, value) => { storage.set(String(key), String(value)); },
        removeItem: key => { storage.delete(String(key)); },
        clear: () => storage.clear()
    };
    // LinkeDOM expects its own nodes during insertion. Keep a matching node for
    // each drawing surface, while drawImage still gets a native canvas.
    const nodes = new WeakMap<OffscreenCanvas, HTMLCanvasElement>();
    const asNode = <T extends Node>(child: T): T =>
        child instanceof OffscreenCanvas ? (nodes.get(child) as unknown as T) : child;
    const {insertBefore, removeChild} = Element.prototype;
    Element.prototype.insertBefore = function (child: Node, before: Node) {
        insertBefore.call(this, asNode(child), before && asNode(before));
        return child;
    };
    Element.prototype.removeChild = function (child: Node) {
        removeChild.call(this, asNode(child));
        return child;
    };
    const decorate = (surface: OffscreenCanvas): OffscreenCanvas => {
        const node = tree.createElement('canvas');
        nodes.set(surface, node);
        Object.defineProperties(surface, {
            parentElement: {get: () => node.parentElement},
            parentNode: {get: () => node.parentNode}
        });
        return Object.assign(surface, {
            style: node.style,
            remove: () => node.remove(),
            getBoundingClientRect: () => {
                const el = surface as OffscreenCanvas & {clientWidth?: number; clientHeight?: number};
                return new DOMRect(0, 0, el.clientWidth || surface.width, el.clientHeight || surface.height);
            }
        });
    };
    tree.body.appendChild(nodes.get(decorate(canvas))!);
    Object.defineProperty(HTMLCanvasElement, Symbol.hasInstance, {value: (input: unknown) => input === canvas});
    const styled = canvas as OffscreenCanvas & {style: CSSStyleDeclaration};
    styled.style.width = (styled.width || 480) + 'px';
    styled.style.height = (styled.height || 360) + 'px';
    const createElement = (tag: string) => {
        if (tag === 'canvas') return decorate(new OffscreenCanvas(300, 150));
        if (tag === 'a') {
            const anchor = new URL(location.href);
            return Object.assign(anchor, {setAttribute: (key: string, value: string) => {
                if (key === 'href') anchor.href = new URL(value, location.href).href;
            }});
        }
        return tree.createElement(tag);
    };
    Object.assign(document, {
        createElement, cookie: '', activeElement: null, body: tree.body, head: tree.head,
        documentElement: tree.documentElement, location: self.location,
        defaultView: self, readyState: 'complete',
        createElementNS: tree.createElementNS.bind(tree),
        createTextNode: tree.createTextNode.bind(tree),
        createDocumentFragment: tree.createDocumentFragment.bind(tree),
        getElementById: tree.getElementById.bind(tree),
        getElementsByTagName: tree.getElementsByTagName.bind(tree),
        getElementsByClassName: tree.getElementsByClassName.bind(tree),
        querySelector: tree.querySelector.bind(tree),
        querySelectorAll: tree.querySelectorAll.bind(tree)
    });
    Object.assign(self, {
        DOMParser, Node, Element, HTMLElement, HTMLInputElement, HTMLTextAreaElement,
        MutationObserver: tree.defaultView!.MutationObserver, localStorage,
        sessionStorage: localStorage, getComputedStyle: (node: HTMLElement) => node.style
    });
};
