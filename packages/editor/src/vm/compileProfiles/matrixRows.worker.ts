import {tryGpu} from './matrixGpu';

// 只接收数值和固定的 SIMD 模块，不接触 VM、角色或脚本。
interface RowsJob {
    buffer: SharedArrayBuffer;
    rows: number;
    inner: number;
    stride: number;
    gpu: boolean;
}

let simd: {memory: WebAssembly.Memory; mul(rows: number, inner: number, stride: number): void};
self.onmessage = ({data}: MessageEvent<WebAssembly.Module | RowsJob>) => {
    if (data instanceof WebAssembly.Module) {
        simd = new WebAssembly.Instance(data).exports as unknown as typeof simd;
        self.postMessage(true);
        return;
    }
    const {buffer, rows, inner, stride} = data;
    const status = new Int32Array(buffer, 0, 1);
    const shared = new Float64Array(buffer, 8);
    const finish = (value: number) => {
        Atomics.store(status, 0, value);
        Atomics.notify(status, 0);
    };
    const cpu = (signal = true) => {
        try {
            const inputs = (rows + stride) * inner;
            const length = inputs + rows * stride;
            const missing = length * 8 - simd.memory.buffer.byteLength;
            if (missing > 0) simd.memory.grow(Math.ceil(missing / 65536));
            const local = new Float64Array(simd.memory.buffer);
            local.set(shared.subarray(0, inputs));
            simd.mul(rows, inner, stride);
            shared.set(local.subarray(inputs, length));
            if (signal) finish(1);
            return true;
        } catch {
            finish(-1);
            return false;
        }
    };
    if (!tryGpu(data, shared, cpu, finish)) cpu();
};
