const BlockType = require('../../extension-support/block-type');
const ArgumentType = require('../../extension-support/argument-type');
const Manager = require('./manager');
const costumes = require('./costumes');
const views = require('./data-view');
const params = require('./parameters');
const bindings = require('./bindings');
const {fields, kinds, options, num, own, ease, iconToken, parts} = require('./schema');

const icon = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect x="3" y="5" width="34" height="30" rx="7" fill="#7563db"/><path stroke="white" stroke-width="3" d="M9 14h22M10 20h7m-7 6h7"/><rect x="21" y="19" width="10" height="9" rx="3" fill="#87f7db"/></svg>');
const events = {click: '被点击', change: '值改变', itemCreated: '数据项创建', itemUpdated: '数据项更新', itemRemoved: '数据项移除',
    down: '按下', up: '松开', drag: '拖动', cancel: '取消操作',
    enter: '指针进入', leave: '指针离开', focus: '获得焦点', blur: '失去焦点', submit: '提交输入', close: '关闭'};
const payload = {name: '名字', ref: '元素引用', value: '值', key: '数据项 ID', category: '分类', item: '列表项', index: '项编号', part: '部件', origin: '原件', instance: '组件实例', x: '局部 X', y: '局部 Y', pointer: '指针'};
Object.assign(payload, {container: '所属数据容器', parentData: '上一级数据'});
const read = {...fields, name: '名字', ref: '引用', parent: '父元素', count: '子元素数量', screenX: '舞台 X', screenY: '舞台 Y',
    measuredW: '文字宽度', measuredH: '文字高度', actualW: '排版宽度', actualH: '排版高度', display: '显示文字', maxScroll: '最大滚动位置'};
const english = key => key.replace(/([A-Z])/g, ' $1').toLowerCase();

class GandiUI {
    constructor (runtime) {
        this.runtime = runtime;
        this.host = runtime.gameUI || (runtime.gameUI = new Manager(runtime));
        this.lang = runtime.getFormatMessage({'zh-cn': {'gandiUI.language': 'zh'}, en: {'gandiUI.language': 'en'}});
        this.last = new WeakMap();
    }

