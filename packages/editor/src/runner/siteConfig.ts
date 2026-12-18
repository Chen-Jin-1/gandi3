/**
 * 后台舞台（runner.html）跟编辑器用同一份站点配置。
 *
 * 编辑器嵌在别的网站里时，官方扩展服务、素材站这些地址可以由宿主在运行时给（`window.GandiEditorHost`，见
 * config/site.ts）。宿主只挂在编辑器那个页面上，后台舞台是另开的同源 iframe，自己的 window 上没有：
 * 那它读到的就只剩构建时的 VITE_GANDI_*，没配的部署里官方扩展一个都装不上，作品在编辑器舞台上好好的、
 * 在后台舞台上整片编译失败（#831）。
 *
 * 所以在别的模块求值之前（main.ts 第二个 import 就是这里），从父页面抄一份**只读的站点配置**过来。
 * 只抄「这个部署连哪里」和扩展要的服务段，保存、发布、云变量这些宿主操作一概不带：后台舞台不该碰它们。
 */
import type {GandiClientBridge} from '@/client/mode';

type HostWindow = Window & {GandiEditorHost?: GandiClientBridge};

const SITE_KEYS = ['assetHost', 'extensionServiceURLs', 'extensionMarketplace', 'extensionDocsURL',
    'extensionServices', 'extensionHosts'] as const;

const adoptParentSiteConfig = (): void => {
    const self = window as HostWindow;
    if (self.GandiEditorHost || window.parent === window) return;
    let host: GandiClientBridge | undefined;
    try {
        host = (window.parent as HostWindow).GandiEditorHost;
    } catch {
        return; // 不同源（不该发生）：照旧只用构建时的配置
    }
    if (!host) return;
    const config: Partial<GandiClientBridge> = {};
    for (const key of SITE_KEYS) {
        if (host[key] !== undefined) (config as Record<string, unknown>)[key] = host[key];
    }
    self.GandiEditorHost = Object.freeze(config) as GandiClientBridge;
};

adoptParentSiteConfig();
