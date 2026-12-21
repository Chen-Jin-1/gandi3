const {font, inputBox} = require('./layout');
const {clamp} = require('./schema');
const coverage = require('./coverage');

const box = (ctx, x, y, w, h, radius, fill) => {
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, Math.min(radius, w / 2, h / 2));
    else ctx.rect(x, y, w, h);
    if (fill) {
        ctx.fillStyle = 'transparent';
        ctx.fillStyle = fill;
        ctx.fill();
    }
};

const image = (ctx, src, w, h, edge, fit = 'stretch', p) => {
    const sw = src.naturalWidth || src.width;
    const sh = src.naturalHeight || src.height;
    if (!sw || !sh || !w || !h) return;
    const side = v => v >= 0 ? v : edge;
    const left = side(p?.sliceLeft);
    const right = side(p?.sliceRight);
    const top = side(p?.sliceTop);
    const bottom = side(p?.sliceBottom);
    if (!(left || right || top || bottom)) {
        if (fit === 'tile') {
            const pattern = ctx.createPattern(src, 'repeat');
            if (pattern) {
                ctx.fillStyle = pattern;
                ctx.fillRect(0, 0, w, h);
            }
        } else if (fit === 'stretch') ctx.drawImage(src, 0, 0, w, h);
        else {
            const ratio = fit === 'cover' ? Math.max(w / sw, h / sh) : Math.min(w / sw, h / sh);
            ctx.drawImage(src, (w - sw * ratio) / 2, (h - sh * ratio) / 2, sw * ratio, sh * ratio);
        }
        return;
    }
    const cuts = (size, lo, hi) => {
        const scale = Math.min(1, size / (lo + hi || 1));
        return [0, lo * scale, size - hi * scale, size];
    };
    const sx = cuts(sw, left, right);
    const sy = cuts(sh, top, bottom);
    const dx = cuts(w, sx[1], sw - sx[2]);
    const dy = cuts(h, sy[1], sh - sy[2]);
    for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
            const srcW = sx[i + 1] - sx[i];
            const srcH = sy[j + 1] - sy[j];
            const dstW = dx[i + 1] - dx[i];
            const dstH = dy[j + 1] - dy[j];
            if (Math.min(srcW, srcH, dstW, dstH) <= 0) continue;
            // 每块分别平铺，最后一块只采样剩余的部分，四角不重复。
            const nx = fit === 'tile' && i === 1 ? Math.ceil(dstW / srcW) : 1;
            const ny = fit === 'tile' && j === 1 ? Math.ceil(dstH / srcH) : 1;
            if (fit !== 'tile' || nx * ny > 4096) {
                ctx.drawImage(src, sx[i], sy[j], srcW, srcH, dx[i], dy[j], dstW, dstH);
                continue;
            }
            for (let x = 0; x < nx; x++) for (let y = 0; y < ny; y++) {
                const tw = Math.min(srcW, dstW - x * srcW);
                const th = Math.min(srcH, dstH - y * srcH);
                ctx.drawImage(src, sx[i], sy[j], tw, th, dx[i] + x * srcW, dy[j] + y * srcH, tw, th);
            }
        }
    }
};

const label = (ctx, n, focused) => {
    const {p, w, h, metrics} = n;
    ctx.save();
    ctx.beginPath();
    ctx.rect(p.padding, 0, Math.max(0, w - p.padding * 2), h);
    ctx.clip();
    font(ctx, p);
    ctx.fillStyle = p.color;
    ctx.textAlign = p.align;
    ctx.textBaseline = 'middle';
    let x = p.align === 'center' ? w / 2 : p.align === 'left' ? p.padding : w - p.padding;
    const y = (h - metrics.height + metrics.lineHeight) / 2;
    if (p.kind === 'input') {
        const value = n.composition == null ? String(p.value) : n.composition;
        if (!value) ctx.globalAlpha *= 0.55;
        if (focused) {
            const {start, end, left, offset} = inputBox(n, ctx, true);
            x = left + offset;
            ctx.save();
            ctx.fillStyle = p.accent;
            if (end !== start) ctx.globalAlpha *= 0.35;
            ctx.fillRect(x - offset + start, y - p.fontSize / 2, end - start || 1, p.fontSize);
            ctx.restore();
        }
    }
    for (let i = 0; i < metrics.lines.length; i++) {
        const line = metrics.lines[i];
        const cy = y + i * metrics.lineHeight;
        if (!metrics.rich) {
            ctx.fillText(line, x, cy);
            continue;
        }
        const left = x - (p.align === 'center' ? line.width / 2 : p.align === 'right' ? line.width : 0);
        ctx.textAlign = 'left';
        for (const run of line.runs) {
            if (run.text) ctx.fillText(run.text, left + run.x, cy);
            else if (run.image) {
                ctx.save();
                ctx.translate(left + run.x, cy - run.size / 2);
                image(ctx, run.image, run.size, run.size, 0, 'contain');
                ctx.restore();
            } else ctx.fillText('□', left + run.x, cy);
        }
    }
    ctx.restore();
};

