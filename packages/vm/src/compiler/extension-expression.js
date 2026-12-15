/**
 * 没有 compile 声明的本地扩展也能用位置参数执行简单表达式。只从白名单语法生成代码，
 * 不执行扩展做探测，也不把扩展源码、变量名或闭包中的全局名字搬进作品脚本。
 */
const {parse} = require('acorn');
const Hot = require('./extension-hot');
const scopeOf = require('../extension-support/extension-expression-scope').get;

const reporters = new WeakMap();
const operators = new Set([
    '+', '-', '*', '/', '%', '**', '&', '|', '^', '<<', '>>', '>>>',
    '==', '!=', '===', '!==', '<', '<=', '>', '>=', '&&', '||', '??'
]);

const parseFunction = source => {
    const options = {ecmaVersion: 'latest'};
    try {
        // 类方法是最常见的写法。函数和箭头形式另按表达式解析。
        const tree = parse(`({${source}\n})`, options);
        return tree.body[0].expression.properties[0].value;
    } catch (e) {
        const tree = parse(`(${source}\n)`, options);
        return tree.body[0].expression;
    }
};

// 入口方法从参数对象取值，辅助方法只接受位置参数。限制为一层，避免递归、闭包及代码膨胀。
const analyze = (method, instance) => {
    const source = Function.prototype.toString.call(method);
    if (source.length > 2048) return null;
    const fn = parseFunction(source);
    if (!['FunctionExpression', 'ArrowFunctionExpression'].includes(fn.type) ||
        fn.async || fn.generator || fn.params.length > (instance ? 3 : 8)) return null;

    const slots = [];
    const slot = key => {
        let index = slots.indexOf(key);
        if (index < 0) index = slots.push(key) - 1;
        return `x${index}`;
    };
    const locals = new Map();
    const param = instance && fn.params[0];
    // 有些扩展统一声明 (args, util, blockInfo)。只允许完全没用到的普通形参；
    // 不把它们加入 locals，函数体一旦引用就会放弃优化。
    if (instance && fn.params.slice(1).some(arg => arg.type !== 'Identifier' || arg.name === param.name)) return null;
    if (!instance) {
        for (const arg of fn.params) {
            if (arg.type !== 'Identifier' || locals.has(arg.name)) return null;
            locals.set(arg.name, slot(arg.name));
        }
    } else if (param && param.type === 'ObjectPattern') {
        for (const entry of param.properties) {
            if (entry.type !== 'Property' || entry.computed || entry.key.type !== 'Identifier' ||
                entry.value.type !== 'Identifier') return null;
            locals.set(entry.value.name, slot(entry.key.name));
        }
    } else if (param && param.type !== 'Identifier') return null;

    const helpers = new Map();
    const builtins = new Set();
    const shadowed = new Set(fn.params.map(arg => arg.name));
    for (const key of locals.keys()) shadowed.add(key);
    if (fn.id) shadowed.add(fn.id.name);
    let formatsText = false;
    let builtinCalls = 0;
    let branches = false;
    const emit = node => {
        switch (node.type) {
        case 'Literal':
            if (node.regex || node.bigint) return null;
            if (typeof node.value === 'number' && !Number.isFinite(node.value)) return null;
            if (['number', 'string', 'boolean'].includes(typeof node.value) || node.value === null) {
                return JSON.stringify(node.value);
            }
            return null;
        case 'Identifier':
            return locals.get(node.name) || null;
        case 'TemplateLiteral': {
            formatsText = true;
            // 包含的表达式也只接受基本值，字符串拼接与模板插值的转换一致。
            let text = JSON.stringify(node.quasis[0].value.cooked);
            for (let i = 0; i < node.expressions.length; i++) {
                const part = emit(node.expressions[i]);
                if (!part) return null;
                text += ` + ${part} + ${JSON.stringify(node.quasis[i + 1].value.cooked)}`;
            }
            return `(${text})`;
        }
        case 'MemberExpression':
            if (param && param.type === 'Identifier' && node.object.type === 'Identifier' &&
                node.object.name === param.name && !node.optional) {
                if (!node.computed) return slot(node.property.name);
                if (node.property.type === 'Literal' && typeof node.property.value === 'string') {
                    return slot(node.property.value);
                }
            }
            return null;
        case 'CallExpression': {
            const callee = node.callee;
            if (instance && !node.optional && scopeOf(method) &&
                (callee.type !== 'MemberExpression' || callee.object.type !== 'ThisExpression')) {
                builtinCalls++;
                return Hot.builtin(node, shadowed, builtins, emit);
            }
            // 箭头函数的 this 属于外部作用域。只接受由扩展实例作接收者的普通方法。
            if (!instance || fn.type === 'ArrowFunctionExpression' || node.optional ||
                callee.type !== 'MemberExpression' || callee.object.type !== 'ThisExpression' ||
                callee.computed || callee.optional || callee.property.type !== 'Identifier') return null;
            const name = callee.property.name;
            if (!helpers.has(name)) {
                if (helpers.size >= 4) return null;
                const helper = findMethod(instance, name);
                if (typeof helper !== 'function') return null;
                const plan = analyze(helper, null);
                if (!plan) return null;
                helpers.set(name, {method: helper, plan});
            }
            const {plan} = helpers.get(name);
            if (node.arguments.length !== plan.slots.length) return null;
            const args = node.arguments.map(emit);
            if (args.includes(null)) return null;
            return `(${plan.code})(${args.join(', ')})`;
        }
        case 'UnaryExpression': {
            if (!['+', '-', '!', '~', 'typeof'].includes(node.operator)) return null;
            const argument = emit(node.argument);
            return argument && `(${node.operator} ${argument})`;
        }
        case 'BinaryExpression':
        case 'LogicalExpression': {
            if (!operators.has(node.operator)) return null;
            if (node.type === 'LogicalExpression') branches = true;
            const left = emit(node.left);
            const right = emit(node.right);
            return left && right && `(${left} ${node.operator} ${right})`;
        }
        case 'ConditionalExpression': {
            branches = true;
            const test = emit(node.test);
            const yes = emit(node.consequent);
            const no = emit(node.alternate);
            return test && yes && no && `(${test} ? ${yes} : ${no})`;
        }
        default:
            return null;
        }
    };

    let result = fn.body;
    let prelude = '';
    if (result.type === 'BlockStatement') {
        const statements = result.body;
        const last = statements[statements.length - 1];
        if (!last || last.type !== 'ReturnStatement' || !last.argument) return null;
        for (const statement of statements) {
            if (statement.type === 'VariableDeclaration') {
                for (const decl of statement.declarations) shadowed.add(decl.id.name);
            }
        }
        for (const statement of statements.slice(0, -1)) {
            if (statement.type !== 'VariableDeclaration' || statement.kind !== 'const') return null;
            for (const decl of statement.declarations) {
                if (decl.id.type !== 'Identifier') return null;
                const init = emit(decl.init);
                if (!init) return null;
                const name = `c${locals.size}`;
                prelude += `const ${name} = ${init}; `;
                locals.set(decl.id.name, name);
            }
        }
        result = last.argument;
    }
    const expression = emit(result);
    if (!expression || slots.length > 16 || slots.includes('__proto__')) return null;
    const parameters = slots.map((key, i) => `x${i}`).join(', ');
    const code = `(${parameters}) => { ${prelude}return ${expression}; }`;
    if (code.length > 4096) return null;
    // 身份检查会读取词法绑定。短路和三元表达式里可能有永远不会读取的名字。
    if (builtins.size && (helpers.size || branches)) return null;
    if (builtinCalls === 1 && Hot.isCheap(builtins.values().next().value)) return null;
    return {slots, code, helpers, builtins: Array.from(builtins), formatsText: formatsText && !helpers.size};
};

