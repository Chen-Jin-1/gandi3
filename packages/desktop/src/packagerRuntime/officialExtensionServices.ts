import {
    OFFICIAL_EXTENSION_SERVICE_MANIFEST_PATH,
    isOfficialExtensionServiceResourcePath,
    type OfficialExtensionServiceResourceManifest
} from './officialExtensionServiceManifest';

/** 与 @gandi-packager/gandi-runtime 的 GandiIntegration 相同的生命周期形状。 */
export interface OfficialExtensionServiceIntegration {
    beforeLoad?(): void | Promise<void>;
    dispose?(): void;
}

export interface OfficialExtensionServiceResources {
    read(path: string): Promise<ArrayBuffer>;
    url?(path: string): Promise<string>;
}

export interface CreateOfficialExtensionServiceIntegrationOptions {
    vm: unknown;
    configuredURLs: readonly string[];
    resources?: OfficialExtensionServiceResources | null;
    /** 只有隔离的预编译沙箱使用包内服务资源；播放运行时始终连构建时配置的地址。 */
    usePackagedServices?: boolean;
}

interface ExtensionManagerLike {
    getGandiExternalExtensionServices?(): unknown;
    setGandiExternalExtensionServices?(services: string[]): void;
}

const extensionManagerOf = (vm: unknown): ExtensionManagerLike | null => {
    const manager = (vm as {extensionManager?: ExtensionManagerLike} | null | undefined)?.extensionManager;
    return manager && typeof manager === 'object' ? manager : null;
};

const sameList = (a: unknown, b: readonly string[]): boolean =>
    Array.isArray(a) && a.length === b.length && a.every((value, index) => value === b[index]);

const setExternalExtensionServices = (manager: ExtensionManagerLike | null, services: readonly string[]): void => {
    if (!manager || typeof manager.setGandiExternalExtensionServices !== 'function') return;
    const current = typeof manager.getGandiExternalExtensionServices === 'function'
        ? manager.getGandiExternalExtensionServices()
        : undefined;
    if (sameList(current, services)) return;
    manager.setGandiExternalExtensionServices([...services]);
};

const parseResourceManifest = async (
    resources: OfficialExtensionServiceResources
): Promise<Map<string, string> | null> => {
    const bytes = await resources.read(OFFICIAL_EXTENSION_SERVICE_MANIFEST_PATH);
    if (bytes.byteLength > 1024 * 1024) return null;
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<OfficialExtensionServiceResourceManifest> | null;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.services)) return null;
    const paths = new Map<string, string>();
    for (const entry of parsed.services) {
        if (!entry || typeof entry.url !== 'string' || !isOfficialExtensionServiceResourcePath(entry.path)) continue;
        if (!paths.has(entry.url)) paths.set(entry.url, entry.path);
    }
    return paths;
};

/**
 * 把构建时配置的官方扩展服务接入打包运行时/编译器的 VM。
 *
 * - 先把原始地址同步写到 extensionManager 上，保证 vm.loadProject 走到
 *   installTargets 时 needsGandiExtensionServices 能看到非空列表。
 * - 如果包里带了预编译阶段收集的服务资源，在 beforeLoad 里换成 blob URL，
 *   这样隔离的压缩沙箱（CSP 不允许连外网）也能加载官方扩展。
 * - 没有配置地址时什么都不改，保持运行时原来的空列表行为。
 */
export const createOfficialExtensionServiceIntegration = (
    options: CreateOfficialExtensionServiceIntegrationOptions
): OfficialExtensionServiceIntegration => {
    const configured = [...options.configuredURLs].filter(url => typeof url === 'string' && url.length > 0);
    if (configured.length === 0) return {};
    const manager = extensionManagerOf(options.vm);
    if (!manager) return {};

    const resources = options.resources;
    const ownedBlobURLs: string[] = [];
    let disposed = false;

    const replaceServices = (services: readonly string[]): void => {
        if (disposed) return;
        setExternalExtensionServices(manager, services);
    };

    // 同步写入，早于任何反序列化/installTargets。
    replaceServices(configured);

    const localURLFor = async (path: string): Promise<string | null> => {
        if (!resources) return null;
        if (typeof resources.url === 'function') {
            const url = await resources.url(path);
            return typeof url === 'string' && url ? url : null;
        }
        const bytes = await resources.read(path);
        const blobURL = URL.createObjectURL(new Blob([bytes], {type: 'text/javascript'}));
        if (disposed) {
            URL.revokeObjectURL(blobURL);
            return null;
        }
        ownedBlobURLs.push(blobURL);
        return blobURL;
    };

    return {
        async beforeLoad() {
            if (disposed || !options.usePackagedServices || !resources) return;
            let paths: Map<string, string> | null;
            try {
                paths = await parseResourceManifest(resources);
            } catch {
                // 普通导出没有带服务资源（或清单损坏）：保留远端地址。
                return;
            }
            if (!paths || disposed) return;
            const resolved = await Promise.all(configured.map(async url => {
                const path = paths.get(url);
                if (!path) return url;
                try {
                    return await localURLFor(path) ?? url;
                } catch {
                    return url;
                }
            }));
            replaceServices(resolved);
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            for (const url of ownedBlobURLs.splice(0)) URL.revokeObjectURL(url);
        }
    };
};
