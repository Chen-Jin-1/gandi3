const {clamp} = require('./schema');

const context = (width, height) => {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height).getContext('2d');
    if (typeof document === 'undefined' || !document.createElement) return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas.getContext('2d');
};

// 同一张造型的所有克隆体只读取一次透明度，指针移动时不向 GPU 取像素。
const samples = new WeakMap();
const alphaAt = (src, x, y) => {
    if (!src || x < 0 || x >= 1 || y < 0 || y >= 1) return 0;
    if (!samples.has(src)) {
        const w = clamp(src.naturalWidth || src.width, 1, 1024);
        const h = clamp(src.naturalHeight || src.height, 1, 1024);
        const ctx = context(w, h);
        if (!ctx) return 255;
        try {
            ctx.drawImage(src, 0, 0, w, h);
            const rgba = ctx.getImageData(0, 0, w, h).data;
            const alpha = new Uint8Array(w * h);
            for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[i * 4 + 3];
            samples.set(src, {w, h, alpha});
        } catch (e) {
            samples.set(src, null);
        }
    }
    const s = samples.get(src);
    return s ? s.alpha[Math.floor(y * s.h) * s.w + Math.floor(x * s.w)] : 0;
};

const test = (n, x, y) => {
    const {w, h, p} = n;
    if (!(x >= 0 && y >= 0 && x < w && y < h)) return false;
    if (p.maskMode !== 'none') {
        const alpha = alphaAt(n.mask, x / w, y / h);
        if (!n.mask || (p.maskMode === 'alpha' ? !alpha : alpha === 255)) return false;
    }
    const t = p.fillPercent / 100;
    switch (p.fillMode) {
    case 'right': return x < w * t;
    case 'left': return x >= w * (1 - t);
    case 'down': return y < h * t;
    case 'up': return y >= h * (1 - t);
    case 'center': return Math.abs(x - w / 2) < w * t / 2;
    case 'radial': return (Math.atan2(x - w / 2, h / 2 - y) / (2 * Math.PI) + 1) % 1 < t;
    default: return true;
    }
};

const clipFill = (ctx, {p, w, h}) => {
    const t = p.fillPercent / 100;
    ctx.beginPath();
    switch (p.fillMode) {
    case 'right': ctx.rect(0, 0, w * t, h); break;
    case 'left': ctx.rect(w * (1 - t), 0, w * t, h); break;
    case 'down': ctx.rect(0, 0, w, h * t); break;
    case 'up': ctx.rect(0, h * (1 - t), w, h * t); break;
    case 'center': ctx.rect(w * (1 - t) / 2, 0, w * t, h); break;
    case 'radial':
        ctx.rect(0, 0, w, h);
        ctx.clip();
        ctx.beginPath();
        ctx.moveTo(w / 2, h / 2);
        ctx.arc(w / 2, h / 2, Math.hypot(w, h) / 2, -Math.PI / 2, (2 * t - 0.5) * Math.PI);
        ctx.closePath();
        break;
    }
    ctx.clip();
};

// 合成整个子树后再乘蒙版，避免半透明区域因子元素叠加而变实。按嵌套深度复用缓冲。
const masked = (ui, ctx, n, layer, frame, draw) => {
    if (!n.mask || !n.w || !n.h) return;
    const [a, b, c, d, e, f] = n.matrix;
    const k = a * d - b * c;
    if (!k) return;
    const m = ctx.getTransform();
    const width = Math.max(1, Math.min(2048, Math.round(n.w * Math.hypot(m.a, m.b))));
    const height = Math.max(1, Math.min(2048, Math.round(n.h * Math.hypot(m.c, m.d))));
    const level = frame?.level || 0;
    if (!ui.buffers) ui.buffers = [];
    let tmp = ui.buffers[level];
    if (!tmp) tmp = ui.buffers[level] = context(width, height);
    if (!tmp) return;
    if (tmp.canvas.width !== width) tmp.canvas.width = width;
    if (tmp.canvas.height !== height) tmp.canvas.height = height;
    tmp.clearRect(0, 0, width, height);
    const inverse = [d / k, -b / k, -c / k, a / k, (c * f - d * e) / k, (b * e - a * f) / k];
    draw(ui, tmp, n, width / n.w, height / n.h, layer, {inverse, masked: n, level: level + 1, subtree: !frame || frame.subtree});
    tmp.save();
    tmp.globalCompositeOperation = n.p.maskMode === 'inverse' ? 'destination-out' : 'destination-in';
    tmp.drawImage(n.mask, 0, 0, width, height);
    tmp.restore();
    ctx.drawImage(tmp.canvas, 0, 0, n.w, n.h);
};

module.exports = {test, clipFill, masked, alphaAt};
