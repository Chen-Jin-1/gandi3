const {test} = require('tap');
const fs = require('fs');
const path = require('path');
const makeVM = require('../fixtures/make-test-vm');
const Expression = require('../../src/compiler/extension-expression');
const JSGenerator = require('../../src/compiler/jsgen');
const Hot = require('../../src/compiler/extension-hot');
const Cast = require('../../src/util/cast');
const {prepareExtensionScript} = require('../../src/extension-support/extension-load-helper');

test('自动识别只依赖参数的表达式，保留闭包和异步行为', t => {
    const outside = 2;
    const extension = {
        normal ({A: a, B}) {
            const product = a * B;
            return product > 0 ? product : -product;
        },
        arrow: args => args.X ^ 1,
        withUnusedParameters: (args, util, info) => args['x-y'] * 3,
        usesUtility: (args, util) => util.target.x + args.X,
        defaultUtility: (args, util = outside) => args.X,
        text: ({X}) => `x=${X}; "${X}"`,
        dynamic: args => args[args.key],
        external: args => outside + args.X,
        call: args => Number(args.X),
        helper (a, b) {
            const scaled = a * 2;
            return scaled + b;
        },
        useHelper ({X}) {
            return this.helper(X, 1);
        },
        lexicalThis: args => this.helper(args.X, 1),
        recurse (args) {
            return this.recurse(args.X);
        },
        readGetter (args) {
            return this.getter(args.X);
        },
        asyncHelper (args) {
            return this.promise(args.X);
        },
        self: () => this,
        mutate: args => ++args.X,
        defaultValue: ({X = 1}) => X,
        promise: async args => args.X,
        *generator () {
            yield 1;
        },
        get getter () {
            t.fail('分析时不能触发 getter');
        }
    };
    const find = name => {
        const primitive = () => {};
        Expression.register(primitive, extension, name);
        return Expression.lookup(primitive);
    };
    t.same(find('normal').slots, ['A', 'B']);
    t.same(find('arrow').slots, ['X']);
    t.same(find('withUnusedParameters').slots, ['x-y']);
    t.same(find('text').slots, ['X']);
    t.same(find('useHelper').helpers, ['helper']);
    for (const key of ['dynamic', 'external', 'call', 'lexicalThis', 'recurse', 'readGetter', 'asyncHelper', 'usesUtility', 'defaultUtility',
        'self', 'mutate', 'defaultValue', 'promise', 'generator', 'getter']) {
        t.equal(find(key), null, key);
    }
    const different = () => {};
    Expression.register(different, {normal: ({A, B}) => A - B}, 'normal');
    t.equal(Expression.bind(different, find('normal').signature), null, '同名不同实现不能复用发布时的表达式');
    t.end();
});

