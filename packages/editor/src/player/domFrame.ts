import bootstrap from './domFrameRuntime.js?raw';

// Each extension gets its own opaque origin. The VM port is transferred once,
// never exposed through a page-wide message listener.
export const mountDomFrame = (canvas: HTMLCanvasElement, id: string, port: MessagePort, signal: AbortSignal) => {
    const frame = document.createElement('iframe');
    frame.title = id;
    frame.sandbox.add('allow-scripts');
    frame.referrerPolicy = 'no-referrer';
    frame.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0;pointer-events:none';
    const {port1, port2} = new MessageChannel();
    port1.onmessage = ({data}) => {
        // Limit hit testing to the visible UI, leaving the stage usable outside it.
        if (!Array.isArray(data) || data.length > 128) return;
        const paths: string[] = [];
        for (const rect of data) {
            if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isFinite)) return;
            const [l, t, r, b] = rect.map(v => Math.min(100, Math.max(0, v)) + '%');
            paths.push(`${l} ${t},${r} ${t},${r} ${b},${l} ${b},${l} ${t},0% 0%`);
        }
        frame.style.clipPath = paths.length ? `polygon(nonzero,0% 0%,${paths.join(',')})` : 'none';
        frame.style.pointerEvents = paths.length ? 'auto' : 'none';
    };
    frame.onload = () => {
        frame.onload = null;
        frame.contentWindow?.postMessage({}, '*', [port, port2]);
    };
    signal.addEventListener('abort', () => {
        frame.onload = null;
        port1.close();
        frame.remove();
    }, {once: true});
    frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none';
        script-src 'unsafe-inline' 'unsafe-eval' blob: data:; style-src 'unsafe-inline' blob: data:;
        img-src https: data: blob:; media-src https: data: blob:; font-src data: blob:;
        frame-src blob: data: 'self'; connect-src https: blob: data:; worker-src blob:">
        <style>html,body,#stage{position:relative;width:100%;height:100%;margin:0;overflow:hidden}
        canvas#surface{position:absolute;width:100%;height:100%;pointer-events:none}</style>
        <div id="stage"><canvas id="surface"></canvas></div><script>${bootstrap}</script>`;
    canvas.after(frame);
};
