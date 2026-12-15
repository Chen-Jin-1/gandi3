import {fnv, sourceOf} from './methodSource';
import {multiplySimd, prepareMatrixSimd} from './matrixSimd';
import {fuseVector} from './vectorMath';

type Extension = Record<string, unknown>;
type Args = Record<string, unknown>;
interface Util {
    target: {lookupVariableById(id: unknown): unknown};
}
type Block = (args: Args, util: Util) => unknown;
type Fast = (args: Args, util: Util, ext: Extension, block: Block) => unknown;
type Override = {fast: Fast} | {fuse: typeof fuseVector} | {js: string; raw: true; slots: string[]};

const verified = new WeakMap<Extension, Extension>();

// 按方法名排序，分别核对积木和依赖的辅助方法。只给核对过的同步积木做声明，
// 如变量与列表中的 forEach / forEachList 会进入分支，不能声明为同步。
const profile = (id: string, hash: string, names: string, helpers = '', helperHash = '',
    overrides: Record<string, Override> = {}) => {
    const opcodes = names.trim().split(/\s+/);
    const dependencies = helpers ? helpers.trim().split(/\s+/) : [];
    const blocks = Object.fromEntries(opcodes.map(name => [name, {sync: true, ...overrides[name]}]));
    const matches = (ext: Extension) => {
        verified.delete(ext);
        if (fnv(sourceOf(ext, opcodes)) !== hash) return false;
        if (helpers && fnv(sourceOf(ext, dependencies)) !== helperHash) return false;
        verified.set(ext, Object.fromEntries([...opcodes, ...dependencies].map(name => [name, ext[name]])));
        return true;
    };
    const isCurrent = (ext: Extension, name: string, block: {inputs: Args; fields: Args}) => {
        const known = verified.get(ext);
        if (!known || ext[name] !== known[name] || !dependencies.every(key => ext[key] === known[key])) return false;
        const override = overrides[name];
        if (!override || !('slots' in override)) return true;
        // 直接调用的模板按声明顺序求值。旧作品可能省略末尾隐藏的 cam 参数。
        const inputs = Object.keys(block.inputs);
        return !Object.keys(block.fields).length && (inputs.length === override.slots.length ||
            override.slots[inputs.length] === 'cam') && inputs.every((slot, i) => slot === override.slots[i]);
    };
    return {id, blocks, matches, isCurrent, fastGuard: (ext: Extension) => verified.has(ext)};
};

const setOperation = (list: boolean): Fast => {
    const opcode = list ? 'binaryOperList' : 'binaryOper';
    return (args, util, ext, block) => {
        const op = args.OPER;
        if (op !== 'intersection' && op !== 'complement' && op !== 'symmetricDifference') return block(args, util);
        const known = verified.get(ext);
        const method = op + 'Func';
        if (!known || ext[opcode] !== known[opcode] || ext[method] !== known[method] ||
            ext.getData !== known.getData || ext.unique !== known.unique) return block(args, util);

        let left = args.NUMBERS;
        let right = args.NUMBERS2;
        if (list) {
            if (typeof left !== 'string' || typeof right !== 'string') return block(args, util);
            if (left === 'empty' || right === 'empty') return '[]';
            left = util.target.lookupVariableById(left);
            right = util.target.lookupVariableById(right);
        }
        const source = ext as {getData(input: unknown, type: number): unknown[]};
        const type = list ? 2 : 1;
        const a = new Set(source.getData(left, type).map(Number));
        const b = new Set(source.getData(right, type).map(Number));
        const result: number[] = [];
        // Set 与 includes 都按 SameValueZero 比较，去重后按首次出现顺序输出。补集为右减左。
        if (op !== 'complement') {
            for (const value of a) if (b.has(value) === (op === 'intersection')) result.push(value);
        }
        if (op !== 'intersection') {
            for (const value of b) if (!a.has(value)) result.push(value);
        }
        return JSON.stringify(result);
    };
};

const cacheable = (value: unknown) =>
    typeof value === 'number' || typeof value === 'boolean' || (typeof value === 'string' && value.length <= 65536);

