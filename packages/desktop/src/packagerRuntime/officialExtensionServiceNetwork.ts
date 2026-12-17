/** 预编译沙箱里请求官方扩展服务（以及它的按需脚本块）时，父子窗口之间的消息约定。 */
export const OFFICIAL_EXTENSION_SERVICE_FETCH_MESSAGE = 'gandi-packager:official-extension-service-fetch';
export const OFFICIAL_EXTENSION_SERVICE_RESPONSE_MESSAGE = 'gandi-packager:official-extension-service-response';

export interface OfficialExtensionServiceFetchRequest {
    type: typeof OFFICIAL_EXTENSION_SERVICE_FETCH_MESSAGE;
    id: number;
    url: string;
    kind: 'fetch' | 'script';
}

export interface OfficialExtensionServiceFetchResponse {
    type: typeof OFFICIAL_EXTENSION_SERVICE_RESPONSE_MESSAGE;
    id: number;
    ok?: boolean;
    status?: number;
    statusText?: string;
    body?: ArrayBuffer;
    error?: string;
}

const httpOrigin = (raw: string, base?: string): string => {
    try {
        const parsed = new URL(raw, base);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : '';
    } catch {
        return '';
    }
};

/**
 * 允许编译器沙箱向宿主请求的官方扩展服务来源。
 *
 * 只按配置的服务地址算出来源（同源的按需脚本块、重定向后的脚本都还在这个来源下），
 * 不开放任意网址；未配置时为空，宿主不会替沙箱发任何请求。
 */
export const officialExtensionServiceOrigins = (
    urls: readonly string[],
    pageBase?: string
): Set<string> => {
    const origins = new Set<string>();
    for (const raw of urls) {
        if (typeof raw !== 'string' || !raw.trim()) continue;
        const origin = httpOrigin(raw.trim(), pageBase);
        if (origin) origins.add(origin);
    }
    return origins;
};

export const isOfficialExtensionServiceURL = (raw: string, origins: ReadonlySet<string>): boolean => {
    if (origins.size === 0) return false;
    const origin = httpOrigin(raw);
    return Boolean(origin) && origins.has(origin);
};