    getInfo () {
        const en = this.lang({id: 'gandiUI.language', default: 'zh'}) === 'en';
        const tr = (cn, eng) => en ? eng : cn;
        const menus = {elements: {acceptReporters: false, items: 'elementMenu'},
            uiCostumes: {acceptReporters: true, items: 'costumeMenu'}};
        for (const [key, table] of Object.entries({...options, kinds, events, payload, read, fields, parts,
            dataSources: {variable: '变量', list: '列表', param: '组件参数', literal: '直接传值', item: '当前数据项'},
            shapes: {rect: '矩形', ellipse: '椭圆', line: '线段'}, modes: {show: '显示', hide: '隐藏'},
            direction: {both: '双向', read: '只读'}, pause: {pause: '暂停', resume: '继续'}})) {
            menus[key] = {acceptReporters: false, items: Object.entries(table).map(([value, cn]) => ({value, text: tr(cn, english(value))}))};
        }
        const str = defaultValue => ({type: ArgumentType.STRING, defaultValue});
        const number = defaultValue => ({type: ArgumentType.NUMBER, defaultValue});
        const menu = (key, value) => ({...str(value), menu: key});
        const name = tr('按钮', 'Button');
        const ID = str(name);
        const KEY = menu('fields', 'opacity');
        const PARENT = str('');
        const TIME = number(0.3);
        const EASE = menu('easing', 'out');
        const tween = {ID, KEY, TO: number(50), TIME, EASE};
        const popup = {ID, TIME, EASE: menu('easing', 'back')};
        const command = (opcode, cn, eng, args = {}) =>
            ({opcode, blockType: BlockType.COMMAND, arguments: args, text: tr(cn, eng), compile: 'sync'});
        const reporter = (opcode, cn, eng, args, bool = false) => ({
            ...command(opcode, cn, eng, args), blockType: bool ? BlockType.BOOLEAN : BlockType.REPORTER, disableMonitor: true
        });
        const group = (cn, eng) => '---' + tr(cn, eng) + '|fold-closed';
        return {
            id: 'gandiUI', name: tr('游戏界面', 'Game UI'), color1: '#7563db', color2: '#6050c3', color3: '#4c3ca2',
            blockIconURI: icon, menuIconURI: icon, menus,
            blocks: [
                {func: 'DESIGN', blockType: BlockType.BUTTON, text: tr('在造型中设计…', 'Design in Costumes…')},
                {opcode: 'when', blockType: BlockType.HAT, isEdgeActivated: false, shouldRestartExistingThreads: false,
                    text: tr('当界面元素 [ID] [EVENT]', 'when UI [ID] [EVENT]'), arguments: {ID, EVENT: menu('events', 'click')},
                    tooltip: tr('填 * 接收任意元素的事件。', 'Use * for all elements.')},
                command('mountCostume', '显示造型界面 [COSTUME] 命名为 [ID]', 'show costume UI [COSTUME] named [ID]',
                    {COSTUME: menu('uiCostumes', ''), ID: str(tr('菜单', 'Menu'))}),
                reporter('costumePart', '我的造型界面中的 [PART]', 'my costume UI part [PART]', {PART: str(name)}),
                {...command('create', '在 [PARENT] 中建立 [KIND] 叫 [ID]', 'in [PARENT] create [KIND] named [ID]',
                    {PARENT, KIND: menu('kinds', 'button'), ID}), tooltip: tr('父元素留空时放到舞台上。', 'Leave the parent empty for the stage.')},
                command('text', '将 [ID] 的文字设为 [TEXT]', 'set [ID] text to [TEXT]', {ID, TEXT: str(tr('开始', 'Start'))}),
                command('move', '将 [ID] 移到 x [X] y [Y]', 'move [ID] to x [X] y [Y]', {ID, X: number(0), Y: number(0)}),
                command('show', '[MODE] 元素 [ID]', '[MODE] element [ID]', {MODE: menu('modes', 'show'), ID}),
                command('set', '将 [ID] 的 [KEY] 设为 [VALUE]', 'set [ID] [KEY] to [VALUE]', {ID, KEY, VALUE: str('100')}),
                reporter('get', '[ID] 的 [KEY]', '[ID] [KEY]', {ID, KEY: menu('read', 'value')}),
                reporter('event', '本次事件的 [KEY]', 'event [KEY]', {KEY: menu('payload', 'name')}),
                group('布局与结构', 'Layout and structure'),
                command('instantiate', '在 [PARENT] 中使用组件 [SOURCE] 叫 [ID]', 'in [PARENT] instantiate [SOURCE] as [ID]',
                    {PARENT, SOURCE: str(tr('物品格', 'Slot')), ID: str(tr('格子1', 'Slot1'))}),
                command('slot', '[ID] 部件位置 [SLOT]', '[ID] part placement [SLOT]', {ID, SLOT: menu('slot', 'thumb')}),
                command('layout', '[ID] 按 [LAYOUT] 排列 间隔 [GAP]', '[ID] layout [LAYOUT] gap [GAP]', {ID, LAYOUT: menu('layout', 'column'), GAP: number(8)}),
                command('size', '[ID] 宽 [W] 高 [H]', '[ID] width [W] height [H]', {ID, W: number(160), H: number(36)}),
                command('change', '将 [ID] 的 [KEY] 增加 [BY]', 'change [ID] [KEY] by [BY]', {ID, KEY, BY: number(10)}),
                command('copy', '复制 [ID] 到 [PARENT] 叫 [NAME]', 'copy [ID] into [PARENT] as [NAME]', {ID, PARENT, NAME: str(name + '2')}),
                command('reparent', '保持位置 移动 [ID] 到 [PARENT] 第 [INDEX] 层', 'keep position move [ID] into [PARENT] layer [INDEX]', {ID, PARENT, INDEX: number(1)}),
                reporter('child', '[PARENT] 的第 [INDEX] 个子元素', 'child of [PARENT] at [INDEX]', {PARENT, INDEX: number(1)}),
                reporter('created', '刚建立的元素', 'last created element'),
                reporter('element', '设计中的 [ELEMENT]', 'designed element [ELEMENT]', {ELEMENT: menu('elements', '')}),
                reporter('exists', '存在元素 [ID]？', 'element [ID] exists?', {ID}, true),
                command('remove', '移除 [ID] 和子元素', 'remove [ID] and children', {ID}),
                group('数据与交互', 'Data and input'),
                command('dataSource', '[ID] 的数据源设为 [SOURCE] [NAME] 路径 [PATH]', 'set [ID] data to [SOURCE] [NAME] path [PATH]',
                    {ID, SOURCE: menu('dataSources', 'variable'), NAME: str(''), PATH: str('')}),
                command('repeatData', '让 [ID] 重复使用组件 [TEMPLATE] 标识字段 [KEY]', 'repeat [TEMPLATE] in [ID] key field [KEY]',
                    {ID, TEMPLATE: menu('uiCostumes', ''), KEY: str('')}),
                command('mapTemplate', '[ID] 按字段 [PATH] 匹配 [TAG] 使用组件 [TEMPLATE]', '[ID] when [PATH] equals [TAG] use [TEMPLATE]',
                    {ID, PATH: str('type'), TAG: str(''), TEMPLATE: menu('uiCostumes', '')}),
                command('bindProperty', '[ID] 的 [KEY] 绑定数据路径 [PATH]', 'bind [KEY] of [ID] to path [PATH]',
                    {ID, KEY: menu('fields', 'text'), PATH: str('@item')}),
                command('selectData', '点击 [ID] 的数据项时将标识存入变量 [VAR]', 'store clicked key of [ID] in variable [VAR]',
                    {ID, VAR: str('')}),
                reporter('dataNode', '[ID] 中标识为 [KEY] 的实例', 'item in [ID] with key [KEY]', {ID, KEY: str('1')}),
                reporter('itemData', '当前数据的 [PATH]', 'item data at [PATH]', {PATH: str('')}),
                reporter('parentData', '上一级数据的 [PATH]', 'parent data at [PATH]', {PATH: str('')}),
                command('unbindData', '解除 [ID] 的数据绑定', 'unbind data of [ID]', {ID}),
                command('bindJSON', '让容器 [ID] 随 JSON 变量 [VAR] 更新', 'populate [ID] from JSON variable [VAR]',
                    {ID, VAR: str(tr('设置数据', 'settings'))}),
                reporter('jsonError', '容器 [ID] 的绑定错误', 'binding error for [ID]', {ID}),
                command('fromJSON', '在容器 [ID] 中按 JSON 生成 [JSON]', 'populate [ID] from JSON [JSON]',
                    {ID, JSON: str('[{"id":"volume","type":"slider","label":"Volume","default":60}]')}),
                reporter('valuesJSON', '容器 [ID] 的数据 JSON', 'values of [ID] as JSON', {ID}),
                reporter('dataError', '上次界面数据错误', 'last UI data error', {}),
                command('param', '将 [ID] 的参数 [PARAM] 设为 [VALUE]', 'set [ID] parameter [PARAM] to [VALUE]',
                    {ID, PARAM: str('value'), VALUE: str('100')}),
                reporter('readParam', '[ID] 的参数 [PARAM]', '[ID] parameter [PARAM]', {ID, PARAM: str('value')}),
                command('bind', '[ID] 的值与变量 [VAR] [MODE] 同步', 'bind [ID] to variable [VAR] [MODE]', {ID, VAR: str(tr('音量', 'Volume')), MODE: menu('direction', 'both')}),
                command('list', '[ID] 显示列表 [LIST] 行模板 [TEMPLATE]', '[ID] show list [LIST] row template [TEMPLATE]', {ID, LIST: str(tr('物品', 'Items')), TEMPLATE: str('')}),
                command('focus', '将焦点移到 [ID]', 'focus [ID]', {ID}),
                reporter('pressed', '[ID] 正被按住？', '[ID] pressed?', {ID}, true),
                reporter('focused', '获得焦点的元素', 'focused element'),
                group('动效与弹窗', 'Motion and dialogs'),
                command('ripple', '在 [ID] 内 x [X] y [Y] 播放涟漪 颜色 [COLOR] 用 [TIME] 秒',
                    'ripple on [ID] at x [X] y [Y] color [COLOR] over [TIME] s',
                    {ID, X: number(0), Y: number(0), COLOR: str('#ffffff66'), TIME}),
                command('animate', '[ID] 的 [KEY] 变到 [TO] 用 [TIME] 秒 [EASE]', '[ID] [KEY] to [TO] in [TIME] s [EASE]', tween),
                {...command('animateWait', '[ID] 的 [KEY] 变到 [TO] 用 [TIME] 秒 [EASE] 并等待', '[ID] [KEY] to [TO] in [TIME] s [EASE] and wait', tween), compile: null},
                command('stop', '停止 [ID] 的 [KEY] 动画', 'stop [ID] [KEY] animation', {ID, KEY}),
                reporter('easing', '[EASE] 进度 [T] % 的值', '[EASE] at [T] %', {EASE, T: number(50)}),
                command('open', '弹出 [ID] 用 [TIME] 秒 [EASE]', 'open [ID] in [TIME] s [EASE]', popup),
                command('openItem', '弹出 [ID] 传入本次列表项', 'open [ID] with this list item', {ID}),
                {...command('openWait', '弹出 [ID] 用 [TIME] 秒 [EASE] 等待关闭', 'open [ID] in [TIME] s [EASE] and wait for close', popup), compile: null},
                command('close', '关闭 [ID] 用 [TIME] 秒 返回 [RESULT]', 'close [ID] in [TIME] s return [RESULT]', {ID, TIME: number(0.15), RESULT: str('OK')}),
                reporter('result', '弹窗返回值', 'dialog result'),
                command('pause', '[MODE] 本场景玩法', '[MODE] gameplay in this scene', {MODE: menu('pause', 'pause')}),
                group('绘制与角色', 'Drawing and sprites'),
                command('joinContainer', '自己加入容器 [PARENT] 局部 x [X] y [Y]', 'join [PARENT] at local x [X] y [Y]',
                    {PARENT, X: number(0), Y: number(0)}),
                reporter('myNode', '自己的容器元素', 'my container element', {}),
                command('leaveContainer', '自己离开界面容器', 'leave UI container', {}),
                command('badge', '在自己头顶显示界面造型 [COSTUME] 偏移 x [X] y [Y]',
                    'show UI costume [COSTUME] above me offset x [X] y [Y]', {COSTUME: menu('uiCostumes', ''), X: number(0), Y: number(6)}),
                reporter('myBadge', '自己的头顶界面', 'my overhead UI', {}),
                command('unbadge', '移除自己的头顶界面', 'remove my overhead UI', {}),
                command('mask', '将 [ID] 的 [MASK] 设为 [SPRITE] 的造型 [IMAGE]', 'set [ID] [MASK] to [SPRITE] costume [IMAGE]',
                    {ID, MASK: menu('maskMode', 'alpha'), SPRITE: str(''), IMAGE: str('')}),
                command('appearance', '[ID] 外观 [MODE]', '[ID] appearance [MODE]', {ID, MODE: menu('appearance', 'custom')}),
                command('skin', '[ID] 的 [PART] 用 [SPRITE] 的造型 [IMAGE]', 'set [ID] [PART] to [SPRITE] costume [IMAGE]',
                    {ID, PART: menu('parts', 'pressedImage'), SPRITE: str(''), IMAGE: str('')}),
                reporter('icon', '图标 [SPRITE] 的造型 [IMAGE]', 'icon from [SPRITE] costume [IMAGE]', {SPRITE: str(''), IMAGE: str('')}),
                command('costume', '[ID] 显示 [SPRITE] 的造型 [IMAGE] 九宫格边距 [SLICE]', '[ID] show [SPRITE] costume [IMAGE] slice [SLICE]', {ID, SPRITE: str(''), IMAGE: str(''), SLICE: number(0)}),
                command('draw', '在 [ID] 画 [SHAPE] 左上 x [X] y [Y] 宽 [W] 高 [H] 颜色 [COLOR] 粗细或圆角 [SIZE]',
                    'on [ID] draw [SHAPE] top left x [X] y [Y] width [W] height [H] color [COLOR] size [SIZE]',
                    {ID, SHAPE: menu('shapes', 'rect'), X: number(0), Y: number(0), W: number(50), H: number(24), COLOR: str('#7563db'), SIZE: number(4)}),
                command('clear', '擦除 [ID] 上的绘制', 'clear drawings on [ID]', {ID}),
                command('attach', '让自己跟随界面元素 [ID]', 'follow element [ID]', {ID}),
                command('detach', '解除自己与界面的跟随', 'stop following UI')
            ]
        };
    }

