const loadWasm = require('./wasm-cache');
const vectorize = require('./numeric-vector');
const {isNumberSlot} = require('./numeric-variables');

const unary = new Map([
    ['op.abs', ['abs', 0x99]],
    ['op.ceiling', ['ceil', 0x9b]],
    ['op.floor', ['floor', 0x9c]],
    ['op.sqrt', ['sqrt', 0x9f]],
    ['op.round', ['round', null]],
    ['op.sin', ['sin', null]],
    ['op.cos', ['cos', null]]
]);

const ops = new Map([
    ['op.add', ['+', 0xa0, (a, b) => a + b]],
    ['op.subtract', ['-', 0xa1, (a, b) => a - b]],
    ['op.multiply', ['*', 0xa2, (a, b) => a * b]],
    ['op.divide', ['/', 0xa3, (a, b) => a / b]]
]);

// 每次赋值产生一个新版本。表达式只引用版本号，循环结束时才并行写回。
const analyze = body => {
    if (!body || !body.length || body.length > 64) return null;
    const variables = [];
    const inputs = new Map();
    const current = new Map();
    const outputs = new Set();
    const nodes = [];
    const table = new Map();
    const intern = (key, op, args = [], value) => {
        if (!table.has(key)) {
            const node = {id: nodes.length, op, args, value};
            nodes.push(node);
            table.set(key, node);
        }
        return table.get(key);
    };
    const slot = v => {
        if (!v.numeric || v.isCloud) return -1;
        if (!inputs.has(v.id)) {
            inputs.set(v.id, variables.length);
            variables.push(v);
        }
        const i = inputs.get(v.id);
        return variables[i].scope === v.scope ? i : -1;
    };
    const literal = n => intern(Object.is(n, -0) ? '-0' : String(n), 'constant', [], n);
    const number = x => x.safe || x.op === 'constant' ? x : intern('clean' + x.id, 'clean', [x]);
    const read = expr => {
        if (nodes.length > 256) return null;
        if (expr.kind === 'constant') {
            if (typeof expr.value !== 'number' && typeof expr.value !== 'string') return null;
            const value = Number(expr.value);
            return Number.isFinite(value) ? literal(value) : null;
        }
        if (expr.kind === 'var.get') {
            const i = slot(expr.variable);
            return i < 0 ? null : current.get(i) || intern('input' + i, 'input', [], i);
        }
        // 运动积木的数值输入沿用 asNumber。当前位置和方向直接读，不把负零再转一次。
        if (expr.kind === 'motion.precision' || expr.kind === 'motion.cos' || expr.kind === 'motion.sin' ||
            expr.kind === 'motion.wrap') {
            const value = read(expr.value);
            const old = expr.old && read(expr.old);
            if (!value || (expr.old && !old)) return null;
            const args = old ? [value, old] : [value];
            const node = intern(expr.kind + args.map(arg => arg.id).join(','), [expr.kind, null], args);
            node.safe = true;
            return node;
        }
        if (expr.kind === 'motion.number') {
            const value = read(expr.value);
            return value && number(value);
        }
        if (expr.kind === 'motion.sum' || expr.kind === 'motion.product') {
            const a = read(expr.left);
            const b = read(expr.right);
            if (!a || !b) return null;
            const op = ops.get(expr.kind === 'motion.sum' ? 'op.add' : 'op.multiply');
            return intern('motion' + a.id + op[0] + b.id, op, [a, b]);
        }
        const fn = unary.get(expr.kind);
        if (fn) {
            const value = read(expr.value);
            if (!value) return null;
            // 和 JSGenerator 一样，开方只折叠有限非零常量，负零、NaN 留到运行时处理。
            if (fn[0] === 'sqrt' && value.op === 'constant' && value.value > 0) return literal(Math.sqrt(value.value));
            if ((fn[0] === 'sin' || fn[0] === 'cos') && value.op === 'constant') {
                const folded = Math.round(Math[fn[0]]((Math.PI * value.value) / 180) * 1e10) / 1e10;
                if (folded && Number.isFinite(folded)) return literal(folded);
            }
            const arg = number(value);
            const node = intern(fn[0] + arg.id, fn, [arg]);
            node.safe = fn[0] !== 'sqrt' && fn[0] !== 'sin' && fn[0] !== 'cos';
            return node;
        }
        const op = ops.get(expr.kind);
        if (!op) return null;
        const a = read(expr.left);
        const b = read(expr.right);
        if (!a || !b) return null;
        if (a.op === 'constant' && b.op === 'constant') {
            const result = op[2](a.value, b.value);
            if (result && Number.isFinite(result)) return literal(result);
        }
        const left = number(a);
        const right = number(b);
        const node = intern(left.id + op[0] + right.id, op, [left, right]);
        // 对齐 JSGenerator 的 TYPE_NUMBER 判定。变量读到的 NaN 和 -0 要按 || 0 处理。
        node.safe = [expr.left, expr.right].some((child, i) => child.kind !== 'var.get' &&
            [a, b][i].op === 'constant' && (op[1] < 0xa2 || [a, b][i].value !== 0)) ||
            (op[0] === '*' && expr.left.kind === 'var.get' && expr.right.kind === 'var.get' &&
            expr.left.variable.id === expr.right.variable.id);
        return node;
    };
    for (const cmd of body) {
        if (cmd.kind !== 'var.set') return null;
        const i = slot(cmd.variable);
        const value = read(cmd.value);
        if (i < 0 || !value || variables.length > 24) return null;
        outputs.add(i);
        current.set(i, value.op === 'constant' ? intern('copy' + value.id, 'copy', [value]) : value);
    }
    const mark = node => {
        if (node.live) return;
        node.live = true;
        node.args.forEach(mark);
        node.fixed = node.op === 'input' ? !outputs.has(node.value) : node.args.every(arg => arg.fixed);
    };
    current.forEach(mark);
    return {variables, outputs: Array.from(outputs), current, nodes: nodes.filter(n => n.live)};
};

