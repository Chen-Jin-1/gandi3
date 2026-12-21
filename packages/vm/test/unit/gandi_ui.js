const test = require('tap').test;
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const Tree = require('../../src/extensions/gandi_ui/tree');
const {point} = require('../../src/extensions/gandi_ui/layout');

if (typeof global.document === 'undefined') global.document = {hidden: true};

const tree = (rows, variables = {}, scope = '') => {
    const events = [];
    const host = {runtime: {
        stageWidth: 640, stageHeight: 360,
        startHats: (opcode, fields, target, data) => events.push(data.gandiUI)
    }, edit: () => {}};
    const ui = new Tree(host, {variables, lookupVariableByNameAndType: () => null}, rows, !!scope, scope);
    ui.events = events;
    ui.step(0);
    return ui;
};

test('JSON 分类、滑杆和下拉事件，重建按 id 保留值，异常回滚', t => {
    const ui = tree([{kind: 'group', name: '设置', width: 320, height: 240}]);
    const root = ui.get('设置');
    const views = require('../../src/extensions/gandi_ui/data-view');
    const categories = [
        {name: '声音', items: [{type: 'slider', id: 'music', min: 0, max: 80, default: 60}, {type: 'toggle', id: 'mute'}]},
        {name: '画面', items: [{type: 'select', id: 'quality', options: ['高', '低']}]}
    ];
    const build = () => views.generate(ui, root, JSON.stringify({categories}));
    t.equal(build(), '');
    ui.step(0);
    t.notOk(ui.get('设置/quality').onStage);
    ui.set(ui.get('设置/music'), 'value', 99, 'player');
    ui.activate(ui.get('设置/mute'));
    ui.activate(ui.get('设置/@tab/1'));
    ui.step(0);
    t.ok(ui.get('设置/quality').onStage);
    ui.activate(ui.get('设置/quality'));
    ui.step(160);
    ui.activate(ui.get('设置/@option/quality/1'));
    t.equal(views.values(root).quality, '低');
    const evt = ui.events.find(e => e.key === 'quality' && e.event === 'change');
    t.same([evt.category, evt.value], ['画面', '低']);
    categories[0].items.reverse();
    t.equal(build(), '');
    t.same({...views.values(root)}, {music: 80, mute: 1, quality: '低'});
    const music = ui.get('设置/music');
    categories[0].items.push({type: 'slider', id: 'music'});
    t.ok(build());
    categories[0].items.pop();
    ui.add('label', '设置/other');
    categories[0].items.push({type: 'button', id: 'other'});
    t.ok(build());
    t.equal(music, ui.get('设置/music'));
    t.ok(views.generate(ui, root, '{'));
    t.equal(root.children.length, 1);
    t.end();
});

test('变量驱动只在 JSON 改动后重建，解绑和删除容器会清理观察', t => {
    const views = require('../../src/extensions/gandi_ui/data-view');
    const cfg = {type: '', value: '[{"id":"a","type":"toggle"}]'};
    const ui = tree([{kind: 'group', name: '面板'}], {cfg});
    const root = ui.get('面板');
    t.equal(views.bind(ui, root, 'cfg'), '');
    const a = ui.get('面板/a');
    ui.step(20);
    t.equal(ui.get('面板/a'), a);
    cfg.value = 'invalid';
    ui.step(20);
    t.equal(ui.get('面板/a'), a);
    t.ok(root.link.error);
    cfg.value = '[{"id":"b","type":"input"}]';
    ui.step(20);
    t.notOk(ui.get('面板/a'));
    t.ok(ui.get('面板/b'));
    t.equal(root.link.error, '');
    views.bind(ui, root, '');
    t.equal(ui.links.size, 0);
    views.bind(ui, root, 'cfg');
    ui.remove(root);
    t.equal(ui.links.size, 0);
    t.end();
});

test('文字按最大宽度换行撑开，路径按弧长分配', t => {
    const ui = tree([{kind: 'label', name: '气泡', fit: 'content', fontSize: 20, maxWidth: 85, text: 'abcdefghi'},
        {kind: 'group', name: '路线', layout: 'path', pathPoints: '[[-100,0],[-50,0],[-50,150]]'},
        ...['a', 'b', 'c'].map(name => ({kind: 'image', name, parent: '路线'}))]);
    const label = ui.get('气泡');
    t.equal(label.w, 85);
    t.ok(label.h > 24);
    ui.set(label, 'text', 'ab');
    ui.step(20);
    t.ok(label.w < 85);
    t.equal(label.h, 24);
    t.same(ui.position(ui.get('b')), [-50, 50]);
    t.end();
});

