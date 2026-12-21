const {own, clamp, num} = require('./schema');
const {styleKeys} = require('./library');
const params = require('./parameters');
const costumes = require('./costumes');

const scalar = value => ['string', 'number', 'boolean'].includes(typeof value);
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const style = value => {
    const result = {};
    if (record(value)) for (const key of styleKeys) if (own(value, key) && scalar(value[key])) result[key] = value[key];
    return result;
};
const check = (ok, reason) => {
    if (!ok) throw new Error(reason);
};

// 只展开数据和库里的组件，不解释脚本。先验证整份描述，再替换本容器上次生成的内容。
const parse = (raw, ui, owner) => {
    check(typeof raw === 'string' && raw.length <= 262144, 'JSON 长度超出限制');
    const data = JSON.parse(raw);
    const groups = Array.isArray(data) ? [{name: '', items: data}] : data?.categories;
    check(Array.isArray(groups) && groups.length && groups.length <= 64, '需要分类或项目数组');
    const keys = new Set();
    for (const group of groups) {
        check(record(group) && Array.isArray(group.items) && typeof group.name === 'string', '分类需要 name 和 items');
        for (const item of group.items) {
            check(record(item) && typeof item.id === 'string' && item.id.length && item.id.length <= 100 &&
                !item.id.includes('/') && !keys.has(item.id), '项目 id 为空、重复或含斜杠');
            keys.add(item.id);
            check(!item.id.startsWith('@'), '项目 id 不能以 @ 开头');
            check(keys.size <= 512, '最多支持 512 个项目');
            check(item.label === undefined || typeof item.label === 'string', 'label 需要文字');
            const type = item.type;
            if (type === 'select') {
                check(Array.isArray(item.options) && item.options.length && item.options.length <= 100 &&
                    item.options.every(scalar), '选项必须是非空数组');
            } else if (type === 'slider') {
                check(num(item.min ?? 0) < num(item.max ?? 100), '滑杆的最大值必须大于最小值');
            } else if (!['input', 'toggle', 'button', 'label'].includes(type)) {
                check(typeof type === 'string' && (ui.library.byName.get(type)?.unit === 'component' ||
                    owner?.sprite?.costumes?.some(c => c.name === type && costumes.definition(c))), '找不到组件或界面造型');
            }
        }
    }
    return {groups, data};
};

const values = root => {
    const result = Object.create(null);
    for (const [key, node] of root?.view?.controls || []) {
        if (node.p.kind === 'label' || (node.p.kind === 'button' && !node.params)) continue;
        result[key] = node.params && own(node.params, 'value') ? node.params.value : node.p.value;
    }
    return result;
};

const selectPage = (ui, view, index) => {
    for (const [i, page] of view.pages.entries()) {
        ui.set(page, 'visible', i === index);
        if (view.tabs[i]) ui.set(view.tabs[i], 'bg', i === index ? view.accent : view.tab);
    }
    view.index = index;
};

