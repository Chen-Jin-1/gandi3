const {isNumberSlot, packRows} = require('./numeric-variables');
const vectorize = require('./numeric-vector');
const MathUtil = require('../util/math-util');
const RenderedTarget = require('../sprites/rendered-target');
const Runtime = require('../engine/runtime');
const Motion = require('../blocks/scratch3_motion');

let stamp = 0;
const number = value => ({kind: 'motion.number', value});
const sum = (left, right) => ({kind: 'motion.sum', left, right});
const input = variable => ({kind: 'var.get', variable});
const assign = (variable, value) => ({kind: 'var.set', variable, value});
// 内部列用独立标识，作品里的同名变量仍按自己的 ID 绑定。
const component = key => ({id: Symbol(key), key, numeric: true, scope: 'motion'});
const x = component('x');
const y = component('y');
const direction = component('direction');
const cosine = component('cosine');
const sine = component('sine');

// 读取位置积木有自己的舍入规则，不能直接替换为未舍入的坐标。
// 按需复制表达式，保留编译器缓存里原来的 IR。
const translate = expr => {
    if (expr.kind === 'motion.x' || expr.kind === 'motion.y') {
        return {kind: 'motion.precision', value: input(expr.kind === 'motion.x' ? x : y)};
    }
    if (expr.kind === 'motion.direction') return input(direction);
    if (!expr.kind.startsWith('op.')) return expr;
    if (expr.left && expr.right) return {...expr, left: translate(expr.left), right: translate(expr.right)};
    if (expr.value && expr.value.kind) return {...expr, value: translate(expr.value)};
    return expr;
};

const lower = body => {
    const ops = [];
    let turned = false;
    let steps = false;
    let moved = false;
    let lastTurn = -1;
    const temp = component('temp');
    for (const cmd of body) {
        switch (cmd.kind) {
        case 'var.set':
            ops.push(assign(cmd.variable, translate(cmd.value)));
            break;
        case 'motion.changeX':
            ops.push(assign(x, sum(input(x), number(translate(cmd.dx)))));
            moved = true;
            break;
        case 'motion.changeY':
            ops.push(assign(y, sum(input(y), number(translate(cmd.dy)))));
            moved = true;
            break;
        case 'motion.setX':
        case 'motion.setY':
        case 'motion.setXY':
            // 两个参数都应在更新坐标之前求值，例如移到 (y, x)。
            if (cmd.x && cmd.y) ops.push(assign(temp, number(translate(cmd.y))));
            if (cmd.x) ops.push(assign(x, number(translate(cmd.x))));
            if (cmd.y) ops.push(assign(y, cmd.x ? input(temp) : number(translate(cmd.y))));
            moved = true;
            break;
        case 'motion.step': {
            ops.push(assign(temp, number(translate(cmd.steps))));
            const dx = turned ? {kind: 'motion.cos', value: input(direction)} : input(cosine);
            const dy = turned ? {kind: 'motion.sin', value: input(direction)} : input(sine);
            ops.push(assign(x, sum(input(x), {kind: 'motion.product', left: input(temp), right: dx})));
            ops.push(assign(y, sum(input(y), {kind: 'motion.product', left: input(temp), right: dy})));
            steps = moved = true;
            break;
        }
        case 'motion.setDirection':
            turned = true;
            lastTurn = ops.length;
            ops.push(assign(direction, {kind: 'motion.wrap', value: number(translate(cmd.direction)), old: input(direction)}));
            break;
        default:
            return null;
        }
    }
    // 后面不再读取方向时，留到提交阶段处理，整个算术部分仍可交给 SIMD。
    const readsDirection = expr => expr && (expr.variable === direction || readsDirection(expr.left) ||
        readsDirection(expr.right) || (expr.value && expr.value.kind && readsDirection(expr.value)));
    const deferTurn = turned && !ops.slice(lastTurn + 1).some(op => readsDirection(op.value));
    if (deferTurn) ops[lastTurn].value = ops[lastTurn].value.value;
    return {ops, turned, steps, moved, deferTurn};
};

