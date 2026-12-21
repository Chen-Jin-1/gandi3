// node src/vm/compileProfiles/__tests__/communityProfiles.mjs
// COMMUNITY_EXTENSION_DIR 指向参考扩展的 extensions 目录时，另跑真实扩展与 VM 的差分测试。
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const {outputFiles} = await build({
    stdin: {
        contents: "export * from './communityProfiles'; export * from './matrixSimd';",
        resolveDir: fileURLToPath(new URL('../', import.meta.url))
    },
    platform: 'node', format: 'esm', bundle: true, write: false
});
const moduleURL = 'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64');
const {communityProfiles, prepareMatrixSimd, multiplySimd} = await import(moduleURL);
const profiles = Object.fromEntries(communityProfiles.map(p => [p.id, p]));
for (const profile of communityProfiles) assert.equal(profile.matches({}), false);
assert.equal(profiles.qxsckvarandlist.blocks.forEach, undefined);
assert.equal(profiles.qxsckvarandlist.blocks.forEachList, undefined);

const makeMatrix = (rows, columns) => Array.from({length: rows}, (_, i) =>
    Array.from({length: columns}, (_, j) => ((i * 7 + j * 3) % 19 - 9) / 7));
const left = makeMatrix(32, 32);
const right = makeMatrix(32, 33);
assert.equal(multiplySimd(left, right), undefined, '启动前用同步 JS 计算');
const first = prepareMatrixSimd();
assert.equal(prepareMatrixSimd(), first);
assert.equal(multiplySimd(left, right), undefined, '加载期间也可以继续执行');
await first;
assert.equal(multiplySimd([[1]], [[2]]), undefined, '小矩阵省去拷贝');
for (const [m, k, n] of [[32, 32, 32], [33, 61, 31], [91, 113, 77], [67, 17, 39], [32, 32, 33]]) {
    const a = makeMatrix(m, k);
    const b = makeMatrix(k, n);
    const expected = a.map(row => b[0].map((_, j) =>
        row.reduce((sum, x, i) => sum + x * b[i][j], 0)));
    assert.deepEqual(multiplySimd(a, b), expected, '非整组列、扩容和内存复用都保持累加顺序');
}
assert.equal(multiplySimd(makeMatrix(1024, 8), makeMatrix(8, 1024)), undefined, '超过内存预算');

// 用真实的 Worker 处理函数同步传递消息，覆盖奇数行拆分、共享内存复用和超时后回退。
const buildRows = async file => (await build({
    entryPoints: [fileURLToPath(new URL('../' + file, import.meta.url))],
    bundle: true, write: false, format: 'iife', globalName: 'api',
    define: {'import.meta.url': JSON.stringify('https://example.invalid/')}
})).outputFiles[0].text;
const workerCode = await buildRows('matrixRows.worker.ts');
let jobs = 0;
let stopped = false;
class LocalWorker {
    constructor () {
        this.scope = {postMessage: data => this.onmessage({data})};
        new Function('self', workerCode)(this.scope);
    }
    postMessage (data) {
        if (data.buffer && ++jobs === 3) return;
        this.scope.onmessage({data});
    }
    terminate () {
        stopped = true;
    }
}
const parallel = new Function('Worker', 'globalThis', 'navigator',
    await buildRows('matrixSimd.ts') + '\nreturn api;')(LocalWorker, {crossOriginIsolated: true}, {hardwareConcurrency: 2});
await parallel.prepareMatrixSimd();
for (const rows of [257, 261, 257, 259, 257]) {
    const a = makeMatrix(rows, 256);
    const b = makeMatrix(256, 257);
    assert.deepEqual(parallel.multiplySimd(a.slice(), b), multiplySimd(a, b));
}
assert.equal(jobs, 3);
assert.equal(stopped, true);

// 真实线程的时序由浏览器验证。这里按同步顺序验证三个辅助线程的行范围和结果拼接。
let created = 0;
let sent = 0;
class RowWorker extends LocalWorker {
    constructor () {
        super();
        created++;
    }
    postMessage (data) {
        if (data.buffer) sent++;
        this.scope.onmessage({data});
    }
}
const lanes = new Function('Worker', 'globalThis', 'navigator', 'document',
    await buildRows('matrixSimd.ts') + '\nreturn api;')(RowWorker, {crossOriginIsolated: true}, {hardwareConcurrency: 8}, {});
