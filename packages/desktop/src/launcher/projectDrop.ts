import type {WebviewWindow} from '@tauri-apps/api/webviewWindow';

/** 走原生事件取得完整路径，打开后可继续保存到原文件。 */
export const listenForProjectDrop = (
    launcher: Pick<WebviewWindow, 'onDragDropEvent'>,
    preview: (message: string | null) => void,
    open: (path: string) => Promise<void>,
    notice: (message: string) => void
): (() => void) => {
    let disposed = false;
    let opening = false;
    const listening = launcher.onDragDropEvent(({payload}) => {
        if (disposed || opening || payload.type === 'over') return;
        if (payload.type === 'leave') {
            preview(null);
            return;
        }
        const paths = payload.paths;
        const error = paths.length > 1 ? '请一次拖入一个 .sb3 文件' :
            !paths.length || !/\.sb3$/i.test(paths[0]) ? '请拖入 .sb3 作品文件' : null;
        if (payload.type === 'enter') {
            preview(error ?? '松开即可打开作品');
            return;
        }
        preview(null);
        if (error) {
            notice(error);
            return;
        }
        opening = true;
        void open(paths[0]).finally(() => { opening = false; });
    });
    void listening.catch(err => console.warn('[launcher] drag and drop unavailable', err));
    return () => {
        disposed = true;
        void listening.then(unlisten => unlisten()).catch(() => undefined);
    };
};
