import {parseExtensionServiceURLs} from '@/config/extensionServiceURLs';

/**
 * 构建打包运行时（runtime.js / compiler-tool.js）时由 scripts/build-packager-runtime.mjs
 * 通过 Vite define 换成一个 JSON 字符串；值和桌面端编辑器构建读的
 * `VITE_GANDI_EXTENSION_SERVICES` 来自同一个环境变量/同一份 .env。
 */
declare const __GANDI_PACKAGER_EXTENSION_SERVICES_RAW__: string;

export const buildExtensionServiceURLs = (): string[] =>
    parseExtensionServiceURLs(__GANDI_PACKAGER_EXTENSION_SERVICES_RAW__);
