/**
 * 「Kamera 相机」（GandiKamera）的编译配置。
 *
 * 只对源码哈希匹配的安装器、跟随时序、镜头插值与查询应用替身，按实例记录实际安装的属性。
 * dispose 只撤回仍属于此实例的包装和记号；后来安装的其它包装不会被覆盖。
 * Kamera 的延迟安装回调可能仍存在，dispose 后此安装器不再接受新钩子。
 * 这不声称清理未知版本或扩展的其它定时器/状态。
 */

type Hook = (this: unknown, original: unknown, ...args: unknown[]) => unknown;
type Target = Record<string, unknown>;
import {constructKnownCamera, disposeKnownCameraConstruction} from './cameraLifecycle';
import {installCameraMotion} from './cameraMotion';
import {fnv, sourceOf} from './methodSource';

type CameraInstance = {tryHackedFunction?: unknown; dispose?: unknown};
type Install = (target: Target, name: string, hook: Hook) => void;
type Original = (this: unknown, ...args: unknown[]) => unknown;

interface FollowCamera extends CameraInstance {
    runtime: Target;
    AFC: {enabled: boolean};
    lastData: unknown;
    getCamData(): unknown;
    updateCamera(): void;
    interpolateCamera(progress: number): void;
    calculateAFC(): void;
}

/** 写替身时 Kamera 的 tryHackedFunction 源码的 FNV-1a 哈希。 */
const KNOWN = '7a17d4a7';
/** Kamera 用来标记已经安装的函数。 */
const MARK = 'GandiKamera_origFun';

const sameDescriptor = (left: PropertyDescriptor | undefined, right: PropertyDescriptor | undefined): boolean =>
    !!left && !!right && left.value === right.value && left.get === right.get && left.set === right.set &&
    left.writable === right.writable && left.enumerable === right.enumerable && left.configurable === right.configurable;

const restore = (target: object, name: string, descriptor: PropertyDescriptor | undefined): void => {
    if (descriptor) Object.defineProperty(target, name, descriptor);
    else Reflect.deleteProperty(target, name);
};

/**
 * 相机只管舞台上正在演的那个场景。后台场景（包括被别的角色当画面看着的）里的角色走原来的方法：
 * Kamera 改写的「碰到鼠标指针」拿真实鼠标和主舞台的镜头算，画面里的按钮永远点不中；改写的克隆会去摸
 * 后台角色不在主绘制表里的 drawable。
 */
const inBackgroundScene = (receiver: unknown): boolean => {
    const target = receiver as {runtime?: {scenes?: {liveCount?: number; isForeground?: (t: unknown) => boolean}}} | null;
    const scenes = target && typeof target === 'object' ? target.runtime?.scenes : null;
    if (!scenes || typeof scenes.isForeground !== 'function' || !(Number(scenes.liveCount) > 1)) return false;
    return !scenes.isForeground(target);
};

// 原扩展在 stepThreads 返回时就跟随，这时物理、动画和父子绑定还没更新。
// 只调整已核对版本的两个安装点，跟随步长、缓动曲线、偏移和边界仍由原方法处理。
const syncCameraFrames = (instance: CameraInstance, install: Install): Install => {
    const camera = instance as FollowCamera;
    const runtime = camera.runtime;
    if (typeof runtime?._interpolateTargets !== 'function' || typeof runtime.stepFollowTargets !== 'function' ||
        fnv(sourceOf(camera, ['hackSomeScratchFunctions', 'calculateAFC', 'cameraAutoFollow', 'getCamData',
            'stopTween'])) !== 'd32e53e9') return install;

    return (target, name, hook) => {
        if (target === runtime && name === '_renderInterpolatedPositions') {
            install(runtime, '_interpolateTargets', function (original, progress) {
                camera.interpolateCamera(progress as number);
                return (original as Original).call(this, progress);
            });
        } else if (target === runtime.sequencer && name === 'stepThreads') {
            install(target, name, function (original, ...args) {
                if (runtime.interpolationEnabled) {
                    camera.lastData = camera.getCamData();
                    camera.updateCamera();
                }
                const result = (original as Original).apply(this, args);
                // 暂停时单击积木只执行线程，不进入后面的跟随阶段。
                if (target.pausedClickOnly && camera.AFC.enabled) camera.calculateAFC();
                return result;
            });
            install(runtime, 'stepFollowTargets', function (original, ...args) {
                const result = (original as Original).apply(this, args);
                if (camera.AFC.enabled) camera.calculateAFC();
                return result;
            });
        } else {
            install(target, name, hook);
        }
    };
};

