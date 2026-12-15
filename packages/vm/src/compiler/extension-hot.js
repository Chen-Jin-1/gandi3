/**
 * 按积木调用点采样。只对类型稳定的基本值生成一个专用版本，不用作品里的值拼接源码。
 * 每个调用点仅在预热阶段采样，动态对象、异步方法和频繁变型继续交给原调用。
 */
const Cast = require('../util/cast');
const scopeOf = require('../extension-support/extension-expression-scope').get;

const math = new Set([
    'abs', 'ceil', 'floor', 'round', 'trunc', 'sign', 'min', 'max', 'sqrt', 'cbrt', 'pow', 'hypot',
    'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'log', 'log2', 'log10', 'exp', 'imul', 'fround'
]);
const strings = new Set(['toLowerCase', 'toUpperCase', 'trim', 'includes', 'startsWith', 'endsWith',
    'indexOf', 'lastIndexOf', 'charAt', 'charCodeAt', 'slice', 'substring']);
const casts = new Set(['toNumber', 'toString', 'toBoolean']);
// 单次廉价运算通常已被 JS 引擎内联，额外采样和身份检查的开销会超过收益。
const cheap = new Set(['Math.abs', 'Math.ceil', 'Math.floor', 'Math.round', 'Math.trunc', 'Math.sign',
    'Math.min', 'Math.max', 'Math.imul', 'Math.fround', 'Math.sqrt', 'Number', 'Cast.toNumber', 'Scratch.Cast.toNumber']);
const originals = Object.freeze({
    Math, Number, String, Boolean, Cast, isNaN: Number.isNaN,
    ...Object.fromEntries(Array.from(math, name => ['Math.' + name, Math[name]])),
    ...Object.fromEntries(Array.from(strings, name => ['String.prototype.' + name, String.prototype[name]])),
    ...Object.fromEntries(Array.from(casts, name => ['Cast.' + name, Cast[name]]))
});

const member = node => node.type === 'MemberExpression' && !node.computed && !node.optional &&
    node.property.type === 'Identifier';

// 只接受固定的调用形式。比如 String(x).slice(...) 的接收者必为字符串，x.slice(...) 则未知。
const builtin = (node, shadowed, dependencies, emit) => {
    const callee = node.callee;
    let path;
    let receiver;
    if (callee.type === 'Identifier' && (callee.name === 'Number' || callee.name === 'String')) {
        path = callee.name;
    } else if (member(callee)) {
        const object = callee.object;
        const name = callee.property.name;
        if (object.type === 'Identifier' && object.name === 'Math' && math.has(name)) {
            path = 'Math.' + name;
        } else if (object.type === 'Identifier' && object.name === 'Cast' && casts.has(name)) {
            path = 'Cast.' + name;
        } else if (member(object) && object.object.type === 'Identifier' && object.object.name === 'Scratch' &&
            object.property.name === 'Cast' && casts.has(name)) {
            path = 'Scratch.Cast.' + name;
        } else if (object.type === 'CallExpression' && object.callee.type === 'Identifier' &&
            object.callee.name === 'String' && strings.has(name)) {
            receiver = emit(object);
            if (!receiver) return null;
            path = 'String.prototype.' + name;
        }
    }
    if (!path || shadowed.has(path.split('.')[0])) return null;
    const args = node.arguments.map(emit);
    if (args.includes(null)) return null;
    dependencies.add(path);
    if (receiver) return `(${receiver}).${callee.property.name}(${args.join(', ')})`;
    return `originals[${JSON.stringify(path.replace(/^Scratch\./, ''))}](${args.join(', ')})`;
};

