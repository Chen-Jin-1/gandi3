import {
    OFFICIAL_EXTENSION_SERVICE_FETCH_MESSAGE,
    OFFICIAL_EXTENSION_SERVICE_RESPONSE_MESSAGE,
    isOfficialExtensionServiceURL,
    officialExtensionServiceOrigins,
    type OfficialExtensionServiceFetchRequest,
    type OfficialExtensionServiceFetchResponse
} from './officialExtensionServiceNetwork';

const respond = (
    target: Window,
    id: number,
    payload: Omit<OfficialExtensionServiceFetchResponse, 'type' | 'id'>
): void => {
    const message: OfficialExtensionServiceFetchResponse = {
        type: OFFICIAL_EXTENSION_SERVICE_RESPONSE_MESSAGE,
        id,
        ...payload
    };
    try {
        if (payload.body instanceof ArrayBuffer) target.postMessage(message, '*', [payload.body]);
        else target.postMessage(message, '*');
    } catch {
        // 沙箱已经关掉了，不再投递。
    }
};

/**
 * 在打包器宿主页里替预编译沙箱拉取官方扩展服务及同源按需脚本。
 *
 * 沙箱的 CSP 不允许直接连外网；这里只在宿主里按配置好的服务来源代取，且校验
 * 请求 URL 的来源确实在白名单里，避免沙箱把宿主当成任意网络的代理。
 */
export const installOfficialExtensionServiceResponder = (urls: readonly string[]): (() => void) => {
    if (typeof window === 'undefined') return () => {};
    const origins = officialExtensionServiceOrigins(urls, window.location?.href);
    if (origins.size === 0) return () => {};
    const inflight = new Set<AbortController>();

    const onMessage = (event: MessageEvent): void => {
        const data = event.data as Partial<OfficialExtensionServiceFetchRequest> | null;
        if (!data || data.type !== OFFICIAL_EXTENSION_SERVICE_FETCH_MESSAGE) return;
        if (typeof data.id !== 'number' || typeof data.url !== 'string') return;
        if (!(data.kind === 'fetch' || data.kind === 'script')) return;
        const id = data.id;
        const source = event.source as Window | null;
        if (!source || source === window) return;
        if (!isOfficialExtensionServiceURL(data.url, origins)) {
            respond(source, id, {error: 'Official extension service URL is not configured.'});
            return;
        }
        const controller = new AbortController();
        inflight.add(controller);
        const timer = setTimeout(() => controller.abort(new Error('Official extension service request timed out.')), 30000);
        const cleanup = (): void => {
            clearTimeout(timer);
            inflight.delete(controller);
        };
        void fetch(data.url, {credentials: 'omit', signal: controller.signal}).then(async response => {
            const body = await response.arrayBuffer();
            cleanup();
            respond(source, id, {
                ok: response.ok,
                status: response.status,
                statusText: response.statusText,
                body
            });
        }, error => {
            cleanup();
            respond(source, id, {error: error instanceof Error ? error.message : String(error)});
        }).catch(error => {
            cleanup();
            respond(source, id, {error: error instanceof Error ? error.message : String(error)});
        });
    };

    window.addEventListener('message', onMessage);
    return () => {
        window.removeEventListener('message', onMessage);
        for (const controller of inflight) controller.abort();
        inflight.clear();
    };
};
