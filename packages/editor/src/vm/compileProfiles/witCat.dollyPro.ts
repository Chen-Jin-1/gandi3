/**
 * 「多莉 Pro」（witCat.dollyPro）的编译配置。
 *
 * 对照扩展源码核对同步积木，常用的查询另有替身（fast）。一个单位由好几个克隆体拼成的作品里，每个部件
 * 每帧都要按 ID 取一遍主体的坐标和方向，一帧几千次。扩展的实现：
 *
 *   getClonePropertyWithID(e): t = getTargetByID(Cast.toString(e.ID)); return t ? propertyOfTarget(t, e.PROPERTY) : ""
 *   getTargetByID(id): IDtoTargets 里有（hasOwnProperty）就用它，否则去 runtime 里找再登记
 *   propertyOfTarget(t, p): 造型、名字、id、数据、特效这几项各有算法；其余 default 分支 t[p] ?? ""
 *   myID(e, util): getIDOfTarget(util.target) = 没登记就先登记，再返回 DollyPro.ID
 *
 * 只优化已核对的版本。距离查询每次重读位置和分组，坐标改从键值数据读取时交还给扩展。
 */
import {fnv, sourceOf} from './methodSource';

type Args = Record<string, unknown>;
type Block = (args: Args, util: unknown) => unknown;
interface Dolly extends Record<string, unknown> {
    IDtoTargets: Record<string, Target | undefined>;
    accessTransfer: Record<string, unknown>;
    groupsOfClones: Record<string, string[] | undefined>;
    runtime: {targets: Target[]; getSpriteTargetByName(name: string): Target | undefined};
    getIDOfTarget(target: Target): string;
    getDataOfTarget(target: Target, key: string): unknown;
}
interface Target extends Record<string, unknown> {
    x: number;
    y: number;
    isOriginal: boolean;
    sprite: {name: string; clones: Target[]};
    lookupVariableById: (id: string) => {type: string; value: unknown} | undefined;
}

const hasOwn = Object.prototype.hasOwnProperty;

/** propertyOfTarget 里不走 default 分支的属性。 */
const SPECIAL = new Set(['currentCostume', 'currentCostumeName', 'name', 'id', 'dataJSON', 'dataObj',
    'color', 'fisheye', 'whirl', 'pixelate', 'brightness', 'ghost', 'mosaic']);

const getClonePropertyWithID = (e: Args, util: unknown, ext: unknown, block: Block): unknown => {
    const id = e.ID;
    const property = e.PROPERTY;
    if (typeof id !== 'string' || typeof property !== 'string' || SPECIAL.has(property)) return block(e, util);
    const table = (ext as Dolly).IDtoTargets;
    if (!hasOwn.call(table, id)) return block(e, util);
    const target = table[id];
    if (!target) return block(e, util);
    const value = target[property];
    return value !== null && value !== undefined ? value : '';
};

/** IDtoTargets 里登记着的目标（getTargetByID 的第一个分支），没有就 null（交还）。 */
const known = (ext: unknown, id: unknown): Target | null => {
    if (typeof id !== 'string') return null;
    const table = (ext as Dolly).IDtoTargets;
    if (!hasOwn.call(table, id)) return null;
    return table[id] || null;
};

/** getTargetXYDir 在 accessTransfer 没设 x / y 时读的就是目标自己的 x、y。 */
const plainXY = (ext: unknown): boolean => {
    const at = (ext as Dolly).accessTransfer;
    return !at.x && !at.y;
};

// isCloneOrIsOriginal(e, t): "clone" === e.TYPE ? !t.target.isOriginal : t.target.isOriginal —— 照抄。
const isCloneOrIsOriginal = (e: Args, util: unknown): unknown => {
    const target = (util as {target: Target}).target;
    return e.TYPE === 'clone' ? !target.isOriginal : target.isOriginal;
};

