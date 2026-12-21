// WebGPU 没有通用 f64。只接受可以证明每次整数乘加都不会溢出 i32 的矩阵。
// 第一批始终走 SIMD；异步试算只用自己的副本，逐项一致且更快才切换。
const shader = `
@group(0) @binding(0) var<storage, read> src: array<i32>;
@group(0) @binding(1) var<storage, read_write> dst: array<i32>;
var<workgroup> a: array<array<i32, 16>, 16>;
var<workgroup> b: array<array<i32, 16>, 16>;
@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) pos: vec3u, @builtin(local_invocation_id) local: vec3u) {
    let rows = u32(src[0]);
    let inner = u32(src[1]);
    let stride = u32(src[2]);
    let x = local.x;
    let y = local.y;
    var acc = 0i;
    for (var k = 0u; k < inner; k += 16u) {
        a[y][x] = 0;
        b[y][x] = 0;
        if (pos.y < rows && k+x < inner) { a[y][x] = src[3u+pos.y*inner+k+x]; }
        if (pos.x < stride && k+y < inner) { b[y][x] = src[3u+rows*inner+(k+y)*stride+pos.x]; }
        workgroupBarrier();
        for (var j = 0u; j < 16u; j++) { acc += a[y][j] * b[j][x]; }
        workgroupBarrier();
    }
    if (pos.x < stride && pos.y < rows) { dst[pos.y*stride+pos.x] = acc; }
}`;

export const pack = (data, rows, inner, stride) => {
    const middle = rows * inner;
    const length = middle + inner * stride;
    let left = 0;
    let right = 0;
    for (let i = 0; i < length; i++) {
        const v = data[i];
        if (v !== (v | 0)) return null;
        if (i < middle) left = Math.max(left, Math.abs(v));
        else right = Math.max(right, Math.abs(v));
    }
    if (left * right * inner > 2147483647) return null;
    const input = new Int32Array(length + 3);
    input.set([rows, inner, stride]);
    input.set(data.subarray(0, length), 3);
    return input;
};

export const prepare = async gpu => {
    const adapter = await gpu.requestAdapter();
    if (!adapter) return null;
    const device = await adapter.requestDevice();
    const pipeline = await device.createComputePipelineAsync({
        layout: 'auto', compute: {module: device.createShaderModule({code: shader}), entryPoint: 'main'}
    });
    let buffers;
    let lost = false;
    device.lost.then(() => { lost = true; });
    return async input => {
        if (lost) throw new Error('device lost');
        const bytes = input[0] * input[2] * 4;
        device.pushErrorScope('validation');
        device.pushErrorScope('out-of-memory');
        try {
            if (!buffers || buffers[0].size < input.byteLength || buffers[1].size < bytes) {
                if (buffers) for (const buffer of buffers) buffer.destroy();
                buffers = [
                    device.createBuffer({size: input.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST}),
                    device.createBuffer({size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC}),
                    device.createBuffer({size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST})
                ];
            }
            const [src, dst, result] = buffers;
            device.queue.writeBuffer(src, 0, input);
            const encoder = device.createCommandEncoder();
            const pass = encoder.beginComputePass();
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, device.createBindGroup({
                layout: pipeline.getBindGroupLayout(0),
                entries: [{binding: 0, resource: {buffer: src}}, {binding: 1, resource: {buffer: dst}}]
            }));
            pass.dispatchWorkgroups(Math.ceil(input[2] / 16), Math.ceil(input[0] / 16));
            pass.end();
            encoder.copyBufferToBuffer(dst, 0, result, 0, bytes);
            device.queue.submit([encoder.finish()]);
            await result.mapAsync(GPUMapMode.READ, 0, bytes);
            try {
                return new Int32Array(result.getMappedRange(0, bytes)).slice();
            } finally {
                result.unmap();
            }
        } finally {
            const oom = await device.popErrorScope();
            const invalid = await device.popErrorScope();
            if (oom || invalid || lost) throw new Error('matrix GPU fallback');
        }
    };
};

// 每个辅助线程独立挑选一次，避免每帧做双份工作。
let phase = 'cold';
let compute;
export const tryGpu = (job, data, cpu, finish) => {
    const {rows, inner, stride} = job;
    if (!job.gpu || rows * inner * stride < 128 ** 3 * 8 || phase === 'off' || phase === 'testing' ||
        !globalThis.navigator?.gpu) return false;
    const start = performance.now();
    const packed = pack(data, rows, inner, stride);
    if (!packed) return false;
    const packing = performance.now() - start;
    if (phase === 'ready') {
        compute(packed).then(result => {
            data.set(result);
            finish(1);
        }).catch(() => {
            phase = 'off';
            cpu();
        });
        return true;
    }
    phase = 'testing';
    const before = performance.now();
    const ok = cpu(false);
    const budget = performance.now() - before;
    if (!ok) return true;
    const reference = data.slice(0, rows * stride);
    finish(1);
    prepare(globalThis.navigator.gpu).then(async run => {
        if (!run) return false;
        await run(packed);
        const t = performance.now();
        const result = await run(packed);
        if (performance.now() - t + packing >= budget * 0.9 || !result.every((v, i) => v === reference[i])) return false;
        compute = run;
        return true;
    }).then(enabled => { phase = enabled ? 'ready' : 'off'; }).catch(() => { phase = 'off'; });
    return true;
};
