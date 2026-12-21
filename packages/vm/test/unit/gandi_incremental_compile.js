const {test} = require('tap');
const VM = require('../../src/virtual-machine');
const Thread = require('../../src/engine/thread');

const block = (opcode, parent, next, inputs = {}, fields = {}) => ({
    opcode, parent, next, inputs, fields, topLevel: !parent, shadow: false
});
const inc = parent => block('data_changevariableby', parent, null, {VALUE: [1, [4, '1']]}, {VARIABLE: ['n', 'n']});
const hat = key => block('event_whenbroadcastreceived', null, key, {}, {BROADCAST_OPTION: [key, key]});
const fixture = async (t, options = {}) => {
    const vm = new VM();
    t.teardown(() => vm.quit());
    vm.setCompilerOptions({enabled: true, warpTimer: true, ...options});
    const mutation = {tagName: 'mutation', children: [], proccode: 'inc', argumentids: '[]', warp: 'true'};
    const blocks = {
        moving: hat('Move'),
        Move: block('control_forever', 'moving', null, {SUBSTACK: [2, 'mx']}),
        mx: block('motion_changexby', 'Move', 'my', {DX: [3, 'velocity', [4, '1']]}),
        velocity: block('data_variable', 'mx', null, {}, {VARIABLE: ['local', 'local']}),
        my: block('motion_changeyby', 'mx', 'turn', {DY: [1, [4, '-2']]}),
        turn: block('motion_turnright', 'my', 'gravity', {DEGREES: [1, [4, '5']]}),
        gravity: block('data_changevariableby', 'turn', null, {VALUE: [1, [4, '-0.5']]}, {VARIABLE: ['local', 'local']}),
        orbit: hat('Orbit'),
        Orbit: block('motion_turnright', 'orbit', 'forward', {DEGREES: [1, [4, '370']]}),
        forward: block('motion_movesteps', 'Orbit', 'swap', {STEPS: [1, [4, '7']]}),
        swap: block('motion_gotoxy', 'forward', 'turnAgain', {X: [3, 'getY', [4, '0']], Y: [3, 'getX', [4, '0']]}),
        getY: block('motion_yposition', 'swap', null),
        getX: block('motion_xposition', 'swap', null),
        turnAgain: block('motion_turnleft', 'swap', null, {DEGREES: [1, [4, '40']]}),
        strideHat: hat('Stride'),
        Stride: block('motion_movesteps', 'strideHat', 'spin', {STEPS: [1, [4, '3']]}),
        spin: block('motion_turnleft', 'Stride', null, {DEGREES: [1, [4, '7']]}),
        strings: hat('T'),
        T: block('control_warp', 'strings', null, {SUBSTACK: [2, 'appendText']}),
        appendText: block('control_repeat', 'T', null, {TIMES: [1, [6, '245']], SUBSTACK: [2, 'writeText']}),
        writeText: block('data_setvariableto', 'appendText', null, {VALUE: [3, 'concat', [10, '']]}, {VARIABLE: ['word', 'w']}),
        concat: block('operator_join', 'writeText', null, {STRING1: [3, 'readText', [10, '']], STRING2: [1, [10, 'abc']]}),
        readText: block('data_variable', 'concat', null, {}, {VARIABLE: ['word', 'w']}),
        addOnce: hat('O'),
        O: block('data_changevariableby', 'addOnce', null, {VALUE: [1, [4, '3']]}, {VARIABLE: ['local', 'local']}),
        mapHat: hat('M'),
        M: block('control_warp', 'mapHat', null, {SUBSTACK: [2, 'mapLoop']}),
        mapLoop: block('control_for_each', 'M', null, {VALUE: [3, 'len', [4, '0']], SUBSTACK: [2, 'replace']}, {VARIABLE: ['m', 'm']}),
        len: block('data_lengthoflist', 'mapLoop', null, {}, {LIST: ['items', 'items']}),
        replace: block('data_replaceitemoflist', 'mapLoop', null, {INDEX: [3, 'writeIdx', [4, '1']], ITEM: [3, 'twice', [4, '1']]}, {LIST: ['items', 'items']}),
        writeIdx: block('data_variable', 'replace', null, {}, {VARIABLE: ['m', 'm']}),
        twice: block('operator_multiply', 'replace', null, {NUM1: [3, 'getItem', [4, '0']], NUM2: [1, [4, '2']]}),
        getItem: block('data_itemoflist', 'twice', null, {INDEX: [3, 'readIdx', [4, '1']]}, {LIST: ['items', 'items']}),
        readIdx: block('data_variable', 'getItem', null, {}, {VARIABLE: ['m', 'm']}),
        privateLoop: hat('P'),
        P: block('control_forever', 'privateLoop', null, {SUBSTACK: [2, 'privateStep']}),
        privateStep: block('data_changevariableby', 'P', null, {VALUE: [1, [4, '2']]}, {VARIABLE: ['local', 'local']}),
        sleep: hat('S'),
        S: block('control_wait', 'sleep', 'wake', {DURATION: [1, [4, '1']]}),
        wake: inc('S'),
        counted: hat('K'),
        K: block('control_warp', 'counted', null, {SUBSTACK: [2, 'countUp']}),
        countUp: block('control_for_each', 'K', null, {VALUE: [1, [4, '257']], SUBSTACK: [2, 'sum']}, {VARIABLE: ['m', 'm']}),
        sum: block('data_changevariableby', 'countUp', null, {VALUE: [3, 'root', [4, '0']]}, {VARIABLE: ['n', 'n']}),
        root: block('operator_mathop', 'sum', null, {NUM: [3, 'idx', [4, '0']]}, {OPERATOR: ['sqrt', null]}),
        idx: block('data_variable', 'root', null, {}, {VARIABLE: ['m', 'm']}),
        fuse: hat('F'),
        F: block('control_warp', 'fuse', null, {SUBSTACK: [2, 'left']}),
        left: block('control_repeat', 'F', 'right', {TIMES: [1, [6, '123']], SUBSTACK: [2, 'addN']}),
        addN: inc('left'),
        right: block('control_repeat', 'left', 'append', {TIMES: [1, [6, '123']], SUBSTACK: [2, 'addM']}),
        addM: block('data_changevariableby', 'right', null, {VALUE: [1, [4, '3']]}, {VARIABLE: ['m', 'm']}),
        append: block('control_repeat', 'right', null, {TIMES: [1, [6, '123']], SUBSTACK: [2, 'push']}),
        push: block('data_addtolist', 'append', null, {ITEM: [1, [4, '7']]}, {LIST: ['items', 'items']}),
        loop: hat('L'),
        L: block('control_warp', 'loop', null, {SUBSTACK: [2, 'repeat']}),
        repeat: block('control_repeat', 'L', null, {TIMES: [1, [6, '10003']], SUBSTACK: [2, 'increment']}),
        increment: inc('repeat'),
        a: hat('A'), A: inc('a'),
        b: hat('B'), B: inc('b'),
        c: hat('C'), C: {...block('procedures_call', 'c', null), mutation},
        d: hat('D'), D: block('motion_changexby', 'd', null, {DX: [1, [4, '3']]}),
        def: block('procedures_definition', null, 'body', {custom_block: [1, 'proto']}),
        proto: {...block('procedures_prototype', 'def', null), shadow: true,
            mutation: {...mutation, argumentnames: '[]', argumentdefaults: '[]'}},
        body: inc('def'),
        edge: block('event_whentrue', null, 'hit', {CONDITION: [2, 'eq']}),
        eq: block('operator_equals', 'edge', null, {OPERAND1: [3, 'word', [10, '']], OPERAND2: [1, [10, 'go']]}),
        word: block('data_variable', 'eq', null, {}, {VARIABLE: ['word', 'w']}),
        hit: inc('edge')
    };
    const stage = {isStage: true, name: 'Stage', variables: {n: ['n', 0], m: ['m', 0], w: ['word', 'wait']}, lists: {items: ['items', []]},
        broadcasts: {Orbit: 'Orbit', Move: 'Move', Stride: 'Stride', T: 'T', M: 'M', O: 'O', P: 'P', S: 'S', K: 'K', F: 'F', L: 'L', A: 'A', B: 'B', C: 'C', D: 'D'}, blocks: {}, comments: {}, currentCostume: 0,
        costumes: [], sounds: [], volume: 100, layerOrder: 0, tempo: 60};
    const sprite = {...stage, name: 'Sprite', blocks, isStage: false, variables: {local: ['local', 0]}, lists: {}, broadcasts: {},
        x: 0, y: 0, size: 100, direction: 90, visible: false, rotationStyle: 'all around', layerOrder: 1};
    await vm.loadProject(JSON.stringify({targets: [stage, sprite], monitors: [], extensions: [],
        meta: {semver: '3.0.0', vm: '0.2.0', agent: 'test'}}));
    const rt = vm.runtime;
    const target = rt.targets.find(o => !o.isStage);
    const send = key => {
        rt.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: key});
        rt._step();
    };
    const edit = vm.blockListenerForTarget(target.id);
    const change = (key, value = '5') => edit({type: 'change', blockId: target.blocks.getBlock(key).inputs.VALUE.block,
        element: 'field', name: 'NUM', newValue: value, oldValue: '1', recordUndo: true});
    return {vm, rt, target, edit, change, send, vars: rt.getTargetForStage().variables,
        cache: key => target.blocks.getCachedCompileResult(key)};
};