await lanes.prepareMatrixSimd();
const many = makeMatrix(387, 384);
const wide = makeMatrix(384, 385);
assert.deepEqual(lanes.multiplySimd(many.slice(), wide), multiplySimd(many, wide));
assert.equal(created, 3);
assert.equal(sent, 3);
const {pack} = new Function(await buildRows('matrixGpu.js') + '\nreturn api;')();
assert.deepEqual(Array.from(pack(new Float64Array([2, 4]), 1, 1, 1)), [1, 1, 1, 2, 4]);
for (const input of [[2.5, 4], [NaN, 1], [65536, 65536], [Infinity, 0], [-2147483648, -1]]) {
    assert.equal(pack(new Float64Array(input), 1, 1, 1), null);
}

// 模拟宿主允许检测 Wasm，但在实际编译时拒绝。失败后不会反复请求。
const blocked = await import(moduleURL + '#blocked');
const instantiate = WebAssembly.instantiate;
let attempts = 0;
try {
    WebAssembly.instantiate = async () => {
        attempts++;
        throw new WebAssembly.CompileError('blocked');
    };
    await blocked.prepareMatrixSimd();
    await blocked.prepareMatrixSimd();
    assert.equal(attempts, 1);
    assert.equal(blocked.multiplySimd(left, right), undefined);
} finally {
    WebAssembly.instantiate = instantiate;
}

const math = profiles['DilemmaGX.3dm'];
const reporter = (name, inputs) => ({
    kind: 'compat', opcode: math.id + '_' + name, fields: {}, inputs, compile: math.blocks[name]
});
const vector = (name, size) => reporter('newV' + size,
    Object.fromEntries(['x', 'y', 'z'].slice(0, size).map(axis => [axis, {kind: 'var.get', name: name + axis}])));
const fuse = math.blocks.magnitudeV3.fuse;
assert.equal(fuse(reporter('magnitudeV3', {a: vector('a', 2)})), undefined);
assert.equal(fuse(reporter('magnitudeV3', {a: {...vector('a', 3), compile: null}})), undefined);
assert.equal(fuse(reporter('magnitudeV2', {a: vector('a', 2), extra: {}})), undefined);

for (const size of [2, 3]) {
    const a = vector('a', size);
    const b = vector('b', size);
    const inputs = {ax: '3', ay: 4, az: '12', bx: 'bad', by: 4, bz: 0};
    for (const [op, expected] of [
        ['magnitude', size === 2 ? 5 : 13], ['distance', size === 2 ? 3 : Math.sqrt(153)], ['dotProductOf', 16]
    ]) {
        const result = fuse(reporter(op + 'V' + size, op === 'magnitude' ? {a} : {a, b}));
        const locals = [];
        const calls = [];
        const js = result.compile.js({}, {local: () => 't' + locals.push(0)});
        const expression = js.replace(/\$(\w+)/g, (_, key) => `read("${result.inputs[key].name}")`);
        const run = new Function('read', `let ${locals.map((_, i) => 't' + (i + 1))}; return ${expression}`);
        assert.equal(run(key => {
            calls.push(key);
            return inputs[key];
        }), expected);
        assert.deepEqual(calls, Object.keys(result.compile.args), 'evaluate coordinates once, in order');
    }
}

