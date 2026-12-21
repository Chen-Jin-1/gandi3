const {fields, own, clamp, num} = require('./schema');
const costumes = require('./costumes');
const params = require('./parameters');

// 数据只提供值。组件和可写属性由作者指定，路径不执行脚本。
const MAX = 262144;
const object = v => v !== null && typeof v === 'object';
const string = v => typeof v === 'string' ? v : '';
const safeText = value => {
    if (!object(value)) return value ?? '';
    try {
        const data = JSON.stringify(value);
        return data.length <= MAX ? data : '';
    } catch {
        return '';
    }
};
const pathParts = path => {
    if (!path || path === '@item') return [];
    if (typeof path !== 'string' || path.length > 512) throw Error('数据路径过长');
    const parts = [];
    // 点分字段、从 1 开始的下标与 [$变量名]。方括号中的值不会被二次解释。
    const re = /(?:^|\.)([^.[\]]+)|\[([^\]]+)\]/gy;
    let end = 0;
    let match;
    while ((match = re.exec(path))) {
        end = re.lastIndex;
        parts.push(match[1] || (match[2].startsWith('$') ? {variable: match[2].slice(1)} : match[2]));
    }
    if (end !== path.length || parts.length > 32) throw Error('数据路径格式错误');
    return parts;
};
const find = (node, key) => {
    for (let n = node; n; n = n.parent) if (n[key]) return n[key];
    return null;
};
const lookup = (ui, node, path, base) => {
    let ctx = base;
    let data = ctx?.value;
    let segments = [];
    for (let key of pathParts(path)) {
        if (object(key)) {
            const v = ui.variable(key.variable, '', node.owner);
            if (!v) throw Error('未找到路径变量 ' + key.variable);
            key = String(v.value);
        } else if (!segments.length && ctx) {
            if (key === '@parent') {
                ctx = ctx.parent;
                data = ctx?.value;
                continue;
            }
            if (key === '@key') return {value: ctx.key};
            if (key === '@index') return {value: ctx.index};
            if (key === '@selected') {
                const choice = ctx.choice && ui.variable(ctx.choice, '', node.owner);
                return {value: !!choice && String(choice.value) === ctx.key};
            }
            if (key === '@item') continue;
        }
        if (Array.isArray(data)) {
            if (!/^[1-9]\d*$/.test(key)) return {};
            key = Number(key) - 1;
        }
        if (!object(data) || !own(data, key)) return {};
        data = data[key];
        segments.push(key);
    }
    if (!ctx) return {};
    return segments.length ? {...ctx, value: data, path: [...ctx.path, ...segments]} : ctx;
};
const decode = (ui, owner, variable, raw) => {
    if (variable) {
        const cached = ui.dataCache.get(variable);
        if (cached && cached.raw === raw && cached.version === variable.version) return cached;
    } else if (owner.decoded?.raw === raw) return owner.decoded;
    let value = raw;
    if (typeof raw === 'string') {
        if (raw.length > MAX) throw Error('数据长度超出限制');
        if (/^\s*[\[{]/.test(raw)) {
            try { value = JSON.parse(raw); } catch { throw Error('JSON 格式错误'); }
        }
    }
    const result = {value, raw, variable, version: variable?.version, path: [], generation: {}};
    if (variable) ui.dataCache.set(variable, result);
    else owner.decoded = result;
    return result;
};
const read = (ui, node, b) => {
    let ctx;
    if (b.source === 'literal') ctx = decode(ui, node, null, b.name);
    else if (b.source === 'param') ctx = decode(ui, node, null, params.get(node, b.name));
    else if (b.source === 'variable' || b.source === 'list') {
        const v = ui.variable(string(b.name), b.source === 'list' ? 'list' : '', node.owner);
        if (!v) throw Error('未找到数据源 ' + string(b.name));
        ctx = decode(ui, node, v, v.value);
    } else ctx = find(node, 'dataItem');
    if (!ctx) throw Error('等待组件数据');
    const result = lookup(ui, node, b.path, ctx);
    if (result.value === undefined) throw Error('找不到数据路径 ' + string(b.path));
    return result;
};

// 编辑时重新读取最新版本，防止重排后的旧事件写入同一位置的另一项。
const write = (ui, node, next) => {
    const ctx = node.valueLink;
    const v = ctx?.variable;
    if (!v || ui.preview || !node.p.writable) return;
    // 同一帧可连续编辑多个控件。外部替换数据会切换版本，旧控件不能回写。
    const current = ui.dataCache.get(v);
    if (!current || current.generation !== ctx.generation || v.value !== current.raw || v.version !== current.version) return;
    let updated = current.value;
    if (typeof ctx.value === 'boolean') next = !!next;
    if (ctx.value === next) return;
    if (v.type === 'list') {
        if (ctx.path.length !== 1) return;
        v.value[ctx.path[0]] = next;
        v._monitorUpToDate = false;
    } else if (!ctx.path.length) {
        v.value = next;
        updated = next;
    } else {
        updated = next;
        const parents = [];
        let value = current.value;
        for (const key of ctx.path) {
            if (!object(value) || !own(value, key)) return;
            parents.push(value);
            value = value[key];
        }
        for (let i = parents.length - 1; i >= 0; i--) {
            const copy = Array.isArray(parents[i]) ? parents[i].slice() : {...parents[i]};
            copy[ctx.path[i]] = updated;
            updated = copy;
        }
        const json = safeText(updated);
        if (!json) return;
        v.value = json;
    }
    ui.dataCache.set(v, {...current, raw: v.value, value: updated, version: v.version});
    ctx.value = next;
    // “值改变”事件在下一次排版前触发，事件积木也应读到刚修改的条目。
    for (let item = find(node, 'dataItem'); item; item = item.parent) {
        if (item.generation !== ctx.generation) continue;
        item.value = item.path.reduce((data, key) => data?.[key], updated);
    }
};
const choose = (ui, node) => {
    const item = find(node, 'dataItem');
    if (!item?.choice || ui.preview) return;
    const choice = ui.variable(item.choice, '', node.owner);
    if (choice) choice.value = item.key;
};

const sourceFor = (ui, node, name) => {
    const costume = node.owner?.sprite?.costumes?.find(c => c.name === name && costumes.definition(c));
    const source = costume || ui.library.byName.get(name);
    if (!source || (!costume && source.unit !== 'component')) throw Error('找不到组件或界面造型 ' + name);
    for (let p = node; p; p = p.parent) {
        if (p.componentSource === source) throw Error('组件不能循环引用');
    }
    return source;
};
const repeat = (ui, node, b, ctx) => {
    if (node.p.kind === 'list') throw Error('请使用容器或滚动区');
    if (!object(ctx.value)) throw Error('重复数据需要数组或对象');
    const entries = Object.entries(ctx.value);
    if (entries.length > 512) throw Error('每个容器最多重复 512 项');
    const cases = new Map();
    if (Array.isArray(b.cases)) for (const pair of b.cases) {
        if (Array.isArray(pair)) cases.set(string(pair[0]), string(pair[1]));
    }
    const before = node.repeated || new Map();
    const next = new Map();
    const pending = [];
    const parent = find(node, 'dataItem');
    const sources = new Map();
    try {
        for (const [k, value] of entries) {
            const index = next.size + 1;
            const item = {...ctx, path: [...ctx.path, k], value, index, parent,
                container: node.p.name, choice: string(b.select), key: Array.isArray(ctx.value) ? String(index) : k};
            const field = path => lookup(ui, node, path, item).value;
            const id = b.key ? field(b.key) : item.key;
            if (id == null || object(id) || String(id) === '' || next.has(String(id))) throw Error('项目标识缺失或重复');
            const key = item.key = String(id);
            const tag = b.by ? String(field(b.by)) : '';
            const name = (b.by && cases.get(tag)) || string(b.template);
            if (!name) throw Error('未指定组件 ' + tag);
            if (!sources.has(name)) sources.set(name, sourceFor(ui, node, name));
            const source = sources.get(name);
            let row = before.get(key);
            if (!row || row.componentSource !== source || !ui.refs.has(row.ref)) {
                const ref = '@row:' + node.ref + ':' + (++ui.rowSerial);
                row = costumes.definition(source) ? costumes.mount(ui, source, ref, node.owner, node) :
                    ui.library.instantiate(ui, name, node, ref);
                if (!row) throw Error('创建组件失败，请检查嵌套和数量');
                pending.push(row);
                row.componentSource = source;
                row.origin = name;
                row.instance = ref;
                row.owner = node.owner;
                if (!row.partsById) {
                    const assign = n => {
                        n.owner = node.owner;
                        n.children.forEach(assign);
                    };
                    assign(row);
                }
                if (b.select) row.p.hit = 'block';
                if (!ui.preview && num(b.duration) > 0) {
                    row.p.duration = clamp(num(b.duration), 0, 30);
                    row.p.entrance = b.entrance || 'fade';
                    row.p.easing = b.easing || 'out';
                    ui.appear(row);
                    row.tracks.get('transition').elapsed = -clamp(num(b.stagger), 0, 5) * (index - 1) * 1000;
                }
            }
            next.set(key, row);
            row.nextItem = item;
        }
    } catch (error) {
        for (const row of pending) ui.remove(row);
        for (const row of next.values()) delete row.nextItem;
        throw error;
    }
    for (const [key, row] of before) {
        if (row !== next.get(key)) {
            ui.emit(row, 'itemRemoved');
            ui.remove(row);
        }
    }
    const rows = new Set(next.values());
    node.children = node.children.filter(n => !rows.has(n)).concat([...rows]);
    node.repeated = next;
    for (const row of rows) {
        const old = row.dataItem;
        const item = row.dataItem = row.nextItem;
        delete row.nextItem;
        const snapshot = safeText(item.value);
        if (!old || row.itemSnapshot !== snapshot || old.index !== item.index) {
            ui.emit(row, old ? 'itemUpdated' : 'itemCreated');
        }
        row.itemSnapshot = snapshot;
    }
    ui.dirty = true;
};

// 每个数据源的同一版本只解析一次。稳定标识决定复用哪个实例，布局由父容器负责。
const refresh = (ui, node) => {
    const b = node.binding;
    if (!b) return;
    try {
        const ctx = read(ui, node, b);
        if (b.template || b.by) {
            const last = node.repeatContext;
            if (!last || last.value !== ctx.value || last.version !== ctx.version ||
                last.variable !== ctx.variable || last.parent !== ctx.parent || last.index !== ctx.index ||
                last.key !== ctx.key || node.repeatConfig !== b) {
                repeat(ui, node, b, ctx);
                node.repeatConfig = b;
                node.repeatContext = ctx;
            }
        } else if (node.repeated) {
            for (const row of node.repeated.values()) ui.remove(row);
            node.repeated = node.repeatContext = null;
        }
        node.bindingError = '';
        if (!object(b.props)) return;
        const previous = node.boundValues || (node.boundValues = Object.create(null));
        const apply = key => {
            if (!own(fields, key) || ['bind', 'parameter', 'writable'].includes(key)) return;
            const link = lookup(ui, node, b.props[key], ctx);
            const v = link.value;
            if (v === undefined || object(v)) {
                node.bindingError = '无效属性路径 ' + b.props[key];
                if (key === 'value') node.valueLink = null;
                return;
            }
            if (key === 'value') {
                node.valueLink = {...link};
                if (node.editing) return;
            }
            if (previous[key] === v && (key !== 'value' || node.source.value !== 'player')) return;
            previous[key] = v;
            ui.set(node, key, v ?? '', 'binding');
            if (key === 'value') node.source.value = 'binding';
        };
        for (const k of Object.keys(b.props)) if (k !== 'value') apply(k);
        if (own(b.props, 'value')) apply('value');
    } catch (err) {
        node.bindingError = err.message;
        node.valueLink = null;
    }
};
const configure = (ui, n, binding, owner) => {
    if (!n || n.virtual || !object(binding)) return;
    n.binding = binding;
    n.boundValues = null;
    n.bindingError = '';
    n.valueLink = null;
    if (owner && !n.owner) n.owner = owner;
    ui.bindings.add(n);
};
const eventData = node => {
    const ctx = find(node, 'dataItem');
    return ctx ? {key: ctx.key, index: ctx.index, item: safeText(ctx.value), container: ctx.container,
        parentData: safeText(ctx.parent?.value)} : {};
};
const readEvent = (raw, path) => {
    if (!path) return raw ?? '';
    try {
        const value = typeof raw === 'string' && /^\s*[\[{]/.test(raw) ? JSON.parse(raw) : raw;
        return safeText(lookup(null, null, path, {value, path: []}).value);
    } catch {
        return '';
    }
};
module.exports = {configure, refresh, choose, write, eventData, readEvent};