const leb = n => n < 128 ? [n] : [(n & 127) | 128, ...leb(n >>> 7)];
const size = bytes => [...leb(bytes.length), ...bytes];

// 无导入、无内存，参数为次数和 f64 槽，返回所有被修改的槽。
const emit = ({variables, nodes, current, outputs}) => {
    const params = variables.map(() => 0x7c);
    const type = [1, 0x60, params.length + 1, 0x7f, ...params, outputs.length, ...outputs.map(() => 0x7c)];
    const code = [1, ...leb(nodes.length), 0x7c];
    const index = node => leb(params.length + 1 + node.id);
    const get = node => code.push(0x20, ...index(node));
    const bytes = new Uint8Array(8);
    const view = new DataView(bytes.buffer);
    const constant = n => {
        view.setFloat64(0, n, true);
        code.push(0x44, ...bytes);
    };
    nodes.forEach((node, i) => {
        node.id = i;
    });
    const write = node => {
        node.args.forEach(get);
        if (node.op === 'input') code.push(0x20, node.value + 1);
        else if (node.op === 'constant') constant(node.value);
        else if (node.op === 'clean') {
            constant(0);
            get(node.args[0]);
            code.push(0x99);
            constant(0);
            code.push(0x64, 0x1b); // select(x, 0, abs(x) > 0)
        } else if (node.op[0] === 'round') {
            // Math.round 半数向正无穷舍入。nearest 是偶数舍入，floor(x + 0.5) 也会丢失负零和临界值。
            const x = node.args[0];
            code.push(0x9b);
            get(x);
            code.push(0x9c);
            get(x);
            get(x);
            code.push(0x9c, 0xa1);
            constant(0.5);
            code.push(0x66, 0x1b); // select(ceil(x), floor(x), x - floor(x) >= 0.5)
        } else if (node.op !== 'copy') code.push(node.op[1]);
        code.push(0x21, ...index(node));
    };
    nodes.filter(n => n.fixed).forEach(write);
    code.push(3, 0x40);
    nodes.filter(n => !n.fixed).forEach(write);
    current.forEach((node, i) => {
        get(node);
        code.push(0x21, i + 1);
    });
    code.push(0x20, 0, 0x41, 1, 0x6b, 0x22, 0, 0x0d, 0, 0x0b);
    outputs.forEach(i => code.push(0x20, i + 1));
    code.push(0x0b);
    return new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, ...size(type), 3, 2, 1, 0,
        7, 5, 1, 1, 102, 0, 0, 10, ...size([1, ...size(code)])]);
};