test('热点采样、缓存与回退使用实际脚本的词法绑定', async t => {
    const source = `
        const Cast = arguments[0];
        let Math = globalThis.Math;
        class HotExtension {
            root ({X}) { return Math.sqrt(Number(X)); }
            cheap ({X}) { return Math.abs(X); }
            lower ({X}) { return String(X).toLowerCase(); }
            convert ({X}) { return Math.sqrt(Cast.toNumber(X)); }
            shadow ({X}, Math) { return Math.sin(X); }
            local ({X}) { const String = X; return String(X); }
            conditional ({X}) { return X || Scratch.Cast.toNumber(X); }
            random ({X}) { return X * Math.random(); }
            change (value) { Math = value; }
        }
        return new HotExtension();
    `;
    const originalFetch = global.fetch;
    global.fetch = async url => ({ok: true, url, text: async () => source});
    let script;
    try {
        script = await prepareExtensionScript('https://extensions.test/hot.js');
    } finally {
        global.fetch = originalFetch;
    }
    const extension = script.execute(Cast);
    const find = name => {
        const primitive = () => {};
        Expression.register(primitive, extension, name);
        const plan = Expression.lookup(primitive);
        return plan && Expression.bind(primitive, plan.signature);
    };
    for (const name of ['cheap', 'shadow', 'local', 'conditional', 'random']) t.equal(find(name), null, name);

    const thread = {status: 0};
    const makeSite = binding => {
        let calls = 0;
        const fallback = (current, id, unused, x) => {
            calls++;
            return extension[binding.name]({X: x});
        };
        const site = Hot.prepare(binding, [1], 2, fallback);
        const run = x => (site.hot || site.cold)(thread, 'test', 123, x);
        return {run, calls: () => calls, site, fallback};
    };
    const warm = (runner, value) => {
        for (let i = 0; i < 64; i++) runner.run(value);
        t.equal(runner.calls(), 64);
        t.type(runner.site.hot, 'function');
        t.equal(runner.site.cold, null);
    };
    const binding = find('root');
    const root = makeSite(binding);
    warm(root, 0);
    t.equal(root.run(0), 0);
    t.ok(Object.is(root.run(-0), -0), '缓存区分正负零');
    t.ok(Number.isNaN(root.run(NaN)));
    t.equal(root.run(49), 7);
    t.equal(root.calls(), 64, '专用版本也处理同类型的新值');
    t.equal(root.run('9'), 3);
    let conversions = 0;
    t.equal(root.run({valueOf: () => ++conversions}), 1);
    t.equal(conversions, 1);
    thread.status = 1;
    t.equal(root.run(49), 7);
    thread.status = 0;
    extension.change({sqrt: () => 42});
    t.equal(root.run(49), 42, '词法绑定替换后不能读取旧缓存');
    extension.change(Math);
    t.equal(root.calls(), 68);
    t.equal(root.run(49), 7);
    t.equal(makeSite(binding).site.hot, null, '各脚本独立采样');
    extension.root = async () => 'changed';
    t.equal(await root.run(49), 'changed');
    t.equal(root.calls(), 69);

    const lower = makeSite(find('lower'));
    warm(lower, 'ABC');
    t.equal(lower.run('ABC'), 'abc');
    t.equal(lower.run('Ω'), 'ω');
    t.equal(lower.calls(), 64);
    const convert = makeSite(find('convert'));
    for (let i = 0; i < 64; i++) convert.run(String(i));
    t.equal(convert.run('invalid'), 0);
    t.equal(convert.run('144'), 12);
    t.equal(convert.calls(), 64, '变化输入走类型专用版本');
    const stable = makeSite(find('lower'));
    stable.run(1);
    for (let i = 0; i < 64; i++) stable.run('A');
    t.equal(stable.run('B'), 'b');
    t.equal(stable.calls(), 65, '类型稳定后可重新采样');
    const mixed = makeSite(find('lower'));
    for (let i = 0; i < 256; i++) mixed.run(i % 2 ? 'A' : 1);
    t.equal(mixed.site.hot, mixed.fallback, '类型持续变化时停止采样');
    t.equal(mixed.site.cold, null);
    t.equal(Hot.prepare(null, [0], 1, mixed.fallback).hot, mixed.fallback, '发布后绑定不匹配');
});

class AutoExtension {
    constructor (runtime) {
        runtime.auto = this;
        this.events = [];
    }
    getInfo () {
        const string = {type: 'string', defaultValue: ''};
        return {id: 'autotest', name: 'auto', blocks: [
            {opcode: 'calc', blockType: 'reporter', text: '[A] [B]', arguments: {A: string, B: string}},
            {opcode: 'double', blockType: 'reporter', text: 'double [X]', arguments: {X: string}},
            {opcode: 'mark', blockType: 'reporter', text: '[X]', arguments: {X: string}},
            {opcode: 'log', blockType: 'command', text: '[X]', arguments: {X: string}}
        ]};
    }
    calc ({A: a, B}) {
        const sum = a * 2 + (+B);
        return `${sum}:${a}`;
    }
    double ({X}) {
        return this.scale(X, 2);
    }
    scale (x, factor) {
        return x * factor;
    }
    mark (args) {
        this.events.push(args.X);
        return args.X;
    }
    log (args) {
        this.events.push(args.X);
    }
}