const compile = (binding, positions, arity, types, repeat) => {
    const {plan} = binding;
    const values = Array.from({length: arity}, (_, i) => `v${i}`);
    const args = positions.map(i => values[i]);
    const params = ['thread', 'id', ...values].join(', ');
    const guards = ['thread.status === 0', `instance[${JSON.stringify(plan.name)}] === method`];
    args.forEach((arg, i) => guards.push(`typeof ${arg} === "${types[i]}"`));
    // 每次检查词法绑定和方法身份；被替换的内置函数也可能返回 Promise。
    const checked = new Set();
    for (const path of plan.builtins) {
        const root = path.split('.')[0];
        const target = root === 'Scratch' ? 'Cast' : root;
        const owner = root === 'Scratch' ? 'scope.Scratch()?.Cast' : `scope.${root}()`;
        checked.add(`${owner} === originals.${target}`);
        if (path !== root) {
            const key = path.replace(/^Scratch\./, '');
            checked.add(`originals.${key} === originals["${key}"]`);
            if (key === 'Cast.toNumber') checked.add('Number === originals.Number && Number.isNaN === originals.isNaN');
            if (key === 'Cast.toString') checked.add('String === originals.String');
            if (key === 'Cast.toBoolean') {
                checked.add('Boolean === originals.Boolean && String === originals.String');
                checked.add('String.prototype.toLowerCase === originals["String.prototype.toLowerCase"]');
            }
        }
    }
    guards.push(...checked);
    const compute = `expression(${args.join(', ')})`;
    let setup = '';
    let body = `return ${compute};`;
    if (repeat) {
        const keys = args.map((arg, i) => `k${i}`);
        const same = args.map((arg, i) => `Object.is(${keys[i]}, ${arg})`).join(' && ');
        const save = args.map((arg, i) => `${keys[i]} = ${arg};`).join(' ');
        const limits = args.filter((arg, i) => types[i] === 'string').map(arg => `${arg}.length <= 4096`);
        limits.push('(typeof result !== "string" || result.length <= 4096)');
        setup = `let cached, ${keys.join(', ')};`;
        body = `if (cached !== undefined && ${same}) return cached;
            const result = ${compute};
            if (${limits.join(' && ')}) { ${save} cached = result; }
            return result;`;
    }
    // eslint-disable-next-line no-new-func
    return new Function('instance', 'method', 'originals', 'scope', 'fallback', `
        "use strict";
        const expression = ${plan.code};
        ${setup}
        return function (${params}) {
            if (${guards.join(' && ')}) { ${body} }
            return fallback(${params});
        };`);
};

// 同一扩展的多个角色/克隆可以共用工厂，运行状态和缓存值仍归各自脚本实例。
const factories = new WeakMap();
const specialize = (binding, positions, arity, types, repeat, scope, fallback) => {
    const {instance, method, plan} = binding;
    const key = JSON.stringify([positions, arity, types, repeat]);
    if (!factories.has(plan)) factories.set(plan, new Map());
    const versions = factories.get(plan);
    if (!versions.has(key)) {
        if (versions.size >= 8) return fallback;
        versions.set(key, compile(binding, positions, arity, types, repeat));
    }
    return versions.get(key)(instance, method, originals, scope, fallback);
};

const prepare = (binding, positions, arity, fallback) => {
    const site = {hot: fallback, cold: null};
    if (!binding || !positions.length || arity > 16) return site;
    const {method, plan} = binding;
    const scope = scopeOf(method);
    if (plan.builtins.some(path => !scope || !scope[path.split('.')[0]])) return site;
    let types;
    let previous;
    let repeats = 0;
    let count = 0;
    let budget = 256;
    site.hot = null;
    site.cold = function (thread, id, ...values) {
        const args = positions.map(i => values[i]);
        const current = args.map(arg => typeof arg);
        const valid = current.every(type => type === 'number' || type === 'string' || type === 'boolean');
        if (!valid || (types && types.some((type, i) => type !== current[i]))) {
            types = previous = null;
            repeats = count = 0;
        }
        if (valid) {
            types = current;
            if (previous && args.every((arg, i) => Object.is(arg, previous[i]))) repeats++;
            previous = args.some(arg => typeof arg === 'string' && arg.length > 4096) ? null : args;
            count++;
        }
        if (--budget === 0 || count === 64) {
            site.hot = fallback;
            site.cold = null;
            const repeat = repeats >= 32;
            if (count === 64 && (repeat || plan.builtins.length)) {
                try {
                    site.hot = specialize(binding, positions, arity, types, repeat, scope, fallback);
                } catch (e) {
                    // 不支持动态编译的环境保留原调用。
                }
            }
        }
        return fallback(thread, id, ...values);
    };
    return site;
};

module.exports = {builtin, prepare, isCheap: path => cheap.has(path)};
