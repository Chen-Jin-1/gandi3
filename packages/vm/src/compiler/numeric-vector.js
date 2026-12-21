const loadWasm = require('./wasm-cache');

// 一页放 24 列，每列 256 个 f64。只在大批量执行时实例化，跨帧复用。
const width = 256;
let stamp = 0;
const leb = n => n < 128 ? [n] : [(n & 127) | 128, ...leb(n >>> 7)];
const size = bytes => [...leb(bytes.length), ...bytes];
const opcodes = {abs: 236, ceil: 116, floor: 117, sqrt: 239, '+': 240, '-': 241, '*': 242, '/': 243};

// f(字节数) 每轮处理两条独立记录。所有列取完再写，赋值间的依赖由 SSA 版本表示。
const emit = plan => {
    const ids = new Map(plan.nodes.map((node, i) => [node, i + 1]));
    const code = [1, ...leb(ids.size), 0x7b, 3, 0x40, 0x20, 0, 0x41, 16, 0x6b, 0x21, 0];
    const get = node => code.push(0x20, ...leb(ids.get(node)));
    const simd = opcode => code.push(0xfd, ...leb(opcode));
    const mem = (opcode, column) => code.push(0xfd, opcode, 4, ...leb(column * width * 8));
    const bytes = new Uint8Array(8);
    const view = new DataView(bytes.buffer);
    for (const node of plan.nodes) {
        node.args.forEach(get);
        if (node.op === 'input') {
            code.push(0x20, 0);
            mem(0, node.value);
        } else if (node.op === 'constant') {
            view.setFloat64(0, node.value, true);
            code.push(0x44, ...bytes);
            simd(20);
        } else if (node.op === 'clean') {
            get(node.args[0]);
            simd(236);
            code.push(0x44, 0, 0, 0, 0, 0, 0, 0, 0);
            simd(20);
            simd(74);
            simd(78);
        } else if (node.op !== 'copy') {
            simd(opcodes[node.op[0]]);
        }
        code.push(0x21, ...leb(ids.get(node)));
    }
    plan.current.forEach((node, column) => {
        code.push(0x20, 0);
        get(node);
        mem(11, column);
    });
    code.push(0x20, 0, 0x0d, 0, 0x0b, 0x0b);
    return new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0,
        1, 5, 1, 0x60, 1, 0x7f, 0, 3, 2, 1, 0, 5, 4, 1, 1, 1, 1,
        7, 9, 2, 1, 102, 0, 0, 1, 109, 2, 0, 10, ...size([1, ...size(code)])]);
};

const build = (plan, wasm, list, scalar) => {
    const data = new Float64Array(wasm.m.buffer);
    if (list === 'columns') {
        return (values, start, end) => {
            while (start < end) {
                const n = Math.min(width, end - start);
                for (let j = 0; j < values.length; j++) {
                    data.set(values[j].subarray(start, start + n), j * width);
                }
                wasm.f((n + (n & 1)) * 8);
                for (const j of plan.outputs) values[j].set(data.subarray(j * width, j * width + n), start);
                start += n;
            }
        };
    }
    if (list) {
        return (values, start, end) => {
            while (start < end) {
                const n = Math.min(width, end - start);
                for (let i = 0; i < n; i++) data[i] = values[start + i];
                wasm.f((n + (n & 1)) * 8);
                for (let i = 0; i < n; i++) values[start + i] = data[i];
                start += n;
            }
        };
    }
    // 只读写本体的私有变量。宿主绑定重复槽时交回逐线程执行。
    const columns = plan.variables.length;
    return (threads, start, end) => {
        while (start < end) {
            const n = Math.min(width, end - start);
            const ticket = ++stamp;
            for (let i = 0; i < n; i++) {
                const t = threads[start + i];
                const slots = (t.loopBody || t.generator).slots;
                for (let j = 0; j < columns; j++) {
                    const slot = slots[j];
                    if (slot.batchStamp === ticket) return scalar(threads, start, end);
                    slot.batchStamp = ticket;
                    data[j * width + i] = slot.v;
                }
            }
            wasm.f((n + (n & 1)) * 8);
            for (let i = 0; i < n; i++) {
                const t = threads[start + i];
                const slots = (t.loopBody || t.generator).slots;
                for (let j = 0; j < plan.outputs.length; j++) {
                    const col = plan.outputs[j];
                    slots[col].v = data[col * width + i];
                }
            }
            start += n;
        }
    };
};