test('移动、注释、数值编辑和内联过程的失效边界', async t => {
    const {rt, edit, change, send, vars, cache} = await fixture(t);
    send('A');
    send('B');
    send('C');
    const a = cache('a');
    const b = cache('b');
    t.same(cache('c').value.bindings, [], '已内联的过程不再创建闭包');
    edit({type: 'move', blockId: 'a', newCoordinate: {x: 70, y: 90}});
    edit({type: 'comment_create', blockId: 'a', commentId: 'note', xy: {x: 0, y: 0}, text: 'note'});
    edit({type: 'comment_change', blockId: 'a', commentId: 'note', newContents_: {minimized: true}});
    t.equal(cache('a'), a);
    change('body');
    t.equal(cache('c'), null);
    t.equal(cache('a'), a);
    send('C');
    t.equal(vars.n.value, 8);
    change('A');
    t.equal(cache('a'), null);
    t.equal(cache('b'), b);
    t.equal(rt._numericVariablesDirty, false);
    send('A');
    send('B');
    t.equal(vars.n.value, 14);
    edit({type: 'comment_change', blockId: 'a', commentId: 'note', newContents_: {text: 'tw nocompile'}});
    t.equal(cache('a'), null);
});

test('跨场景角色按当前舞台绑定，无关变量不重建闭包', async t => {
    const {vm, rt, target, send} = await fixture(t);
    const other = await vm.addScene('B', {...JSON.parse(vm.toJSON()).targets[0], variables: {}, lists: {}, broadcasts: {}});
    vm.setSpriteScenes(target.id, '*');
    send('A');
    const record = Thread.scriptRecord(target, 'a');
    const first = record.instance;
    t.ok(first);
    target.createVariable('extra', 'extra', '', false);
    send('A');
    t.equal(record.instance, first);
    rt.invalidateCompiledInstances('n');
    send('A');
    t.not(record.instance, first);
    const next = record.instance;
    vm.switchScene(other);
    send('A');
    t.equal(rt.getForegroundStage().sceneId, other);
    t.not(record.instance, next);
    t.equal(record.instance.foreground, rt.getForegroundStage());
});

