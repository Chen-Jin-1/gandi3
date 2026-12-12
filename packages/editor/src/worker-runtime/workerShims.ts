/**
 * 发布播放器与性能实验共用的 Worker 环境。外部扩展需要的文档在加载扩展时按需补齐。
 *
 * 每一样都是实测撞到的（见 _tmp/perf-overnight/worker.md「依赖清单」）：
 * - `document.hidden`：runtime._step 里不加 typeof 直接读，Worker 里是 ReferenceError，整帧抛掉。
 * - `window.devicePixelRatio`：RenderWebGL.resize 直接读。
 * - `document.createElement('canvas')`：渲染器的 _tempCanvas、Silhouette 的回读画布、SVGSkin 的栅格化画布。
 *   换成 OffscreenCanvas：2D 上下文、drawImage、getImageData 在 Worker 里都有。
 * - `HTMLCanvasElement` / `HTMLImageElement` / `HTMLVideoElement`：BitmapSkin、Silhouette 用 instanceof 分支，
 *   类不存在时 instanceof 本身抛错。给三个永远不匹配的空类，走 ImageData / ImageBitmap 那条分支。
 *
 * 必须在 import scratch-vm / scratch-render 之前求值（单独一个模块、排在最前面 import）。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const g = globalThis as Any;

if (typeof g.document === 'undefined') {
    const listeners = new Map<string, Set<Any>>();
    g.document = {
        hidden: false,
        visibilityState: 'visible',
        // OffscreenCanvas 不在文档里，isConnected 恒假；渲染器只拿它做 2D 画板
        createElement: (tag: string): Any => {
            if (tag === 'canvas') return new OffscreenCanvas(1, 1);
            throw new Error(`worker-runtime: document.createElement('${tag}') is not available in a worker`);
        },
        addEventListener: (type: string, fn: Any) => {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type)!.add(fn);
        },
        // 不给 getElementById：runtime._initScratchLink 靠它在不在判断「是不是真浏览器」，
        // 给了它就会去 createElement('script') 往 body 里插
        removeEventListener: (type: string, fn: Any) => listeners.get(type)?.delete(fn),
        dispatchEvent: (event: Event) => listeners.get(event.type)?.forEach(fn => fn(event))
    };
}
if (typeof g.window === 'undefined') {
    // 只有 window.devicePixelRatio 这一个读法是必须的；主线程启动时把真值发过来（见 vmWorker 的 init）
    g.window = g;
    g.devicePixelRatio = 1;
}
for (const name of ['HTMLCanvasElement', 'HTMLImageElement', 'HTMLVideoElement']) {
    if (typeof g[name] === 'undefined') g[name] = class {};
}

export const setVisibility = (hidden: boolean): void => {
    if (g.document.hidden === hidden) return;
    g.document.hidden = hidden;
    g.document.visibilityState = hidden ? 'hidden' : 'visible';
    g.document.dispatchEvent(new Event('visibilitychange'));
};