// ifCloneExists(e): !!getTargetByID(Cast.toString(e.ID))。
const ifCloneExists = (e: Args, util: unknown, ext: unknown, block: Block): unknown => {
    const id = e.ID;
    if (typeof id !== 'string') return block(e, util);
    const table = (ext as Dolly).IDtoTargets;
    return hasOwn.call(table, id) ? !!table[id] : block(e, util);
};

// getPrivateVarOfClone(e): t = getTargetByID(ID)；o = t.lookupVariableById(VAR) || 按名字找；list 转 JSON，否则 o.value。
const getPrivateVarOfClone = (e: Args, util: unknown, ext: unknown, block: Block): unknown => {
    const target = known(ext, e.ID);
    const name = e.VAR;
    if (target === null || typeof name !== 'string') return block(e, util);
    const variable = target.lookupVariableById(name);
    if (!variable || variable.type === 'list') return block(e, util);
    return variable.value;
};

// 保留扩展的开方和严格比较。两个极接近的距离在开方舍入后可能相等，此时先遇到的目标优先。
const distance = (x: number, y: number, toX: number, toY: number): number =>
    Math.sqrt((toX - x) ** 2 + (toY - y) ** 2);

const between = (x: number, y: number, toX: number, toY: number, menu: unknown): number => {
    if (menu === 'dis') return distance(x, y, toX, toY);
    const angle = Math.atan((toX - x) / (toY - y)) / Math.PI * 180 + (y > toY ? 180 : 0);
    return angle > 180 ? angle - 360 : angle;
};

const infoBetweenCloneAndPoint = (e: Args, util: unknown, ext: unknown, block: Block): unknown => {
    const {MENU, X, Y} = e;
    if ((MENU !== 'dis' && MENU !== 'dir') || typeof X !== 'number' || typeof Y !== 'number' ||
        Number.isNaN(X) || Number.isNaN(Y) || !plainXY(ext)) return block(e, util);
    const target = known(ext, e.ID);
    return target ? between(target.x, target.y, X, Y, MENU) : block(e, util);
};

const calcDistanceToClone = (e: Args, util: unknown, ext: unknown, block: Block): unknown => {
    const menu = e.MENU;
    if ((menu !== 'dis' && menu !== 'dir') || !plainXY(ext)) return block(e, util);
    const to = known(ext, e.ID);
    if (!to) return block(e, util);
    const from = (util as {target: Target}).target;
    return between(from.x, from.y, to.x, to.y, menu);
};

const calcDistanceBetweenClones = (e: Args, util: unknown, instance: unknown, block: Block): unknown => {
    const ext = instance as Dolly;
    if ((e.MENU !== 'dis' && e.MENU !== 'dir') || !plainXY(ext)) return block(e, util);
    const original = verified.get(ext);
    if (!original || original.calcDistanceBetweenClones !== ext.calcDistanceBetweenClones ||
        original.getTargetByID !== ext.getTargetByID || original.getTargetXYDir !== ext.getTargetXYDir ||
        original.calcInfoBetweenTargets !== ext.calcInfoBetweenTargets ||
        original.calcDistanceBetweenTargets !== ext.calcDistanceBetweenTargets ||
        original.calcDirectionBetweenTargets !== ext.calcDirectionBetweenTargets) return block(e, util);
    const from = known(ext, e.ID1);
    const to = known(ext, e.ID2);
    return from && to ? between(from.x, from.y, to.x, to.y, e.MENU) : block(e, util);
};

