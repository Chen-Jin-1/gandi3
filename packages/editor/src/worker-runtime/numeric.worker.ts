export {};

let kernel: {m: WebAssembly.Memory; f(bytes: number): void};
self.onmessage = ({data: {module, buffer, from, to, count, columns, lane}}) => {
    const status = new Int32Array(buffer, 0, 4);
    let result = -1;
    try {
        if (module) kernel = new WebAssembly.Instance(module).exports as unknown as typeof kernel;
        const page = new Float64Array(kernel.m.buffer);
        const values = new Float64Array(buffer, 16);
        for (let pos = from; pos < to; pos += 256) {
            const size = Math.min(to - pos, 256);
            for (let j = 0; j < columns; j++) {
                const offset = j * count + pos;
                page.set(values.subarray(offset, offset + size), j * 256);
            }
            kernel.f((size + (size & 1)) * 8);
            for (let j = 0; j < columns; j++) {
                values.set(page.subarray(j * 256, j * 256 + size), j * count + pos);
            }
        }
        result = 1;
    } finally {
        Atomics.store(status, lane, result);
        Atomics.notify(status, lane);
    }
};
self.postMessage(true);