test('复用组件的参数独立，允许子元素回写', t => {
    const ui = tree([{kind: 'group', name: '设置', width: 300, height: 200},
        {kind: 'group', unit: 'component', name: '音轨', height: 42},
        {kind: 'label', name: '标题', parent: '音轨', text: '{param:label} {param:value}'},
        {kind: 'slider', name: '调节', parent: '音轨', parameter: 'value'}]);
    const views = require('../../src/extensions/gandi_ui/data-view');
    const root = ui.get('设置');
    t.equal(views.generate(ui, root, JSON.stringify([{type: '音轨', label: '音乐', id: 'a', default: 12},
        {type: '音轨', label: '音效', id: 'b', default: 46}])), '');
    ui.step(0);
    ui.set(ui.get('设置/a/调节'), 'value', 35, 'player');
    ui.step(0);
    t.equal(ui.get('设置/a/标题').display, '音乐 35');
    t.equal(ui.get('设置/b/标题').display, '音效 46');
    t.same({...views.values(root)}, {a: 35, b: 46});
    t.end();
});

test('裁切、填充范围、涟漪与滚动重排', t => {
    const ui = tree([{kind: 'scroll', name: '框', width: 200, height: 48, gap: 0, reflow: 0.15, radius: 0},
        ...['a', 'b', 'c'].map(name => ({name, kind: 'button', parent: '框', width: 200, height: 40, ripple: true}))]);
    const a = ui.get('a');
    ui.set(a, 'fillMode', 'right');
    ui.set(a, 'fillPercent', 50);
    t.equal(ui.pick(270, 174), a);
    t.not(ui.pick(370, 174), a);
    t.notOk(ui.pick(270, 220));
    ui.pointer('down', 270, 174);
    t.equal(a.waves[0].cx, 50);
    ui.pointer('up', 270, 174);
    ui.step(500);
    t.equal(ui.effects.size, 0);
    ui.remove(a);
    ui.step(0);
    t.ok(ui.get('b').shift);
    ui.step(200);
    t.equal(ui.pick(270, 174), ui.get('b'));
    t.end();
});

test('弹窗在遮罩之前模糊界面，半径受限且画布没有滤镜时仍能使用', t => {
    const ui = tree([{kind: 'group', name: '窗口', visible: false, backdropBlur: 80}]);
    const node = ui.get('窗口');
    const calls = [];
    const ctx = {
        canvas: {width: 320, height: 180}, filter: 'none', globalAlpha: 1,
        measureText () { return {width: 0}; },
        save () {}, restore () {}, beginPath () {}, rect () {}, fill () {}, clearRect () {},
        setTransform () {}, drawImage (canvas) {
            t.equal(canvas, this.canvas);
            calls.push(this.filter);
        },
        fillRect () { calls.push('mask'); }
    };
    ui.open(node, 0, 'linear');
    ui.step(0, ctx);
    t.same(calls, ['blur(16px)', 'mask']);
    delete ctx.filter;
    ui.set(node, 'backdropBlur', 8);
    ui.step(0, ctx);
    t.same(calls, ['blur(16px)', 'mask', 'mask']);
    t.end();
});

test('单独编辑隐藏窗口不会改写作品里的初始位置和可见性', t => {
    const rows = [
        {kind: 'group', name: '常驻', x: 180},
        {kind: 'panel', name: '设置', parent: '常驻', visible: false, x: -69, y: 30},
        {kind: 'button', name: '保存', parent: '设置'}
    ];
    const preview = tree(rows, {}, '设置');
    const win = preview.get('设置');
    t.notOk(preview.get('常驻'));
    t.ok(preview.get('保存').onStage);
    t.same(point(win.matrix, win.w / 2, win.h / 2), [320, 180]);
    t.equal(win.p.visible, false);
    const game = tree(rows);
    t.notOk(game.get('保存').onStage);
    t.equal(game.get('设置').p.x, -69);
    t.end();
});

test('画板单层预览抵消父级和自身变换，只有合并预览才绘制子元素', t => {
    const ui = tree([
        {kind: 'group', name: '窗口', width: 400, height: 280},
        {kind: 'panel', name: '面板', parent: '窗口', x: 31, y: 18, rotation: 32, scale: 120},
        {kind: 'button', name: '按钮', parent: '面板', text: ''}
    ], {}, '窗口');
    const node = ui.get('面板');
    const matrix = node.matrix.slice();
    const center = point(matrix, node.w / 2, node.h / 2);
    const hit = ui.pick(...center, true);
    const transforms = [];
    const ctx = {
        canvas: {width: node.w, height: node.h}, globalAlpha: 1,
        save () {}, restore () {}, beginPath () {}, rect () {}, fill () {}, stroke () {}, clip () {},
        setTransform () {}, transform (...m) { transforms.push(m); }
    };
    ui.paintLayer(ctx, node);
    t.equal(transforms.length, 2);
    for (const [x, y] of [[0, 0], [1, 0], [0, 1]]) {
        const [u, v] = point(transforms[0], ...point(transforms[1], x, y));
        t.ok(Math.abs(u - x) + Math.abs(v - y) < 1e-8);
    }
    transforms.length = 0;
    ui.paintLayer(ctx, node, true);
    t.equal(transforms.length, 4);
    t.same(node.matrix, matrix);
    t.equal(ui.pick(...center, true), hit);
    t.end();
});

