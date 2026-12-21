import type {Monitor, Pointer, Post, TextField, Update} from './worker/protocol';
import './player.css';

export const workerStage = (host: HTMLElement, post: Post, signal: AbortSignal) => {
    const stage = document.createElement('div');
    const canvas = document.createElement('canvas');
    const overlay = document.createElement('div');
    stage.className = 'gandi3-player-stage';
    canvas.className = 'stage-canvas';
    canvas.style.width = canvas.style.height = '100%';
    overlay.className = 'stage-overlay is-scaled';
    stage.append(canvas, overlay);
    host.classList.add('gandi3-player');
    host.replaceChildren(stage);
    let width = 480;
    let height = 360;
    const fit = (): void => {
        const scale = Math.min(host.clientWidth / width, host.clientHeight / height) || 1;
        const w = Math.max(1, Math.floor(width * scale));
        const h = Math.max(1, Math.floor(height * scale));
        stage.style.width = w + 'px';
        stage.style.height = h + 'px';
        overlay.style.width = width + 'px';
        overlay.style.height = height + 'px';
        overlay.style.transform = 'scale(' + scale + ')';
        post({type: 'resize', width: w, height: h, dpr: devicePixelRatio});
    };
    const observer = new ResizeObserver(fit);
    observer.observe(host);
    fit();

    const panels = new Map<number, HTMLElement>();
    const renderMonitor = (item: Monitor): void => {
        let panel = panels.get(item.token);
        if (!panel) {
            panel = document.createElement('div');
            panel.className = 'release-monitor';
            panel.append(document.createElement('span'), document.createElement('output'));
            overlay.append(panel);
            panels.set(item.token, panel);
        }
        panel.style.left = item.x + 'px';
        panel.style.top = item.y + 'px';
        const label = panel.querySelector('span')!;
        const output = panel.querySelector('output')!;
        label.textContent = item.large ? '' : item.label;
        output.style.fontSize = item.large ? '18px' : '12px';
        if (Array.isArray(item.value)) {
            if (!item.list) return;
            const {first, length} = item.list;
            const token = item.token;
            panel.style.width = item.width + 'px';
            panel.style.height = item.height + 'px';
            panel.classList.add('is-list');
            let content = output.querySelector('div');
            if (!content) {
                content = document.createElement('div');
                output.replaceChildren(content);
                output.onscroll = () => post({type: 'scroll', token, first: Math.floor(output.scrollTop / 16)});
            }
            content.style.height = length * 16 + 'px';
            content.style.paddingTop = first * 16 + 'px';
            content.textContent = item.value.map((row, i) =>
                (first + i + 1) + '   ' + row.replace(/[\r\n]/g, ' ')).join('\n');
        } else {
            output.textContent = item.value;
        }
        let range = panel.querySelector('input');
        if (!item.slider) {
            range?.remove();
            return;
        }
        if (!range) {
            range = document.createElement('input');
            range.type = 'range';
            const token = item.token;
            range.oninput = () => post({type: 'slider', token, value: range!.valueAsNumber});
            panel.append(range);
        }
        range.setAttribute('aria-label', item.label);
        range.min = String(item.slider.min);
        range.max = String(item.slider.max);
        range.step = String(item.slider.step);
        range.value = String(item.value);
    };
    const ask = (question: string | null, token: number): void => {
        stage.querySelector('form')?.remove();
        if (question === null) return;
        const form = document.createElement('form');
        form.className = 'release-question';
        const input = document.createElement('input');
        input.maxLength = 8192;
        input.setAttribute('aria-label', question || 'Answer');
        const submit = document.createElement('button');
        submit.type = 'submit';
        submit.textContent = '✓';
        form.append(question, input, submit);
        form.onsubmit = event => {
            event.preventDefault();
            post({type: 'answer', token, value: input.value});
            form.remove();
        };
        stage.append(form);
        input.focus({preventScroll: true});
    };
    const fields = new Map<number, HTMLInputElement | HTMLTextAreaElement>();
    const renderFields = (items: TextField[]) => {
        for (const [token, node] of fields) {
            if (items.some(item => item.token === token)) continue;
            fields.delete(token);
            node.remove();
        }
        const percent = (n: number) => Math.min(100, Math.max(0, n || 0)) + '%';
        for (const item of items) {
            const {token} = item;
            let field = fields.get(token);
            if (!field) {
                const node = item.multiline ? document.createElement('textarea') : document.createElement('input');
                fields.set(token, node);
                node.autocomplete = 'off';
                node.maxLength = 8192;
                node.style.cssText = 'position:absolute;pointer-events:auto;resize:none;border:0;background:transparent';
                if (item.selection) {
                    node.style.cssText += ';pointer-events:none;min-width:96px;height:20px;padding:0';
                }
                let composing = false;
                const edit = (event: Event) => {
                    if (event.type === 'compositionstart') composing = true;
                    if (event.type === 'compositionend') composing = false;
                    if (item.selection && event.type === 'focus') return;
                    const ime = composing || (event instanceof KeyboardEvent && (event.isComposing || event.keyCode === 229));
                    if (event instanceof KeyboardEvent && event.code === 'Enter' && !ime) event.preventDefault();
                    post({type: 'edit', token, event: event.type, focused: node === document.activeElement,
                        value: node.value, start: node.selectionStart ?? 0, end: node.selectionEnd ?? 0,
                        composing: ime, revision: Number(node.dataset.selectionRevision),
                        code: event instanceof KeyboardEvent && !ime ? event.code : undefined});
                };
                if (item.selection) {
                    for (const name of ['compositionstart', 'compositionend', 'selectionchange']) node.addEventListener(name, edit);
                }
                for (const name of ['focus', 'blur', 'input', 'keydown', 'keyup', 'select']) {
                    node.addEventListener(name, edit);
                }
                overlay.appendChild(node);
                field = node;
            }
            field.placeholder = item.placeholder;
            // 输入中的 DOM 比 Worker 回传的帧更新，不能用旧帧覆盖候选串或选区。
            if ((!item.selection || field !== document.activeElement) && field.value !== item.value) field.value = item.value;
            Object.assign(field.style, {
                left: percent(item.left), top: percent(item.top), width: percent(item.width), height: item.selection ? '20px' : percent(item.height),
                color: item.color, fontSize: Math.max(1, Math.min(256, item.fontSize || 14)) + 'px',
                opacity: Number.isFinite(item.opacity) ? item.opacity : 1
            });
            if (item.focused && document.activeElement !== field) field.focus({preventScroll: true});
            if (item.selection && field.dataset.selectionRevision !== String(item.selection.revision)) {
                const {start, end, backwards, revision} = item.selection;
                field.dataset.selectionRevision = String(revision);
                field.setSelectionRange(start, end, backwards ? 'backward' : 'forward');
            }
            if (!item.focused && document.activeElement === field) field.blur();
        }
    };
    const key = (event: KeyboardEvent): void => {
        const down = event.type === 'keydown';
        if (down && (event.target !== document && event.target !== document.body)) return;
        if (down && (event.ctrlKey || event.metaKey || event.altKey)) return;
        if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.code) && down) {
            event.preventDefault();
        }
        post({type: 'key', key: event.key, down, code: event.code, keyCode: event.keyCode});
    };
    document.addEventListener('keydown', key, {signal});
    document.addEventListener('keyup', key, {signal});
    const visibility = (): void => post({type: 'visibility', hidden: document.hidden});
    document.addEventListener('visibilitychange', visibility, {signal});
    visibility();

    let frame = 0;
    let move: Pointer | undefined;
    const flush = (): void => {
        if (move) post(move);
        move = undefined;
        frame = 0;
    };
    const blur = (): void => {
        cancelAnimationFrame(frame);
        frame = 0;
        move = undefined;
        post({type: 'blur'});
    };
    window.addEventListener('blur', blur, {signal});
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) blur();
    }, {signal});
    const pointer = (event: PointerEvent, action: Pointer['action']): void => {
        if (!event.isPrimary) return;
        const point: Pointer = {type: 'pointer', action, button: Math.max(0, event.button),
            x: event.offsetX / canvas.clientWidth, y: event.offsetY / canvas.clientHeight,
            ...(event.pointerType === 'touch' ? {touch: true} : {})};
        if (action === 'move') {
            move = point;
            if (!frame) frame = requestAnimationFrame(flush);
            return;
        }
        if (action === 'down') {
            canvas.setPointerCapture(event.pointerId);
            const active = document.activeElement as HTMLElement | null;
            if (active?.dataset.selectionRevision === undefined) active?.blur?.();
            event.preventDefault();
        }
        cancelAnimationFrame(frame);
        flush();
        post(point);
    };
    canvas.onpointerdown = event => pointer(event, 'down');
    canvas.onpointerup = event => {
        if (event.button === 3 || event.button === 4) event.preventDefault();
        pointer(event, 'up');
    };
    canvas.onpointermove = event => pointer(event, 'move');
    canvas.onpointercancel = event => pointer(event, 'cancel');
    canvas.oncontextmenu = event => event.preventDefault();
    canvas.onwheel = event => {
        event.preventDefault();
        post({type: 'wheel', x: event.deltaX, y: event.deltaY});
    };
    signal.addEventListener('abort', () => {
        observer.disconnect();
        cancelAnimationFrame(frame);
        stage.remove();
        host.classList.remove('gandi3-player');
    });
    return {
        canvas,
        display(message: Extract<Update, {type: 'size' | 'ready' | 'question' | 'monitors' | 'fields'}>) {
            if (message.type === 'question') ask(message.question, message.token);
            else if (message.type === 'fields') renderFields(message.items);
            else if (message.type === 'monitors') {
                const visible = new Set(message.items.map(item => item.token));
                for (const [token, panel] of panels) {
                    if (visible.has(token)) continue;
                    panel.remove();
                    panels.delete(token);
                }
                message.items.forEach(renderMonitor);
            } else {
                width = message.width;
                height = message.height;
                fit();
            }
        }
    };
};
