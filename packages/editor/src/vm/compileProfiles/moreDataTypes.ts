import {installNumericLoops, type LoopRuntime} from './numericPropertyLoop';
import {fnv, sourceOf} from './methodSource';

/**
 * 「更多数据类型」和集市版「高级数据结构」的编译配置。
 * 两版各自校验实现。旧版通过 VM 的 fast 调用，集市版生成的 JS 直接调用实例方法。
 */
type Args = Record<string, unknown>;
type Block = (args: Args, util: unknown) => unknown;
type Parent = Record<PropertyKey, unknown>;
type Location = [Parent | null, PropertyKey];

interface LegacyExtension {
    autoCreate: boolean;
    _getActualIdx(index: number, list: unknown[]): number;
    __getDeepestObjAndProp(obj: Parent, path: unknown[], key: PropertyKey, autoCreate?: boolean): Location;
    __setDataByOption(obj: Parent, key: PropertyKey, op: unknown, value: unknown): void;
    anythingToSCArg(value: unknown): unknown;
}

const hasOwn = Object.prototype.hasOwnProperty;

// 旧版 SafeObject 用 in 判断，集市版只接受自有属性。名字和 JSON 输入交回原积木。
const accessProperty = (args: Args, util: unknown, ext: LegacyExtension, block: Block, write: boolean): unknown => {
    const input = args.NAME_OR_OBJ;
    if (!(input instanceof String && 'value' in input)) return block(args, util);
    let parent = input.value as Parent | null;
    if (typeof parent !== 'object' || parent === null) return write ? undefined : '';

    let key = args.PROP as PropertyKey;
    if ('DYNAMIC_ARGS1' in args && hasOwn.call(args, 'DYNAMIC_ARGS1')) {
        if (hasOwn.call(args, 'DYNAMIC_ARGS2')) return block(args, util);
        // 让原方法处理解包、原型变更和自动创建，避免为探测路径额外读取一次属性。
        [parent, key] = ext.__getDeepestObjAndProp(parent, [args.DYNAMIC_ARGS1], key, write && ext.autoCreate);
        if (!parent) return write ? undefined : '';
    } else if (Array.isArray(parent)) {
        // 旧版允许在 length 处追加。非数字键涉及数组原型检查，留给原实现。
        if (typeof key !== 'number' || Number.isNaN(key) || typeof ext._getActualIdx !== 'function') return block(args, util);
        key = ext._getActualIdx(key, parent);
        if (key < 0 || key > parent.length) return write ? undefined : '';
    }

    if (write) {
        if (args.OP === 'set') parent[key] = args.VALUE;
        else ext.__setDataByOption(parent, key, args.OP, args.VALUE);
        return;
    }
    const value = parent[key] ?? '';
    return typeof value === 'object' ? ext.anythingToSCArg(value) : value;
};

const getPropOfObject = (args: Args, util: unknown, ext: LegacyExtension, block: Block) =>
    accessProperty(args, util, ext, block, false);
const setPropOfObject = (args: Args, util: unknown, ext: LegacyExtension, block: Block) =>
    accessProperty(args, util, ext, block, true);

/**
 * 写替身时的扩展版本：下面 METHODS / STATICS 列的那些方法的源码（`Function.prototype.toString`）按顺序拼起来，做 FNV-1a 哈希。
 * 扩展改了其中任何一个方法，哈希就变，替身不再装上（退回扩展自己的实现）；换扩展版本、替身逻辑跟着改完之后，才来更新这个值。
 */
export const FAST_GUARD_HASH = 'eb13b2a5';
const LEGACY_SOURCE_HASH = 'c2d63613'; // 源码经 esbuild 构建
const MARKET_HASH = '2db24ae4'; // 集市版 1.6.18
const MARKET_METHODS = ['__getObjByNameOrObj', '__getDeepestObjAndProp', '_getPropOfObject', '_getActualIdx'];
const METHODS = ['getPropOfObject', 'setPropOfObject', '__getObjByNameOrObj', '__getDeepestObjAndProp',
    '__setDataByOption', 'anythingToSCArg'];
const STATICS = ['isSafeObjectLike', 'getActualObject', 'toSafeObject'];

const fingerprint = (ext: unknown, methods: string[], safeObject: unknown): string =>
    fnv(`${sourceOf(ext, methods)}\n${sourceOf(safeObject, STATICS)}`);

const fastGuard = (ext: unknown, runtime: {SafeObject?: unknown}): boolean => {
    const hash = fingerprint(ext, METHODS, runtime.SafeObject);
    return hash === FAST_GUARD_HASH || hash === LEGACY_SOURCE_HASH;
};