// 只修改本次 JSON.parse 出来的私有数组。把原扩展的校验和逐项 Number 转换合并到一次遍历。
const parseMatrix = (text: string): number[][] | undefined => {
    const rows = JSON.parse(text);
    if (!Array.isArray(rows) || !Array.isArray(rows[0]) || !rows[0].length) return;
    const width = rows[0].length;
    for (const row of rows) {
        if (!Array.isArray(row) || row.length !== width) return;
        for (let i = 0; i < width; i++) {
            if (typeof row[i] === 'number') continue;
            const value = Number(row[i]);
            if (Number.isNaN(value)) return;
            row[i] = value;
        }
    }
    return rows;
};

const matrixOperation = (args: Args) => {
    const {ARR, ARR2, OPER} = args;
    if (typeof ARR !== 'string' || typeof ARR2 !== 'string') return;
    try {
        const a = parseMatrix(ARR);
        const b = parseMatrix(ARR2);
        if (!a || !b) return;
        const width = b[0].length;
        if (OPER === '*') {
            if (a[0].length !== b.length) return;
            const product = multiplySimd(a, b);
            if (product) return JSON.stringify(product);
            for (let i = 0; i < a.length; i++) {
                const row = a[i];
                const product = new Array<number>(width).fill(0);
                // 连续读右矩阵的一整行，保持每个元素原来的累加顺序。
                for (let k = 0; k < b.length; k++) {
                    const factor = row[k];
                    const right = b[k];
                    for (let j = 0; j < width; j++) product[j] += factor * right[j];
                }
                a[i] = product;
            }
        } else {
            if ((OPER !== '+' && OPER !== '-') || a.length !== b.length || a[0].length !== width) return;
            for (let i = 0; i < a.length; i++) {
                for (let j = 0; j < width; j++) {
                    a[i][j] = OPER === '+' ? a[i][j] + b[i][j] : a[i][j] - b[i][j];
                }
            }
        }
        return JSON.stringify(a);
    } catch {
        // 交给原积木处理异常输入和特殊返回值。
        return;
    }
};

// 每个实例、每种矩阵运算只保留上一次的不可变输入和结果。参数对象由 VM 复用，不能缓存它本身。
const matrix = (opcode: string, keys: string[], helpers: string[]): Fast => {
    const methods = [opcode, 'isMatrix', ...helpers];
    const cache = new WeakMap<Extension, {values: unknown[]; result: unknown}>();
    return (args, util, ext, block) => {
        const known = verified.get(ext);
        if (!known || methods.some(name => ext[name] !== known[name])) return block(args, util);
        // 大矩阵的 JSON 经常超过缓存上限。仍可加速乘法，但不长期持有输入和结果。
        if (!keys.every(key => cacheable(args[key]))) {
            if (opcode === 'matrixOper' && args.OPER === '*') {
                return matrixOperation(args) ?? block(args, util);
            }
            return block(args, util);
        }
        const last = cache.get(ext);
        if (last && keys.every((key, index) => Object.is(args[key], last.values[index]))) return last.result;
        const computed = opcode === 'matrixOper' ? matrixOperation(args) : undefined;
        const result = computed ?? block(args, util);
        if (cacheable(result)) cache.set(ext, {values: keys.map(key => args[key]), result});
        return result;
    };
};

const vector = {fuse: fuseVector};
const vectorBlocks: Record<string, Override> = {
    // FOV 存在扩展的闭包里。每次直接调用原方法，只有 cam 打开时才会用到 util.target。
    getFov: {raw: true, slots: [], js: '$$.getFov()'},
    setFov: {raw: true, slots: ['dist', 'cam'], js: '$$.setFov({dist: $dist, cam: $cam || 0}, {target: $target})'},
    changeFov: {raw: true, slots: ['dist', 'cam'], js: '$$.changeFov({dist: $dist, cam: $cam || 0}, {target: $target})'},
    newV2: vector, newV3: vector,
    magnitudeV2: vector, magnitudeV3: vector,
    distanceV2: vector, distanceV3: vector,
    dotProductOfV2: vector, dotProductOfV3: vector
};

const matrixBlocks = {
    isAMatrix: {fast: matrix('isAMatrix', ['ARR'], [])},
    matrixOper: {fast: matrix('matrixOper', ['ARR', 'ARR2', 'OPER'], ['addMatrix', 'subMatrix', 'mulMatrix', 'getmatrix'])},
    matrixScalar: {fast: matrix('matrixScalar', ['ARR', 'NUM'], ['scalarMatrix', 'getmatrix'])},
    matrixTrace: {fast: matrix('matrixTrace', ['ARR'], ['traceMatrix'])},
    matrixTranspose: {fast: matrix('matrixTranspose', ['ARR'], ['transposeMatrix', 'getmatrix'])}
};