    DESIGN () {
        this.runtime.emit('GANDI_UI_OPEN');
    }

    fromJSON ({ID, JSON: raw}, util) {
        const root = this.ui.get(ID);
        util.thread.uiDataError = views.generate(this.ui, root, raw, util.target);
        if (!util.thread.uiDataError) views.bind(this.ui, root, '', util.target);
    }

    bindJSON ({ID, VAR}, util) {
        util.thread.uiDataError = views.bind(this.ui, this.ui.get(ID), String(VAR), util.target);
    }

    jsonError ({ID}) {
        const node = this.ui.get(ID);
        return node?.bindingError || node?.link?.error || '';
    }

    configure (id, patch, util) {
        const ui = this.ui;
        const node = ui.get(id);
        if (!node || node.virtual) return;
        bindings.configure(ui, node, {...node.binding, ...patch}, util.target);
        bindings.refresh(ui, node);
    }

    dataSource ({ID, SOURCE, NAME, PATH}, util) {
        this.configure(ID, {source: SOURCE, name: String(NAME), path: String(PATH)}, util);
    }

    repeatData ({ID, TEMPLATE, KEY}, util) {
        this.configure(ID, {template: String(TEMPLATE), key: String(KEY)}, util);
    }

    mapTemplate ({ID, PATH, TAG, TEMPLATE}, util) {
        const previous = this.ui.get(ID)?.binding;
        const cases = previous?.by === PATH && Array.isArray(previous.cases) ?
            previous.cases.filter(pair => pair?.[0] !== String(TAG)) : [];
        cases.push([String(TAG), String(TEMPLATE)]);
        this.configure(ID, {by: String(PATH), cases}, util);
    }