test('背包格子共享定义，数量覆盖和运行时变化只属于各自的实例', t => {
    const frame = {kind: 'button', unit: 'component', name: '格子', width: 40, height: 40, border: 1};
    const slots = Array.from({length: 40}, (_, i) => ({
        kind: 'button', name: '物品' + i, parent: '背包', instanceOf: '格子',
        patches: {amount: {text: String(i + 1)}}
    }));
    const rows = [
        frame, {kind: 'label', name: '数量', id: 'amount', parent: '格子'},
        {kind: 'group', name: '背包', layout: 'grid', columns: 8}, ...slots
    ];
    const first = tree(rows);
    t.notOk(first.get('格子'));
    first.set(first.get('物品0/数量'), 'text', '99');
    t.equal(first.get('物品1/数量').p.text, '2');
    const edited = tree([{...frame, border: 3}, ...rows.slice(1)]);
    t.ok(slots.every((slot, i) => edited.get(slot.name).p.border === 3 &&
        edited.get(slot.name + '/数量').display === String(i + 1)));
    t.equal(edited.get('物品39/数量').instance, '物品39');
    t.end();
});

test('网格按列定位，详情窗和组件读取对应项，第二张列表变化也能刷新', t => {
    const items = {type: 'list', version: 1, value: ['a', 'b', 'c', 'd', 'e']};
    const counts = {type: 'list', version: 1, value: [8, 4, 3, 2, 0]};
    const ui = tree([
        {kind: 'button', name: 'slot', unit: 'component', text: ''},
        {kind: 'label', name: 'number', parent: 'slot', text: '{list:qty}'},
        {kind: 'list', name: 'items', list: 'bag', template: 'slot', layout: 'grid', columns: 2,
            width: 100, height: 84, gap: 4, padding: 0, rowHeight: 40},
        {kind: 'panel', name: 'details', visible: false},
        {kind: 'label', name: 'status', parent: 'details', text: '{index}/{item}/{list:qty}'}
    ], {bag: items, qty: counts});
    const list = ui.get('items');
    t.equal(list.maxScroll, 44);
    t.same(ui.position(list.rows.get(0)), [-26, 22]);
    t.same(ui.position(list.rows.get(3)), [26, -22]);
    ui.pointer('down', 346, 202);
    ui.pointer('up', 346, 202);
    const click = ui.events.find(e => e.event === 'click');
    t.equal(click.origin, 'slot');
    t.equal(click.index, 4);
    ui.open(ui.get('details'), 0, 'out', click);
    ui.step(0);
    t.equal(ui.get('status').display, '4/d/2');
    counts.value[3] = 15;
    counts.version++;
    ui.step(0);
    t.equal(ui.get('status').display, '4/d/15');
    t.equal(list.rows.get(3).children[0].display, '15');
    ui.close(ui.modal, 0, 'ok');
    ui.key('ArrowUp');
    t.equal(list.selected, 1);
    t.end();
});

test('造型图标只在作者模板中解析，变量和输入框保留原文', t => {
    const {iconToken, iconRef} = require('../../src/extensions/gandi_ui/schema');
    const token = iconToken('角色/1', '红{药}%');
    t.same(iconRef(token), {sprite: '角色/1', image: '红{药}%'});
    const ui = tree([], {input: {type: '', value: token}});
    ui.host.picture = () => null;
    const text = ui.add('label', 'text', ui.root, {text: '{input}' + token, fit: 'width'});
    const input = ui.add('input', 'field', ui.root, {value: token, text: token});
    ui.step(0);
    t.equal(text.icons.length, 1);
    t.equal(text.icons[0].at, token.length);
    t.notOk(input.icons);
    ui.set(input, 'value', '');
    ui.step(0);
    t.equal(input.icons.length, 1);
    t.end();
});

test('滑块部件跟随实际数值，弹性动画可过冲且终值精确', t => {
    const ui = tree([
        {kind: 'slider', name: 'volume', width: 200, value: 0, thumbSize: 20},
        {kind: 'group', name: 'ship', parent: 'volume', slot: 'thumb', damping: 2, frequency: 2},
        {kind: 'canvas', name: 'bar', parent: 'volume', slot: 'fill'}
    ]);
    const ship = ui.get('ship');
    t.same(ui.position(ship), [-90, 0]);
    ui.pointer('down', 410, 180);
    ui.pointer('up', 410, 180);
    t.same(ui.position(ship), [90, 0]);
    t.equal(ui.get('bar').w, 190);
    ui.tween(ship, 'scale', 200, 1, 'elastic');
    ui.step(250);
    t.ok(ship.p.scale > 200);
    ui.step(750);
    t.equal(ship.p.scale, 200);
    t.end();
});

