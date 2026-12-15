import assert from 'node:assert/strict';

// 同一套程序走两版扩展各自的编译器，确认进入快路径、退出位置和最终结果。
export const checkNumericLoops = async (liveVm, id) => {
    const env = await liveVm({compiled: true});
    try {
        const {runtime} = env.vm;
        const profile = runtime.compilerLoopProfiles.get(id);
        const prepare = profile.prepare;
        const entered = [];
        profile.prepare = (...args) => {
            const state = prepare(...args);
            entered.push(state ? state.base : null);
            return state;
        };
        await env.run(`
const o = sprite.variable("o", 0);
const i = sprite.variable("i", 0);
const r = sprite.variable("r", 0);
const p = sprite.variable("p", 0);
const q = sprite.variable("q", 0);
const s = sprite.variable("s", 0);
const t = sprite.variable("t", 0);
const u = sprite.variable("u", 0);
@warp
define("increment", () => {
    control.repeat(100, () => { o[1] = o[1] + 1; });
});
@warp
define("test loops", () => {
    o = [0, 10];
    call["increment"]();
    ads.indexStart(0);
    call["increment"]();
    p = JSON.stringify(o);
    ads.indexStart(1);
    o = [1, 2]; i = 1; r = 0;
    control.repeat(128, () => { r += o[i]; o[i] = o[i] + 1; i += 1; });
    q = o[128];
    o = {a: 1, b: 0};
    control.repeat(100, () => { o.a += 1; o.b = o.b + o.a; });
    s = o.b;
    o = [2, 3]; t = 0;
    control.repeat(100, () => { t += o[1]; ads.indexStart(0); o = [4, 5]; });
    ads.indexStart(1);
    o = ["x"];
    call["increment"]();
    u = {"状态": {"积分": 0}};
    control.repeat(100, () => { u["状态"]["积分"] = u["状态"]["积分"] + 1; });
});
when.flagclicked(() => { call["test loops"](); });`);
        assert.deepEqual(env.errors, []);
        assert.deepEqual(entered, [1, 0, 1, 0, null, 0], 'the same loop rechecks the receiver, index base and value type');
        assert.equal(env.text('p'), '[100,110]');
        assert.equal(env.value('r'), 3, 'the first two iterations are not repeated after the index goes out of range');
        assert.equal(env.value('i'), 129);
        assert.equal(env.value('q'), 1, 'the original block appends at the end of the list');
        assert.equal(env.value('s'), 5150, 'a second field sees the first field’s updated value');
        assert.equal(env.value('t'), 497, 'a change of receiver and index base inside the loop stays observable');
        assert.equal(env.text('o'), '[100]');
        const child = runtime.SafeObject.getActualObject(env.value('u').value['状态']);
        assert.equal(child['积分'], 100);
        assert.equal(Object.getPrototypeOf(child), id === 'moreDataTypes' ? null : Object.prototype);

        const getter = {get a() { throw new Error('the guard must not call getters'); }};
        assert.equal(prepare({value: new runtime.SafeObject(getter)}, ['a'], false, 100, []), undefined);
        assert.equal(prepare({value: new runtime.SafeObject([1, , 3])}, [], true, 100, []), undefined);
    } finally {
        env.vm.quit();
    }

    // 编辑器默认开启循环计时。模拟第 100 轮超时，其他线程趁暂停换掉了对象。
    const timed = await liveVm({compiled: true});
    try {
        timed.vm.setCompilerOptions({enabled: true, warpTimer: true});
        const {runtime} = timed.vm;
        const {sequencer} = runtime;
        const profile = runtime.compilerLoopProfiles.get(id);
        const prepare = profile.prepare;
        const remaining = [];
        profile.prepare = (...args) => {
            remaining.push(args[3]);
            return prepare(...args);
        };
        const stepThread = sequencer.stepThread;
        const elapsed = sequencer.timer.timeElapsed;
        let interrupted = false;
        let previous;
        sequencer.stepThread = function (thread) {
            this.timer.timeElapsed = () => {
                if (remaining.length !== 1 || interrupted) return 0;
                interrupted = true;
                return 501;
            };
            try {
                stepThread.call(this, thread);
            } finally {
                this.timer.timeElapsed = elapsed;
            }
            if (interrupted && !previous) {
                const variable = Object.values(timed.sprite.variables).find(item => item.name === 'o');
                previous = variable.value.value;
                assert.equal(previous[0], 100, '暂停前写回这一轮');
                variable.value = new runtime.SafeObject([10]);
            }
        };
        await timed.run(`
const o = sprite.variable("o", 0);
const i = sprite.variable("i", 0);
@warp
define("timed", () => {
    o = [0]; i = 240;
    control.repeat(i, () => { o[1] = o[1] + 1; i += 1; });
});
when.flagclicked(() => { call["timed"](); });`);
        assert.deepEqual(timed.errors, []);
        assert.deepEqual(remaining, [240, 140]);
        assert.equal(timed.value('i'), 480);
        assert.equal(timed.text('o'), '[150]');
        assert.equal(previous[0], 100, '恢复后不再写旧对象');
    } finally {
        timed.vm.quit();
    }
};