const javascript = ({variables, nodes, current, outputs}, batch = false) => {
    const names = variables.map((v, i) => 'v' + i);
    const ref = node => 't' + node.id;
    const statement = node => {
        let expr;
        if (node.op === 'input') expr = names[node.value];
        else if (node.op === 'constant') expr = Object.is(node.value, -0) ? '-0' : String(node.value);
        else if (node.op === 'clean') expr = ref(node.args[0]) + '||0';
        else if (node.op === 'copy') expr = ref(node.args[0]);
        else if (node.op[0] === 'motion.precision') {
            const a = ref(node.args[0]);
            expr = 'Math.abs(' + a + '-Math.round(' + a + '))<1e-9?Math.round(' + a + '):' + a;
        } else if (node.op[0] === 'motion.wrap') {
            const a = ref(node.args[0]);
            expr = 'Number.isFinite(' + a + ')?' + a + '-Math.floor((' + a + '+179)/360)*360:' + ref(node.args[1]);
        } else if (node.op[0] === 'motion.cos' || node.op[0] === 'motion.sin') {
            expr = 'Math.' + node.op[0].slice(7) + '((90-' + ref(node.args[0]) + ')*Math.PI/180)';
        } else if (node.op[0] === 'sin' || node.op[0] === 'cos') {
            expr = 'Math.round(Math.' + node.op[0] + '((Math.PI*' + ref(node.args[0]) + ')/180)*1e10)/1e10';
        } else if (node.args.length === 1) expr = 'Math.' + node.op[0] + '(' + ref(node.args[0]) + ')';
        else expr = node.args.map(ref).join(node.op[0]);
        return 'const ' + ref(node) + '=' + expr + ';';
    };
    const lines = fixed => nodes.filter(node => node.fixed === fixed).map(statement).join('');
    if (batch === 'list') {
        return new Function('list', 'i', 'end', 'for(;i<end;i++){const v0=list[i];' +
            lines(true) + lines(false) + 'list[i]=' + ref(current.get(0)) + ';}');
    }
    if (batch === 'columns') {
        const load = names.map((name, i) => 'const ' + name + '=c[' + i + '][i];').join('');
        const save = outputs.map(i => 'c[' + i + '][i]=' + ref(current.get(i)) + ';').join('');
        return new Function('c', 'i', 'step', 'n', 'for(;n>0;n--,i+=step){' +
            load + lines(true) + lines(false) + save + '}');
    }
    if (batch) {
        // 按线程原顺序读写，整个循环用一个 JS 函数，局部变量保持数值类型。
        const load = names.map((name, i) => 'const ' + name + '=s[' + i + '].v;').join('');
        const save = outputs.map(i => 's[' + i + '].v=' + ref(current.get(i)) + ';').join('');
        return new Function('threads', 'i', 'end', 'for(;i<end;i++){const s=(threads[i].loopBody||threads[i].generator).slots;' +
            load + lines(true) + lines(false) + save + '}');
    }
    const result = outputs.map(i => names[i]).join(',');
    let source = lines(true) + 'do{' + lines(false);
    current.forEach((node, i) => {
        source += names[i] + '=' + ref(node) + ';';
    });
    source += '}while(--n);return ' + (outputs.length === 1 ? result : '[' + result + ']');
    // 只有编译器生成的编号、有限数字和白名单运算符能进入源码。
    return new Function('n', ...names, source);
};

