// 普通输入法留在浏览器里处理。只有提交后的字符串写入作品，候选期间保留选区。
interface Field {
    ref: string;
    value: string;
    x: number;
    y: number;
    width: number;
    selection: {start: number; end: number; backwards: boolean};
    select?: (selection: Field['selection']) => void;
    blur(): void;
    update(value: string, start: number, end: number, commit: boolean): void;
}

export const installField = (canvas: HTMLCanvasElement, runtime: any) => {
    const doc = canvas.ownerDocument;
    let dispose = () => {};
    const edit = (field: Field | null) => {
        dispose();
        if (!field) return;
        const input = doc.createElement('input');
        input.setAttribute('aria-label', runtime.gameUI.current?.focus?.p.name ?? field.ref);
        input.value = field.value;
        input.autocomplete = 'off';
        input.maxLength = 8192;
        const rect = canvas.getBoundingClientRect();
        Object.assign(input.style, {
            position: 'fixed', left: rect.left + rect.width * field.x + 'px',
            top: rect.top + rect.height * field.y + 'px', opacity: '0',
            // 极窄的输入框会使 Chromium 把中文组合范围误判为从第一个字符开始。
            width: Math.max(96, rect.width * field.width) + 'px', padding: '0', border: '0',
            height: '20px', fontSize: '16px', pointerEvents: 'none'
        });
        doc.body.appendChild(input);
        let composing = false;
        const update = () => field.update(input.value, input.selectionStart ?? 0,
            input.selectionEnd ?? 0, !composing);
        input.addEventListener('compositionstart', () => { composing = true; });
        input.addEventListener('compositionend', () => { composing = false; update(); });
        input.oninput = update;
        input.onselect = update;
        input.addEventListener('selectionchange', update);
        input.onkeyup = update;
        input.onkeydown = event => {
            event.stopPropagation();
            if (event.isComposing || composing || event.keyCode === 229) return;
            if (['Tab', 'Enter', 'Escape'].includes(event.key)) {
                event.preventDefault();
                runtime.gameUI.key(event.key, event.shiftKey);
            }
        };
        input.onblur = () => field.blur();
        dispose = () => {
            delete field.select;
            input.onblur = null;
            input.remove();
        };
        input.focus({preventScroll: true});
        field.select = ({start, end, backwards}) => {
            if (!composing) input.setSelectionRange(start, end, backwards ? 'backward' : 'forward');
        };
        field.select(field.selection);
    };
    runtime.on('GANDI_UI_EDIT', edit);
    return () => {
        runtime.off('GANDI_UI_EDIT', edit);
        runtime.gameUI?.blur();
        dispose();
    };
};