// 注册时只记下原语的归属。第一次编译用到它的脚本时再分析，失败也缓存。
const register = (primitive, instance, name) => {
    if (typeof name === 'string') reporters.set(primitive, {instance, name});
};

const findMethod = (instance, name) => {
    // 代理可以自定义原型链，限定查找深度，避免循环。
    let owner = instance;
    for (let i = 0; owner && i < 16; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(owner, name);
        if (descriptor) return descriptor.value;
        owner = Object.getPrototypeOf(owner);
    }
};

const lookup = primitive => {
    const binding = reporters.get(primitive);
    if (!binding) return null;
    if (binding.plan === undefined) {
        binding.plan = null;
        try {
            // 不读 getter。绑定函数、代理函数和宿主函数没有可分析的函数体。
            const method = findMethod(binding.instance, binding.name);
            if (typeof method === 'function') {
                const plan = analyze(method, binding.instance);
                if (plan) {
                    const {slots, code, helpers, builtins, formatsText} = plan;
                    const names = Array.from(helpers.keys());
                    binding.method = method;
                    binding.helpers = names.map(name => helpers.get(name).method);
                    const signature = JSON.stringify(builtins.length ?
                        [binding.name, slots, code, names, builtins] : [binding.name, slots, code, names]);
                    binding.plan = {slots, code, name: binding.name, signature, helpers: names, builtins, formatsText};
                }
            }
        } catch (e) {
            // 不支持的函数语法继续走原调用。
        }
    }
    return binding.plan;
};

// 预编译作品在另一台机器上可能加载了同名不同实现，绑定工厂时重新对照表达式。
const bind = (primitive, signature) => {
    const plan = lookup(primitive);
    return plan && plan.signature === signature ? reporters.get(primitive) : null;
};

module.exports = {register, lookup, bind};