test('双向绑定、布局、旋转与裁切共用一套变换', t => {
    const volume = {type: '', value: 20};
    const ui = tree([
        {kind: 'panel', name: 'a', rotation: 27, scale: 85, clip: true},
        {kind: 'label', name: 'label', parent: 'a', text: '音量 {volume}%'},
        {kind: 'slider', name: 'slider', parent: 'a', bind: 'volume'}
    ], {volume});
    const slider = ui.get('slider');
    t.equal(slider.p.value, 20);
    t.equal(ui.get('label').display, '音量 20%');
    const pos = ui.position(slider);
    ui.pointer('down', ...point(slider.matrix, 10, 10));
    ui.pointer('move', ...point(slider.matrix, 300, 12));
    ui.pointer('up', ...point(slider.matrix, 300, 12));
    t.equal(volume.value, 100);
    ui.step(0);
    t.equal(ui.get('label').display, '音量 100%');
    ui.set(ui.get('label'), 'visible', false);
    t.notSame(ui.position(slider), pos);
    ui.set(slider, 'dx', 210);
    ui.ensure();
    t.equal(ui.pick(...point(slider.matrix, 96, 12)), null);
    t.end();
});

test('鼠标和触屏保留焦点，仅键盘导航绘制默认焦点框', t => {
    const ui = tree([{kind: 'scroll', name: '面板', width: 200, height: 120},
        {kind: 'button', name: '按钮', parent: '面板', text: '', border: 1, stroke: '#bada55'}]);
    const strokes = [];
    const ctx = {
        canvas: {width: 640, height: 360}, globalAlpha: 1,
        save () {}, restore () {}, beginPath () {}, rect () {}, fill () {}, clearRect () {}, clip () {},
        setTransform () {}, measureText () { return {width: 0}; }, stroke () { strokes.push(this.strokeStyle); }
    };
    const paint = () => {
        strokes.length = 0;
        ui.step(16, ctx);
        return strokes.slice();
    };
    const click = (y, id) => {
        ui.pointer('down', 320, y, id);
        ui.pointer('up', 320, y, id);
    };
    click(210, 0);
    t.equal(ui.focus, ui.get('面板'));
    t.same(paint(), ['#bada55']);
    ui.key('Tab');
    const button = ui.get('按钮');
    t.equal(ui.focus, button);
    t.same(paint(), [button.p.accent]);
    click(136, 3);
    t.equal(ui.focus, button);
    t.same(paint(), ['#bada55']);
    t.equal(ui.events.filter(e => e.name === '按钮' && e.event === 'focus').length, 1);
    t.end();
});

test('模态栈、动画中断、取消等待与移除引用', t => {
    const ui = tree([{kind: 'button', name: 'b', x: 220},
        {kind: 'panel', name: 'a', visible: false}, {kind: 'panel', name: 'c', visible: false}]);
    const a = ui.get('a');
    const b = ui.get('b');
    const c = ui.get('c');
    ui.focusOn(b);
    const win = ui.open(a, 0.3, 'back');
    let jumps = 0;
    for (let i = 0; i < 100; i++) {
        ui.step(140);
        ui.close(a, 0.2, 'no');
        ui.step(60);
        const value = a.transition;
        ui.open(a, 0.3, 'out');
        if (value !== a.transition) jumps++;
    }
    t.equal(jumps, 0);
    t.equal(ui.windows.length, 1);
    t.ok(ui.pointer('down', 540, 180));
    t.notOk(ui.pressed(b));
    ui.open(c, 0);
    ui.close(c, 0, 'inner');
    t.equal(ui.modal, a);
    ui.close(a, 0.2, 'ok');
    ui.step(201);
    t.equal(ui.focus, b);
    t.equal(win.result, 'ok');
    t.ok(win.done);
    const first = ui.tween(b, 'scale', 200, 1);
    ui.step(500);
    const second = ui.tween(b, 'scale', 20, 1);
    t.ok(first.done);
    t.equal(second.from, 150);
    ui.remove(b);
    ui.add('button', 'b');
    t.equal(ui.get(b.ref), undefined);
    t.ok(second.done);
    t.end();
});

test('万项滚动只保留窗口内的视图，替换数据后不误点', t => {
    const list = {type: 'list', version: 1, value: Array.from({length: 10000}, (_, i) => 'item' + i)};
    const ui = tree([{kind: 'list', name: 'bag', list: 'items'}], {items: list});
    const bag = ui.get('bag');
    t.ok(bag.rows.size < 10);
    ui.pointer('down', 320, 110, 1);
    list.value[0] = 'new';
    list.version++;
    ui.step(16);
    ui.pointer('up', 320, 110, 1);
    t.notOk(ui.events.some(e => e.event === 'click'));
    ui.wheel(320, 110, 900000);
    ui.step(16);
    t.ok(bag.rows.size < 10);
    ui.pointer('down', 320, 250, 2);
    ui.pointer('up', 320, 250, 2);
    const click = ui.events.find(e => e.event === 'click');
    t.equal(click && click.item, 'item9999');
    t.equal(click && click.index, 10000);
    ui.key('Home');
    ui.key('ArrowDown');
    ui.key('Enter');
    t.equal(ui.events[ui.events.length - 1].item, 'item1');
    t.ok(bag.rows.size < 10);
    t.end();
});