// 基准用实际工作，计入打包回写和跨语言调用，不重复运行作品。
// No partial writes to live variables. Duplicate slots require the original sequential order.
const parallel = (pool, module, plan, list, local) => {
    if (!pool) return local;
    const columns = plan.variables.length;
    const at = t => (t.loopBody || t.generator).slots;
    let samples = 0;
    let net = 0;
    return (rows, start, end) => {
        const n = end - start;
        if (n < 4096 || n * plan.nodes.length < 131072 || (samples >= 16 && net <= 0)) {
            return local(rows, start, end);
        }
        const before = performance.now();
        if (samples < 16 && (samples & 1)) {
            local(rows, start, end);
            net += (performance.now() - before) / n;
            samples++;
            return;
        }
        const data = pool.prepare(n * columns);
        if (!data) return local(rows, start, end);
        const ticket = ++stamp;
        if (list === 'columns') {
            for (let j = 0; j < columns; j++) data.set(rows[j].subarray(start, end), j * n);
        } else for (let i = 0; i < n; i++) {
            if (list) data[i] = rows[start + i];
            else {
                const slots = at(rows[start + i]);
                for (let j = 0; j < columns; j++) {
                    const slot = slots[j];
                    if (slot.batchStamp === ticket) return local(rows, start, end);
                    slot.batchStamp = ticket;
                    data[j * n + i] = slot.v;
                }
            }
        }
        if (!pool.run(module, n, columns)) return local(rows, start, end);
        if (list === 'columns') {
            for (const j of plan.outputs) rows[j].set(data.subarray(j * n, (j + 1) * n), start);
        } else for (let i = 0; i < n; i++) {
            if (list) rows[start + i] = data[i];
            else {
                const slots = at(rows[start + i]);
                for (const j of plan.outputs) slots[j].v = data[j * n + i];
            }
        }
        if (samples < 16) {
            net -= 1.1 * (performance.now() - before) / n;
            samples++;
        }
    };
};

module.exports = (plan, scalar, mode, list, pool) => {
    if (mode === 'js' || typeof WebAssembly === 'undefined' || plan.nodes.some(n => Array.isArray(n.op) && n.op[1] === null)) return scalar;
    if (mode === 'wasm') {
        try {
            const module = new WebAssembly.Module(emit(plan));
            return parallel(pool, module, plan, list, build(plan, new WebAssembly.Instance(module).exports, list, scalar));
        } catch {
            return scalar;
        }
    }
    let total = 0;
    let vector;
    let save;
    let winner;
    let runs = 0;
    let jsTime = 0;
    let simdTime = 0;
    return (data, start, end) => {
        const n = end - start;
        if (n < 32) return scalar(data, start, end);
        if (winner) return winner(data, start, end);
        if (!vector) {
            if (total < 8192 && (total += n) >= 8192 && typeof performance !== 'undefined') {
                loadWasm(emit(plan)).then(({module, exports, preferred, remember}) => {
                    if (!exports) {
                        winner = scalar;
                        return;
                    }
                    vector = parallel(pool, module, plan, list, build(plan, exports, list, scalar));
                    if (preferred) winner = vector;
                    save = remember;
                }).catch(() => {
                    winner = scalar;
                });
            }
            return scalar(data, start, end);
        }
        const useSIMD = (++runs & 1) === 0;
        const before = performance.now();
        (useSIMD ? vector : scalar)(data, start, end);
        const cost = (performance.now() - before) / n;
        if (runs > 4) {
            if (useSIMD) simdTime += cost;
            else jsTime += cost;
        }
        if (runs === 36) {
            winner = simdTime > 0 && simdTime < jsTime * 0.9 ? vector : scalar;
            if (simdTime && jsTime) save(winner === vector);
        }
    };
};
