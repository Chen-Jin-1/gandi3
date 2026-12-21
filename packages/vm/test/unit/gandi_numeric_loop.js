const {test} = require('tap');
const {create, expand, fuse} = require('../../src/compiler/numeric-loop');

const variable = id => ({id, numeric: true, scope: 'target'});
const get = id => ({kind: 'var.get', variable: variable(id)});
const set = (id, value) => ({kind: 'var.set', variable: variable(id), value});
const op = (name, left, right) => ({kind: 'op.' + name, left, right});
const literal = value => ({kind: 'constant', value});
const repeat = body => ({kind: 'control.repeat', times: literal(128), do: body});

test('浮点语义、死赋值、跨迭代依赖、循环不变量', t => {
    const product = op('multiply', get('x'), op('add', get('gain'), literal(1)));
    const body = [
        set('x', op('add', product, product)),
        set('y', literal(88)),
        set('y', op('divide', get('x'), get('z'))),
        set('x', op('subtract', get('y'), get('x')))
    ];
    for (const mode of ['js', 'wasm']) {
        const k = create(body, mode);
        t.equal(k.backend, mode);
        for (const z of [0, -0, 0.1, 2, NaN, Infinity, -Infinity]) {
            let x = -1.25;
            let y = 0;
            for (let n = 0; n < 137; n++) {
                const v = (x || 0) * (0.23 + 1);
                x = (v || 0) + (v || 0);
                y = (x || 0) / (z || 0);
                x = (y || 0) - (x || 0);
            }
            const result = k.run(137, -1.25, 0.23, 0, z);
            t.ok(Object.is(result[0], x) && Object.is(result[1], y));
        }
        const neg = create([set('x', op('multiply', literal(-1), get('x')))], mode);
        t.ok(Object.is(neg.run(2, 0), -0));
    }
    t.end();
});

test('只展开纯赋值过程，排除共享变量、动态操作、云变量和有依赖的循环', t => {
    const proc = {stack: [set('x', op('add', get('x'), {kind: 'args.stringNumber', index: 0}))]};
    const call = {kind: 'procedures.call', variant: 'a', arguments: [literal(3)]};
    const body = expand([call], {a: proc});
    t.equal(create(body, 'wasm').run(100, 0), 300);
    t.equal(fuse(repeat(body), repeat([set('y', get('x'))]), 'js'), null);
    proc.yields = true;
    t.equal(create(expand([call], {a: proc}), 'wasm'), null);
    t.equal(create([set('x', {kind: 'op.random'})], 'js'), null);
    const cloud = set('x', literal(1));
    cloud.variable.isCloud = true;
    t.equal(create([cloud], 'wasm'), null);
    t.end();
});

test('热循环异步选择后端时不重复写入', async t => {
    const k = create([set('x', op('add', get('x'), literal(1)))]);
    let x = k.run(8192, 0);
    await new Promise(resolve => setTimeout(resolve, 30));
    for (let i = 0; i < 50; i++) x = k.run(1000, x);
    t.equal(x, 58192);
});

test('一元运算和 JS 的舍入、负零、NaN 语义一致', t => {
    const values = [-Infinity, -2.5, -1.5, -0.5000000000000001, -0.5, -0.1, -Number.MIN_VALUE,
        -0, 0, Number.MIN_VALUE, 0.49999999999999994, 0.5, 2.5, Number.MAX_VALUE, Infinity, NaN];
    for (const mode of ['js', 'wasm']) {
        for (const name of ['sqrt', 'abs', 'floor', 'ceiling', 'round']) {
            const k = create([set('x', {kind: 'op.' + name, value: get('y')})], mode);
            t.equal(k.backend, mode);
            const f = name === 'ceiling' ? Math.ceil : Math[name];
            t.ok(values.every(v => Object.is(k.run(3, 0, v), f(v || 0))), name);
        }
    }
    t.end();
});

test('动态上界、非整数、改写计数变量时保留原循环', t => {
    const {counted} = require('../../src/compiler/numeric-loop');
    const node = {count: literal(70), variable: variable('i'), do: [set('x', get('i'))]};
    t.equal(counted({...node, count: get('x')}, 'js'), null);
    t.equal(counted({...node, count: literal(70.5)}, 'js'), null);
    t.equal(counted({...node, do: [set('i', literal(3))]}, 'wasm'), null);
    t.end();
});

test('SIMD 按列批处理，奇数尾部、共享槽、负零、跨列依赖', t => {
    const {batch} = require('../../src/compiler/numeric-loop');
    const steps = [set('x', op('add', get('x'), get('y'))),
        set('y', {kind: 'op.sqrt', value: {kind: 'op.abs', value: op('divide', get('x'), literal(2))}})];
    const run = mode => {
        const k = batch(steps, mode);
        const threads = Array.from({length: 519}, (_, i) => ({
            loopBody: {slots: [{v: i % 8 === 0 ? NaN : -i}, {v: i % 5 === 0 ? -0 : i * 0.8}]}
        }));
        threads[260].loopBody.slots[0] = threads[261].loopBody.slots[0];
        k.run(threads, 0, threads.length);
        if (mode === 'wasm') t.ok(threads[0].loopBody.slots[0].batchStamp, '实际运行向量内核');
        return threads.map(th => th.loopBody.slots.map(slot => slot.v));
    };
    t.same(run('wasm'), run('js'));
    t.equal(batch([set('x', {kind: 'var.get', variable: {...variable('y'), scope: 'stage'}})]), null);
    t.end();
});

