import type {PlayerHandle} from '../types';
import type {Command, Send, TextField} from './protocol';

type Field = HTMLInputElement | HTMLTextAreaElement;

// Only text controls cross the boundary, identified by a per-Worker token.
// A response for a deleted input cannot edit a replacement with the same id.
export const textFields = (runtime: PlayerHandle['vm']['runtime'], send: Send) => {
    const tokens = new WeakMap<Field, number>();
    const elements = new Map<number, Field>();
    let serial = 0;
    let previous = '';
    const focus = (node: Field | null) => Object.assign(document, {activeElement: node});
    const collect = () => {
        const items: TextField[] = [];
        elements.clear();
        for (const el of document.querySelectorAll<Field>('input.WitCatInput,textarea.WitCatInput')) {
            if (items.length === 32) break;
            if (!tokens.has(el)) {
                tokens.set(el, ++serial);
                el.focus = () => { focus(el); };
                el.blur = () => { if (document.activeElement === el) focus(null); };
                el.setSelectionRange = (start, end) => {
                    el.selectionStart = start;
                    el.selectionEnd = end;
                };
            }
            const token = tokens.get(el)!;
            elements.set(token, el);
            const style = el.style;
            items.push({
                token, multiline: el.tagName === 'TEXTAREA', focused: document.activeElement === el,
                value: el.value.slice(0, 8192), placeholder: (el.placeholder ?? '').slice(0, 512),
                left: parseFloat(style.left), top: parseFloat(style.top),
                width: parseFloat(style.width), height: parseFloat(style.height),
                fontSize: parseFloat(style.fontSize), color: style.color, opacity: parseFloat(style.opacity)
            });
        }
        const current = JSON.stringify(items);
        if (previous === current) return;
        previous = current;
        send({type: 'fields', items});
    };
    runtime.on('AFTER_EXECUTE', collect);
    return (msg: Extract<Command, {type: 'edit'}>) => {
        const node = elements.get(msg.token);
        if (!node || typeof msg.value !== 'string' || msg.value.length > 8192) return;
        node.value = msg.value;
        node.setSelectionRange(msg.start, msg.end);
        focus(msg.focused ? node : null);
        if (msg.event === 'keydown' || msg.event === 'keyup') {
            document.dispatchEvent({type: msg.event, target: node, code: msg.code} as unknown as Event);
        }
    };
};
