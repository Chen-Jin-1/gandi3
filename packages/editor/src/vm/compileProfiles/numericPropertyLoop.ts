/**
 * 只改写循环体只含数值运算的 repeat。首次进入和计时器让出后恢复时，都检查包装、属性和下标起点。
 * 循环内直接访问 JS 数据。动态下标失效时，VM 从当前轮开始执行原来的积木。
 */
interface Variable {
    id: string;
    scope: string;
    numeric: boolean;
    isCloud: boolean;
}

interface Node {
    kind: string;
    opcode?: string;
    variable?: Variable;
    value?: Node | string | number;
    left?: Node;
    right?: Node;
    inputs?: Record<string, Node>;
    fields?: Record<string, string>;
    compile?: {sync?: boolean; js?: unknown; args?: Record<string, string>};
    obj?: Node;
    prop?: Node;
    path?: Node[];
    op?: string;
}

interface Generator {
    localVariables: {next(): string};
    referenceVariable(variable: Variable): string;
    referenceVariableSlot(variable: Variable): string;
    safeConstantInput(value: string | number): {asSafe(): string};
}

interface LoopExtension {
    _getActualIdx(key: number, list: unknown[], allowString: boolean, rangeFix: boolean, randomRangeFix: number): unknown;
    __getDeepestObjAndProp(obj: Record<PropertyKey, unknown>, path: unknown[], key: PropertyKey): unknown;
    generateExtConfig?(): {enableCompile: boolean; extremeMode: boolean};
}

export interface LoopRuntime {
    extensionInstances?: Record<string, unknown>;
    compilerLoopProfiles?: Map<string, ReturnType<typeof makeProfile>>;
}

const arithmetic = new Set(['op.add', 'op.subtract', 'op.multiply', 'op.divide', 'op.mod']);
const fieldName = /^[a-zA-Z_\u3400-\u9fff][a-zA-Z_0-9\u3400-\u9fff]*$/;
const numericSlot = (v?: Variable): v is Variable => Boolean(v?.numeric && !v.isCloud);

// 检查描述符，不调用 getter。直接写只适用于已存在的可写属性。
const numericProperty = (data: object, key: string | number): boolean => {
    const property = Object.getOwnPropertyDescriptor(data, key);
    return property?.writable === true && typeof property.value === 'number';
};