const getNearestClone = (e: Args, util: unknown, instance: unknown, block: Block): unknown => {
    const ext = instance as Dolly;
    const value = e.VALUE;
    if (typeof value !== 'string' || !plainXY(ext)) return block(e, util);
    const group = e.MENU === 'group';
    if (!group && e.MENU !== 'sprite') return block(e, util);
    const original = verified.get(ext);
    if (!original || original.getNearestClone !== ext.getNearestClone ||
        original.getClonesOfGroupOrSprite !== ext.getClonesOfGroupOrSprite ||
        original._getNearestTarget !== ext._getNearestTarget || original.getTargetXYDir !== ext.getTargetXYDir ||
        original.calcDistanceBetweenTargets !== ext.calcDistanceBetweenTargets ||
        original.getGroupByName !== ext.getGroupByName || original.getTargetByID !== ext.getTargetByID ||
        original.getIDOfTarget !== ext.getIDOfTarget) return block(e, util);
    const candidates = group ? ext.groupsOfClones[value] : ext.runtime.getSpriteTargetByName(value)?.sprite.clones;
    if (!candidates) return '';
    if (!Array.isArray(candidates)) return block(e, util);
    const self = (util as {target: Target}).target;
    const {x, y} = self;
    const nearest = e.TYPE === 'nearest';
    let best = Infinity;
    let id = '';
    for (const candidate of candidates) {
        const target = group ? known(ext, candidate) : candidate;
        if (!target || typeof target !== 'object') return block(e, util);
        // 按角色查时排除本体，按分组查时本体也可以入选。两种方式都要跳过自己。
        if (target === self || (!group && target.isOriginal)) continue;
        const d = distance(x, y, target.x, target.y);
        const score = nearest ? d : -d;
        if (score < best) {
            best = score;
            // 每次刷新最优值都要登记 ID，保留扩展分配新 ID 的顺序。
            id = ext.getIDOfTarget(target);
        }
    }
    return id;
};

const cloneCount = (e: Args, util: unknown, instance: unknown, block: Block): unknown => {
    const name = e.TARGET;
    if (e.PROPERTY !== 'count' || typeof name !== 'string') return block(e, util);
    const ext = instance as Dolly;
    const original = verified.get(ext);
    if (!original || original._getClonesOfSprite !== ext._getClonesOfSprite ||
        original.getCloneTargetPropertyWithSpriteName !== ext.getCloneTargetPropertyWithSpriteName ||
        original.getCloneTargetPropertyWithSpriteName2 !== ext.getCloneTargetPropertyWithSpriteName2) return block(e, util);
    if (name === '_myself_') return Math.max(0, (util as {target: Target}).target.sprite.clones.length - 1);
    // 按当前 targets 中的角色名筛选，同名角色与跨场景目标都要按原范围统计。
    let count = 0;
    for (const target of ext.runtime.targets) {
        if (!target) return block(e, util);
        if (!target.isOriginal && (name === '_all_' || target.sprite.name === name)) count++;
    }
    return count;
};

// 标签数组会被原地增删、改名，长度和数组引用都不足以判断内容是否变化。
// 只保留最近一次的字符串 ID 快照。逐项核对顺序后才复用 JSON，不缓存目标对象。
const lastTagList = new WeakMap<Dolly, {ids: string[]; json: string}>();
const tagIDList = (ext: Dolly, group: string): string | undefined => {
    const original = verified.get(ext);
    if (!original || original.getGroupInfo !== ext.getGroupInfo ||
        original.getGroupByName !== ext.getGroupByName) return;
    const ids = ext.groupsOfClones[group];
    if (!Array.isArray(ids) || ids.length < 16 || ids.length > 4096 || 'toJSON' in ids) return;
    const last = lastTagList.get(ext);
    let same = last?.ids.length === ids.length;
    for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        if (typeof id !== 'string') return;
        if (same && last && id !== last.ids[i]) same = false;
    }
    if (same && last) return last.json;
    const json = JSON.stringify(ids);
    if (json.length <= 65536) lastTagList.set(ext, {ids: ids.slice(), json});
    return json;
};

const getGroupInfo = (e: Args, util: unknown, instance: unknown, block: Block): unknown => {
    if (e.PROPERTY !== 'IDList' || typeof e.GROUP !== 'string') return block(e, util);
    return tagIDList(instance as Dolly, e.GROUP) ?? block(e, util);
};

