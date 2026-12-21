import {computeWords} from './computeWords';

// Expand texture masks in stage coordinates. Each invocation owns one 32-pixel span,
// including its intersection with the union of the visible candidates.
const code = `
@group(0) @binding(0) var<storage,read> src: array<u32>;
@group(0) @binding(1) var<storage,read_write> outMask: array<u32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
    let i = gid.x;
    let stride = src[0];
    let height = src[1];
    let count = src[2];
    let size = stride * height;
    if (i >= size) { return; }
    let x = (i % stride) * 32u;
    let y = i / stride;
    var selfBits = 0u;
    var others = 0u;
    for (var j = 0u; j < count; j++) {
        let base = 3u + count + j * (stride * 32u + height);
        let swap = src[3u + j] != 0u;
        let fixed = src[base + stride * 32u + y];
        var mask = 0u;
        if (fixed != select(0u, 0xffffffffu, swap)) {
            for (var k = 0u; k < 32u; k++) {
                let other = src[base + x + k];
                let col = select(other, fixed, swap);
                let row = select(fixed, other, swap);
                if (row != 0u && col != 0xffffffffu) {
                    mask |= ((src[row + (col >> 5u)] >> (col & 31u)) & 1u) << k;
                }
            }
        }
        outMask[size * (j + 1u) + i] = mask;
        if (j == 0u) { selfBits = mask; }
        else { others |= mask; }
    }
    outMask[i] = selfBits & others;
}`;

// Match the renderer's double-precision inverse transform and single fround exactly.
// The other coordinate is monotonic. Equal endpoint indices prove a whole row/column
// has the same mapping, even for the tiny nonzero sine of a 180 degree rotation.
const texel = (v, scale, offset) => {
    const f = Math.fround(v);
    return Math.floor((Math.abs(f) < 1e-6 ? 0 : f) * scale) - offset;
};
const ix = (p, x, y) => texel(0.5 - (x * p.m0 + y * p.m4 + p.m12), p.wm1, p.offX);
const iy = (p, x, y) => texel(x * p.m1 + y * p.m5 + p.m13 + 0.5, p.hm1, p.offY);
const margin = 16;
const transposed = p => Math.abs(p.m1) > Math.abs(p.m0);
const mapping = (p, left, bottom, width, height, table, offset, base, verify) => {
    const swap = transposed(p);
    const horizontal = swap ? iy : ix;
    const vertical = swap ? ix : iy;
    for (let i = 0; i < width; i++) {
        const x = left + i;
        const v = horizontal(p, x, bottom);
        if (v !== horizontal(p, x, bottom + height - 1)) return false;
        const value = swap ? (v >= 0 && v < p.ph ? base + v * p.stride : 0) :
            (v >= 0 && v < p.pw ? v : 0xffffffff);
        if (verify) {
            if (table[offset + i] !== value) return false;
        } else table[offset + i] = value;
    }
    for (let i = 0; i < height; i++) {
        const y = bottom + i;
        const v = vertical(p, left, y);
        if (v !== vertical(p, left + width - 1, y)) return false;
        const value = swap ? (v >= 0 && v < p.pw ? v : 0xffffffff) :
            (v >= 0 && v < p.ph ? base + v * p.stride : 0);
        if (verify) {
            if (table[offset + width + i] !== value) return false;
        } else table[offset + width + i] = value;
    }
    return true;
};

const pack = (bounds, plans) => {
    const left = bounds.left - margin;
    const bottom = bounds.bottom - margin;
    const stride = Math.ceil((bounds.right - left + margin + 1) / 32);
    const width = stride * 32;
    const height = bounds.top - bottom + margin + 1;
    const size = stride * height;
    if (![left, bottom, width, height].every(Number.isSafeInteger) || width > 8192 || height > 8192 ||
        size * plans.length > 262144 || size > 65535 * 64) return null;
    const bases = new Map();
    const entries = [];
    const header = 3 + plans.length * (width + height + 1);
    let length = header;
    for (const p of plans) {
        if (!p || !p.maskVersion) return null;
        if (!bases.has(p.words)) {
            bases.set(p.words, length);
            length += p.words.length;
        }
        if (length > 1048576) return null;
    }
    const input = new Uint32Array(length);
    input.set([stride, height, plans.length]);
    for (const p of plans) {
        const base = bases.get(p.words);
        input[3 + entries.length] = Number(transposed(p));
        const offset = 3 + plans.length + entries.length * (width + height);
        if (!mapping(p, left, bottom, width, height, input, offset, base, false)) return null;
        entries.push({base, offset, version: p.maskVersion, words: p.words, x: p.m12, y: p.m13,
            m0: p.m0, m1: p.m1, m4: p.m4, m5: p.m5});
    }
    for (const [words, base] of bases) input.set(words, base);
    return {left, bottom, width, height, stride, size, entries, input, header};
};