    bindProperty ({ID, KEY, PATH}, util) {
        if (!own(fields, KEY)) return;
        this.configure(ID, {props: {...this.ui.get(ID)?.binding?.props, [KEY]: String(PATH)}}, util);
    }

    selectData ({ID, VAR}, util) {
        this.configure(ID, {select: String(VAR)}, util);
    }

    unbindData ({ID}) {
        const ui = this.ui;
        const node = ui.get(ID);
        if (!node) return;
        for (const row of node.repeated?.values() || []) ui.remove(row);
        node.binding = node.repeatContext = node.repeated = node.boundValues = node.valueLink = null;
        node.bindingError = '';
        ui.bindings.delete(node);
    }

    dataNode ({ID, KEY}) {
        return this.ui.get(ID)?.repeated?.get(String(KEY))?.ref || '';
    }

    itemData ({PATH}, util) {
        return bindings.readEvent(util.thread.hatParam?.gandiUI?.item, String(PATH));
    }

    parentData ({PATH}, util) {
        return bindings.readEvent(util.thread.hatParam?.gandiUI?.parentData, String(PATH));
    }

    dataError (args, util) {
        return util.thread.uiDataError || '';
    }

    valuesJSON ({ID}) {
        return JSON.stringify(views.values(this.ui.get(ID)));
    }