test('空闲预热不执行积木，克隆体共享同步函数，各自读写自己的角色', async t => {
    const {rt, target, send, vars, cache} = await fixture(t);
    Array.from(rt.idleCompile());
    t.equal(vars.n.value, 0);
    t.equal(rt.threads.length, 0);
    t.ok(cache('a').success);
    t.equal(cache('c'), null, '有自制积木的入口按需编译');
    const clone = target.makeClone();
    rt.addTarget(clone);
    clone.x = 30;
    const direct = cache('d').value.startingFunction.direct;
    t.type(direct, 'function');
    send('D');
    t.equal(target.x, 3);
    t.equal(clone.x, 33);
    t.equal(Thread.scriptRecord(clone, 'd').instance, null);
    send('A');
    t.equal(vars.n.value, 2);
});

test('字符串边沿条件只在假变真时启动，包括大小写和重复值', async t => {
    const {rt, vars, cache} = await fixture(t);
    for (const word of ['wait', 'go', 'go', 'GO', 'wait', 'go', 'go']) {
        vars.w.value = word;
        rt._step();
    }
    t.ok(cache('edge').value.edgePredicate);
    t.equal(vars.n.value, 2);
});

test('克隆体轮换时连续改常量，已缓存的实例不得沿用旧代码', async t => {
    const {rt, target, vars, change, send, cache} = await fixture(t);
    const clones = [];
    for (let i = 0; i < 20; i++) {
        const clone = target.makeClone();
        rt.addTarget(clone);
        clones.push(clone);
    }
    send('B');
    const other = cache('b');
    let expected = 21;
    for (let n = 1; n <= 12; n++) {
        const old = clones.shift();
        rt.disposeTarget(old);
        rt.stopForTarget(old);
        const clone = target.makeClone();
        rt.addTarget(clone);
        clones.push(clone);
        change('A', String(n));
        send('A');
        send('A');
        expected += 2 * n * 21;
        t.equal(vars.n.value, expected);
        t.equal(cache('b'), other);
    }
});