// 每个部件都可以交给子元素接管，也可单独换造型。隐藏默认图形不影响命中和数值计算。
const drawParts = (ctx, n, skins, auto) => {
    const {w, h, p, slots} = n;
    const {x, height, size, fill} = n.parts;
    const y = (h - height) / 2;
    const toggle = p.kind === 'toggle';
    const r = toggle ? height / 2 : p.radius;
    const strip = (src, width, color) => {
        if (!width || !height) return;
        if (src) {
            ctx.save();
            ctx.translate(0, y);
            ctx.beginPath();
            ctx.rect(0, 0, width, height);
            ctx.clip();
            image(ctx, src, w, height, p.slice);
            ctx.restore();
        } else if (auto) box(ctx, 0, y, width, height, r, color);
    };
    if (!slots.has('track')) strip(skins.trackImage, w, p.trackColor);
    if (!slots.has('fill')) strip(skins.fillImage, fill, p.accent);
    if (slots.has('thumb') || !size) return;
    if (skins.thumbImage) {
        ctx.save();
        ctx.translate(x - size / 2, (h - size) / 2);
        image(ctx, skins.thumbImage, size, size, 0, 'contain');
        ctx.restore();
    } else if (auto) box(ctx, x - size / 2, (h - size) / 2, size, size, size / 2, p.thumbColor || p.color);
};