    param ({ID, PARAM, VALUE}) {
        params.put(this.ui, this.ui.get(ID), String(PARAM), VALUE);
    }

    readParam ({ID, PARAM}) {
        return params.get(this.ui.get(ID), String(PARAM));
    }

    ripple ({ID, X, Y, COLOR, TIME}) {
        this.ui.ensure();
        this.ui.ripple(this.ui.get(ID), num(X), num(Y), String(COLOR), num(TIME));
    }

    mask ({ID, MASK, SPRITE, IMAGE}, util) {
        this.assign(ID, {maskMode: MASK, maskSprite: SPRITE || util.target.getName(), maskImage: IMAGE});
    }

    joinContainer ({PARENT, X, Y}, util) {
        const node = costumes.join(this.ui, util.target, this.ui.get(PARENT), num(X), num(Y));
        this.last.set(util.thread, node?.ref || '');
    }

    myNode (args, util) {
        return this.ui.members.get(util.target)?.ref || '';
    }

    leaveContainer (args, util) {
        const tag = this.ui.badges.get(util.target);
        if (tag && tag.parent !== this.ui.root) {
            this.ui.reparent(tag, this.ui.root, this.ui.root.children.length);
            this.ui.set(tag, 'anchorY', 50);
        }
        this.ui.remove(this.ui.members.get(util.target));
        if (!util.target.isStage) costumes.sync(this.ui, util.target);
    }