// 简短的标签和键值操作直接调用扩展原方法，省掉兼容层。只使用积木声明的参数和当前角色。
const direct = (method: string, slots: string[], needsTarget = false) => {
    const args = slots.map(key => `${key}: $${key}`).join(', ');
    const util = needsTarget ? ', {target: $target}' : '';
    return {sync: true, raw: true, slots, js: `$$.${method}({${args}}${util})`};
};

// 沿用当前 VM 的 Scratch 比较规则（数字字符串、空白、大小写等），找到第一个匹配就停止。
interface Cast {
    compare(left: unknown, right: unknown): number;
}
const casts = new WeakMap<Dolly, Cast>();
const searchCloneWithKV = (e: Args, util: unknown, instance: unknown, block: Block): unknown => {
    const ext = instance as Dolly;
    const cast = casts.get(ext);
    const original = verified.get(ext);
    const name = e.SPRITE;
    const {KEY, VALUE} = e;
    if (!cast || typeof name !== 'string' || typeof KEY !== 'string' || typeof VALUE === 'object' || !original ||
        original.searchCloneWithKV !== ext.searchCloneWithKV || original._getClonesOfSprite !== ext._getClonesOfSprite ||
        original.getDataOfTarget !== ext.getDataOfTarget || original.getExtraDataOfTarget !== ext.getExtraDataOfTarget ||
        original.getIDOfTarget !== ext.getIDOfTarget) return block(e, util);
    const myself = name === '_myself_';
    const targets = myself ? (util as {target: Target}).target.sprite.clones : ext.runtime.targets;
    for (let i = myself ? 1 : 0; i < targets.length; i++) {
        const target = targets[i];
        if (!myself && (!target || target.isOriginal || (name !== '_all_' && target.sprite.name !== name))) continue;
        const data = ext.getDataOfTarget(target, KEY);
        // 对象转为数值或字符串时可能执行自定义逻辑，沿用扩展先收集候选的顺序。
        if (typeof data === 'object') return block(e, util);
        if (cast.compare(VALUE, data) === 0) return ext.getIDOfTarget(target);
    }
    return '';
};

// isTouchingClone(e, t) → targetTouchingClone(t.target, MENU, Cast.toString(VALUE))：没有这个分组时
// getClonesOfGroupOrSprite 返回 undefined，结果是 false；有分组就要走渲染器，交还。
const isTouchingClone = (e: Args, util: unknown, ext: unknown, block: Block): unknown => {
    const value = e.VALUE;
    if (e.MENU !== 'group' || typeof value !== 'string') return block(e, util);
    return (ext as Dolly).groupsOfClones[value] ? block(e, util) : false;
};

const myID = (e: Args, util: unknown, _ext: unknown, block: Block): unknown => {
    const target = (util as {target?: {DollyPro?: {ID: unknown}}}).target;
    const dolly = target && target.DollyPro;
    return dolly ? dolly.ID : block(e, util);
};