interface MarketExtension {
    __getObjByNameOrObj(input: unknown, autoCreateType?: number): unknown;
    __getDeepestObjAndProp(obj: Parent, path: unknown[], key: PropertyKey | null,
        autoCreate?: boolean, mode?: number): Location;
    _getPropOfObject(obj: Parent, key: PropertyKey | null, path: unknown[]): unknown;
    _getActualIdx(key: PropertyKey, list: unknown[], allowString: boolean,
        rangeFix: boolean, randomRangeFix: number): PropertyKey | null;
}

interface MarketSafeObject {
    prototype: object;
    getActualObject(input: object): unknown;
    toSafeObject(value: object): unknown;
}

// 集市版编译器把读编成 _getPropOfObject，写则先找 [parent, key] 再求右值。
// 只缩短单层路径；保留原下标函数中的闭包配置（起点、负索引、随机键和禁用键）。
const installMarketHelpers = (ext: MarketExtension, runtime: LoopRuntime & {SafeObject?: MarketSafeObject}) => {
    const safe = runtime.SafeObject;
    if (!safe || fingerprint(ext, MARKET_METHODS, safe) !== MARKET_HASH) return;
    const prototype = safe.prototype;
    if (!(prototype instanceof String)) return;
    const resolve = ext.__getObjByNameOrObj;
    const locate = ext.__getDeepestObjAndProp;
    const read = ext._getPropOfObject;

    const helpers: Omit<MarketExtension, '_getActualIdx'> = {
        __getObjByNameOrObj(input, autoCreateType) {
            if (typeof input !== 'object') return resolve.call(ext, input, autoCreateType);
            if (input === null) return false;
            // 原型链上没有 value 时，in 即可判定自有属性；其它包装对象仍按扩展规则解包。
            if (Object.getPrototypeOf(input) === prototype && !('value' in prototype) && 'value' in input) {
                return input.value;
            }
            return safe.getActualObject(input);
        },
        __getDeepestObjAndProp(obj, path, key, autoCreate, mode) {
            if (path.length || key === null || mode === 2) return locate.call(ext, obj, path, key, autoCreate, mode);
            if (Array.isArray(obj)) {
                key = ext._getActualIdx(key, obj, true, mode === 1, 0);
                if (key === null) return [null, ''];
            }
            return [obj, key];
        },
        _getPropOfObject(obj, key, path) {
            if (!obj) return '';
            if (path.length || key === null) return read.call(ext, obj, key, path);
            if (Array.isArray(obj)) {
                key = ext._getActualIdx(key, obj, true, false, 0);
                if (key === null) return '';
            }
            const value = obj[key] ?? '';
            return typeof value === 'object' ? safe.toSafeObject(value) : value;
        }
    };
    // 原方法位于原型上。只覆盖当前实例，卸载时保留后来安装的补丁。
    const names = Object.keys(helpers) as (keyof typeof helpers)[];
    if (!Object.isExtensible(ext) || names.some(name => hasOwn.call(ext, name))) return;
    for (const name of names) {
        Object.defineProperty(ext, name, {value: helpers[name], writable: true, configurable: true});
    }
    // 实例字段多，V8 会使用字典。让它当一次原型，促使 V8 恢复快速属性查找。
    Object.create(ext);
    // 编译补丁决定了 IR 形状和写入顺序，配置读取决定了是否能跳过极速模式。
    const removeLoops = fnv(sourceOf(ext, ['patchCompiler'])) === '16b21a60' &&
        fnv(sourceOf(ext, ['generateExtConfig'])) === '208a76db' ? installNumericLoops(runtime, ext, true) : undefined;
    return () => {
        removeLoops?.();
        for (const name of names) {
            if (ext[name] === helpers[name]) Reflect.deleteProperty(ext, name);
        }
    };
};

const sync = {sync: true};

/*
 * 扩展里其余的积木：列表、临时数据、类型判断、配置命令、对旧作品留着的隐藏积木。逐个对着扩展源码核过：没有
 * Promise、没有 async / await、不调 util.yield / startBranch（整份 moreDataTypes.js 里一处都没有），所以和上面
 * 十块一样声明 sync，让用到它们的自制积木能内联。不写 fast：这些积木每次调用的开销本来就小，没有哪一块像
 * 取 / 设属性那样一帧上万次。数目：原有 10 块 + 下面 SYNC_ONLY 的 47 块 = 线上版全部 57 块；集市版再加 15 块 = 72 块 sync
 * （集市版共 87 块 = 72 块 sync + 7 块 lambda / 循环积木 + 8 块参数 reporter）。
 *
 * 配置命令（setAutoCreate 等）会写舞台上的配置注释（storeExtConfig → target.createComment、emitProjectChanged），
 * 都是同步调用。getScratchList / setScratchList 读 util.target 的变量，也是同步的。
 */
