// 从 matrixSimd.wat 生成：用 WABT 1.0.39 的 wat2wasm 编译，将输出按 Base64 编码。
// 随编译配置内嵌，离线打包和 Worker 都不需要额外下载或查找资源地址。
const binary = 'AGFzbQEAAAABBwFgA39/fwADAgEABQUBAQCAAQcQAgZtZW1vcnkCAANtdWwAAAqNAgGKAgIIfwV7IAFBA3QhAyAC' +
    'QQN0IQQgACADbCEFIAUgBCABbGohCgNAQQAhBwNAIAYhCCAFIAdqIQn9DAAAAAAAAAAAAAAAAAAAAAAhDCAMIQ0g' +
    'DCEOIAwhDwNAIAj9CgMAIQsgDCALIAn9AAQA/fIB/fABIQwgDSALIAn9AAQQ/fIB/fABIQ0gDiALIAn9AAQg/fIB' +
    '/fABIQ4gDyALIAn9AAQw/fIB/fABIQ8gCSAEaiEJIAhBCGohCCAIIAYgA2pJDQALIAogDP0LBAAgCiAN/QsEECAK' +
    'IA79CwQgIAogD/0LBDAgCkHAAGohCiAHQcAAaiEHIAcgBEkNAAsgBiADaiEGIAYgBUkNAAsL';

interface Kernel {
    memory: WebAssembly.Memory;
    mul(rows: number, inner: number, stride: number): void;
}

let kernel: Kernel | undefined;
let loading: Promise<void> | undefined;
let compiled: WebAssembly.Module | undefined;
interface Lane {
    worker: Worker;
    ready: boolean;
    shared?: SharedArrayBuffer;
    rows: number;
}
const lanes: Lane[] = [];

const disableHelpers = () => {
    for (const lane of lanes) lane.worker.terminate();
    lanes.length = 0;
    compiled = undefined;
};

// 独立运行器会提供 document 兼容层。只在可阻塞的 Worker 开启并行。
const startHelpers = (work: number) => {
    if (!compiled || typeof globalThis.Window !== 'undefined' || !globalThis.crossOriginIsolated ||
        typeof SharedArrayBuffer === 'undefined' || typeof Worker === 'undefined' || navigator.hardwareConcurrency < 2) return;
    const count = Math.min(work >= 384 ** 3 ? 3 : 1, navigator.hardwareConcurrency - 1);
    try {
        while (lanes.length < count) {
            const worker = new Worker(new URL('./matrixRows.worker.ts', import.meta.url), {type: 'module'});
            const lane: Lane = {worker, ready: false, rows: 0};
            lanes.push(lane);
            worker.onmessage = () => { lane.ready = true; };
            worker.onerror = disableHelpers;
            worker.postMessage(compiled);
        }
    } catch {
        disableHelpers();
    }
};

const load = async () => {
    try {
        const bytes = Uint8Array.from(atob(binary), c => c.charCodeAt(0));
        const {instance, module} = await WebAssembly.instantiate(bytes);
        compiled = module;
        kernel = instance.exports as unknown as Kernel;
    } catch {
        // 宿主可能禁止编译 Wasm，或只支持不带 SIMD 的指令集。
    }
};

// 只在装载矩阵扩展时异步准备。积木本身必须同步返回，准备期间沿用 JS。
export const prepareMatrixSimd = () => loading ??= load();

const pageBytes = 65536;
const maxBytes = 128 * pageBytes;

// 输入是已校验、维度相容的矩形数字数组。每次乘法只跨一次 Wasm 边界。
export const multiplySimd = (left: number[][], right: number[][]): number[][] | undefined => {
    if (!kernel) return;
    const rows = left.length;
    const inner = right.length;
    const width = right[0].length;
    // 小矩阵的数据复制开销会抵消向量化收益。列数补齐到每轮计算的八列。
    if (inner < 8 || width < 8 || rows * inner * width < 32 ** 3) return;
    const stride = Math.ceil(width / 8) * 8;
    const bytes = (rows * inner + (inner + rows) * stride) * Float64Array.BYTES_PER_ELEMENT;
    if (bytes > maxBytes) return;

    const {memory, mul} = kernel;
    try {
        const missing = bytes - memory.buffer.byteLength;
        if (missing > 0) memory.grow(Math.ceil(missing / pageBytes));
    } catch {
        // 扩容失败不影响后续能放入现有内存的小矩阵。
        return;
    }
    // grow 会让旧视图失效。输入和输出只在本次同步调用里使用这块内存。
    const data = new Float64Array(memory.buffer);
    let offset = 0;
    for (const row of left) {
        data.set(row, offset);
        offset += inner;
    }
    for (const row of right) {
        data.set(row, offset);
        offset += stride;
    }
    const work = rows * inner * width;
    let parallel = false;
    if (rows >= 64 && work >= 256 ** 3) {
        startHelpers(work);
        const count = Math.min(work >= 384 ** 3 ? 3 : 1, lanes.length);
        if (count && lanes.every(lane => lane.ready)) {
            try {
                const split = Math.floor(rows / (count + 1));
                let start = split;
                for (let i = 0; i < count; i++) {
                    const lane = lanes[i];
                    const batch = lane.rows = i === count - 1 ? rows - start : split;
                    const size = 8 + 8 * ((batch + stride) * inner + batch * stride);
                    if (!lane.shared || lane.shared.byteLength < size) lane.shared = new SharedArrayBuffer(size);
                    Atomics.store(new Int32Array(lane.shared, 0, 1), 0, 0);
                    const input = new Float64Array(lane.shared, 8);
                    input.set(data.subarray(start * inner, (start + batch) * inner));
                    input.set(data.subarray(rows * inner, offset), batch * inner);
                    lane.worker.postMessage({buffer: lane.shared, rows: batch, inner, stride, gpu: i === 0});
                    start += batch;
                }
                data.copyWithin(split * inner, rows * inner, offset);
                mul(split, inner, stride);
                const first = (split + stride) * inner;
                data.copyWithin(offset, first, first + split * stride);
                const deadline = performance.now() + 16;
                let out = offset + split * stride;
                for (let i = 0; i < count; i++) {
                    const lane = lanes[i];
                    const status = new Int32Array(lane.shared!, 0, 1);
                    Atomics.wait(status, 0, 0, Math.max(0, deadline - performance.now()));
                    if (Atomics.load(status, 0) !== 1) throw new Error('matrix worker unavailable');
                    data.set(new Float64Array(lane.shared!, 8, lane.rows * stride), out);
                    out += lane.rows * stride;
                }
                parallel = true;
            } catch {
                // 部分结果尚未写回作品，抛弃共享区后可安全重算。
                disableHelpers();
                return multiplySimd(left, right);
            }
        }
    }
    try {
        if (!parallel) mul(rows, inner, stride);
    } catch {
        kernel = undefined;
        return;
    }

    // 与普通路径一样复用 JSON.parse 得到的外层数组，结果不引用 Wasm 内存。
    for (let i = 0; i < rows; i++) {
        const row = new Array<number>(width);
        for (let j = 0; j < width; j++) row[j] = data[offset + j];
        left[i] = row;
        offset += stride;
    }
    return left;
};