test('角度制三角函数去重且保留 Scratch 舍入', t => {
    for (const name of ['sin', 'cos']) {
        const trig = {kind: 'op.' + name, value: get('angle')};
        const kernel = create([set('x', op('add', trig, trig))], 'wasm');
        t.equal(kernel.backend, 'js');
        for (const angle of [-12, 0, 90, 180, 320, -Infinity, NaN]) {
            const result = Math.round(Math[name](Math.PI * (angle || 0) / 180) * 1e10) / 1e10;
            t.equal(kernel.run(20, 0, angle), 2 * (result || 0));
        }
    }
    t.end();
});

test('并发编译合并，模块实例和线性内存隔离', async t => {
    const load = require('../../src/compiler/wasm-cache');
    const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 5, 3, 1, 0, 1, 7, 5, 1, 1, 109, 2, 0]);
    const original = WebAssembly.compile;
    let requests = 0;
    try {
        WebAssembly.compile = b => {
            requests++;
            return original(b);
        };
        const [a, b] = await Promise.all([load(bytes), load(bytes.slice())]);
        t.equal(requests, 1);
        t.not(a.exports.m.buffer, b.exports.m.buffer);
        a.remember(false);
        t.equal((await load(bytes)).preferred, false);
    } finally {
        WebAssembly.compile = original;
    }
});

test('数值参数按调用时取值，过程改写实参时禁止直接替换', t => {
    const proc = {stack: [set('x', op('add', get('x'), {kind: 'args.stringNumber', index: 0}))]};
    const call = {kind: 'procedures.call', variant: 'a', arguments: [get('y')]};
    const body = [call];
    t.equal(create(expand(body, {a: proc}), 'wasm').run(200, 1, 3), 601);
    proc.stack.unshift(set('y', literal(9)));
    t.equal(expand(body, {a: proc}), body);
    t.end();
});

test('列存储与对象双向同步，逆序、删除和旧句柄保持语义', t => {
    const {batch} = require('../../src/compiler/numeric-loop');
    const {promote, demote} = require('../../src/compiler/numeric-variables');
    const k = batch([set('x', op('add', get('x'), get('y')))], 'js');
    const vars = Array.from({length: 257}, (_, value) => ({value, id: 'column-test'}));
    const threads = vars.map(v => {
        promote(v);
        const y = {value: 1, id: 'column-y'};
        promote(y);
        return {generator: {slots: k.bind([v._slot, y._slot])}};
    });
    for (let i = 0; i < 10; i++) k.run(threads, 0, threads.length);
    t.ok(vars[0]._slot.column instanceof Float64Array);
    t.equal(vars[256].value, 266);
    vars[256].value = 80;
    threads.reverse();
    k.run(threads, 0, threads.length);
    t.equal(vars[256].value, 81);
    threads.splice(1, 1);
    demote(vars[0]);
    k.run(threads, 0, threads.length);
    t.equal(vars[0].value, 11);
    t.equal(vars[255].value, 266);
    t.equal(vars[256].value, 82);
    t.end();
});

test('多核分片失败后只执行一次本地运算', t => {
    const {batch} = require('../../src/compiler/numeric-loop');
    let jobs = 0;
    const pool = {
        prepare: size => new Float64Array(size),
        run () {
            jobs++;
            return false;
        }
    };
    const k = batch([set('x', op('add', get('x'), literal(1)))], 'wasm', pool);
    const rows = Array.from({length: 65537}, (_, v) => ({generator: {slots: [{v}]}}));
    k.run(rows, 0, rows.length);
    t.equal(jobs, 1);
    t.ok(rows.every((r, i) => r.generator.slots[0].v === i + 1));
    t.end();
});

test('跨页面 WASM 字节码命中和错误内容回退', async t => {
    if (typeof Response === 'undefined' || !WebAssembly.compileStreaming) return;
    const path = require.resolve('../../src/compiler/wasm-cache');
    const original = require.cache[path];
    const cache = new Map();
    const oldCaches = global.caches;
    const oldLocation = global.location;
    const load = () => {
        delete require.cache[path];
        return require(path)(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
    };
    try {
        global.location = {origin: 'https://example.org'};
        global.caches = {open: async () => ({
            match: key => cache.get(String(key)) && cache.get(String(key)).clone(),
            put: (key, response) => cache.set(String(key), response),
            keys: () => Array.from(cache.keys())
        })};
        t.equal((await load()).storageHit, false);
        t.equal((await load()).storageHit, true);
        cache.set(cache.keys().next().value, new Response(new Uint8Array(8)));
        const restored = await load();
        t.equal(restored.storageHit, false);
        t.ok(restored.module instanceof WebAssembly.Module);
    } finally {
        if (oldCaches === undefined) delete global.caches;
        else global.caches = oldCaches;
        if (oldLocation === undefined) delete global.location;
        else global.location = oldLocation;
        require.cache[path] = original;
    }
});