const SYNC_ONLY = ['JSONOf', 'typeOf', 'checkType', 'strictlyEqual',
    'deleteAllTempData', 'listAllData', 'delTempData', 'ifTempDataExist', 'setTempData', 'getTempData', 'getCountOfTempData',
    'delPropOfObject', 'setPropOfObjectAndReturn', 'createObjFromKeyValue', 'getAllProperties', 'getSubObject', 'clear',
    'setProtoOfObj', 'newEmptyObjOrArray', 'createOrClearObject', 'createOrClearList', 'createListWithLength',
    'addItemToList', 'addItemToList2', 'addItemToListAndReturn', 'insertItemIntoList', 'setItemOfList', 'delItemOfList',
    'getItemOfList', 'lengthOfList', 'ifListItemExist', 'getListItemIdxByItem', 'indexOf', 'pop', 'mergeList', 'slice',
    'split', 'join', 'opList', 'sortListByProp', 'getScratchList', 'setScratchList',
    'setAutoCreate', 'setShowPrefix', 'allowInputJSON', 'indexStart', 'setCase'];

export default {
    id: 'moreDataTypes',
    fastGuard,
    onInstance(ext: LegacyExtension, runtime: LoopRuntime & {SafeObject?: unknown}) {
        if (fastGuard(ext, runtime) && typeof ext._getActualIdx === 'function') {
            return installNumericLoops(runtime, ext, false);
        }
    },
    blocks: {
        ...Object.fromEntries(SYNC_ONLY.map(opcode => [opcode, sync])),
        copyFrom: sync,
        getNewList: sync,
        getNewObject: sync,
        getObjFromJson: sync,
        getPropOfObject: {sync: true, fast: getPropOfObject},
        getPropOfObjectByIdx: sync,
        ifObjectPropExist: sync,
        mergeObject: sync,
        setPropOfObject: {sync: true, fast: setPropOfObject},
        sizeOfObject: sync
    }
};

/*
 * 集市版「高级数据结构 v1.6.0（预览版）」（扩展 id `test.moreDataTypes`，1.6.18 实测）：是上面这份的超集，多出 22 块
 * 积木加 8 块可再生参数 reporter。多出来的积木里，下面这些逐个对着扩展源码核过：只调同步函数（_toSet、_mergeSet、
 * _addToSet、_flat、_splitToObj、getPropByPath……整份源码里的 Promise / async 只有加载 JSONPath 库的 import，
 * 积木本身不碰；getByJsonPath 在库没加载好时返回空串），声明 sync：
 *   equivalent、flat、findByProp、splitToObj、joinObj、getPropByPath、getByJsonPath、merge、getNewSet、toSet、
 *   mergeSet、createOrClearSet、addToSet、removeFromSet、allowNegIdx。
 *
 * 不声明的：mapList、reduceList、someAll、findInList、listFrom、sortListByRule 是 lambda 积木（扩展自己的编译补丁里
 * `script.yields = true`，解释执行靠线程上的内联执行），forEachWithObj 是循环（util.startBranch），它们都会让出，
 * 声明 sync 就错了；8 个参数 reporter（index、item、accValue、curValue、valueA、valueB、forEachKey、forEachValue）只读
 * 线程上的参数栈，也不声明。编译后的属性读写走上面的实例方法。
 */
const MARKET_SYNC = [...SYNC_ONLY, 'copyFrom', 'getNewList', 'getNewObject', 'getObjFromJson', 'getPropOfObject',
    'getPropOfObjectByIdx', 'ifObjectPropExist', 'mergeObject', 'setPropOfObject', 'sizeOfObject',
    'equivalent', 'flat', 'findByProp', 'splitToObj', 'joinObj', 'getPropByPath', 'getByJsonPath', 'merge', 'getNewSet', 'toSet',
    'mergeSet', 'createOrClearSet', 'addToSet', 'removeFromSet', 'allowNegIdx'];

export const marketProfile = {
    id: 'test.moreDataTypes',
    onInstance: installMarketHelpers,
    blocks: Object.fromEntries(MARKET_SYNC.map(opcode => [opcode, sync]))
};
