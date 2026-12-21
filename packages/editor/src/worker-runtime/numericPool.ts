// Only the VM worker can wait. Each lane writes an isolated slice of a scratch buffer.
export const numericPool = () => {
    if (typeof Window !== 'undefined' || !globalThis.crossOriginIsolated ||
        typeof SharedArrayBuffer === 'undefined' || typeof Worker === 'undefined') return;
    const lanes = Math.min(3, navigator.hardwareConcurrency - 1);
    if (lanes < 2) return;
    const workers: Worker[] = [];
    let ready = 0;
    let failed = false;
    let previous: WebAssembly.Module | undefined;
    let buffer: SharedArrayBuffer;
    const disable = () => {
        failed = true;
        for (const worker of workers) worker.terminate();
        workers.length = 0;
    };
    return {
        completed: 0,
        prepare(size: number) {
            if (failed || size > 2097152) return;
            try {
                if (!workers.length) {
                    for (let i = 0; i < lanes; i++) {
                        const worker = new Worker(new URL('./numeric.worker.ts', import.meta.url), {type: 'module'});
                        workers.push(worker);
                        worker.onmessage = () => ready++;
                        worker.onerror = disable;
                    }
                }
                if (ready !== lanes) return;
                if (!buffer || buffer.byteLength < 16 + size * 8) buffer = new SharedArrayBuffer(16 + size * 8);
                return new Float64Array(buffer, 16, size);
            } catch {
                disable();
            }
        },
        run(module: WebAssembly.Module, count: number, columns: number) {
            try {
                const status = new Int32Array(buffer, 0, 4);
                status.fill(0);
                for (let lane = 0; lane < lanes; lane++) {
                    workers[lane].postMessage({module: previous === module ? undefined : module, lane,
                        buffer, count, columns, from: Math.floor(count * lane / lanes),
                        to: Math.floor(count * (lane + 1) / lanes)});
                }
                previous = module;
                const deadline = performance.now() + 16;
                for (let i = 0; i < lanes; i++) {
                    Atomics.wait(status, i, 0, Math.max(0, deadline - performance.now()));
                    if (Atomics.load(status, i) !== 1) throw new Error('Incomplete numeric job');
                }
                this.completed++;
                return true;
            } catch {
                disable();
                return false;
            }
        }
    };
};