module.exports = (body, mode, pool, analyze, javascript) => {
    if (mode === 'off' || body.length < 2 || body.length > 64) return null;
    const motion = lower(body);
    if (!motion) return null;
    const {ops, turned, steps, moved, deferTurn} = motion;
    const plan = analyze(ops);
    if (!plan || plan.variables.some(v => v.scope !== 'motion' && v.scope !== 'target')) return null;
    const variables = plan.variables.filter(v => v.scope === 'target');
    const columnIds = variables.map(v => plan.variables.indexOf(v));
    const writes = columnIds.map(id => plan.outputs.includes(id));
    const xi = plan.variables.indexOf(x);
    const yi = plan.variables.indexOf(y);
    const di = plan.variables.indexOf(direction);
    const ci = plan.variables.indexOf(cosine);
    const si = plan.variables.indexOf(sine);
    const slotColumns = [];
    let directSlots;
    const scratch = [];
    const columns = [];
    let warmup = 0;
    let contiguous;
    let page;
    let rows;
    let capacity = 0;
    let calculate;
    let ticket;
    let renderer;
    let ids;
    let scaleX;
    let scaleY;
    let spareX;
    let spareY;
    let ready;

    return {
        variables,
        motion: true,
        bind (slots) {
            return slots.every(isNumberSlot) && new Set(slots).size === slots.length ? slots : null;
        },
        begin () {
            ticket = ++stamp;
            renderer = undefined;
            rows = 0;
            ready = true;
            contiguous = true;
            directSlots = columnIds.length > 0;
        },
        accept (thread, slots, runtime) {
            const t = thread.target;
            const proto = RenderedTarget.prototype;
            if (!rows && (runtime.runtimeOptions.fencing || runtime.requestRedraw !== Runtime.prototype.requestRedraw ||
                runtime.requestTargetsUpdate !== Runtime.prototype.requestTargetsUpdate ||
                (steps && (!runtime.ext_scratch3_motion || runtime.ext_scratch3_motion._moveSteps !== Motion.prototype._moveSteps)))) return false;
            if (t._motionTicket === ticket || t.isStage || t.isModule || t.dragging || t._animVis ||
                t.onTargetMoved || t.onTargetVisualChange || t.emitVisualChange !== proto.emitVisualChange ||
                t.setXY !== proto.setXY || t.setDirection !== proto.setDirection || t._collisionMoved !== proto._collisionMoved ||
                t._getRenderedDirectionAndScale !== proto._getRenderedDirectionAndScale ||
                !Number.isFinite(t.x) || !Number.isFinite(t.y) || !Number.isFinite(t.direction) ||
                (turned && t.rotationStyle !== 'all around')) return false;
            if (renderer === undefined) renderer = t.renderer || null;
            if (renderer !== (t.renderer || null) || (renderer && (!renderer.canBatchMotion ||
                !renderer.canBatchMotion(t.drawableID)))) return false;
            if (rows === 0) page = t._motionPage;
            if (page !== t._motionPage || (page && t._motionRow !== rows)) contiguous = false;
            t._motionTicket = ticket;
            for (let j = 0; j < slots.length; j++) {
                const slot = slots[j];
                if (slot.motionTicket === ticket) return false;
                slot.motionTicket = ticket;
                if (directSlots) {
                    if (!rows) slotColumns[j] = slot.column;
                    if (!slot.column || slot.column !== slotColumns[j] || slot.row !== rows) directSlots = false;
                }
            }
            if (rows >= capacity) ready = false;
            else if (di >= 0) scratch[di][rows] = t.direction;
            rows++;
            return true;
        },
        run (threads, start, end) {
            const count = end - start;
            if (!calculate) {
                const run = javascript(plan, 'columns');
                calculate = vectorize(plan, (c, from, to) => run(c, from, 1, to - from), mode, 'columns', pool);
            }
            if (count > capacity) {
                capacity = Math.max(count, capacity * 2, 32);
                ids = new Float64Array(capacity);
                if (turned) {
                    scaleX = new Float64Array(capacity);
                    scaleY = new Float64Array(capacity);
                }
                if (moved && xi < 0) spareX = new Float64Array(capacity);
                if (moved && yi < 0) spareY = new Float64Array(capacity);
                for (let j = 0; j < plan.variables.length; j++) scratch[j] = new Float64Array(capacity);
            }
            // 只迁移稳定的大批次，页内只有数字，不会因为一只存活的克隆体留住整组对象。
            if (moved && contiguous && !page && count >= 128 && ++warmup >= 8) {
                page = {x: new Float64Array(count), y: new Float64Array(count)};
                for (let i = 0; i < count; i++) {
                    const t = threads[start + i].target;
                    page.x[i] = t.x;
                    page.y[i] = t.y;
                    t._motionRow = i;
                    t._motionPage = page;
                }
                if (columnIds.length) packRows(threads, start, end, columnIds.length);
            }
            const direct = contiguous && page;
            for (let j = 0; j < scratch.length; j++) columns[j] = scratch[j];
            if (direct) {
                if (xi >= 0) columns[xi] = page.x;
                if (yi >= 0) columns[yi] = page.y;
            }
            if (directSlots) {
                for (let j = 0; j < columnIds.length; j++) columns[columnIds[j]] = slotColumns[j];
            }
            const xs = columns[xi] || (direct ? page.x : spareX);
            const ys = columns[yi] || (direct ? page.y : spareY);
            const dirs = columns[di];
            const gather = !direct || !ready || ci >= 0 || (!directSlots && columnIds.length);
            for (let i = 0; gather && i < count; i++) {
                const thread = threads[start + i];
                const target = thread.target;
                if (!direct) {
                    if (xs) xs[i] = target.x;
                    if (ys) ys[i] = target.y;
                }
                if (dirs && !ready) dirs[i] = target.direction;
                if (ci >= 0) {
                    const rad = MathUtil.degToRad(90 - target.direction);
                    columns[ci][i] = Math.cos(rad);
                    columns[si][i] = Math.sin(rad);
                }
                if (!directSlots && columnIds.length) {
                    const slots = (thread.loopBody || thread.generator).slots;
                    for (let j = 0; j < columnIds.length; j++) columns[columnIds[j]][i] = slots[j].v;
                }
            }
            calculate(columns, 0, count);
            const runtime = threads[start].target.runtime;
            let redraw = false;
            for (let i = 0; i < count; i++) {
                const thread = threads[start + i];
                const target = thread.target;
                if (!direct) {
                    if (xs) target.x = xs[i];
                    if (ys) target.y = ys[i];
                }
                if (turned && Number.isFinite(dirs[i])) {
                    target.direction = deferTurn ? MathUtil.wrapClamp(dirs[i], -179, 180) : dirs[i];
                }
                if (!directSlots && columnIds.length) {
                    const slots = (thread.loopBody || thread.generator).slots;
                    for (let j = 0; j < columnIds.length; j++) {
                        if (writes[j]) slots[j].v = columns[columnIds[j]][i];
                    }
                }
                if (renderer) {
                    ids[i] = target.drawableID;
                    if (turned) {
                        dirs[i] = target.direction;
                        scaleX[i] = target._size2d[0];
                        scaleY[i] = target._size2d[1];
                    }
                }
                if (runtime.collisionIndex) runtime.collisionIndex.markMoved(target);
                if (target.isOriginal) runtime.requestTargetsUpdate(target);
                if (target.visible) redraw = true;
            }
            if (renderer) {
                renderer.updateMotionBatch(count, ids, moved ? xs : null, ys, turned ? dirs : null, scaleX, scaleY);
                if (redraw) runtime.requestRedraw();
            }
        }
    };
};