test('组件复制、设计引用、自动入场和拖动取消', t => {
    const ui = tree([{kind: 'group', name: 'bar', id: 'persistent', duration: 0.4},
        {kind: 'button', name: 'ok', parent: 'bar', draggable: true}]);
    const bar = ui.get('@design:persistent');
    t.equal(bar.p.name, 'bar');
    t.equal(bar.transition, 0);
    ui.step(400);
    t.equal(bar.transition, 1);
    const copy = ui.copy(bar, ui.root, 'bar2');
    t.equal(copy.children[0].origin, 'ok');
    t.not(copy.children[0].ref, ui.get('ok').ref);
    ui.step(400);
    ui.pointer('down', 320, 180, 1);
    ui.pointer('move', 355, 160, 1);
    t.equal(copy.children[0].p.dx, 35);
    t.equal(ui.get('ok').p.dx, 0);
    ui.remove(copy);
    t.equal(ui.captures.size, 0);
    t.equal(ui.focus, null);
    t.equal(ui.get('@design:persistent'), bar);
    t.end();
});

const fixture = async compiled => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    vm.setCompilerOptions({enabled: compiled});
    await vm.extensionManager.loadExtensionURL('gandiUI');
    await new Promise(resolve => setTimeout(resolve, 20));
    return vm;
};

for (const compiled of [false, true]) {
    test((compiled ? '编译' : '解释') + '：点击帽子、暂停玩法与事件读数', async t => {
        const vm = await fixture(compiled);
        const rt = vm.runtime;
        const stage = rt.getTargetForStage();
        const blocks = stage.blocks;
        stage.createVariable('output', 'output', '');
        const block = (id, opcode, parent, next, fields, inputs = {}, shadow = false) => {
            blocks.createBlock({id, opcode, parent, next, fields, inputs, topLevel: !parent, shadow});
        };
        block('name', 'text', 'hat', null, {TEXT: {name: 'TEXT', value: 'play'}}, {}, true);
        block('hat', 'gandiUI_when', null, 'set', {EVENT: {name: 'EVENT', value: 'click'}},
            {ID: {name: 'ID', block: 'name', shadow: 'name'}});
        block('set', 'data_setvariableto', 'hat', null, {VARIABLE: {name: 'VARIABLE', value: 'output', id: 'output', variableType: ''}},
            {VALUE: {name: 'VALUE', block: 'read', shadow: null}});
        block('read', 'gandiUI_event', 'set', null, {KEY: {name: 'KEY', value: 'name'}});
        blocks.resetCache();
        const ui = rt.gameUI.tree();
        const n = ui.add('button', 'play');
        ui.step(0);
        rt.gameUI.pause(stage, true);
        ui.activate(n);
        t.ok(rt.threads.some(thread => thread.topBlock === 'hat' && !!thread.isCompiled === compiled));
        rt._step();
        t.equal(stage.variables.output.value, 'play');
        rt.gameUI.pause(stage, false);
        vm.quit();
    });
}

