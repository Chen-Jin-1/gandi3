// 普通 Function#toString 无法区分全局 Math 和扩展闭包中的同名对象。
// 在类声明所在的作用域留下只读查询，真正用到该方法时再验证引用。
// 只处理顶层、无静态初始化的类，保持类和方法本身的源码完整。
const scopes = new WeakMap();
const record = (prototype, scope) => {
    try {
        for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(prototype))) {
            if (typeof descriptor.value === 'function') scopes.set(descriptor.value, scope);
        }
    } catch (e) {
        // 可选的记录失败时，仍然继续加载扩展。
    }
};

const namespaces = ['Math', 'Number', 'String', 'Cast', 'Scratch'];
const prepare = (source, syntax, importer) => {
    const capture = '__gandiRecordReporterScope__';
    if (source.includes(capture)) return null;
    const classes = syntax.body.filter(node => node.type === 'ClassDeclaration' && !node.superClass &&
        !namespaces.includes(node.id.name) &&
        node.body.body.every(member => !member.static && !member.computed && member.type !== 'StaticBlock') &&
        /\b(?:Math|Number|String|Cast)\b/.test(source.slice(node.start, node.end)));
    if (!classes.length) return null;
    const parts = [];
    let start = 0;
    for (const node of classes) {
        parts.push(source.slice(start, node.end));
        const name = node.id.name;
        const body = source.slice(node.start, node.end);
        const getters = namespaces.filter(key => body.includes(key)).map(key => `${key}:()=>${key}`);
        parts.push(`;${capture}(${name}.prototype, {${getters.join(',')}});`);
        start = node.end;
    }
    parts.push(source.slice(start));
    // 在外层传入记录函数，扩展看到的 this、arguments、导入参数与原先相同。
    // eslint-disable-next-line no-new-func
    const factory = new Function(capture, `"use strict"; return function (${importer}) {\n${parts.join('')}\n}`);
    return factory(record);
};

module.exports = {prepare, get: method => scopes.get(method)};