const shifted = (bits, at, shift) => shift ? (bits[at] >>> shift) | (bits[at + 1] << (32 - shift)) : bits[at];

const query = (snapshot, bounds, self, candidates) => {
    const {left, bottom, width, height, stride, size, entries, input, bits} = snapshot;
    if (entries.length !== candidates.length + 1) return null;
    let unchanged = true;
    const w = bounds.right - bounds.left + 1;
    const h = bounds.top - bounds.bottom + 1;
    for (let j = 0; j < entries.length; j++) {
        const p = j ? candidates[j - 1] : self;
        const e = entries[j];
        if (!p || e.version !== p.maskVersion || e.words !== p.words ||
            e.m0 !== p.m0 || e.m1 !== p.m1 || e.m4 !== p.m4 || e.m5 !== p.m5) return null;
        let dx = 0;
        let dy = 0;
        if (e.x !== p.m12 || e.y !== p.m13) {
            dx = Math.round(transposed(p) ? (e.y - p.m13) / p.m1 : (e.x - p.m12) / p.m0);
            dy = Math.round(transposed(p) ? (e.x - p.m12) / p.m4 : (e.y - p.m13) / p.m5);
            if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy) ||
                !mapping(p, left + dx, bottom + dy, width, height, input, e.offset, e.base, true)) return null;
        }
        const x = bounds.left - left - dx;
        const y = bounds.bottom - bottom - dy;
        if (x < 0 || y < 0 || x + w > width || y + h > height) return null;
        e.start = y * stride + (x >>> 5);
        e.shift = x & 31;
        if (e.start !== entries[0].start || e.shift !== entries[0].shift) unchanged = false;
    }
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x += 32) {
            const index = y * stride + (x >>> 5);
            const valid = w - x >= 32 ? -1 : 0xffffffff >>> (32 - (w - x));
            const first = entries[0];
            if (unchanged) {
                if (shifted(bits, first.start + index, first.shift) & valid) return true;
            } else {
                const a = shifted(bits, size + first.start + index, first.shift) & valid;
                if (!a) continue;
                for (let j = 1; j < entries.length; j++) {
                    const e = entries[j];
                    if (a & shifted(bits, size * (j + 1) + e.start + index, e.shift)) return true;
                }
            }
        }
    }
    return false;
};

export const pixelCollision = device => {
    const compute = computeWords(device, code);
    let pending = false;
    let disabled = false;
    // Bounded per renderer. Never retain the renderer's pooled plans or its live bounds.
    const recent = [];
    return {
        completed: 0,
        hits: 0,
        lookup(bounds, self, candidates) {
            if (disabled) return null;
            for (const snapshot of recent) {
                const answer = query(snapshot, bounds, self, candidates);
                if (answer !== null) {
                    this.hits++;
                    return answer;
                }
            }
            return null;
        },
        prepare(bounds, self, candidates, expected) {
            if (pending || disabled) return;
            const snapshot = pack(bounds, [self, ...candidates]);
            if (!snapshot) return;
            pending = true;
            const region = {left: bounds.left, right: bounds.right, bottom: bounds.bottom, top: bounds.top};
            const originals = [self, ...candidates].map(p => ({...p}));
            const count = snapshot.entries.length + 1;
            compute(snapshot.input, snapshot.size * count, snapshot.size).then(bits => {
                if (!bits) return;
                snapshot.bits = bits;
                snapshot.input = snapshot.input.slice(0, snapshot.header);
                if (query(snapshot, region, originals[0], originals.slice(1)) !== expected) {
                    disabled = true;
                    recent.length = 0;
                    return;
                }
                recent.unshift(snapshot);
                if (recent.length > 4) recent.pop();
                this.completed++;
            }).catch(() => {
                disabled = true;
                recent.length = 0;
            }).finally(() => {
                pending = false;
            });
        }
    };
};

// Keep WebGL presentation on the editor canvas. Request a compute device only after
// a large collision actually exhausted the CPU scan budget.
export const attachPixelCollision = renderer => {
    if (!globalThis.navigator?.gpu) return;
    let requested = false;
    let device;
    const dispose = () => {
        renderer.gpuPixels = null;
        if (device) device.destroy();
        device = null;
    };
    renderer.gpuPixels = {
        lookup: () => null,
        prepare() {
            if (requested) return;
            requested = true;
            navigator.gpu.requestAdapter().then(adapter => adapter?.requestDevice()).then(result => {
                if (!result || !renderer.gpuPixels) {
                    result?.destroy();
                    renderer.gpuPixels = null;
                    return;
                }
                device = result;
                device.lost.then(dispose);
                device.addEventListener('uncapturederror', dispose);
                renderer.gpuPixels = pixelCollision(device);
            }).catch(dispose);
        }
    };
    renderer.disposeGpuPixels = dispose;
};