test('变量分析沿反向依赖传播，重建索引后也能恢复数值类型', async t => {
    const {rt, target} = await fixture(t);
    const numeric = require('../../src/compiler/numeric-variables');
    const field = id => ({VARIABLE: {id, name: 'VARIABLE', value: id}});
    for (const id of ['x', 'y', 'z']) target.createVariable(id, id, '', false);
    for (const [from, to] of [['x', 'y'], ['y', 'z'], ['z', 'w']]) {
        target.blocks.createBlock({id: from, ...block('data_setvariableto', null, null,
            {VALUE: {name: 'VALUE', block: from + 'read'}}, field(from))});
        target.blocks.createBlock({id: from + 'read', ...block('data_variable', from, null, {}, field(to))});
    }
    numeric.ensure(rt);
    t.notOk(numeric.isSlotted(target.variables.x));
    target.blocks.deleteBlock('z');
    numeric.ensure(rt);
    t.ok(numeric.isSlotted(target.variables.x));
});

test('瞬时循环保留计时检查，修改数字后重建内核', async t => {
    const Generator = require('../../src/compiler/jsgen');
    const old = Generator.testingApparatus;
    t.teardown(() => {
        Generator.testingApparatus = old;
    });
    for (const numericBackend of ['off', 'js', 'wasm']) {
        const {send, vars, change} = await fixture(t, {numericBackend});
        const kernels = [];
        Generator.testingApparatus = {report: gen => kernels.push(...gen.kernels)};
        send('L');
        t.equal(vars.n.value, 10003);
        t.same(kernels.map(k => k.backend), numericBackend === 'off' ? [] : [numericBackend]);
        change('increment', '2');
        send('L');
        t.equal(vars.n.value, 30009);
    }
});

test('无依赖循环融合，多返回值和列表尾批', async t => {
    const Generator = require('../../src/compiler/jsgen');
    const old = Generator.testingApparatus;
    t.teardown(() => {
        Generator.testingApparatus = old;
    });
    for (const warpTimer of [false, true]) {
        const {send, vars} = await fixture(t, {numericBackend: 'wasm', warpTimer});
        const kernels = [];
        Generator.testingApparatus = {report: gen => kernels.push(...gen.kernels)};
        send('F');
        t.same(kernels.map(k => k.outputs.length), warpTimer ? [1, 1] : [2]);
        t.equal(vars.n.value, 123);
        t.equal(vars.m.value, 369);
        t.same(vars.items.value, Array(123).fill(7));
    }
});

test('计数循环让步后使用内部进度，重新读取外部修改的累加器', async t => {
    const Generator = require('../../src/compiler/jsgen');
    const old = Generator.testingApparatus;
    t.teardown(() => {
        Generator.testingApparatus = old;
    });
    for (const numericBackend of ['off', 'js', 'wasm']) {
        const {rt, vars} = await fixture(t, {numericBackend});
        const kernels = [];
        Generator.testingApparatus = {report: gen => kernels.push(...gen.kernels)};
        const [thread] = rt.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'K'});
        t.same(kernels.map(k => k.backend), numericBackend === 'off' ? [] : [numericBackend]);
        rt.sequencer.timer.timeElapsed = () => 501;
        rt.sequencer.stepThread(thread);
        t.equal(vars.m.value, 100);
        vars.m.value = -12;
        vars.n.value = 17;
        rt.sequencer.timer.timeElapsed = () => 0;
        rt.sequencer.stepThread(thread);
        let expected = 17;
        for (let i = 101; i <= 257; i++) expected += Math.sqrt(i);
        t.equal(vars.n.value, expected);
        t.equal(vars.m.value, 257);
    }
});

