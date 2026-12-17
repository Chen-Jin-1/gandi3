/**
 * 官方扩展服务地址的解析规则，编辑器和打包运行时共用。
 *
 * 只收 http(s) 的绝对地址，或以 / 开头的站内路径；别的一律当没填。
 * 输入是 `VITE_GANDI_EXTENSION_SERVICES` 那种逗号分隔的字符串，空表示没有配置。
 */
const envValue = (value: string | undefined): string => (value ?? '').trim();

const httpUrl = (raw: string): string => {
    if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
    try {
        const url = new URL(raw);
        return url.protocol === 'http:' || url.protocol === 'https:' ? raw : '';
    } catch {
        return '';
    }
};

export const parseExtensionServiceURLs = (value: string | undefined): string[] =>
    envValue(value).split(',').map(s => s.trim()).filter(Boolean).map(httpUrl).filter(Boolean);
