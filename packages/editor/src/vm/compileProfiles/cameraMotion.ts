import {fnv, sourceOf} from './methodSource';

interface Pose {
    cameraX: number;
    cameraY: number;
    cameraZoom: number;
    cameraDirection: number;
}

interface Bounds {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

interface FolderTarget {
    getName(): string;
}

interface Camera extends Pose {
    runtime: {stageWidth: number; stageHeight: number; targets: FolderTarget[]};
    lastData?: Pose;
    AFC: {target?: unknown};
    mapBoundaries: Bounds;
    updateCamera(pose: Pose): void;
    __constrainCameraWithinMap: unknown;
    __updateMousePosInMap: unknown;
    calcMouseDataWithCam: unknown;
    scratchScreenToMap: unknown;
    _rotate: unknown;
    tryHackedFunction<Args extends unknown[], Result>(target: Camera, name: string,
        hook: (this: Camera, original: (...args: Args) => Result, ...args: Args) => Result): void;
}

// 原版每次插值先展开整个扩展实例。核对过的投影、边界和鼠标换算只读取这四个字段。
const interpolate = (camera: Camera, fraction: number): void => {
    const last = camera.lastData;
    if (!last) return;
    let {cameraX, cameraY, cameraDirection, cameraZoom} = camera;
    const dx = cameraX - last.cameraX;
    const dy = cameraY - last.cameraY;
    let changed = false;
    if (Math.abs(dx) > 0.1 || Math.abs(dy) > 0.1) {
        const limit = camera.AFC.target ? Infinity : 100;
        if (Math.sqrt(dx ** 2 + dy ** 2) < limit) {
            cameraX = last.cameraX + dx * fraction;
            cameraY = last.cameraY + dy * fraction;
            changed = true;
        }
    }
    if (cameraDirection !== last.cameraDirection) {
        // 两端都是直角时按扩展规则直接切换，其余情况在单位圆上插值。
        if (cameraDirection % 90 !== 0 || last.cameraDirection % 90 !== 0) {
            const now = cameraDirection * Math.PI / 180;
            const before = last.cameraDirection * Math.PI / 180;
            cameraDirection = 180 * Math.atan2(
                Math.sin(now) * fraction + Math.sin(before) * (1 - fraction),
                Math.cos(now) * fraction + Math.cos(before) * (1 - fraction)
            ) / Math.PI;
        }
        changed = true;
    }
    const zoom = cameraZoom - last.cameraZoom;
    if (cameraZoom !== last.cameraZoom && Math.abs(zoom) < 30) {
        cameraZoom = last.cameraZoom + zoom * fraction;
        changed = true;
    }
    if (changed) camera.updateCamera({cameraX, cameraY, cameraZoom, cameraDirection});
};

export const installCameraMotion = (instance: unknown): void => {
    const camera = instance as Camera;
    // 移动、显示和设置文件夹特效共用这次查询。先收集完整名单，避免 setXY 等回调改变遍历顺序。
    if (fnv(sourceOf(camera, ['getSpritesByFolder'])) === '9a20c594') {
        camera.tryHackedFunction(camera, 'getSpritesByFolder', function (this: Camera,
            original: (folder: string) => FolderTarget[], folder: string) {
            if (typeof folder !== 'string') return original.call(this, folder);
            const prefix = folder + '//';
            const targets = this.runtime.targets;
            const matches: FolderTarget[] = [];
            // 相邻的同名克隆体只比一次前缀。每次查询重新读取名字，改名或换文件夹后立即生效。
            let previous: string | undefined;
            let included = false;
            for (let i = 0, n = targets.length; i < n; i++) {
                const target = targets[i];
                if (!target) continue;
                const name = target.getName();
                if (name !== previous) {
                    previous = name;
                    included = name.startsWith(prefix);
                }
                if (included) matches.push(target);
            }
            return matches;
        });
    }

    const projection = ['interpolateCamera', 'updateCamera', '__constrainCameraWithinMap',
        '__updateMousePosInMap', 'calcMouseDataWithCam', 'scratchScreenToMap', '_rotate'];
    const {scratchScreenToMap, _rotate} = camera;
    if (fnv(sourceOf(camera, projection)) === '4197cd19') {
        const {updateCamera, __constrainCameraWithinMap, __updateMousePosInMap, calcMouseDataWithCam} = camera;
        camera.tryHackedFunction(camera, 'interpolateCamera', function (this: Camera,
            original: (fraction: number) => void, fraction: number) {
            if (this !== camera || this.updateCamera !== updateCamera ||
                this.__constrainCameraWithinMap !== __constrainCameraWithinMap ||
                this.__updateMousePosInMap !== __updateMousePosInMap || this.calcMouseDataWithCam !== calcMouseDataWithCam ||
                this.scratchScreenToMap !== scratchScreenToMap || this._rotate !== _rotate) {
                return original.call(this, fraction);
            }
            interpolate(camera, fraction);
        });
    }

    // 同一镜头下大量角色会反复查询同一组视野边界。只记最近一次，返回独立的边界对象。
    if (fnv(sourceOf(camera, ['__getBoundsOf', 'scratchScreenToMap', '_rotate'])) !== '3daa9852') return;
    let last: (Pose & {width: number; height: number; bounds: Bounds}) | undefined;
    camera.tryHackedFunction(camera, '__getBoundsOf', function (this: Camera,
        original: (kind: string, follows?: boolean) => Bounds, kind: string, follows = true) {
        if (kind === 'map') return this.mapBoundaries;
        if (this !== camera || !follows ||
            this.scratchScreenToMap !== scratchScreenToMap || this._rotate !== _rotate) {
            return original.call(this, kind, follows);
        }
        const {cameraX, cameraY, cameraZoom, cameraDirection} = camera;
        const {stageWidth: width, stageHeight: height} = camera.runtime;
        if (!last || !Object.is(last.cameraX, cameraX) || !Object.is(last.cameraY, cameraY) ||
            !Object.is(last.cameraZoom, cameraZoom) || !Object.is(last.cameraDirection, cameraDirection) ||
            !Object.is(last.width, width) || !Object.is(last.height, height)) {
            last = {cameraX, cameraY, cameraZoom, cameraDirection, width, height,
                bounds: original.call(camera, kind, follows)};
        }
        const {top, bottom, left, right} = last.bounds;
        return {top, bottom, left, right};
    });
};
