const {clamp, sliderParts} = require('./schema');
const coverage = require('./coverage');
const measureIcons = require('./rich-text');

const identity = [1, 0, 0, 1, 0, 0];
const point = ([a, b, c, d, e, f], x, y) => [a * x + c * y + e, b * x + d * y + f];
const local = ([a, b, c, d, e, f], x, y) => {
    const det = a * d - b * c;
    if (!det) return [Infinity, Infinity];
    return [(d * (x - e) - c * (y - f)) / det, (a * (y - f) - b * (x - e)) / det];
};
const compose = ([a, b, c, d, e, f], x, y, angle, scale, px, py, scaleY = scale) => {
    const cos = Math.cos(angle * Math.PI / 180);
    const sin = Math.sin(angle * Math.PI / 180);
    const A = (a * cos + c * sin) * scale;
    const B = (b * cos + d * sin) * scale;
    const C = (c * cos - a * sin) * scaleY;
    const D = (d * cos - b * sin) * scaleY;
    return [A, B, C, D, a * x + c * y + e - A * px - C * py, b * x + d * y + f - B * px - D * py];
};
const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter && new Intl.Segmenter(undefined, {granularity: 'grapheme'});
const split = s => segmenter ? Array.from(segmenter.segment(s), g => g.segment) : Array.from(s);