    badge ({COSTUME, X, Y}, util) {
        const costume = util.target.sprite.costumes.find(c => c.name === String(COSTUME));
        const node = costumes.badge(this.ui, util.target, costume, num(X), num(Y));
        this.last.set(util.thread, node?.ref || '');
    }

    myBadge (args, util) {
        return this.ui.badges.get(util.target)?.ref || '';
    }

    unbadge (args, util) {
        this.ui.remove(this.ui.badges.get(util.target));
    }

    costumeMenu () {
        const items = (this.runtime.getEditingTarget()?.sprite?.costumes || []).filter(costumes.definition)
            .map(c => ({text: c.name, value: c.name}));
        return items.length ? items : [{text: '—', value: ''}];
    }

    mountCostume ({COSTUME, ID}, util) {
        const costume = util.target.sprite.costumes.find(c => c.name === String(COSTUME));
        const root = costumes.mount(this.ui, costume, String(ID), util.target);
        if (root) this.ui.manualCostumes.add(root);
        this.last.set(util.thread, root ? root.ref : '');
    }

    costumePart ({PART}, util) {
        const root = costumes.sync(this.ui, util.target);
        if (!root) return '';
        const n = PART === '' ? root : root.partsByName.get(String(PART));
        return n && this.ui.refs.has(n.ref) ? n.ref : '';
    }

    openItem ({ID}, util) {
        const ui = this.ui;
        const n = ui.get(ID);
        const e = util.thread.hatParam && util.thread.hatParam.gandiUI;
        if (n) ui.open(n, n.p.duration, n.p.easing, e && e.index ? {item: e.item, index: e.index} : null);
    }

    elementMenu (targetId) {
        const stage = this.runtime.getEditingStage();
        const rows = stage && this.host.records(stage);
        const items = (rows || []).filter(r => r && r.name).map(r => ({text: r.parent ? r.parent + ' / ' + r.name : r.name,
            value: r.id ? '@design:' + r.id : r.name}));
        const target = (targetId && this.runtime.getTargetById(targetId)) || this.runtime.getEditingTarget();
        for (const costume of target?.sprite?.costumes || []) {
            const doc = costumes.definition(costume);
            if (!doc) continue;
            for (const row of doc.nodes) {
                if (row?.id && row.name) items.push({text: costume.name + ' / ' + row.name,
                    value: costumes.layerKey(costume, row.id)});
            }
        }
        return items.length ? items : [{text: '—', value: ''}];
    }

