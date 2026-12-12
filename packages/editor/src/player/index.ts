/*
 * 播放器入口：别的网站在自己的页面里放一个只播放的舞台（作品详情页、首页）。
 *
 *   const {mountReleasePlayer} = await import('https://站点/static/gandi3/gandi3-player.js');
 *   const player = await mountReleasePlayer(document.getElementById('stage'), {assetHost});
 *   await player.load(sb3Bytes);
 *   button.onclick = () => player.controls.start();
 *
 * 只有舞台、监视器、提问框：控制条、开始按钮、封面、全屏由宿主画。和编辑器一样，静态文件
 * 的位置要在其余模块求值之前定下来，所以本体走动态 import（见 embed/index.ts）。
 */
import {setAssetBase} from '@/embed/assetBase';
import {selectEntry, setPlayerBridge, type GandiClientBridge} from '@/client/mode';
import type {PlayerHandle} from './mount';

import type {MountPlayerOptions, MountReleaseOptions, ReleasePlayer} from '@/embed/types';

export type {PlayerHandle, PlayerEvent, ReleaseControls, ReleaseEvents, ReleasePlayer} from './types';
export type {MountPlayerOptions, MountReleaseOptions} from '@/embed/types';

let attached = false;

const mount = async <T extends PlayerHandle | ReleasePlayer>(
    options: MountPlayerOptions,
    entry: 'player' | 'release',
    start: () => Promise<T>
): Promise<T> => {
    if (attached) throw new Error('Gandi 3 player is already mounted in this document');
    selectEntry(entry);
    attached = true;
    const detach = (): void => {
        if (entry === 'release') setPlayerBridge(null);
        attached = false;
    };
    try {
        // 模块求值时就要读素材地址。先独占挂载位置，避免第二次挂载覆盖正在用的桥。
        setAssetBase(options.assetBase ?? import.meta.url.replace(/[?#].*$/, '').replace(/[^/]*$/, ''));
        const {
            assetHost, extensionServiceURLs, extensionApi, extensionServices, extensionHosts, onExtensionContextChanged
        } = options;
        const bridge = {
            assetHost, extensionServiceURLs, extensionApi, extensionServices, extensionHosts, onExtensionContextChanged
        };
        if (entry === 'release') {
            const release = options as MountReleaseOptions;
            setPlayerBridge(release.execution === 'compatibility' ? bridge : {assetHost});
        } else {
            (window as Window & {GandiEditorHost?: GandiClientBridge}).GandiEditorHost = bridge;
        }
        const player = await start();
        const destroy = player.destroy;
        let detached = false;
        player.destroy = () => {
            if (detached) return;
            detached = true;
            try { destroy(); } finally { detach(); }
        };
        return player;
    } catch (error) {
        detach();
        throw error;
    }
};

/**
 * 把播放器挂进 el，舞台按作品比例撑满 el（宿主给 el 尺寸）。一个文档只能挂一次，换作品用 load。
 */
export const mountPlayer = (el: HTMLElement, options: MountPlayerOptions = {}): Promise<PlayerHandle> =>
    mount(options, 'player', async () => (await import('./mount')).startPlayer(el));

export const mountReleasePlayer = (el: HTMLElement, options: MountReleaseOptions = {}): Promise<ReleasePlayer> =>
    mount(options, 'release', async () => {
        if (options.execution === 'compatibility') return (await import('./mount')).startReleasePlayer(el, options);
        return (await import('./isolated')).startIsolatedPlayer(el, options);
    });