test('克隆体首次启动免建表，第二个脚本和身份变更保留正确的记录', t => {
    const clone = {id: 'one'};
    const first = Thread.scriptRecord(clone, 'start');
    t.equal(Thread.scriptRecord(clone, 'start'), first);
    t.equal(clone._scriptRecords, null);
    const second = Thread.scriptRecord(clone, 'broadcast');
    t.equal(Thread.scriptRecord(clone, 'start'), first);
    t.equal(Thread.scriptRecord(clone, 'broadcast'), second);
    clone.id = 'two';
    t.not(Thread.scriptRecord(clone, 'broadcast'), second);
    t.equal(clone._scriptRecords, null);
    t.not(Thread.scriptRecord(clone, 'start'), first);
    t.end();
});

test('相邻克隆体的私有数值循环按原顺序批量执行', async t => {
    const {rt, target} = await fixture(t);
    const targets = [target];
    for (let i = 1; i < 12; i++) {
        const clone = target.makeClone();
        rt.addTarget(clone);
        clone.variables.local.value = i;
        targets.push(clone);
    }
    const threads = rt.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'P'});
    const seq = rt.sequencer;
    rt._glowTargetsNow = () => [];
    rt.tickDeltaTime = () => {
        rt.redrawRequested = true;
    };
    const step = () => {
        rt.redrawRequested = false;
        seq.stepThreads();
    };
    step();
    t.equal(threads.length, 12);
    t.ok(threads.every(th => th.loopBody && th.loopBody.batch));
    step();
    t.equal(seq.batchedSteps, 12);
    t.same(targets.map(o => o.variables.local.value), targets.map((o, i) => i + 4));
    threads[5].status = Thread.STATUS_PROMISE_WAIT;
    const held = threads[5].target.variables.local.value;
    step();
    t.equal(threads[5].target.variables.local.value, held);
    t.equal(seq.batchedSteps, 11);
});

test('正数等待期间不重复恢复生成器，广播重启后重新计时', async t => {
    const {rt, vars} = await fixture(t);
    let time = 100;
    rt.projectMSecsNow = () => time;
    const step = () => {
        rt.redrawRequested = false;
        rt.sequencer.stepThreads();
    };
    const send = () => rt.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'S'})[0];
    const th = send();
    step();
    t.equal(th.sleepDuration, 1000);
    time += 800;
    step();
    t.equal(rt.sequencer.lastPasses, 1);
    const restarted = send();
    step();
    t.not(restarted, th);
    time += 999;
    step();
    t.equal(vars.n.value, 0);
    time++;
    step();
    t.equal(vars.n.value, 1);
});

test('单次广播仍按调度顺序执行并回收，连续批次复用同一工厂', async t => {
    const {rt, target} = await fixture(t, {numericBackend: 'wasm'});
    for (let i = 0; i < 8; i++) rt.addTarget(target.makeClone());
    for (let i = 1; i <= 2; i++) {
        const threads = rt.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'O'});
        t.equal(target.variables.local.value, 3 * (i - 1));
        rt.redrawRequested = false;
        rt.sequencer.stepThreads();
        t.equal(rt.sequencer.batchedSteps, 9);
        t.ok(threads.every(th => th.target.variables.local.value === i * 3 && th.status === Thread.STATUS_DONE));
    }
});

test('数值列表原地映射支持奇数长度，混合元素从当前位置回退', async t => {
    for (const numericBackend of ['off', 'js', 'wasm']) {
        const {vars, send} = await fixture(t, {numericBackend});
        const list = vars.items.value;
        for (let i = 0; i < 523; i++) list.push(i);
        list[320] = 'x';
        list[321] = '5';
        const expected = list.map(n => (Number(n) || 0) * 2);
        send('M');
        t.equal(vars.m.value, 523);
        t.equal(vars.items.value, list);
        t.same(list, expected);
    }
});

test('批量追加文本时让步、恢复和类型变化', async t => {
    const {rt, vars} = await fixture(t);
    const [thread] = rt.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'T'});
    rt.sequencer.timer.timeElapsed = () => 501;
    rt.sequencer.stepThread(thread);
    t.equal(vars.w.value, 'wait' + 'abc'.repeat(100));
    vars.w.value = 7;
    rt.sequencer.timer.timeElapsed = () => 0;
    rt.sequencer.stepThread(thread);
    t.equal(vars.w.value, '7' + 'abc'.repeat(145));
});