const root = process.env.COMMUNITY_EXTENSION_DIR;
if (!root) {
    console.log('Matrix SIMD and vector fusion passed. SKIP external sources (COMMUNITY_EXTENSION_DIR unset)');
} else {
    const require = createRequire(new URL('../../../../../vm/package.json', import.meta.url));
    const vm = require('./test/fixtures/make-test-vm')();
    const rt = vm.runtime;
    globalThis.window = globalThis;
    globalThis.Scratch = {...require('./src/extension-support/tw-extension-api-common'), vm};
    for (const p of communityProfiles) vm.extensionManager.addCompileProfile(p);
    const files = [
        'DilemmaGX/3DMath/Three', 'qxsck/matrix', 'qxsck/data-analysis', 'qxsck/easy-struct',
        'qxsck/var-and-list', 'six-6/regexp', 'six-6/datetime', 'Fath/Turbowarp/BigInt'
    ];
    for (const file of files) {
        delete globalThis.tempExt;
        const source = readFileSync(join(root, file + '.js'), 'utf8');
        // 参考版数据分析构造函数有一处全角分号。
        new Function(source.replace('this.runtime = runtime；', 'this.runtime = runtime;'))();
        const instance = new globalThis.tempExt.Extension(rt);
        vm.extensionManager._registerInternalExtension(instance);
        const {id} = instance.getInfo();
        const installed = rt._blockInfo.find(group => group.id === id).blocks;
        assert.deepEqual(installed.filter(b => b.info?.compileSpec?.sync).map(b => b.info.opcode).sort(),
            Object.keys(profiles[id].blocks).sort(), id);
    }

    const fov = rt._blockInfo.find(group => group.id === math.id).blocks
        .find(b => b.info?.opcode === 'changeFov').info.compileSpec;
    assert.ok(fov.js);
    assert.ok(fov.isCurrent({inputs: {dist: {}}, fields: {}}));
    assert.ok(fov.isCurrent({inputs: {dist: {}, cam: {}}, fields: {}}));
    assert.equal(fov.isCurrent({inputs: {cam: {}, dist: {}}, fields: {}}), false);
    assert.equal(fov.isCurrent({inputs: {}, fields: {}}), false);
    const data = rt.extensionInstances.qxsckdataanalysis;
    const lists = {a: {value: [1, 3, 'a', 2, 2, 0]}, b: {value: ['b', 1, 4, -0]}};
    const util = {target: {lookupVariableById: id => lists[id]}};
    const check = (instance, opcode, args) => {
        const call = rt.getOpcodeFunction(instance.getInfo().id + '_' + opcode);
        assert.deepEqual(call(args, util), instance[opcode](args, util));
    };
    for (const OPER of ['intersection', 'complement', 'symmetricDifference', 'union']) {
        check(data, 'binaryOper', {NUMBERS: '2 4 2 6', NUMBERS2: '[4,2,3]', OPER});
        const args = {NUMBERS: 'a', NUMBERS2: 'b', OPER};
        check(data, 'binaryOperList', args);
        lists.a.value.push(4);
        check(data, 'binaryOperList', args);
        check(data, 'binaryOperList', {...args, NUMBERS: 'empty'});
    }

    const matrix = rt.extensionInstances.qxsckmatrix;
    const large = {ARR: JSON.stringify(makeMatrix(80, 79)), ARR2: JSON.stringify(makeMatrix(79, 81)), OPER: '*'};
    assert.ok(large.ARR.length > 65536);
    check(matrix, 'matrixOper', large);
    const originalMul = matrix.mulMatrix;
    matrix.mulMatrix = () => [[42]];
    check(matrix, 'matrixOper', large);
    matrix.mulMatrix = originalMul;
    const args = {ARR: '[[1,2],[3,4]]', ARR2: '[[0,3],[2,1]]', NUM: 2};
    for (const OPER of ['*', '+', '-']) {
        args.OPER = OPER;
        for (const ARR of ['[[1,2],[3,4]]', '[[1,2],[3,4]]', '[["2",null]]', '[[1],[2,3]]', '[]', 'bad']) {
            args.ARR = ARR;
            for (const name of Object.keys(profiles.qxsckmatrix.blocks)) check(matrix, name, args);
        }
    }
    args.ARR = {toString: () => '[[1]]'};
    check(matrix, 'matrixTrace', args);
    args.ARR.toString = () => '[[2]]';
    check(matrix, 'matrixTrace', args);
    args.ARR = '[[3]]';
    check(matrix, 'matrixTrace', args);
    matrix.traceMatrix = () => 42;
    check(matrix, 'matrixTrace', args);
    vm.disposeAll();
    console.log('Community extension registration and differential checks passed');
}
