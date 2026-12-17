import type {InspectedProject, PackagerPlugin, RuntimeFile} from '@gandi-packager/core';
import {
    OFFICIAL_EXTENSION_SERVICE_MANIFEST_PATH,
    officialExtensionServiceResourcePath,
    type OfficialExtensionServiceResourceManifest
} from './officialExtensionServiceManifest';

/**
 * 这些扩展由 VM/引擎自带，不依赖官方扩展服务目录。与
 * packages/vm/src/extension-support/extension-manager.js 的 defaultBuiltinExtensions
 * 及编辑器内置引擎三件套保持一致。
 */
const BUNDLED_EXTENSION_IDS = new Set([
    'coreExample', 'pen', 'wedo2', 'music', 'microbit', 'text2speech', 'translate',
    'videoSensing', 'ev3', 'makeymakey', 'boost', 'gdxfor', 'tw',
    'gandiScene', 'gandiTilemap', 'gandiAnimation', 'gandiInput',
    'gandiLighting', 'gandiParticles', 'gandiPhysics'
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
    Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * 作品里是否有一个“只写了 id、既不是内置也不是自带 URL”的扩展，需要官方扩展服务来解析。
 * 用的是 core 已经分析出的 extensions 列表；没有扩展或只有内置/自带扩展的作品，
 * 预编译时不用抓官方服务，保持原来的离线行为。
 */
export const projectNeedsOfficialExtensionServices = (
    project: Pick<InspectedProject, 'json' | 'analysis'>
): boolean => {
    const ids = Array.isArray(project.analysis?.extensions) ? project.analysis.extensions : [];
    if (ids.length === 0) return false;
    const explicit = new Set<string>();
    const stack: unknown[] = project.json ? [project.json] : [];
    while (stack.length > 0) {
        const value = stack.pop();
        if (Array.isArray(value)) {
            for (const item of value) stack.push(item);
            continue;
        }
        if (!isRecord(value)) continue;
        const extensionURLs = value.extensionURLs;
        if (isRecord(extensionURLs)) {
            for (const id of Object.keys(extensionURLs)) explicit.add(id);
        }
        const wild = value.wildExtensions;
        if (isRecord(wild)) {
            for (const [key, record] of Object.entries(wild)) {
                explicit.add(key);
                if (isRecord(record) && typeof record.id === 'string') explicit.add(record.id);
            }
        }
        for (const child of Object.values(value)) stack.push(child);
    }
    return ids.some(id => typeof id === 'string' && !BUNDLED_EXTENSION_IDS.has(id) && !explicit.has(id));
};

const abortError = (signal: AbortSignal): Error =>
    signal.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted.', 'AbortError');

const fetchServiceBytes = async (
    url: string,
    fetcher: typeof fetch,
    signal: AbortSignal | undefined,
    timeoutMs: number
): Promise<{bytes?: Uint8Array; error?: string}> => {
    if (signal?.aborted) throw abortError(signal);
    const controller = new AbortController();
    const abort = (): void => controller.abort(signal?.reason);
    signal?.addEventListener('abort', abort, {once: true});
    const timer = setTimeout(() => controller.abort(new Error('Official extension service request timed out.')), timeoutMs);
    try {
        const response = await fetcher(url, {credentials: 'omit', signal: controller.signal});
        if (!response.ok) return {error: `HTTP ${response.status}`};
        return {bytes: new Uint8Array(await response.arrayBuffer())};
    } catch (error) {
        if (signal?.aborted) throw abortError(signal);
        return {error: error instanceof Error ? error.message : String(error)};
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
    }
};

export interface OfficialExtensionServicePluginOptions {
    urls: readonly string[];
    fetcher?: typeof fetch;
    timeoutMs?: number;
}

/**
 * 预编译发布前收集官方扩展服务脚本，放进打包器给编译沙箱和作品运行时使用的
 * 额外文件里。编译沙箱的 CSP 只允许 blob/data，不允许直接连外网；运行时读同一份
 * 清单，在加载作品前把服务地址换成本地 blob URL。
 *
 * 只在构建配置了官方扩展服务地址、且作品确实需要官方扩展时才抓取。
 */
export const createOfficialExtensionServicePlugin = (
    options: OfficialExtensionServicePluginOptions
): PackagerPlugin => {
    const urls = [...new Set(options.urls.filter((url): url is string => typeof url === 'string' && url.length > 0))];
    const fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
    const timeoutMs = options.timeoutMs ?? 30000;
    return {
        id: 'gandi-official-extension-services',
        async files(context): Promise<RuntimeFile[]> {
            if (urls.length === 0 || !projectNeedsOfficialExtensionServices(context.project)) return [];
            const collected: Array<{url: string; path: string; bytes: Uint8Array}> = [];
            let firstError = '';
            for (const [index, url] of urls.entries()) {
                context.signal?.throwIfAborted?.();
                const result = await fetchServiceBytes(url, fetcher, context.signal, timeoutMs);
                if (!result.bytes) {
                    if (!firstError && result.error) firstError = result.error;
                    continue;
                }
                collected.push({url, path: officialExtensionServiceResourcePath(index), bytes: result.bytes});
            }
            if (collected.length === 0) {
                if (firstError) {
                    throw new Error(`Could not collect official extension service for precompilation: ${firstError}`);
                }
                return [];
            }
            const manifest: OfficialExtensionServiceResourceManifest = {
                version: 1,
                services: collected.map(({url, path}) => ({url, path}))
            };
            return [
                ...collected.map(({path, bytes}) => ({path, data: bytes, mediaType: 'text/javascript'})),
                {
                    path: OFFICIAL_EXTENSION_SERVICE_MANIFEST_PATH,
                    data: new TextEncoder().encode(JSON.stringify(manifest)),
                    mediaType: 'application/json'
                }
            ];
        }
    };
};