test('造型界面随角色换装，克隆体独立读取局部变量并只触发自己的点击脚本', async t => {
    const vm = await fixture(false);
    const rt = vm.runtime;
    const actor = rt.targets.find(target => !target.isStage);
    actor.setCostume(0);
    actor.createVariable('hp', 'hp', '');
    const config = {version: 1, width: 120, height: 80, nodes: [
        {kind: 'group', name: 'card', width: 120, height: 80},
        {kind: 'button', name: 'play', parent: 'card', text: 'HP {hp}', width: 100, height: 40}
    ]};
    actor.getCostumes()[0].gandiUI = config;
    const clone = actor.makeClone();
    rt.addTarget(clone);
    actor.setXY(-80, 0);
    clone.setXY(80, 0);
    actor.variables.hp.value = 5;
    clone.variables.hp.value = 12;
    const blocks = actor.blocks;
    blocks.createBlock({id: 'playText', opcode: 'text', parent: 'clicked', next: null, fields: {
        TEXT: {name: 'TEXT', value: 'play'}
    }, inputs: {}, shadow: true, topLevel: false});
    blocks.createBlock({id: 'clicked', opcode: 'gandiUI_when', parent: null, next: 'changed', fields: {
        EVENT: {name: 'EVENT', value: 'click'}
    }, inputs: {ID: {name: 'ID', block: 'playText', shadow: 'playText'}}, topLevel: true});
    blocks.createBlock({id: 'changed', opcode: 'data_setvariableto', parent: 'clicked', next: null, fields: {
        VARIABLE: {name: 'VARIABLE', value: 'hp', id: 'hp', variableType: ''}
    }, inputs: {VALUE: {name: 'VALUE', block: 'playText', shadow: 'playText'}}, topLevel: false});
    blocks.resetCache();
    rt.gameUI.step();
    const ui = rt.gameUI.current;
    const first = ui.costumeInstances.get(actor).root.partsByName.get('play');
    const second = ui.costumeInstances.get(clone).root.partsByName.get('play');
    t.not(first.ref, second.ref);
    t.equal(first.display, 'HP 5');
    t.equal(second.display, 'HP 12');
    const xy = point(second.matrix, second.w / 2, second.h / 2);
    ui.pointer('down', ...xy);
    ui.pointer('up', ...xy);
    t.same(rt.threads.filter(th => th.topBlock === 'clicked').map(th => th.target.id), [clone.id]);
    rt._step();
    t.equal(clone.variables.hp.value, 'play');
    t.equal(actor.variables.hp.value, 5);
    actor.setCostume(1);
    rt.gameUI.step();
    t.notOk(ui.get(first.ref));
    t.equal(ui.get(second.ref), second);
    clone.setVisible(false);
    rt.gameUI.step();
    t.notOk(ui.pick(...xy));
    rt.disposeTarget(clone);
    rt.gameUI.step();
    t.equal(ui.costumeInstances.size, 0);
    t.notOk(ui.get(second.ref));
    const json = JSON.parse(vm.toJSON());
    t.ok(json.extensions.includes('gandiUI'));
    const blob = await vm.saveProjectSb3();
    await vm.loadProject(await blob.arrayBuffer());
    const loaded = rt.targets.find(target => !target.isStage);
    t.same(loaded.getCostumes()[0].gandiUI, config);
    loaded.setCostume(0);
    rt.gameUI.step();
    t.ok(rt.gameUI.current.costumeInstances.has(loaded));
    vm.quit();
});

test('自定义字段驱动左右分栏，切换、双向写回、调序复用及无效数据回滚', t => {
    const vars = {
        分类: {type: '', value: '声音'},
        设置: {type: '', value: JSON.stringify({
            声音: [{名: '音乐', 类型: '条', 值: 33}, {名: '静音', 类型: '按钮', 值: false}],
            画面: [{名: '亮度', 类型: '条', 值: 70}]
        })}
    };
    const ui = tree([
        {kind: 'group', name: '导航', layout: 'column', binding: {
            source: 'variable', name: '设置', template: '分类项', select: '分类'}},
        {kind: 'scroll', name: '内容', layout: 'grid', binding: {
            source: 'variable', name: '设置', path: '[$分类]', key: '名', by: '类型', cases: [['条', '音轨'], ['按钮', '切换']]}},
        {kind: 'button', name: '分类项', unit: 'component', binding: {props: {text: '@key', bold: '@selected'}}},
        {kind: 'slider', name: '音轨', unit: 'component', binding: {props: {value: '值', text: '名'}}},
        {kind: 'toggle', name: '切换', unit: 'component', binding: {props: {value: '值'}}}
    ], vars);
    const nav = ui.get('导航');
    const body = ui.get('内容');
    t.same(nav.children.map(c => c.display), ['声音', '画面']);
    t.same(nav.children.map(c => c.p.bold), [true, false]);
    t.same(body.children.map(c => c.p.kind), ['slider', 'toggle']);
    const first = body.children[0];
    t.equal(first.p.value, 33);
    ui.set(first, 'value', 77, 'player');
    t.equal(JSON.parse(ui.events.at(-1).item).值, 77);
    ui.set(body.children[1], 'value', 1, 'player');
    ui.step(0);
    const data = JSON.parse(vars.设置.value);
    t.same(data.声音.map(v => v.值), [77, true]);
    data.声音.reverse();
    vars.设置.value = JSON.stringify(data);
    ui.step(0);
    t.equal(first, body.children[1]);
    t.equal(first.dataItem.index, 2);
    ui.set(body.children[0], 'floating', true);
    ui.step(0);
    t.equal(first.slotX, 0);
    t.equal(body.inFlow, 1);
    ui.set(body.children[0], 'floating', false);
    ui.step(0);
    t.ok(first.slotX > 0);
    const before = ui.nodes.size;
    vars.设置.value = '{"声音":[{"名":"1","类型":"条"},{"名":"1","类型":"条"}],"画面":[]}';
    ui.step(0);
    t.match(body.bindingError, /重复/);
    t.equal(ui.nodes.size, before);
    t.equal(body.children[1], first);
    vars.设置.value = JSON.stringify(data);
    ui.step(0);
    ui.activate(nav.children[1], {});
    ui.step(0);
    t.equal(vars.分类.value, '画面');
    t.same(body.children.map(c => c.p.value), [70]);
    t.notOk(ui.get(first.ref));
    t.ok(ui.events.some(e => e.event === 'itemRemoved' && e.key === '音乐'));
    t.ok(ui.events.some(e => e.event === 'itemCreated' && e.container === '内容' && e.key === '亮度'));
    t.end();
});