const makeProfile = (runtime: LoopRuntime, ext: LoopExtension, id: string, market: boolean) => {
    const read = id + '_getPropOfObject';
    const write = id + '_setPropOfObject';

    const prepare = (variable: object, keys: (number | string)[], dynamic: boolean, count: number, slots: object[],
        parent: string | null = null) => {
        if (runtime.extensionInstances?.[id] !== ext) return;
        if (market) {
            const config = ext.generateExtConfig?.();
            if (!config?.enableCompile || config.extremeMode) return;
        }
        // 跨场景和旧编译产物可能拿到带取值器的占位槽，不能提前读取。
        if (slots.some(slot => !numericProperty(slot, 'v'))) return;
        const wrapper = Object.getOwnPropertyDescriptor(variable, 'value')?.value;
        if (!(wrapper instanceof String)) return;
        const root = Object.getOwnPropertyDescriptor(wrapper, 'value')?.value;
        if (!root || typeof root !== 'object') return;
        let data = root;
        if (parent !== null) {
            if (Array.isArray(root)) return;
            data = Object.getOwnPropertyDescriptor(root, parent)?.value;
            if (data instanceof String) data = Object.getOwnPropertyDescriptor(data, 'value')?.value;
        }
        if (!data || typeof data !== 'object') return;
        const array = Array.isArray(data);
        let base = 0;
        if (array) {
            // 两版对正整数的换算都只有 0 和 1 两种起点。每次进循环时按扩展当前配置取一次。
            const first = ext._getActualIdx(1, [0, 0], true, false, 0);
            if (first !== 0 && first !== 1) return;
            base = 1 - first;
        } else {
            // 如 TypedArray 会在每次写入时截断数值，不能把中间结果留在局部变量中。
            const prototype = Object.getPrototypeOf(data);
            if (prototype !== null && prototype !== Object.prototype) return;
        }
        if (dynamic) {
            // 逐项检查的成本必须能被循环摊薄；稀疏数组、混合类型走原实现。
            if (!array || data.length > count / 8) return;
            for (let i = 0; i < data.length; i++) {
                if (!numericProperty(data, i)) return;
            }
        }
        for (const key of keys) {
            if (array) {
                if (typeof key !== 'number' || key < base || key - base >= data.length) return;
                if (!numericProperty(data, key - base)) return;
            } else if (!numericProperty(data, key)) return;
        }
        // 旧版首次穿过普通子对象时会清除其原型。确认所有键都可用后让扩展自己完成这一步。
        if (!market && parent !== null && !array && Object.getPrototypeOf(data) !== null) {
            if (!Object.isExtensible(data)) return;
            ext.__getDeepestObjAndProp(root, [keys[0]], parent);
        }
        return {data, base};
    };

    const specialize = (gen: Generator, nodes: Node[], count: string) => {
        let receiver: Variable | undefined;
        let parent: string | null = null;
        const written = new Set<string>();
        const indices = new Set<string>();
        const slots = new Set<string>();
        const keys = new Map<number | string, {local: string; write: boolean}>();
        const state = gen.localVariables.next();
        const data = gen.localVariables.next();
        const base = gen.localVariables.next();

        const slot = (v: Variable) => {
            const name = gen.referenceVariableSlot(v);
            slots.add(name);
            return name;
        };

        const property = (node: Node, set: boolean) => {
            const opcode = set ? write : read;
            const next = market ? node.path?.[0] : node.inputs?.DYNAMIC_ARGS1;
            if (market) {
                if (node.kind !== opcode || !node.path || node.path.length > 1) return;
            } else {
                if (node.kind !== 'compat' || node.opcode !== opcode || !node.compile?.sync || node.compile.js) return;
                const count = (set ? 3 : 2) + (next ? 1 : 0);
                if (!node.inputs || !node.fields || Object.keys(node.inputs).length !== count ||
                    Object.keys(node.fields).length !== (set ? 1 : 0)) return;
            }
            const obj = market ? node.obj : node.inputs?.NAME_OR_OBJ;
            const first = market ? node.prop : node.inputs?.PROP;
            if (next && (first?.kind !== 'constant' || !fieldName.test(String(first.value)))) return;
            const path = next ? String(first?.value) : null;
            const key = next ?? first;
            if (obj?.kind !== 'var.get' || !obj.variable || obj.variable.numeric || obj.variable.isCloud) return;
            if (receiver && (receiver.id !== obj.variable.id || receiver.scope !== obj.variable.scope || parent !== path)) return;
            receiver = obj.variable;
            parent = path;
            if (key?.kind === 'constant') {
                const text = String(key.value);
                const number = Number(text);
                const numeric = Number.isSafeInteger(number) && number >= 0 && String(number) === text;
                if (!numeric && !fieldName.test(text)) return;
                // 固定键和值可放在局部变量里。动态下标可能指向同一项，二者混用时放弃。
                if (indices.size) return;
                const name = numeric ? number : text;
                let entry = keys.get(name);
                if (!entry) {
                    entry = {local: gen.localVariables.next(), write: false};
                    keys.set(name, entry);
                }
                if (set) entry.write = true;
                return entry.local;
            }
            if (key?.kind !== 'var.get' || !numericSlot(key.variable) || written.has(key.variable.id)) return;
            if (keys.size) return;
            const index = slot(key.variable);
            indices.add(index);
            return `${data}[${index}.v - ${base}]`;
        };

        // 复用 VM 对算术、NaN、变量槽的代码生成。遇到可能调用扩展、改配置或让出的节点就放弃。
        const expression = (node: Node | string | number | undefined): Node | undefined => {
            if (!node || typeof node !== 'object') return;
            if (node.kind === 'constant') {
                if (typeof node.value !== 'number' && typeof node.value !== 'string') return;
                const source = gen.safeConstantInput(node.value).asSafe();
                return Number.isFinite(Number(source)) ? node : undefined;
            }
            if (node.kind === 'var.get' && numericSlot(node.variable)) {
                slot(node.variable);
                return node;
            }
            if (arithmetic.has(node.kind)) {
                const left = expression(node.left);
                const right = expression(node.right);
                if (left && right) return {...node, left, right};
                return;
            }
            const access = property(node, false);
            if (access) return {kind: 'compat', compile: {js: access, args: {}}, inputs: {}, fields: {}};
        };

        const body = [];
        for (const node of nodes) {
            if (node.kind === 'var.set' && numericSlot(node.variable)) {
                const value = expression(node.value);
                if (!value) return;
                slot(node.variable);
                written.add(node.variable.id);
                body.push({...node, value});
                continue;
            }
            const access = property(node, true);
            if (!access) return;
            const op = market ? node.op : node.fields?.OP;
            const value = expression(market ? node.value : node.inputs?.VALUE);
            if (!value) return;
            let js = `${access} = $VALUE`;
            // 非零常数加法中，把 -0 转成 0 不影响结果。其他 add 交给各版本自己的数值转换。
            if (op === 'add' && value.kind === 'constant' && Number(value.value) !== 0) {
                js = `${access} = (${access} || 0) + $VALUE`;
            } else if (op !== 'set') return;
            body.push({kind: 'compat', compile: {js, raw: true, args: {VALUE: 'unknown'}}, inputs: {VALUE: value}, fields: {}});
        }
        if (!receiver || runtime.extensionInstances?.[id] !== ext) return;
        const variable = gen.referenceVariable(receiver);
        const args = `${variable}, ${JSON.stringify([...keys.keys()])}, ${indices.size > 0}, ${count}, ` +
            `[${[...slots].join(', ')}], ${JSON.stringify(parent)}`;
        const setup = `const ${state} = ${count} >= 64 && runtime.compilerLoopProfiles?.get("${id}")?.prepare(${args});\n` +
            `const ${data} = ${state} && ${state}.data, ${base} = ${state} && ${state}.base;`;
        let enter = '';
        let finish = '';
        for (const [key, field] of keys) {
            const access = typeof key === 'number' ? `${data}[${key} - ${base}]` : `${data}[${JSON.stringify(key)}]`;
            enter += `let ${field.local} = ${access};\n`;
            if (field.write) finish += `${access} = ${field.local};\n`;
        }
        const check = [...indices].map(index => {
            const current = `(${index}.v - ${base})`;
            return `Number.isInteger(${current}) && ${current} >= 0 && ${current} < ${data}.length`;
        }).join(' && ');
        return {setup, ready: state, enter, check, body, finish};
    };
    return {prepare, specialize};
};

export const installNumericLoops = (runtime: LoopRuntime, ext: LoopExtension, market: boolean) => {
    const id = market ? 'test.moreDataTypes' : 'moreDataTypes';
    const profiles = runtime.compilerLoopProfiles ??= new Map();
    const profile = makeProfile(runtime, ext, id, market);
    profiles.set(id, profile);
    return () => {
        if (profiles.get(id) === profile) profiles.delete(id);
    };
};