    element ({ELEMENT}, util) {
        if (String(ELEMENT).startsWith('@layer:') && util?.target) {
            const ui = this.ui;
            const event = util.thread?.hatParam?.gandiUI;
            const root = event && ui.get(event.instance);
            const instance = root?.owner === util.target && root.partsById?.has(ELEMENT) ?
                root : costumes.sync(ui, util.target);
            const part = instance?.partsById.get(ELEMENT);
            return part && ui.refs.has(part.ref) ? part.ref : '';
        }
        const n = this.ui.get(ELEMENT);
        return n ? n.ref : '';
    }

    get ui () {
        return this.host.tree();
    }

    when ({ID, EVENT}, util) {
        const e = util.thread.hatParam && util.thread.hatParam.gandiUI;
        return !!e && e.event === EVENT && [e.name, e.ref, e.origin, '*', ...(e.container ? [e.container] : [])].includes(String(ID));
    }

    event ({KEY}, util) {
        const e = util.thread.hatParam && util.thread.hatParam.gandiUI;
        return e && own(payload, KEY) ? e[KEY] : '';
    }

    parent (name) {
        return String(name) ? this.ui.get(name) || null : this.ui.root;
    }

    create ({KIND, ID, PARENT}, util) {
        const n = this.ui.add(KIND, String(ID), this.parent(PARENT));
        this.last.set(util.thread, n ? n.ref : '');
    }

    copy ({ID, PARENT, NAME}, util) {
        const n = this.ui.copy(this.ui.get(ID), this.parent(PARENT), String(NAME));
        this.last.set(util.thread, n ? n.ref : '');
    }

    instantiate ({PARENT, SOURCE, ID}, util) {
        const ui = this.ui;
        const node = ui.library.instantiate(ui, String(SOURCE), this.parent(PARENT), String(ID));
        this.last.set(util.thread, node ? node.ref : '');
    }

    slot ({ID, SLOT}) { this.assign(ID, {slot: SLOT}); }

    created (_, util) {
        return this.last.get(util.thread) || '';
    }

    remove ({ID}) {
        this.ui.remove(this.ui.get(ID));
    }

    reparent ({ID, PARENT, INDEX}) {
        this.ui.reparent(this.ui.get(ID), this.parent(PARENT), num(INDEX) - 1, true);
    }

    child ({PARENT, INDEX}) {
        const n = this.parent(PARENT);
        const child = n && n.children[num(INDEX) - 1];
        return child ? child.ref : '';
    }

    exists ({ID}) {
        return !!this.ui.get(ID);
    }

    assign (id, values) {
        const ui = this.ui;
        const n = ui.get(id);
        for (const [key, value] of Object.entries(values)) ui.set(n, key, value);
    }

    set ({ID, KEY, VALUE}) {
        this.ui.set(this.ui.get(ID), KEY, VALUE);
    }

    get ({ID, KEY}) {
        const ui = this.ui;
        const n = ui.get(ID);
        if (!n || !own(read, KEY)) return '';
        ui.resolve(n);
        if (own(n.p, KEY)) return n.p[KEY];
        ui.ensure();
        switch (KEY) {
        case 'count': return n.children.length;
        case 'screenX': return ui.position(n)[0];
        case 'screenY': return ui.position(n)[1];
        case 'measuredW': return n.metrics ? n.metrics.width : 0;
        case 'measuredH': return n.metrics ? n.metrics.height : 0;
        case 'actualW': return n.w || 0;
        case 'actualH': return n.h || 0;
        default: return n[KEY] || '';
        }
    }

    change ({ID, KEY, BY}) {
        this.set({ID, KEY, VALUE: num(this.get({ID, KEY})) + num(BY)});
    }