test('造型数据项嵌套、绑定属性、生命周期及安全路径', t => {
    const bindings = require('../../src/extensions/gandi_ui/bindings');
    const source = {type: '', value: JSON.stringify([{组: 'A', 道具: [{名: '剑', 色: '#abcdef', 有: true}]}])};
    const ui = tree([], {仓库: source});
    const owner = {sprite: {costumes: [
        {name: '分组', gandiUI: {version: 1, nodes: [
            {kind: 'group', name: '行', binding: {path: '道具', template: '物品', key: '名'}}
        ]}},
        {name: '物品', gandiUI: {version: 1, nodes: [
            {kind: 'button', name: '详情', binding: {props: {text: '名', bg: '色', visible: '有', data: '@parent.组'}}}
        ]}}
    ]}};
    const root = ui.add('group', '库');
    bindings.configure(ui, root, {source: 'variable', name: '仓库', template: '分组'}, owner);
    ui.step(0);
    const btn = root.children[0].children[0].children[0].children[0];
    t.same([btn.display, btn.p.bg, btn.p.visible, btn.p.data], ['剑', '#abcdef', true, 'A']);
    ui.activate(btn, {});
    const e = ui.events.at(-1);
    t.same([e.key, e.index, bindings.readEvent(e.item, '名'), bindings.readEvent(e.parentData, '组')], ['剑', 1, '剑', 'A']);
    t.equal(bindings.readEvent(e.item, '__proto__.constructor'), '');
    source.value = '[]';
    ui.step(0);
    t.equal(ui.nodes.size, 1);
    t.equal(ui.bindings.size, 1);
    t.end();
});

test('Scratch 列表、重复组件和积木设置数据源', async t => {
    const vm = await fixture(false);
    t.teardown(() => vm.quit());
    const rt = vm.runtime;
    const ext = new (require('../../src/extensions/gandi_ui'))(rt);
    const target = rt.targets.find(v => !v.isStage);
    const util = {target, thread: {}};
    target.createVariable('rows', '名单', 'list');
    target.variables.rows.value = ['小蓝', '小红'];
    target.getCostumes()[0].gandiUI = {version: 1, manual: true, width: 80, height: 24, nodes: [
        {name: '名字', kind: 'input', binding: {props: {value: '@item'}}}
    ]};
    ext.create({KIND: 'group', ID: '列表', PARENT: ''}, util);
    ext.dataSource({ID: '列表', SOURCE: 'list', NAME: '名单', PATH: ''}, util);
    ext.repeatData({ID: '列表', TEMPLATE: target.getCostumes()[0].name, KEY: ''}, util);
    const ui = ext.ui;
    ui.step(0);
    const row = ui.get(ext.dataNode({ID: '列表', KEY: '2'}));
    t.equal(row.children[0].p.value, '小红');
    ui.set(row.children[0], 'value', '小绿', 'player');
    ui.step(0);
    t.same(target.variables.rows.value, ['小蓝', '小绿']);
    ext.unbindData({ID: '列表'});
    t.equal(ui.get('列表').children.length, 0);
});

test('输入框按字定位、中文合成与反向拖选', async t => {
    const vm = await fixture(false);
    t.teardown(() => vm.quit());
    const manager = vm.runtime.gameUI;
    const ui = manager.tree();
    const n = ui.add('input', '昵称', ui.root, {
        value: '白夜', width: 120, height: 40, padding: 10, fontSize: 20, align: 'left', rotation: 15
    });
    manager.step();
    const at = (action, x) => ui.pointer(action, ...point(n.matrix, x, n.h / 2));
    at('down', 22);
    at('up', 22);
    const field = manager.field;
    t.same([n.start, n.end], [1, 1]);
    field.update('白zhong夜', 6, 6, false);
    t.same([n.p.value, n.composition], ['白夜', '白zhong夜']);
    field.update('白中夜', 2, 2, true);
    t.same([n.p.value, n.start, n.end], ['白中夜', 2, 2]);
    let range;
    field.select = selection => { range = selection; };
    at('down', 46);
    at('move', 22);
    at('up', 22);
    t.same(range, {start: 1, end: 3, backwards: true, revision: 2});
    field.update('白🙂夜', 3, 3, true);
    at('down', 32);
    at('up', 32);
    t.equal(n.start, 1, '不会把光标插进代理对中间');
    t.equal(manager.field, field, '同一个输入框内移动光标不会重建编辑会话');
});