const generate = (ui, root, raw, owner) => {
    if (!root || root.virtual || root.p.kind === 'list') return '需要一个容器';
    let groups, data;
    try {
        ({groups, data} = parse(raw, ui, owner));
    } catch (error) {
        return error instanceof SyntaxError ? 'JSON 格式错误' : error.message;
    }
    const before = values(root);
    const prev = root.view?.index || 0;
    const base = root.p.name + '/';
    const theme = record(data.theme) ? data.theme : {};
    const tabs = groups.length > 1;
    const gap = clamp(num(data.gap ?? 7), 0, 80);
    const h = clamp(num(data.rowHeight ?? 42), 24, 256);
    const w = Math.max(1, root.p.width - 2 * root.p.padding);
    const height = Math.max(1, root.p.height - 2 * root.p.padding - (tabs ? h + gap : 0));
    const view = {pages: [], tabs: [], controls: new Map(), accent: theme.accent || '#3464ad', tab: theme.tab || '#243249'};
    const id = key => base + key;
    const add = (kind, key, parent, props) => {
        const node = ui.add(kind, id(key), parent, props);
        check(node, '元素名称冲突或数量超出限制');
        node.instance = root.p.name;
        return node;
    };
    // 生成内容独占一个子树，作者另放的背景和装饰不会被删除。
    const old = root.view?.body;
    const saved = [];
    // 构建过程同步完成，暂时让出旧名称。失败时恢复同一批节点、滚动位置和输入焦点。
    if (old && ui.refs.has(old.ref)) {
        saved.push(old);
        for (const n of saved) {
            saved.push(...n.children);
            ui.nodes.delete(n.p.name);
        }
    }
    try {
        const body = view.body = add('group', '@body', root, {width: w, height: root.p.height - 2 * root.p.padding});
        const button = {height: h, width: w, fontSize: 15, ripple: true, bg: view.tab, ...style(theme.button)};
        for (const [i, group] of groups.entries()) {
            if (tabs) {
                const tabWidth = (w - gap * (groups.length - 1)) / groups.length;
                check(tabWidth >= 12, '分类过多，请增加容器宽度');
                const tab = add('button', '@tab/' + i, body, {...button, text: group.name,
                    width: tabWidth, x: (tabWidth + gap) * (i - (groups.length - 1) / 2), y: (height + gap) / 2});
                tab.category = group.name;
                tab.action = () => selectPage(ui, view, i);
                view.tabs.push(tab);
            }
            const page = add('scroll', '@page/' + i, body, {width: w, height, y: tabs ? -(h + gap) / 2 : 0,
                gap, radius: 0, inertia: true, reflow: 0.18, visible: false});
            view.pages.push(page);
            for (const item of group.items) {
                const {type, id: key} = item;
                const text = item.label ?? key;
                const initial = item.value ?? before[key] ?? item.default;
                const value = scalar(initial) ? initial : '';
                const attrs = {...style(theme[type]), ...style(item.style)};
                let control;
                if (type === 'button' || type === 'label') {
                    control = add(type, key, page, {width: w, height: h, color: '#ffffff',
                        ...(type === 'button' ? button : {}), text, ...attrs});
                } else if (['toggle', 'slider', 'input', 'select'].includes(type)) {
                    const row = add('group', '@row/' + key, page, {width: w, height: h, radius: 6, ...style(theme.row)});
                    const width = type === 'toggle' ? Math.min(w * 0.45, h * 1.22) : w * 0.47;
                    add('label', '@label/' + key, row, {width: w * 0.46, height: h, x: -w * 0.24,
                        text, color: '#dfecff', fontSize: 15, align: 'left', ...style(theme.label)});
                    const common = {x: w * 0.48 - width / 2, width, height: Math.min(h - 4, type === 'toggle' ? 25 : 34)};
                    if (type === 'select') {
                        const current = item.options.includes(value) ? value : item.options[0];
                        control = add('button', key, row, {...button, ...common, ...attrs, text: current + '  ▾'});
                        params.put(ui, control, 'value', current);
                        const menu = add('group', '@choices/' + key, page, {layout: 'column', gap: 2, width: w,
                            visible: false, fit: 'height', duration: 0.14, entrance: 'fade'});
                        control.action = () => ui.set(menu, 'visible', !menu.p.visible);
                        for (const [j, option] of item.options.entries()) {
                            const optionNode = add('button', '@option/' + key + '/' + j, menu, {...button, text: String(option)});
                            optionNode.action = () => {
                                ui.set(menu, 'visible', false);
                                ui.set(control, 'text', option + '  ▾');
                                if (control.params.value !== option) {
                                    params.put(ui, control, 'value', option);
                                    ui.emit(control, 'change', {value: option});
                                }
                            };
                        }
                    } else {
                        control = add(type, key, row, {...common, ...attrs, bind: typeof item.bind === 'string' ? item.bind : '',
                            min: item.min ?? 0, max: item.max ?? 100, step: item.step ?? 1});
                        control.owner = root.owner || owner;
                        ui.set(control, 'value', type === 'toggle' ? Number(value === true || value === 'true' || Number(value) > 0) :
                            type === 'slider' && value === '' ? control.p.min : value, 'binding');
                    }
                } else {
                    const costume = owner?.sprite?.costumes?.find(c => c.name === type && costumes.definition(c));
                    control = costume ? costumes.mount(ui, costume, id(key), owner, page) :
                        ui.library.instantiate(ui, type, page, id(key));
                    check(control, '组件创建失败');
                    for (const [k, v] of Object.entries(item)) params.put(ui, control, k, v);
                    if (record(item.params)) for (const [k, v] of Object.entries(item.params)) params.put(ui, control, k, v);
                    params.put(ui, control, 'value', value);
                }
                control.itemKey = key;
                control.category = group.name;
                view.controls.set(key, control);
            }
        }
        selectPage(ui, view, Math.min(prev, groups.length - 1));
        if (old) ui.remove(old);
        root.view = view;
        return '';
    } catch (error) {
        if (view.body) ui.remove(view.body);
        for (const n of saved) ui.nodes.set(n.p.name, n);
        return error.message;
    }
};

// 只观察显式绑定的容器。相同字符串沿用当前节点，拖动、输入法与滚动位置都不受影响。
const refresh = (ui, root) => {
    const link = root.link;
    const source = ui.variable(link.name, '', link.owner);
    const value = source?.value;
    if (value === link.previous && source === link.source) return;
    link.source = source;
    link.previous = value;
    link.error = source ? generate(ui, root, value, link.owner) : '未找到数据变量';
};

const bind = (ui, root, name, owner) => {
    if (!root) return '需要一个容器';
    ui.links.delete(root);
    root.link = null;
    if (!name) return '';
    root.link = {name, owner, source: null};
    ui.links.add(root);
    refresh(ui, root);
    return root.link.error;
};

module.exports = {generate, values, bind, refresh};