const create = (body, mode) => {
    if (mode === 'off') return null;
    const plan = analyze(body);
    if (!plan) return null;
    const js = javascript(plan);
    const kernel = {variables: plan.variables, outputs: plan.outputs, valid: isNumberSlot, run: js, backend: 'js'};
    if (mode === 'js' || typeof WebAssembly === 'undefined' ||
        plan.nodes.some(n => n.op[0] === 'sin' || n.op[0] === 'cos')) return kernel;
    const use = fn => {
        kernel.run = fn;
        kernel.backend = fn === js ? 'js' : 'wasm';
    };
    if (mode === 'wasm') {
        try {
            use(new WebAssembly.Instance(new WebAssembly.Module(emit(plan))).exports.f);
        } catch {
            use(js);
        }
        return kernel;
    }
    // 热循环才异步编译。交替执行真实工作，按迭代耗时选后端，不重放任何积木。
    let total = 0;
    kernel.run = (n, ...args) => {
        total += n;
        if (total >= 8192 && typeof performance !== 'undefined' && typeof WebAssembly.instantiate === 'function') {
            use(js);
            Promise.resolve().then(() => loadWasm(emit(plan))).then(({exports, preferred, remember}) => {
                if (!exports) return;
                const wasm = exports.f;
                if (preferred) {
                    use(wasm);
                    return;
                }
                let samples = 0;
                const costs = [0, 0];
                kernel.run = (count, ...values) => {
                    const side = samples++ % 2;
                    const start = performance.now();
                    const result = (side ? wasm : js)(count, ...values);
                    if (samples > 4) costs[side] += (performance.now() - start) / count;
                    if (samples === 36) {
                        const fast = costs[1] > 0 && costs[1] < costs[0] * 0.9;
                        use(fast ? wasm : js);
                        if (costs[0] && costs[1]) remember(fast);
                    }
                    return result;
                };
            }).catch(() => use(js));
        }
        return js(n, ...args);
    };
    return kernel;
};

// 展开纯数值过程。变量参数必须在整个过程内只读，保证替换后仍是调用时捕获的值。
const expand = (body, procedures) => {
    if (!body || !body.some(cmd => cmd.kind === 'procedures.call')) return body;
    const result = [];
    for (const cmd of body) {
        if (cmd.kind !== 'procedures.call') {
            result.push(cmd);
            continue;
        }
        const proc = procedures[cmd.variant];
        if (!proc || !proc.stack || proc.yields || proc.stack.length + result.length > 64 ||
            !proc.stack.every(step => step.kind === 'var.set')) return body;
        for (const arg of cmd.arguments) {
            if (arg.kind === 'constant') continue;
            if (arg.kind !== 'var.get' || !arg.variable.numeric || arg.variable.isCloud ||
                proc.stack.some(step => step.variable.id === arg.variable.id)) return body;
        }
        const replace = expr => {
            if (expr.kind === 'args.stringNumber') return cmd.arguments[expr.index] || expr;
            if (unary.has(expr.kind)) return {...expr, value: replace(expr.value)};
            if (!ops.has(expr.kind)) return expr;
            return {...expr, left: replace(expr.left), right: replace(expr.right)};
        };
        for (const step of proc.stack) {
            result.push({...step, value: replace(step.value)});
        }
    }
    return result;
};

// 两个循环必须互不读写对方的槽。保守起见连共享只读变量也排除。
const fuse = (a, b, mode) => {
    if (mode === 'off' || a.kind !== 'control.repeat' || b.kind !== a.kind ||
        a.times.kind !== 'constant' || b.times.kind !== 'constant' || a.times.value !== b.times.value) return null;
    const count = Number(a.times.value);
    if (!Number.isInteger(count) || count < 64 || count > 2147483647) return null;
    const first = analyze(a.do);
    const second = first && analyze(b.do);
    if (!second || first.variables.some(v => second.variables.some(w => v.id === w.id))) return null;
    return create(a.do.concat(b.do), mode);
};

// 原始 for 的上界每次求值。仅固定上界可以一次求出次数。索引是独立的局部计数器，
// 每次恢复都从已完成次数推导，不能依赖其它线程可能改过的可见变量。
const counted = (node, mode) => {
    if (mode === 'off' || node.count.kind !== 'constant' || !node.do || !node.do.length) return null;
    const count = Number(node.count.value);
    const variable = node.variable;
    if (!Number.isInteger(count) || count < 64 || count > 2147483647 || !variable.numeric || variable.isCloud ||
        node.do.some(cmd => cmd.kind !== 'var.set' || cmd.variable.id === variable.id)) return null;
    const step = {kind: 'var.set', variable, value: {
        kind: 'op.add', left: {kind: 'var.get', variable}, right: {kind: 'constant', value: 1}
    }};
    return create([step, ...node.do], mode);
};

