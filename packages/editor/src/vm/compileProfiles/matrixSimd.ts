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

const load = async () => {
    try {
        const bytes = Uint8Array.from(atob(binary), c => c.charCodeAt(0));
        const {instance} = await WebAssembly.instantiate(bytes);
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
    try {
        mul(rows, inner, stride);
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
