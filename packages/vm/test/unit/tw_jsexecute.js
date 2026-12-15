const {test} = require('tap');
const jsexecute = require('../../src/compiler/jsexecute');
const Cast = require('../../src/util/cast');
const {stringify} = require('@turbowarp/json');

const evaluateRuntimeFunction = functionName => jsexecute.scopedEval(functionName);

test('runtimeFunctions are valid', t => {
    for (const functionName of Object.keys(jsexecute.runtimeFunctions)) {
        const fn = evaluateRuntimeFunction(functionName);
        t.type(fn, 'function', `${functionName} is function`);
    }
    t.end();
});

test('all runtimeFunctions can be used together', t => {
    const script = Object.keys(jsexecute.runtimeFunctions).join(';');
    jsexecute.scopedEval(script);
    t.end();
});

test('取字符后转数字与直接读字符串一致，包括十进制位数变化的边界', t => {
    const digit = evaluateRuntimeFunction('letterAsNumber');
    const values = [0, -0, -123, 1.25, 1e-8, 1e21, NaN, Infinity, '0012', '文字3', true, ''];
    for (let power = 1; power <= 1e15; power *= 10) values.push(power - 1, power, power + 1);
    const positions = [-1, 0, 1.9, '2', NaN, ...Array.from({length: 17}, (_, i) => i + 1)];
    for (const value of values) {
        const expected = positions.map(i => +String(value)[(i | 0) - 1] || 0);
        t.same(positions.map(i => digit(value, i)), expected, String(value));
    }
    t.end();
});

test('动态列表下标：读取和替换按相同规则取整，越界不写入、不标脏', t => {
    const get = evaluateRuntimeFunction('listGet');
    const replace = evaluateRuntimeFunction('listReplace');
    for (const [index, item] of [[1, 'a'], [1.9, 'a'], ['2', 'b'], [2.5, 'b'], ['last', 'b'],
        [0, ''], [-1, ''], [3, ''], [NaN, ''], [Infinity, ''], ['all', '']]) {
        const list = {value: ['a', 'b'], _monitorUpToDate: true};
        t.equal(get(list.value, index), item, String(index));
        replace(list, index, 'x');
        t.same(list.value, ['a', 'b'].map(v => v === item ? 'x' : v));
        t.equal(list._monitorUpToDate, !item);
    }
    t.end();
});

test('comparison functions are equivalent to Cast.compare', t => {
    const VALUES = [
        0,
        -0,
        1,
        '0',
        '',
        '.',
        true,
        false,
        'true',
        'false',
        'true ',
        'apple',
        'Apple',
        'Apple ',
        ' 123',
        ' 123.0',
        '+123.5',
        123,
        0.23,
        '0.23',
        '.23',
        '-.23',
        '0.0',
        NaN,
        'NaN',
        Infinity,
        -Infinity,
        'Infinity',
        '-Infinity',
        '\t',
        '\r\n\u00a0'
    ];
    const compareEqual = evaluateRuntimeFunction('compareEqual');
    const compareGreaterThan = evaluateRuntimeFunction('compareGreaterThan');
    const compareLessThan = evaluateRuntimeFunction('compareLessThan');
    for (const a of VALUES) {
        for (const b of VALUES) {
            // Because there are so many tests, calling t.ok() each time is actually quite slow,
            // so only call into tap when something failed.
            const cast = Cast.compare(a, b);
            if (compareEqual(a, b) !== (cast === 0)) {
                t.fail(`${stringify(a)} should be === ${stringify(b)}`);
            }
            if (compareGreaterThan(a, b) !== (cast > 0)) {
                t.fail(`${stringify(a)} should be > ${stringify(b)}`);
            }
            if (compareLessThan(a, b) !== (cast < 0)) {
                t.fail(`${stringify(a)} should be < ${stringify(b)}`);
            }
        }
    }
    t.end();
});