    text ({ID, TEXT}) { this.assign(ID, {text: TEXT}); }
    move ({ID, X, Y}) { this.assign(ID, {x: X, y: Y}); }
    size ({ID, W, H}) { this.assign(ID, {width: W, height: H}); }
    show ({ID, MODE}) { this.assign(ID, {visible: MODE === 'show'}); }
    layout ({ID, LAYOUT, GAP}) { this.assign(ID, {layout: LAYOUT, gap: GAP}); }
    bind ({ID, VAR, MODE}) { this.assign(ID, {bind: VAR, writable: MODE === 'both'}); }
    list ({ID, LIST, TEMPLATE}) { this.assign(ID, {list: LIST, template: TEMPLATE}); }
    pressed ({ID}) { return this.ui.pressed(this.ui.get(ID)); }
    focused () { return this.ui.focus ? this.ui.focus.ref : ''; }
    focus ({ID}) {
        const n = this.ui.get(ID);
        this.ui.ensure();
        this.ui.focusOn(n && n.active && n.onStage ? n : null);
    }

    animate (args) {
        const {ID, KEY, TO, TIME, EASE} = args;
        this.ui.tween(this.ui.get(ID), KEY, num(TO), num(TIME), EASE);
    }

    animateWait ({ID, KEY, TO, TIME, EASE}, util) {
        const frame = util.stackFrame;
        if (!frame.track) frame.track = this.ui.tween(this.ui.get(ID), KEY, num(TO), num(TIME), EASE);
        if (frame.track && !frame.track.done) util.yield();
    }

    stop ({ID, KEY}) {
        const n = this.ui.get(ID);
        if (n) this.ui.stop(n, KEY);
    }

    easing ({EASE, T}) { return ease(EASE, num(T) / 100); }
    open ({ID, TIME, EASE}) { this.ui.open(this.ui.get(ID), num(TIME), EASE); }

    openWait ({ID, TIME, EASE}, util) {
        const frame = util.stackFrame;
        if (!frame.win) frame.win = this.ui.open(this.ui.get(ID), num(TIME), EASE);
        if (frame.win && !frame.win.done) util.yield();
        else util.thread.uiResult = frame.win && frame.win.result;
    }

    close ({ID, TIME, RESULT}) { this.ui.close(this.ui.get(ID), num(TIME), RESULT); }
    result (_, util) { return util.thread.uiResult === undefined ? this.ui.result : util.thread.uiResult; }
    pause ({MODE}) { this.host.pause(this.ui.stage, MODE === 'pause'); }

    costume ({ID, SPRITE, IMAGE, SLICE}, util) {
        this.assign(ID, {sprite: SPRITE || util.target.getName(), image: IMAGE, slice: SLICE});
    }

    appearance ({ID, MODE}) { this.assign(ID, {appearance: MODE}); }
    icon ({SPRITE, IMAGE}, util) {
        return iconToken(SPRITE || (util.target.isStage ? '@stage' : util.target.getName()), IMAGE);
    }
    skin ({ID, PART, SPRITE, IMAGE}, util) {
        if (own(parts, PART)) this.assign(ID, {[PART]: IMAGE || SPRITE ? this.icon({SPRITE, IMAGE}, util) : ''});
    }

    draw ({ID, SHAPE, X, Y, W, H, COLOR, SIZE}) {
        const n = this.ui.get(ID);
        if (!n || n.art.length >= 50000) return;
        n.art.push({shape: SHAPE, x: num(X), y: num(Y), width: num(W), height: num(H), color: String(COLOR), size: Math.max(0, num(SIZE))});
        this.ui.dirty = true;
    }

    clear ({ID}) {
        const n = this.ui.get(ID);
        if (n) n.art.length = 0;
        this.ui.dirty = true;
    }

    attach ({ID}, util) {
        this.detach({}, util);
        const n = this.ui.get(ID);
        if (n && !util.target.isStage) n.actor = util.target.id;
    }

    detach (_, util) {
        for (const n of this.ui.nodes.values()) if (n.actor === util.target.id) n.actor = null;
    }
}
module.exports = GandiUI;