export const communityProfiles = [
    profile('DilemmaGX.3dm', '2e02e490', `
        addV2 addV3 cam3DchangePosition cam3DchangePositionOnAxis cam3DchangeRotation
        cam3DchangeRotationOnAxis cam3DgetOnePosition cam3DgetOneRotation cam3DgetPosition cam3DgetRotation
        cam3DsetPosition cam3DsetPositionOnAxis cam3DsetRotation cam3DsetRotationOnAxis changeFov
        crossProductOfV2 crossProductOfV3 distanceV2 distanceV3 divV2 divV3 dotProductOfV2 dotProductOfV3
        getAxisOfV2 getAxisOfV2New getAxisOfV3 getAxisOfV3New getFov magnitudeV2 magnitudeV3 mulV2 mulV3
        newV2 newV2fromDirection newV2fromValue newV3 newV3fromDirection newV3fromValue normV2 normV3
        project2DFromCam project2DFromPos relativeCameraV3 rotateAroundCenterV2 rotateAroundCenterV3
        rotateAroundPointV2 rotateAroundPointV3 setFov spr3D spr3DchangePosition
        spr3DchangePositionComponent spr3DchangeSize spr3DgetPosition spr3DgetPositionComponent
        spr3DgetRelativePositionComponent spr3DgetSize spr3DgetVisible spr3DsetPosition
        spr3DsetPositionComponent spr3DsetSize subV2 subV3`, 'getArrayFromParam', 'd02ef4da', vectorBlocks),
    {
        ...profile('qxsckmatrix', '21d8c408', `
            isAMatrix matrixOper matrixScalar matrixTrace matrixTranspose`, `
            addMatrix getmatrix isMatrix mulMatrix scalarMatrix subMatrix traceMatrix transposeMatrix`, 'c22e828d', matrixBlocks),
        onInstance: () => { void prepareMatrixSimd(); }
    },
    profile('qxsckdataanalysis', 'd4bc8bc', `
        average averageInList binaryOper binaryOperList countNumebrs countNumebrsInList maximum
        maximumInList median medianInList minimum minimumInList mode modeInList standardDeviation
        standardDeviationInList unaryOper unaryOperList variance varianceInList`, `
        averageFunc complementFunc countNumebrsFunc getData intersectionFunc maximumFunc medianFunc
        minimumFunc modeFunc standardDeviationFunc symmetricDifferenceFunc unionFunc unique varianceFunc`, 'c85885e1', {
        binaryOper: {fast: setOperation(false)}, binaryOperList: {fast: setOperation(true)}
    }),
    profile('qxsckeasystruct', 'a6082bf8', `
        checkData checkDataMember clearAll clearData deleteData deleteStructListMember getData
        getStructListData getStructListMember getStructListMemberIndex getStructMember getStructMemberIndex
        getStructType getStructTypeData setStruct setStructList setStructListMemberData setStructMemberData
        setStructType sortHelp structListPushData structListSort`, 'structListsortFunc', '105acab'),
    profile('qxsckvarandlist', 'dfa3426', `
        addListToList addValueInList associateList changeMonitorList changeMonitorVar clearList copyList
        deleteOfList getCountsOfList getIndexOfList getIndexesOfList getList getListRange getValueOfList
        getVar haveList haveVar insertListToList insertOfList isOrder isShowList isShowVar length
        listContains mapObject newGetIndexesOfList newGetList openCaseSensitive replaceOfList
        replaceRangeOfList reverseList seriListsToJson seriVarsToJson setList setListValue setVar sortList
        sortListRange swapList swapVar`, `
        isOrderFunc randomString sortFunc`, '13889cc0'),
    profile('RegExpVI', '27bf6ccb', `
        concat concatwithseparator countn countrange findall findnext findtext foundtext foundtextbegin
        foundtextend foundtextgroups group groupreference isfound or quantifier range replace split str`),
    profile('DateTime', 'd69c879d', `
        add after2000 date diff diff2000 get now time timezone timezonemin today`),
    profile('skyhigh173BigInt', '5e978ad4', `
        add and div eq from ge gt le ls lt mod mul neq not or pow rs select sub to xor`)
];
