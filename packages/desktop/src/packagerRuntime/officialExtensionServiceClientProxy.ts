import {
    OFFICIAL_EXTENSION_SERVICE_FETCH_MESSAGE,
    OFFICIAL_EXTENSION_SERVICE_RESPONSE_MESSAGE,
    isOfficialExtensionServiceURL,
    officialExtensionServiceOrigins,
    type OfficialExtensionServiceFetchRequest,
    type OfficialExtensionServiceFetchResponse
} from './officialExtensionServiceNetwork';

interface PendingRequest {
    resolve(value: {status: number; statusText: string; body: ArrayBuffer}): void;
    reject(error: Error): void;
    cleanup(): void;
}

interface ScriptState {
    pendingSrc: string | null;
}

const abortError = (signal: AbortSignal): Error =>
    signal.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted.', 'AbortError');

/**
 * 编译器沙箱里的请求代理：官方扩展服务的 fetch 和 webpack 按需脚本块
 * （script.src + appendChild）改走宿主页代取。沙箱自己的 CSP 仍然禁止联网，
 * 只有配置过的官方扩展服务来源会被转交宿主。
 */
export const installOfficialExtensionServiceClientProxy = (configuredURLs: readonly string[]): void => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    if (typeof parent === 'undefined' || parent === window) return;
    const origins = officialExtensionServiceOrigins(configuredURLs);
    if (origins.size === 0) return;

    let nextId = 1;
    const pending = new Map<number, PendingRequest>();
    window.addEventListener('message', event => {
        if (event.source !== parent) return;
        const data = event.data as Partial<OfficialExtensionServiceFetchResponse> | null;
        if (!data || data.type !== OFFICIAL_EXTENSION_SERVICE_RESPONSE_MESSAGE || typeof data.id !== 'number') return;
        const request = pending.get(data.id);
        if (!request) return;
        pending.delete(data.id);
        request.cleanup();
        if (data.error || !(data.body instanceof ArrayBuffer)) {
            request.reject(new Error(data.error || 'Official extension service request failed.'));
            return;
        }
        request.resolve({
            status: typeof data.status === 'number' ? data.status : 200,
            statusText: typeof data.statusText === 'string' ? data.statusText : '',
            body: data.body
        });
    });

    const requestParent = (
        url: string,
        kind: 'fetch' | 'script',
        signal?: AbortSignal | null
    ): Promise<{status: number; statusText: string; body: ArrayBuffer}> => new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(abortError(signal));
            return;
        }
        const id = nextId++;
        const timer = setTimeout(() => {
            pending.delete(id);
            request.cleanup();
            reject(new Error('Official extension service request timed out.'));
        }, 30000);
        const abort = (): void => {
            pending.delete(id);
            request.cleanup();
            reject(abortError(signal!));
        };
        const request: PendingRequest = {
            resolve,
            reject,
            cleanup() {
                clearTimeout(timer);
                signal?.removeEventListener('abort', abort);
            }
        };
        pending.set(id, request);
        signal?.addEventListener('abort', abort, {once: true});
        const message: OfficialExtensionServiceFetchRequest = {
            type: OFFICIAL_EXTENSION_SERVICE_FETCH_MESSAGE,
            id,
            url,
            kind
        };
        try {
            parent.postMessage(message, '*');
        } catch (error) {
            pending.delete(id);
            request.cleanup();
            reject(error instanceof Error ? error : new Error(String(error)));
        }
    });

    // 1. fetch()：VM 准备扩展脚本时直接 fetch 服务地址/按需模块。
    const originalFetch = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const rawURL = typeof input === 'string'
            ? input
            : input instanceof URL
                ? input.href
                : input instanceof Request
                    ? input.url
                    : String(input);
        if (!isOfficialExtensionServiceURL(rawURL, origins)) {
            return originalFetch(input, init);
        }
        return requestParent(rawURL, 'fetch', init?.signal).then(result => new Response(result.body, {
            status: result.status,
            statusText: result.statusText
        }));
    }) as typeof window.fetch;

    // 2. 拆包的 webpack 服务用 script 标签加载扩展块；把同来源的 src 换成宿主取回的 blob。
    const scriptStates = new WeakMap<HTMLScriptElement, ScriptState>();
    const nativeSrc = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src');
    const originalCreateElement = document.createElement.bind(document);
    document.createElement = function (this: Document, tagName: string, options?: ElementCreationOptions): HTMLElement {
        const element = originalCreateElement(tagName, options);
        if (String(tagName).toLowerCase() === 'script' && element instanceof HTMLScriptElement && nativeSrc?.get && nativeSrc?.set) {
            const state: ScriptState = {pendingSrc: null};
            scriptStates.set(element, state);
            Object.defineProperty(element, 'src', {
                configurable: true,
                enumerable: true,
                get(this: HTMLScriptElement) {
                    return state.pendingSrc ?? nativeSrc.get!.call(this);
                },
                set(this: HTMLScriptElement, value: string) {
                    const raw = String(value);
                    if (isOfficialExtensionServiceURL(raw, origins)) {
                        state.pendingSrc = raw;
                    } else {
                        state.pendingSrc = null;
                        nativeSrc.set!.call(this, raw);
                    }
                }
            });
        }
        return element;
    } as typeof document.createElement;

    const originalSetAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (this: Element, name: string, value: string): void {
        if (this instanceof HTMLScriptElement && String(name).toLowerCase() === 'src') {
            const state = scriptStates.get(this);
            const raw = String(value);
            if (state && isOfficialExtensionServiceURL(raw, origins)) {
                state.pendingSrc = raw;
                return;
            }
            if (state) state.pendingSrc = null;
        }
        originalSetAttribute.call(this, name, value);
    };

    const originalAppendChild = Node.prototype.appendChild;
    Node.prototype.appendChild = function <T extends Node>(this: Node, child: T): T {
        const scriptState = child instanceof HTMLScriptElement ? scriptStates.get(child) : undefined;
        const pendingSrc = scriptState?.pendingSrc;
        if (!scriptState || !pendingSrc || !nativeSrc?.set) {
            return originalAppendChild.call(this, child) as T;
        }
        scriptState.pendingSrc = null;
        const container = this;
        const script = child as unknown as HTMLScriptElement;
        void requestParent(pendingSrc, 'script').then(result => {
            const blobURL = URL.createObjectURL(new Blob([result.body], {type: 'text/javascript'}));
            const revoke = (): void => URL.revokeObjectURL(blobURL);
            script.addEventListener('load', revoke, {once: true});
            script.addEventListener('error', revoke, {once: true});
            nativeSrc.set!.call(script, blobURL);
            originalAppendChild.call(container, script);
        }).catch(() => {
            queueMicrotask(() => {
                try {
                    script.dispatchEvent(new Event('error'));
                } catch {
                    // 事件派发失败（元素已不在文档里）也没有更多可做的。
                }
            });
        });
        return child;
    };
};