test('等待队列按最早到期时间唤醒，新线程立即使旧期限失效', async t => {
    const {rt, target, vars} = await fixture(t);
    rt._glowTargetsNow = () => [];
    let now = 500;
    rt.projectMSecsNow = () => now;
    for (let i = 0; i < 17; i++) rt.addTarget(target.makeClone());
    const step = () => {
        rt.redrawRequested = false;
        rt.sequencer.stepThreads();
    };
    rt.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'S'});
    step();
    step();
    t.equal(rt.sequencer._sleepUntil, 1500);
    now = 501;
    step();
    t.equal(vars.n.value, 0);
    rt.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'A'}, target);
    step();
    t.equal(vars.n.value, 1);
    now = 1499;
    step();
    t.equal(vars.n.value, 1);
    now = 1500;
    step();
    t.equal(vars.n.value, 19);
    t.equal(rt.threads.length, 0);
});

test('预热时先走绿旗和静态广播关系，不提前发送事件', async t => {
    const {rt, target, vars, cache} = await fixture(t);
    const blocks = target.blocks;
    blocks.createBlock({id: 'green', opcode: 'event_whenflagclicked', topLevel: true, next: 'notify', inputs: {}, fields: {}});
    blocks.createBlock({id: 'notify', opcode: 'event_broadcast', parent: 'green', topLevel: false,
        inputs: {BROADCAST_INPUT: {name: 'BROADCAST_INPUT', block: 'menu', shadow: 'menu'}}, fields: {}});
    blocks.createBlock({id: 'menu', opcode: 'event_broadcast_menu', parent: 'notify', shadow: true, topLevel: false,
        inputs: {}, fields: {BROADCAST_OPTION: {name: 'BROADCAST_OPTION', value: 'B', id: 'B'}}});
    const jobs = rt.idleCompile();
    for (let i = 0; i < 5 && !cache('b'); i++) jobs.next();
    t.ok(cache('green') && cache('green').success);
    t.ok(cache('b') && cache('b').success);
    t.notOk(cache('a'));
    t.equal(rt.threads.length, 0);
    t.equal(vars.n.value, 0);
});

test('克隆运动批次与逐块执行一致，拖动和画笔按角色回退', async t => {
    const run = async numericBackend => {
        const {rt, target} = await fixture(t, {numericBackend});
        rt.runtimeOptions.maxClones = Infinity;
        const all = [target];
        for (let i = 1; i < 259; i++) {
            const clone = target.makeClone();
            rt.addTarget(clone);
            all.push(clone);
        }
        all.forEach((c, i) => {
            c.variables.local.value = i / 8;
            c.direction = i - 88;
        });
        const trace = [];
        const seq = rt.sequencer;
        rt.tickDeltaTime = () => {
            rt.redrawRequested = true;
        };
        const tick = () => {
            rt.redrawRequested = false;
            seq.stepThreads();
        };
        rt.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'Orbit'});
        tick();
        if (numericBackend !== 'off') t.equal(seq.batchedSteps, all.length);
        rt.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'Stride'});
        tick();
        if (numericBackend !== 'off') t.equal(seq.batchedSteps, all.length);
        rt.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'Move'});
        tick();
        if (numericBackend !== 'off') t.equal(seq.batchedSteps, all.length);
        for (let i = 0; i < 10; i++) tick();
        if (numericBackend !== 'off') {
            t.ok(all[0]._motionPage && all[0]._motionPage === all[258]._motionPage);
            t.ok(all[0].variables.local._slot.column);
        }
        all[9].setXY(-77, 5);
        all[9].variables.local.value = 2;
        all[100].dragging = true;
        all[150].onTargetMoved = c => trace.push([c.x, c.y]);
        tick();
        if (numericBackend !== 'off') t.equal(seq.batchedSteps, all.length - 2);
        all[100].dragging = false;
        all[150].onTargetMoved = null;
        rt.runtimeOptions.fencing = true;
        tick();
        t.equal(seq.batchedSteps, 0);
        t.equal(trace.length, 2);
        const oldY = all[99].y;
        all[99].x = 'external';
        t.equal(all[99].y, oldY);
        all[99].x = 11;
        rt.runtimeOptions.fencing = false;
        tick();
        return {trace, values: all.map(c => [c.x, c.y, c.direction, c.variables.local.value])};
    };
    const expected = await run('off');
    t.same(await run('js'), expected);
    t.same(await run('wasm'), expected);
});
