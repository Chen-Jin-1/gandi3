/**
 * 打包运行时与预编译沙箱之间的官方扩展服务资源约定。
 *
 * 普通导出作品的运行时直接使用构建时编进去的官方扩展服务地址；预编译沙箱
 * 不允许联网，所以打包器在预编译前把配置好的服务脚本抓下来，作为运行时
 * 额外文件带进包里，再在加载作品前换成本地的 blob URL。两条路径读的是同一份
 * 构建配置，这里只负责资源路径和清单格式。
 */
export const OFFICIAL_EXTENSION_SERVICE_PREFIX = 'extension-services/official/';

export const OFFICIAL_EXTENSION_SERVICE_MANIFEST_PATH = `${OFFICIAL_EXTENSION_SERVICE_PREFIX}manifest.json`;

export interface OfficialExtensionServiceResourceEntry {
    url: string;
    path: string;
}

export interface OfficialExtensionServiceResourceManifest {
    version: 1;
    services: OfficialExtensionServiceResourceEntry[];
}

export const officialExtensionServiceResourcePath = (index: number): string =>
    `${OFFICIAL_EXTENSION_SERVICE_PREFIX}service-${index}.js`;

export const isOfficialExtensionServiceResourcePath = (value: unknown): value is string =>
    typeof value === 'string' &&
    value.startsWith(OFFICIAL_EXTENSION_SERVICE_PREFIX) &&
    !value.slice(OFFICIAL_EXTENSION_SERVICE_PREFIX.length).includes('/') &&
    value.endsWith('.js') &&
    !value.includes('..') &&
    !value.includes('\\');