/** Internal lifecycle helper; callers must first verify the known installer hash. */
export const installOwnedCameraHooks = (ext: CameraInstance, ownerRuntime?: unknown): void => {
    type Marker = {target: Target; map: Target; original: PropertyDescriptor | undefined;
        installed: PropertyDescriptor | undefined};
    type Entry = {target: Target; name: string; wrapper: Hook; original: PropertyDescriptor | undefined;
        installed: PropertyDescriptor | undefined; map: Target; markerOriginal: PropertyDescriptor | undefined;
        markerInstalled: PropertyDescriptor | undefined};
    const entries: Entry[] = [];
    const markers: Marker[] = [];
    let disposed = false;
    const originalDispose = ext.dispose;

    const install: Install = (target, name, hook) => {
        if (disposed) return;
        if (!target[MARK]) {
            const original = Object.getOwnPropertyDescriptor(target, MARK);
            const map = {};
            target[MARK] = map;
            markers.push({target, map, original, installed: Object.getOwnPropertyDescriptor(target, MARK)});
        }
        const map = target[MARK] as Target;
        if (map[name]) return;
        const markerOriginal = Object.getOwnPropertyDescriptor(map, name);
        const original = Object.getOwnPropertyDescriptor(target, name);
        const originalFunction = target[name];
        map[name] = true;
        const markerInstalled = Object.getOwnPropertyDescriptor(map, name);
        const wrapper = function (this: unknown, ...args: unknown[]): unknown {
            // A later owner's wrapper may retain this function. Keep its chain intact
            // while making the disposed camera layer inert.
            const receiverRuntime = (this as {runtime?: unknown} | null)?.runtime;
            if (disposed || (ownerRuntime && receiverRuntime && receiverRuntime !== ownerRuntime) ||
                (this !== ext && inBackgroundScene(this))) {
                return typeof originalFunction === 'function' ? originalFunction.apply(this, args) : undefined;
            }
            return hook.call(this, originalFunction, ...args);
        };
        try {
            target[name] = wrapper;
        } catch (error) {
            if (sameDescriptor(Object.getOwnPropertyDescriptor(map, name), markerInstalled)) {
                restore(map, name, markerOriginal);
            }
            throw error;
        }
        entries.push({target, name, wrapper, original, installed: Object.getOwnPropertyDescriptor(target, name),
            map, markerOriginal, markerInstalled});
    };

    ext.tryHackedFunction = syncCameraFrames(ext, install);
    ext.dispose = function (this: unknown, ...args: unknown[]): unknown {
        disposed = true;
        try {
            return typeof originalDispose === 'function' ? originalDispose.apply(this, args) : undefined;
        } finally {
            disposed = true;
            // Reverse installation order. Leave later owners' wrappers and their required markers intact.
            for (const entry of entries.splice(0).reverse()) {
                if (!sameDescriptor(Object.getOwnPropertyDescriptor(entry.target, entry.name), entry.installed) ||
                    entry.target[entry.name] !== entry.wrapper) continue;
                restore(entry.target, entry.name, entry.original);
                if (entry.target[MARK] === entry.map &&
                    sameDescriptor(Object.getOwnPropertyDescriptor(entry.map, entry.name), entry.markerInstalled)) {
                    restore(entry.map, entry.name, entry.markerOriginal);
                }
            }
            for (const marker of markers.splice(0).reverse()) {
                if (sameDescriptor(Object.getOwnPropertyDescriptor(marker.target, MARK), marker.installed) &&
                    Reflect.ownKeys(marker.map).length === 0) restore(marker.target, MARK, marker.original);
            }
        }
    };
};

const onInstance = (ext: CameraInstance, runtime?: {on?(event: string, listener: () => void): void;
    removeListener?(event: string, listener: () => void): void}): (() => void) | undefined => {
    const own = ext.tryHackedFunction;
    if (typeof own !== 'function' || fnv(Function.prototype.toString.call(own)) !== KNOWN) {
        return () => disposeKnownCameraConstruction(ext);
    }
    try {
        installOwnedCameraHooks(ext, runtime);
        installCameraMotion(ext);
    } catch (error) {
        if (typeof ext.dispose === 'function') ext.dispose.call(ext);
        disposeKnownCameraConstruction(ext);
        throw error;
    }
    let cleaned = false;
    const cleanup = (): void => {
        if (cleaned) return;
        cleaned = true;
        runtime?.removeListener?.('RUNTIME_DISPOSED', cleanup);
        if (typeof ext.dispose === 'function') ext.dispose.call(ext);
    };
    runtime?.on?.('RUNTIME_DISPOSED', cleanup);
    return cleanup;
};

// 查询积木没有参数，直接调用实例方法，仍由相机处理鼠标坐标和默认值。
const commands = ['changeX', 'changeY', 'setBoth', 'setDirection', 'setX', 'setY', 'changeZoom', 'setZoom',
    'rotateCW', 'rotateCCW', 'moveSteps'];
const queries = ['getX', 'getY', 'getZoom', 'getDirection', 'getCol', 'getMouseXInMap', 'getMouseYInMap'];
const methods = [...commands, ...queries, 'getMouseCoords'];
const verified = new WeakMap<Target, Target>();

export default {
    id: 'GandiKamera',
    construct: constructKnownCamera,
    onInstance,
    matches: (ext: Target) => {
        verified.delete(ext);
        if (fnv(sourceOf(ext, methods)) !== 'eef73076') return false;
        verified.set(ext, Object.fromEntries(methods.map(name => [name, ext[name]])));
        return true;
    },
    isCurrent: (ext: Target, name: string, block: {inputs: Target; fields: Target}) => {
        const original = verified.get(ext);
        if (!original || original[name] !== ext[name]) return false;
        if (commands.includes(name)) return true;
        return original.getMouseCoords === ext.getMouseCoords &&
            !Object.keys(block.inputs).length && !Object.keys(block.fields).length;
    },
    blocks: {
        ...Object.fromEntries(commands.map(name => [name, {sync: true}])),
        ...Object.fromEntries(queries.map(name => [name, {sync: true, js: `$$.${name}()`}]))
    }
};
