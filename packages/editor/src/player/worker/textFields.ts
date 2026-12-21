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
    const ui = () => (runtime as any).gameUI;
    let editing = '';
    let editToken = 0;
    const focus = (node: Field | null) => Object.assign(document, {activeElement: node});
    const collect = () => {
        const items: TextField[] = [];
        elements.clear();
        // Built-in game UI runs without the detached DOM used by external extensions.
        const inputs = document.querySelectorAll?.<Field>('input.WitCatInput,textarea.WitCatInput') ?? [];
        for (const el of inputs) {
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
        const field = ui()?.field;
        if (field) {
            if (editing !== field.ref) editToken = ++serial;
            items.push({token: editToken, multiline: false, focused: true, value: field.value,
                placeholder: '', left: field.x * 100, top: field.y * 100, width: field.width * 100, height: 0,
                selection: field.selection,
                color: 'transparent', fontSize: 16, opacity: 0});
        }
        editing = field?.ref ?? '';
        const current = JSON.stringify(items);
        if (previous === current) return;
        previous = current;
        send({type: 'fields', items});
    };
    runtime.on('AFTER_EXECUTE', collect);
    return (msg: Extract<Command, {type: 'edit'}>) => {
        const field = ui()?.field;
        if (field && editing === field.ref && msg.token === editToken) {
            if (typeof msg.value !== 'string' || msg.value.length > 8192) return;
            if (msg.revision !== field.selection.revision && msg.event !== 'blur') return;
            if (msg.event !== 'blur') field.update(msg.value, msg.start, msg.end, !msg.composing);
            if (msg.event === 'blur') field.blur();
            if (msg.event === 'keydown' && (msg.code === 'Enter' || msg.code === 'Escape')) ui().key(msg.code);
            return;
        }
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
