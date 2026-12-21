const Thread = require('../engine/thread');
const compile = require('./compile');

// 预热不能提前执行工厂、创建缺失变量、装扩展或改变脚本调度。
// 只选短的内置脚本；其余仍由首次启动时的完整编译路径处理。
const events = new Set([
    'event_whenflagclicked', 'event_whenbroadcastreceived', 'event_whenkeypressed',
    'event_whenthisspriteclicked', 'control_start_as_clone'
]);
const builtin = /^(?:event|control|motion|looks|operator|math|data|sensing|sound)_|^text$/;

const eligible = (target, stage, id) => {
    const blocks = target.blocks;
    const top = blocks.getBlock(id);
    if (!top || !events.has(top.opcode) || !top.next || top.comment) return false;
    const pending = [id];
    let budget = 128;
    while (pending.length) {
        if (--budget < 0) return false;
        const block = blocks.getBlock(pending.pop());
        if (!block || !builtin.test(block.opcode) || block.mutation) return false;
        for (const key of ['VARIABLE', 'LIST']) {
            const field = block.fields[key];
            if (field && !target.variables[field.id] && !stage.variables[field.id]) return false;
        }
        if (block.next) pending.push(block.next);
        for (const name in block.inputs) {
            const input = block.inputs[name];
            if (input && input.block) pending.push(input.block);
        }
        if (pending.length > budget) return false;
    }
    return true;
};

// 空闲期按静态广播和克隆启动关系排队。只影响预热顺序，不据此删除动态接收者。
const ready = runtime => runtime.compilerOptions.enabled && !runtime.isPlayerOnly &&
    !runtime._compiledProgramInstalled && !runtime.threads.length;

const enqueue = (index, key, job) => {
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(job);
};

module.exports = function *idleCompile (runtime) {
    const roots = [];
    const rest = [];
    const receivers = new Map();
    const clones = new Map();
    let scanned = 0;
    for (const target of runtime.executableTargets) {
        if (!target.isOriginal) continue;
        const blocks = target.blocks;
        for (const id of blocks.getScripts()) {
            if (!ready(runtime)) return;
            // 索引构建也分片，避免几千条接收帽挤占一次空闲回调。
            if (++scanned % 32 === 0) yield;
            const hat = blocks.getBlock(id);
            if (!hat || !events.has(hat.opcode)) continue;
            const job = {target, id};
            if (hat.opcode === 'event_whenflagclicked') {
                roots.push(job);
            } else {
                rest.push(job);
                if (hat.opcode === 'event_whenbroadcastreceived') {
                    const field = hat.fields.BROADCAST_OPTION;
                    if (field) enqueue(receivers, String(field.value).toUpperCase(), job);
                } else if (hat.opcode === 'control_start_as_clone') {
                    enqueue(clones, target.getName(), job);
                }
            }
        }
    }
    const seen = new Set();
    for (const queue of [roots, rest]) {
        for (const job of queue) {
            if (!ready(runtime)) return;
            if (seen.has(job)) {
                if (++scanned % 32 === 0) yield;
                continue;
            }
            seen.add(job);
            const {target, id} = job;
            if (runtime.getTargetById(target.id) !== target) return;
            const blocks = target.blocks;
            if (queue === roots) {
                // 每个静态边只展开一次。动态名称和过大的脚本交给后续常规遍历。
                const pending = [id];
                for (let budget = 128; budget && pending.length; budget--) {
                    const block = blocks.getBlock(pending.pop());
                    if (!block) continue;
                    let index;
                    let key;
                    if (block.opcode === 'event_broadcast_menu' && block.fields.BROADCAST_OPTION) {
                        index = receivers;
                        key = String(block.fields.BROADCAST_OPTION.value).toUpperCase();
                    } else if (block.opcode === 'control_create_clone_of_menu' && block.fields.CLONE_OPTION) {
                        index = clones;
                        key = block.fields.CLONE_OPTION.value;
                        if (key === '_myself_') key = target.getName();
                    }
                    if (index && index.has(key)) {
                        const jobs = index.get(key);
                        index.delete(key);
                        for (const receiver of jobs) {
                            roots.push(receiver);
                            if (++scanned % 32 === 0) yield;
                        }
                    }
                    if (block.next) pending.push(block.next);
                    for (const name in block.inputs) {
                        if (pending.length >= 128) break;
                        const input = block.inputs[name];
                        if (input && input.block) pending.push(input.block);
                    }
                }
            }
            if (!ready(runtime)) return;
            if (!blocks.getCachedCompileResult(id)) {
                const scene = runtime.scenes.sceneOf(target);
                runtime.withSceneContext(scene, () => {
                    try {
                        if (!eligible(target, runtime.getTargetForStage(), id)) return;
                        const thread = new Thread(id);
                        thread.target = target;
                        thread.blockContainer = blocks;
                        const result = compile(thread);
                        blocks.cacheCompileResult(id, result);
                    } catch (error) {
                        // 预热失败不缓存错误，留给真正运行时的错误报告和解释执行回退。
                    }
                });
            }
            yield;
        }
    }
};