// 只有整个循环体都无副作用、只涉及本角色私有数值时才能跳过逐线程的执行上下文。
const columnKernel = plan => {
    const scalar = javascript(plan, true);
    if (plan.variables.length === 1 && plan.nodes.length < 12) return scalar;
    const columns = javascript(plan, 'columns');
    const count = plan.variables.length;
    const at = t => (t.loopBody || t.generator).slots;
    let warm = 0;
    return (threads, start, end) => {
        if (end - start < 128 || ++warm < 8) return scalar(threads, start, end);
        const first = at(threads[start]);
        if (!first[0].column) require('./numeric-variables').packRows(threads, start, end, count);
        if (!first[0].column) return scalar(threads, start, end);
        const page = first.map(slot => slot.column);
        const row = first[0].row;
        const step = at(threads[start + 1])[0].row - row;
        if (Math.abs(step) !== 1) return scalar(threads, start, end);
        // Deletion, reverse iteration, aliases and edits can change row order between ticks.
        for (let i = start, r = row; i < end; i++, r += step) {
            const slots = at(threads[i]);
            for (let j = 0; j < count; j++) {
                if (slots[j].column !== page[j] || slots[j].row !== r) return scalar(threads, start, end);
            }
        }
        columns(page, row, step, end - start);
    };
};

const batch = (body, mode, pool) => {
    if (body && body.some(cmd => cmd.kind.startsWith('motion.'))) {
        return require('./motion-batch')(body, mode, pool, analyze, javascript);
    }
    const plan = analyze(body);
    if (!plan || plan.variables.some(v => v.scope !== 'target')) return null;
    const kernel = {variables: plan.variables, run: null, bind (slots) {
        if (!slots.every(isNumberSlot) || (slots.length > 1 && new Set(slots).size !== slots.length)) return null;
        return slots;
    }};
    kernel.run = (threads, start, end) => {
        // 直到调度器确实遇到一批连续的线程才生成专用函数。
        kernel.run = vectorize(plan, columnKernel(plan), mode, false, pool);
        kernel.run(threads, start, end);
    };
    return kernel;
};

// 从第一项到最后一项的原地数值映射。读取不同下标、不同列表或外部变量都会产生依赖。
const listMap = (node, mode, pool) => {
    if (mode === 'off' || !node.do || node.do.length !== 1 || node.count.kind !== 'list.length' ||
        !node.variable.numeric || node.variable.isCloud) return null;
    const cmd = node.do[0];
    const list = node.count.list;
    const same = v => v.id === list.id && v.scope === list.scope;
    const index = i => i.kind === 'var.get' && i.variable.id === node.variable.id && i.variable.scope === node.variable.scope;
    if (cmd.kind !== 'list.replace' || !same(cmd.list) || list.isCloud || !index(cmd.index) ||
        (!ops.has(cmd.item.kind) && !unary.has(cmd.item.kind))) return null;
    const variable = {id: 'item', scope: 'target', numeric: true};
    let reads = 0;
    const convert = expr => {
        if (expr.kind === 'list.get' && same(expr.list) && index(expr.index)) {
            reads++;
            return {kind: 'var.get', variable};
        }
        if (expr.kind === 'constant') return expr;
        if (unary.has(expr.kind)) return {...expr, value: convert(expr.value)};
        if (ops.has(expr.kind)) return {...expr, left: convert(expr.left), right: convert(expr.right)};
        return {kind: 'unsupported'};
    };
    const plan = analyze([{kind: 'var.set', variable, value: convert(cmd.item)}]);
    if (!plan || !reads) return null;
    const apply = vectorize(plan, javascript(plan, 'list'), mode, true, pool);
    const map = (values, start, end) => {
        if (!Array.isArray(values)) return false;
        for (let i = start; i < end; i++) {
            if (typeof values[i] !== 'number') return false;
        }
        apply(values, start, end);
        return true;
    };
    map.parallel = !!pool && mode !== 'js' && plan.nodes.length >= 32;
    return map;
};

module.exports = {create, expand, fuse, counted, batch, listMap};