test('实际编译：输入按原顺序执行一次，运行中替换为 Promise 可挂起及恢复', async t => {
    const vm = makeVM();
    const runtime = vm.runtime;
    const sources = [];
    t.teardown(() => {
        JSGenerator.testingApparatus = null;
        vm.disposeAll();
    });
    vm.setCompilerOptions({enabled: true});
    vm.extensionManager.addBuiltinExtension('autotest', AutoExtension);
    await vm.loadProject(fs.readFileSync(path.join(__dirname, '../fixtures/default.sb3')));
    await vm.extensionManager.loadExtensionURL('autotest');
    const target = runtime.targets.find(item => !item.isStage);
    const ext = runtime.auto;
    const add = (id, opcode, parent, inputs, fields = {}, next = null) => {
        target.blocks.createBlock({
            id, opcode, parent, next, topLevel: !parent, shadow: false,
            inputs: Object.fromEntries(Object.entries(inputs).map(([name, block]) => [name, {name, block}])),
            fields: Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, {name, value}]))
        });
    };
    add('flag', 'event_whenflagclicked', null, {}, {}, 'log');
    add('log', 'autotest_log', 'flag', {X: 'calc'}, {}, 'log2');
    add('calc', 'autotest_calc', 'log', {B: 'b', A: 'a'});
    add('a', 'autotest_mark', 'calc', {}, {X: '3'});
    add('b', 'autotest_mark', 'calc', {}, {X: '4'});
    add('log2', 'autotest_log', 'log', {X: 'constant'});
    add('constant', 'autotest_calc', 'log2', {}, {A: '1', B: '2'});
    JSGenerator.testingApparatus = {report: (gen, source) => sources.push(source)};
    const run = (id = 'flag') => {
        ext.events.length = 0;
        const thread = runtime._pushThread(id, target, null);
        t.ok(thread.isCompiled);
        runtime._step();
    };
    run();
    t.match(sources.join('\n'), /bindExtensionExpression/);
    t.match(sources.join('\n'), /prepareHotReporter/);
    t.same(ext.events, ['4', '3', '10:3', '4:1']);
    for (let i = 0; i < 70; i++) {
        ext.events.length = 0;
        runtime._pushThread('flag', target, null);
        runtime._step();
    }
    t.same(ext.events, ['4', '3', '10:3', '4:1'], '预热后仍依序计算输入');
    const original = ext.calc;
    const count = sources.length;
    ext.calc = (args, util) => {
        ext.events.push(util.thread.stack[0]);
        return Promise.resolve(args.A + args.B);
    };
    run();
    t.same(ext.events, ['4', '3', 'calc']);
    for (let i = 0; i < 5 && runtime.threads.length; i++) {
        await new Promise(resolve => setImmediate(resolve));
        runtime._step();
    }
    t.same(ext.events, ['4', '3', 'calc', '34', 'constant', '12']);
    ext.calc = original;
    ext.mark = args => ({valueOf: () => +args.X, toString: () => 'object'});
    run();
    t.same(ext.events, ['10:object', '4:1'], '对象参数保留原始转换');
    t.equal(sources.length, count, '同一份编译结果复用');

    // 动态输入在内层执行一次，外层还有一个常量子树。在同一份缓存脚本中换掉辅助方法。
    ext.mark = AutoExtension.prototype.mark;
    add('nested', 'event_whenflagclicked', null, {}, {}, 'out');
    add('out', 'autotest_log', 'nested', {X: 'sum'});
    add('sum', 'autotest_calc', 'out', {A: 'left', B: 'right'});
    add('left', 'autotest_double', 'sum', {X: 'effect'});
    add('effect', 'autotest_mark', 'left', {}, {X: '5'});
    add('right', 'autotest_double', 'sum', {}, {X: '3'});
    run('nested');
    t.same(ext.events, ['5', '26:10']);
    t.match(sources[sources.length - 1], /const r2 = /, '三个返回值积木合并');
    const nestedCount = sources.length;
    ext.scale = x => {
        ext.events.push(`wait ${x}`);
        return Promise.resolve(+x + 1);
    };
    run('nested');
    t.same(ext.events, ['5', 'wait 5']);
    for (let i = 0; i < 5 && runtime.threads.length; i++) {
        await new Promise(resolve => setImmediate(resolve));
        runtime._step();
    }
    t.same(ext.events, ['5', 'wait 5', 'wait 3', '16:6'], '回退过程中依次等完两次 Promise');
    ext.scale = AutoExtension.prototype.scale;
    run('nested');
    t.same(ext.events, ['5', '26:10']);
    ext.mark = () => ({
        valueOf () {
            ext.events.push('convert');
            return 7;
        }
    });
    run('nested');
    t.same(ext.events, ['convert', '34:14'], '组内对象转换只触发一次');
    ext.mark = AutoExtension.prototype.mark;
    t.equal(sources.length, nestedCount);

    // 左边的调用可能在编译后换成有副作用的实现，右边的读取必须等它执行完。
    add('order', 'event_whenflagclicked', null, {}, {}, 'out2');
    add('out2', 'autotest_log', 'order', {X: 'total'});
    add('total', 'autotest_calc', 'out2', {A: 'first', B: 'second'});
    add('first', 'autotest_double', 'total', {}, {X: '3'});
    add('second', 'autotest_mark', 'total', {}, {X: '2'});
    run('order');
    t.same(ext.events, ['2', '14:6']);
    ext.double = () => {
        ext.events.push('first');
        return 5;
    };
    run('order');
    t.same(ext.events, ['first', '2', '12:5']);
});