const draw = (ui, ctx, n, sx, sy, layer, frame) => {
    if (ui.windows.some(win => win.node === n) && layer !== n) return;
    const {p, w, h} = n;
    const [a, b, c, d, e, f] = n.matrix;
    ctx.save();
    if (frame) {
        ctx.setTransform(sx, 0, 0, sy, 0, 0);
        ctx.transform(...frame.inverse);
        ctx.transform(a, b, c, d, e, f);
    } else {
        ctx.setTransform(a * sx, b * sy, c * sx, d * sy, (e - (ui.view?.x || 0)) * sx, (f - (ui.view?.y || 0)) * sy);
    }
    if (p.maskMode !== 'none' && frame?.masked !== n) {
        coverage.masked(ui, ctx, n, layer, frame, draw);
        ctx.restore();
        return;
    }
    if (p.fillMode !== 'none') coverage.clipFill(ctx, n);
    const auto = p.appearance === 'auto';
    const skins = n.skins || {};
    ctx.globalAlpha *= p.opacity / 100 * Math.min(n.transition, 1) * (p.enabled || skins.disabledImage || !auto ? 1 : 0.5);
    ctx.imageSmoothingEnabled = !p.pixelated;
    const focused = ui.focus === n;
    const hover = ui.hover === n || n.highlight;
    const pressed = ui.pressed(n);
    const r = auto && p.kind === 'toggle' ? h / 2 : p.radius;
    if (p.appearance !== 'none') {
        ctx.save();
        const state = !n.active ? skins.disabledImage : (pressed && skins.pressedImage) ||
            (hover && skins.hoverImage) || (focused && skins.focusImage) || (p.kind === 'toggle' && p.value && skins.onImage);
        const src = state || n.image;
        if (p.shadow) {
            ctx.shadowColor = 'rgba(4,12,32,0.32)';
            ctx.shadowBlur = Math.min(128, p.shadow * sx);
            ctx.shadowOffsetY = p.shadow * sy / 3;
        }
        box(ctx, 0, 0, w, h, r, p.bg);
        ctx.shadowColor = 'transparent';
        if (src) {
            ctx.save();
            box(ctx, 0, 0, w, h, p.radius);
            ctx.clip();
            if (n.member && (n.brightness || n.hue) && 'filter' in ctx) {
                ctx.filter = `brightness(${clamp(100 + n.brightness, 0, 200)}%) hue-rotate(${n.hue * 1.8}deg)`;
            }
            image(ctx, src, w, h, p.slice, p.imageFit, p);
            ctx.restore();
        }
        if (n.parts) drawParts(ctx, n, skins, auto && !(src && p.kind === 'toggle'));
        if (auto && p.kind === 'button' && (pressed || hover) && !state) {
            box(ctx, 0, 0, w, h, r, pressed ? p.pressedColor : p.hoverColor);
        }
        const ring = auto && focused && ui.keyboardFocus && !skins.focusImage;
        if (p.border || ring) {
            box(ctx, 0, 0, w, h, r);
            ctx.strokeStyle = ring ? p.accent : p.stroke;
            ctx.lineWidth = ring ? 2 : p.border;
            ctx.stroke();
        }
        ctx.restore();
    }
    if (p.clip) {
        box(ctx, 0, 0, w, h, r);
        ctx.clip();
    }
    for (const cmd of n.art) {
        const {x, y, width, height, color} = cmd;
        if (cmd.shape === 'line') {
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(x + width, y + height);
            ctx.lineWidth = cmd.size || 1;
            ctx.strokeStyle = color;
            ctx.stroke();
        } else if (cmd.shape === 'ellipse') {
            ctx.beginPath();
            ctx.ellipse(x + width / 2, y + height / 2, Math.abs(width / 2), Math.abs(height / 2), 0, 0, 2 * Math.PI);
            ctx.fillStyle = color;
            ctx.fill();
        } else box(ctx, x, y, Math.max(0, width), Math.max(0, height), cmd.size, color);
    }
    if (p.appearance !== 'none' && (n.display || p.kind === 'input') && p.kind !== 'list') label(ctx, n, focused);
    if (!frame || frame.subtree) {
        for (const child of n.visible) draw(ui, ctx, child, sx, sy, layer, frame);
    }
    if (n.waves?.length) {
        ctx.save();
        box(ctx, 0, 0, w, h, r);
        ctx.clip();
        const alpha = ctx.globalAlpha;
        for (const wave of n.waves) {
            ctx.globalAlpha = alpha * (1 - wave.t);
            ctx.fillStyle = wave.color;
            ctx.beginPath();
            ctx.arc(wave.cx, wave.cy, wave.radius * (1 - (1 - wave.t) ** 3), 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.restore();
    }
    if (auto && n.maxScroll && (p.kind === 'list' || p.kind === 'scroll')) {
        const thumb = h * h / (n.maxScroll + h);
        box(ctx, w - 4, (h - thumb) * p.scroll / n.maxScroll, 3, thumb, 2, '#a2b8db99');
    }
    ctx.restore();
};

module.exports = (ui, ctx, frame) => {
    const {width, height} = ctx.canvas;
    // Draw one live widget in its own coordinates for the vector editor. A virtual list
    // includes its generated cells. Ordinary children have their own editable layers.
    if (frame) {
        const n = frame.node;
        draw(ui, ctx, n, width / n.w, height / n.h, n, frame);
        return;
    }
    const sx = width / (ui.view?.width || ui.width);
    const sy = height / (ui.view?.height || ui.height);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    for (const n of ui.root.visible) draw(ui, ctx, n, sx, sy);
    for (const {node} of ui.windows) {
        if (!node.onStage) continue;
        const blur = node.p.backdropBlur * Math.min(1, node.transition) * Math.min(sx, sy);
        if (blur > 0 && 'filter' in ctx) {
            // Canvas snapshots its own pixels before drawing. Only blur layers below this dialog.
            ctx.save();
            ctx.filter = `blur(${Math.min(blur, 48)}px)`;
            ctx.drawImage(ctx.canvas, 0, 0);
            ctx.restore();
        }
        ctx.fillStyle = `rgba(6,10,28,${Math.min(1, node.transition) * 0.46})`;
        ctx.fillRect(0, 0, width, height);
        draw(ui, ctx, node, sx, sy, node);
    }
};