const sync = {sync: true};
const blocks = {
    addOrRemoveMyselfFromGroup: direct('addOrRemoveMyselfFromGroup', ['OP', 'GROUP'], true),
    calcDistanceToClone: {sync: true, fast: calcDistanceToClone},
    createCloneAndSpecifyID: sync,
    getClonePropertyWithID: {sync: true, fast: getClonePropertyWithID},
    getJustCreatedCloneID: sync,
    getNearestClone: {sync: true, fast: getNearestClone},
    calcDistanceBetweenClones: {sync: true, fast: calcDistanceBetweenClones},
    getCloneTargetPropertyWithSpriteName: {sync: true, fast: cloneCount},
    getCloneTargetPropertyWithSpriteName2: {sync: true, fast: cloneCount},
    getGroupInfo: {sync: true, fast: getGroupInfo},
    getClonePropertyInGroup: direct('getClonePropertyInGroup', ['GROUP', 'INDEX', 'PROPERTY']),
    getMyValueByKey: direct('getMyValueByKey', ['KEY'], true),
    getValueOfCloneIDWithKey: direct('getValueOfCloneIDWithKey', ['ID', 'KEY']),
    getMyProperty: direct('getMyProperty', ['PROPERTY'], true),
    ifCloneInGroup: direct('ifCloneInGroup', ['ID', 'GROUP']),
    searchCloneWithKV: {sync: true, fast: searchCloneWithKV},
    getPrivateVarOfClone: {sync: true, fast: getPrivateVarOfClone},
    ifCloneExists: {sync: true, fast: ifCloneExists},
    infoBetweenCloneAndPoint: {sync: true, fast: infoBetweenCloneAndPoint},
    isCloneOrIsOriginal: {sync: true, fast: isCloneOrIsOriginal},
    isTouchingClone: {sync: true, fast: isTouchingClone},
    myID: {sync: true, fast: myID},
    presetPropertyForTheNextClone: sync,
    presetVarForTheNextClone: sync,
    setCloneProperty: sync,
    setOrChangeMyValueWithKey: direct('setOrChangeMyValueWithKey', ['KEY', 'OP', 'VALUE'], true),
    setPrivateVarOfClone: sync,
    addOrRemoveIDFromGroup: direct('addOrRemoveIDFromGroup', ['ID', 'OP', 'GROUP']),
    getGroupsOfClone: direct('getGroupsOfClone', ['ID']),
    presetGroupForTheNextClone: sync,
    presetSingleDataForTheNextClone: sync,
    setOrChangeValueOfCloneIDWithKey: direct('setOrChangeValueOfCloneIDWithKey', ['ID', 'KEY', 'OP', 'VALUE']),
    importGroupIntoList: sync
};

// 注册和刷新扩展时核对积木及其辅助方法。保留函数引用，便于识别运行中被改写的查询。
const opcodes = Object.keys(blocks);
const helpers = ['getTargetByID', 'propertyOfTarget', 'getIDOfTarget', '_lookUpPrivateVarByIdOrName',
    'returnList', 'calcInfoBetweenTargets', 'calcDistanceBetweenTargets', 'calcDirectionBetweenTargets',
    'getTargetXYDir', 'targetTouchingClone', 'getClonesOfGroupOrSprite', 'getGroupByName',
    '_getNearestTarget', '_getClonesOfSprite', 'getDataOfTarget', 'getExtraDataOfTarget',
    'addTargetToGroup', 'removeTargetFromGroup', 'getOrCreateGroupByName', '_getOrInitInfoInThread',
    'setOrChangeDataOfTarget', 'importArrayIntoScratchList'];
const verified = new WeakMap<Dolly, Record<string, unknown>>();
const matches = (ext: Dolly): boolean => {
    verified.delete(ext);
    if (fnv(sourceOf(ext, opcodes)) !== 'd6088490' || fnv(sourceOf(ext, helpers)) !== '2da97f4') return false;
    const api = (globalThis as {Scratch?: {runtime?: unknown; Cast?: Cast}}).Scratch;
    if (api?.runtime === ext.runtime && typeof api?.Cast?.compare === 'function') casts.set(ext, api.Cast);
    verified.set(ext, Object.fromEntries([...opcodes, ...helpers].map(name => [name, ext[name]])));
    return true;
};

export default {
    id: 'witCat.dollyPro',
    matches,
    fastGuard: (ext: Dolly) => verified.has(ext),
    isCurrent: (ext: Dolly, name: keyof typeof blocks, block: {inputs: Args; fields: Args}) => {
        if (verified.get(ext)?.[name] !== ext[name]) return false;
        const entry = blocks[name];
        if (!('slots' in entry)) return true;
        // 老作品缺少参数或带有额外输入时沿用兼容层的求值顺序。
        const inputs = Object.keys(block.inputs);
        return !Object.keys(block.fields).length && inputs.length === entry.slots.length &&
            inputs.every((input, i) => input === entry.slots[i]);
    },
    blocks
};