test('克隆体加入滚动容器与名牌跟随，离开、换装和删除互不影响', async t => {
    const vm = await fixture(false);
    const rt = vm.runtime;
    const actor = rt.targets.find(target => !target.isStage);
    const ext = new (require('../../src/extensions/gandi_ui'))(rt);
    const ui = ext.ui;
    actor.setCostume(0);
    actor.createVariable('nick', '昵称', '');
    actor.getCostumes()[0].size = [50, 50];
    const tag = actor.getCostumes()[1];
    tag.gandiUI = {version: 1, manual: true, width: 100, height: 24,
        nodes: [{kind: 'label', name: '昵称', text: '{昵称}'}]};
    const clone = actor.makeClone();
    rt.addTarget(clone);
    clone.variables.nick.value = '小蓝';
    actor.variables.nick.value = '小红';
    const a = {target: actor, thread: {}};
    const b = {target: clone, thread: {}};
    const parent = ui.add('scroll', '网格');
    for (const util of [a, b]) {
        ext.joinContainer({PARENT: '网格', X: 0, Y: 0}, util);
        ext.badge({COSTUME: tag.name, X: 0, Y: 4}, util);
    }
    rt.gameUI.step();
    const label = ui.get(ext.myBadge({}, b)).children[0];
    t.equal(label.display, '小蓝');
    t.equal(ui.get(ext.myBadge({}, a)).children[0].display, '小红');
    t.equal(ui.get(ext.myNode({}, b)).parent, parent);
    t.equal(parent.children.length, 2);
    t.ok(clone._uiCostumeActive);
    ext.leaveContainer({}, b);
    rt.gameUI.step();
    t.notOk(clone._uiCostumeActive);
    t.equal(label.parent.parent, ui.root);
    t.ok(actor._uiCostumeActive);
    rt.disposeTarget(clone);
    rt.gameUI.step();
    t.notOk(ui.get(label.ref));
    ui.remove(parent);
    t.notOk(actor._uiCostumeActive);
    t.equal(ui.badges.size, 0);
    t.equal(ui.members.size, 0);
    vm.quit();
});

test('按造型名创建的界面独立于角色的位置和可见性，按图层 ID 区分同名按钮', async t => {
    const vm = await fixture(true);
    const rt = vm.runtime;
    const actor = rt.targets.find(target => !target.isStage);
    const ext = new (require('../../src/extensions/gandi_ui'))(rt);
    const first = actor.getCostumes()[0];
    first.gandiUI = {version: 1, manual: true, width: 120, height: 70, nodes: [
        {id: 'count', name: '金额', kind: 'label', text: '{钱}'},
        {id: 'buy', name: '买', kind: 'button', text: '购买'}
    ]};
    actor.createVariable('money', '钱', '');
    actor.variables.money.value = 42;
    actor.setVisible(false);
    actor.setXY(90, 60);
    const util = {target: actor, thread: {}};
    ext.mountCostume({COSTUME: first.name, ID: '商店'}, util);
    ext.mountCostume({COSTUME: first.name, ID: '市场'}, util);
    rt.gameUI.step();
    const ui = rt.gameUI.current;
    t.equal(ui.costumeInstances.size, 0);
    t.same(ui.position(ui.get('商店')), [0, 0]);
    t.equal(ui.get('商店/金额').display, '42');
    t.equal(ui.get('市场/买').onStage, true);
    const ref = ext.elementMenu(actor.id).find(e => e.text.endsWith(' / 买')).value;
    util.thread.hatParam = {gandiUI: {instance: '商店', ref: ui.get('商店/买').ref, event: 'click'}};
    const id = ext.element({ELEMENT: ref}, util);
    t.equal(id, ui.get('商店/买').ref);
    t.ok(ext.when({ID: id, EVENT: 'click'}, util));
    ext.remove({ID: '商店'});
    t.equal(ui.manualCostumes.size, 1);
    t.ok(ui.get('市场/买'));
    t.notOk(ui.get('商店/买'));
    vm.quit();
});

test('只有静态界面也能存取，脚本的临时修改不写回', async t => {
    const vm = await fixture(false);
    const rt = vm.runtime;
    const stage = rt.getTargetForStage();
    rt.gameUI.save(stage, [{kind: 'button', name: 'ok', text: '原文'}]);
    rt.gameUI.current.add('label', 'runtime');
    rt.gameUI.current.set(rt.gameUI.current.get('ok'), 'text', '改动');
    const json = JSON.parse(vm.toJSON());
    t.ok(json.extensions.includes('gandiUI'));
    const records = json.targets.find(row => row.isStage).extensionStorage.gandiUI.nodes;
    t.same(records, [{kind: 'button', name: 'ok', text: '原文'}]);
    const blob = await vm.saveProjectSb3();
    await vm.loadProject(await blob.arrayBuffer());
    t.ok(vm.extensionManager.isExtensionLoaded('gandiUI'));
    t.equal(rt.gameUI.tree().get('ok').p.text, '原文');
    vm.quit();
});