const font = (ctx, p) => {
    ctx.font = `${p.bold ? 'bold ' : ''}${p.fontSize}px ${p.font}, sans-serif`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${p.spacing}px`;
};
// 绘制与命中共用文字起点。DOM 的选区使用 UTF-16 偏移，点击时只能落在完整字素之间。
const inputBox = (n, ctx, focused) => {
    const {p, w} = n;
    const value = n.composition ?? String(p.value);
    const measure = end => ctx ? ctx.measureText(value.slice(0, end)).width : end * p.fontSize * 0.6;
    const start = measure(n.start);
    const end = measure(n.end);
    const width = measure(value.length);
    const offset = p.align === 'center' ? width / 2 : p.align === 'right' ? width : 0;
    const origin = (p.align === 'center' ? w / 2 : p.align === 'right' ? w - p.padding : p.padding) - offset;
    const left = focused ? clamp(origin, p.padding - start, Math.max(p.padding - start, w - p.padding - end - 1)) : origin;
    return {value, measure, start, end, left, offset};
};

const caretAt = (ui, n, x) => {
    const ctx = ui.context;
    if (ctx) font(ctx, n.p);
    const {value, measure, left} = inputBox(n, ctx, ui.focus === n);
    if (!value || x <= left) return 0;
    const stops = [0];
    for (const glyph of split(value)) stops.push(stops[stops.length - 1] + glyph.length);
    let lo = 0;
    let hi = stops.length - 1;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const boundary = (measure(stops[mid]) + measure(stops[mid + 1])) / 2;
        if (x - left < boundary) hi = mid;
        else lo = mid + 1;
    }
    return stops[lo];
};
const measure = (ui, n, width) => {
    const p = n.p;
    const text = n.display || '';
    const key = JSON.stringify([text, width, p.fontSize, p.font, p.bold, p.spacing, p.overflow, p.reveal, p.leading, p.padding, p.fit, p.iconSize]);
    if (n.metrics && n.metrics.key === key) return n.metrics;
    const ctx = ui.context;
    if (ctx) font(ctx, p);
    const size = s => ctx ? ctx.measureText(s).width : s.length * p.fontSize * 0.6;
    const lines = [];
    const limit = Math.max(0, width - 2 * p.padding);
    if (n.icons) {
        n.metrics = measureIcons(n, limit, size, split);
        n.metrics.key = key;
        return n.metrics;
    }
    const visible = p.reveal < 0 ? text : split(text).slice(0, p.reveal).join('');
    let natural = 0;
    for (const line of visible.split('\n')) {
        const len = size(line);
        natural = Math.max(natural, len);
        if (len <= limit || p.overflow === 'clip' || p.fit === 'width' || p.kind === 'input') {
            lines.push(line);
            continue;
        }
        const ellipsis = p.overflow === 'ellipsis' && p.fit !== 'content';
        let row = '';
        let used = ellipsis ? size('…') : 0;
        // 只量单个字素。极长的动态文本逐字量整行会变成平方开销。
        for (const glyph of split(line)) {
            const advance = size(glyph);
            if (used + advance > limit) {
                if (ellipsis) {
                    row += '…';
                    break;
                }
                if (row) lines.push(row);
                used = 0;
                row = '';
            }
            row += glyph;
            used += advance;
        }
        lines.push(row);
    }
    const lineHeight = Math.max(1, p.fontSize + p.leading);
    n.metrics = {key, lines, lineHeight, width: natural, height: lines.length * lineHeight};
    return n.metrics;
};

// 先自底向上测量，再从父级分配基准位置。偏移与动画不会把相邻元素推开。
const prepare = (ui, n, available, forcedWidth) => {
    const p = n.p;
    const pad = p.padding;
    n.w = forcedWidth !== undefined ? forcedWidth : p.fit === 'stretch' ? Math.max(0, available) : p.width;
    if (p.fit === 'content' && forcedWidth === undefined) n.w = p.maxWidth || Math.max(n.w, available);
    if (p.maxWidth) n.w = Math.min(n.w, p.maxWidth);
    n.h = p.height;
    const text = measure(ui, n, n.w);
    if (p.fit === 'width' && forcedWidth === undefined) n.w = text.width + pad * 2;
    if (p.fit === 'content' && !n.children.length && forcedWidth === undefined) n.w = Math.min(n.w, text.width + pad * 2);
    if (p.maxWidth) n.w = Math.min(n.w, p.maxWidth);
    const inner = Math.max(0, n.w - pad * 2);
    const cell = p.layout === 'grid' ? Math.max(0, (inner - (p.columns - 1) * p.gap) / p.columns) : inner;
    const kids = n.children.filter(k => k.p.visible || ui.revealed.has(k));
    n.parts = ['slider', 'progress', 'toggle'].includes(p.kind) ? sliderParts(n) : null;
    n.slots = new Set();
    let x = 0;
    let y = 0;
    let bottom = 0;
    let right = 0;
    let rowHeight = 0;
    let inFlow = 0;
    for (const child of kids) {
        if (child.p.floating) {
            prepare(ui, child, inner);
            child.slotX = child.slotY = undefined;
            child.shift = null;
            continue;
        }
        const i = inFlow++;
        if (n.parts && child.p.slot !== 'free') {
            const slot = child.p.slot;
            n.slots.add(slot);
            prepare(ui, child, n.w, slot === 'fill' ? n.parts.fill : slot === 'track' ? n.w : undefined);
            continue;
        }
        prepare(ui, child, cell);
        if ((p.layout === 'grid' && i && i % p.columns === 0) ||
            (p.layout === 'wrap' && x && x + child.w > inner)) {
            y += rowHeight + p.gap;
            rowHeight = x = 0;
        }
        if (p.reflow && !ui.preview && child.slotX !== undefined && (child.slotX !== x || child.slotY !== y)) {
            const old = child.shift;
            const remain = old ? (1 - old.t) ** 3 : 0;
            child.shift = {x: child.slotX - x + (old?.x || 0) * remain,
                y: child.slotY - y + (old?.y || 0) * remain, duration: p.reflow * 1000, t: 0};
            ui.effects.add(child);
        }
        child.slotX = x;
        child.slotY = y;
        bottom = Math.max(bottom, y + child.h);
        right = Math.max(right, x + child.w);
        rowHeight = Math.max(rowHeight, child.h);
        if (p.layout === 'column') y += child.h + p.gap;
        else x += (p.layout === 'grid' ? cell : child.w) + p.gap;
    }
    if (p.kind === 'list') {
        n.cols = p.layout === 'grid' ? p.columns : 1;
        bottom = Math.ceil(n.items.length / n.cols) * (p.rowHeight + p.gap) - p.gap;
    }
    n.inFlow = inFlow;
    if (p.fit === 'height' || p.fit === 'content') n.h = (inFlow ? bottom : text.height) + pad * 2;
    if ((p.fit === 'width' || p.fit === 'content') && inFlow && forcedWidth === undefined) n.w = right + pad * 2;
    if (p.maxWidth) n.w = Math.min(n.w, p.maxWidth);
    if (p.maxHeight) n.h = Math.min(n.h, p.maxHeight);
    n.maxScroll = Math.max(0, bottom + pad * 2 - n.h);
    if (p.kind === 'scroll' || p.kind === 'list') p.scroll = Math.min(n.maxScroll, p.scroll);
    n.visible = kids;
};

const pathLayout = parent => {
    if (parent.pathKey === parent.p.pathPoints) return parent.segments;
    parent.pathKey = parent.p.pathPoints;
    parent.segments = [];
    parent.distance = 0;
    let points;
    if (parent.pathKey.length > 65536) return [];
    try {
        points = JSON.parse(parent.pathKey);
    } catch (e) {
        return [];
    }
    if (!Array.isArray(points) || !points.every(p => Array.isArray(p) && p.length === 2 &&
        p.every(v => Number.isFinite(v) && Math.abs(v) <= 1e7))) return [];
    for (let i = 1; i < points.length; i++) {
        const [x, y] = points[i - 1];
        const dx = points[i][0] - x;
        const dy = points[i][1] - y;
        const length = Math.hypot(dx, dy);
        if (!length) continue;
        parent.segments.push({x, y, dx, dy, start: parent.distance, length});
        parent.distance += length;
    }
    return parent.segments;
};

const arrange = (ui, parent, depth = 0) => {
    const {p, w, h, matrix, visible} = parent;
    const pad = p.padding;
    let segment = 0;
    let index = 0;
    for (const child of visible) {
        const a = child.p;
        const i = a.floating ? 0 : index++;
        const px = child.w * a.pivotX / 100;
        const py = child.h * a.pivotY / 100;
        let x = pad + (w - pad * 2) * a.anchorX / 100;
        let y = pad + (h - pad * 2) * a.anchorY / 100;
        switch (a.floating ? 'free' : child.virtual && child.virtual.owner === parent ? 'grid' : p.layout) {
        case 'column': y = pad + child.slotY + py; break;
        case 'row': x = pad + child.slotX + px; break;
        case 'path': {
            const path = pathLayout(parent);
            if (!path.length) break;
            const distance = parent.distance * (parent.inFlow > 1 ? i / (parent.inFlow - 1) : 0.5);
            while (path[segment + 1] && path[segment + 1].start <= distance) segment++;
            const part = path[segment];
            const t = (distance - part.start) / part.length;
            x = w / 2 + part.x + part.dx * t;
            y = h / 2 - part.y - part.dy * t;
            break;
        }
        case 'grid':
        case 'wrap':
            x = pad + child.slotX + px;
            y = pad + child.slotY + py;
            break;
        case 'radial': {
            const angle = i * 2 * Math.PI / Math.max(1, parent.inFlow);
            x = w / 2 + p.orbit * Math.sin(angle);
            y = h / 2 - p.orbit * Math.cos(angle);
            break;
        }
        }
        if (child.shift && p.layout !== 'free' && p.layout !== 'path' && p.layout !== 'radial') {
            const remain = (1 - child.shift.t) ** 3;
            if (p.layout !== 'column') x += child.shift.x * remain;
            if (p.layout !== 'row') y += child.shift.y * remain;
        }
        if (parent.parts && a.slot !== 'free') {
            x = a.slot === 'thumb' ? parent.parts.x : px;
            y = h / 2;
        }
        if (child.world) [x, y] = local(matrix, ...child.world);
        if (child === ui.scope) {
            // 独立编辑时将窗口放回画布中央，保留作品里的锚点和初始显示状态。
            x = w / 2 - child.w / 2 + px - a.x - a.dx;
            y = h / 2 - child.h / 2 + py + a.y + a.dy;
        }
        if (a.entrance === 'slide') y += child.h * (1 - child.transition);
        const factor = (a.entrance === 'scale' ? child.transition : 1) / 100;
        child.matrix = compose(matrix, x + a.x + a.dx, y - a.y - a.dy - p.scroll, a.rotation,
            a.scale * factor, px, py, (child.scaleY ?? a.scale) * factor);
        child.depth = depth;
        child.active = parent.active && a.enabled;
        child.onStage = true;
        ui.order.push(child);
        if (a.kind === 'list') ui.rows(child, prepare);
        arrange(ui, child, depth + 1);
    }
};

const layout = ui => {
    ui.order = [];
    for (const n of ui.nodes.values()) n.onStage = false;
    const root = ui.root;
    root.p.width = ui.width;
    root.p.height = ui.height;
    root.matrix = identity;
    root.active = true;
    prepare(ui, root, ui.width);
    arrange(ui, root);
};

const contains = (n, x, y) => {
    const [sx, sy] = local(n.matrix, x, y);
    if (!(sx >= 0 && sy >= 0 && sx <= n.w && sy <= n.h)) return false;
    const r = Math.min(n.p.radius, n.w / 2, n.h / 2);
    return Math.hypot(sx - clamp(sx, r, n.w - r), sy - clamp(sy, r, n.h - r)) <= r;
};
const inside = (n, parent) => {
    while (n && n !== parent) n = n.parent;
    return n === parent;
};
const interactive = n => n.p.hit === 'block' || n.p.draggable ||
    (n.p.hit === 'auto' && ['button', 'slider', 'toggle', 'input', 'scroll', 'list', 'panel'].includes(n.p.kind));

const pick = (ui, x, y, edit = false) => {
    const modal = ui.modal;
    for (let i = ui.order.length - 1; i >= 0; i--) {
        const n = ui.order[i];
        if (!edit && (!interactive(n) || n.p.hit === 'pass' || (modal && !inside(n, modal)))) continue;
        if (!contains(n, x, y)) continue;
        let valid = true;
        for (let a = n; a && a !== ui.root; a = a.parent) {
            if (!edit && (a.p.maskMode !== 'none' || a.p.fillMode !== 'none') &&
                !coverage.test(a, ...local(a.matrix, x, y))) {
                valid = false;
                break;
            }
            if (!edit && a.member && !a.content) {
                const [u, v] = local(a.matrix, x, y);
                if (!coverage.alphaAt(a.image, u / a.w, v / a.h)) {
                    valid = false;
                    break;
                }
            }
            if ((!edit && a.p.hit === 'ignore') || (a !== n && a.p.clip && !contains(a, x, y))) {
                valid = false;
                break;
            }
        }
        if (valid) return n;
    }
    return null;
};
module.exports = {layout, pick, local, point, font, inputBox, caretAt, inside, interactive};
