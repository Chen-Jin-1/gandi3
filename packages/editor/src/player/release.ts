import {checkRelease, controlConfig} from './project';
import type {MountReleaseOptions} from '@/embed/types';
import {ENGINE_EXTENSIONS} from '@/extensions/catalogue';
import type {PlayerHandle, ReleaseControls, ReleaseEvents, ReleasePlayer} from './types';

type Extension = {id: string; url?: string};

/** 校验和加载用同一份字节。两个期望摘要都由挂载方从可信发布记录提供。 */
export const verifyProject = async (
    input: ArrayBuffer,
    trusted: MountReleaseOptions['trustedRelease'],
    vm: PlayerHandle['vm'],
    confirm: MountReleaseOptions['confirmExtensions'],
    signal: AbortSignal
) => {
    const {data, checkProject} = await checkRelease(input, trusted, vm, signal);
    const confirmExtensionsCallBack = async (entries: Extension[]): Promise<void> => {
        signal.throwIfAborted();
        // 引擎包的旧地址已经由 installOwnEngineBundles 换成本版随附的地址。
        const external = entries.filter(({id, url}) =>
            !ENGINE_EXTENSIONS.some(bundle => url ? bundle.extensionURL === url : bundle.id === id)
        );
        if (external.length && await confirm?.(external) !== true) throw new Error('PROJECT_LOAD_CANCELED');
        signal.throwIfAborted();
    };
    return {data, options: {checkProject, confirmExtensionsCallBack, signal}};
};

type Stage = Omit<PlayerHandle, 'on'> & Pick<ReleaseControls, 'on'>;

/** 在播放器内部消费 VM，传出的方法只接受具体的播放操作。 */
export const releaseControls = (stage: Stage): ReleasePlayer => {
    const {vm} = stage;
    let live = true;
    let pendingShot: Promise<string | null> | undefined;
    let generation = 0;
    const keys = new Set<string>();
    const joysticks = new Set<string>();
    const releaseInputs = (): void => {
        for (const key of keys) stage.key(key, false);
        for (const id of joysticks) vm.postIOData('joystick', {id, direction: 0, distance: 0});
        keys.clear();
        joysticks.clear();
    };
    window.addEventListener('blur', releaseInputs);

    const controls: ReleaseControls = {
        kind: 'gandi3-release',
        start() {
            if (live) stage.start();
        },
        stop() {
            if (!live) return;
            releaseInputs();
            stage.stop();
        },
        setPaused(paused) {
            if (live && typeof paused === 'boolean') stage.setPaused(paused);
        },
        isPaused: () => live && stage.isPaused(),
        setMuted(muted) {
            if (live && typeof muted === 'boolean') stage.setMuted(muted);
        },
        key(key, down) {
            if (!live || typeof key !== 'string' || !key || key.length > 64 || typeof down !== 'boolean') return;
            if (down) keys.add(key);
            else keys.delete(key);
            stage.key(key, down);
        },
        joystick(id, direction, distance) {
            if (!live || typeof id !== 'string' || !/^joystick[\w-]{0,32}$/i.test(id) ||
                !Number.isFinite(direction) || Math.abs(direction) > 180 ||
                !Number.isFinite(distance) || distance < 0 || distance > 100) return;
            if (distance) joysticks.add(id);
            else joysticks.delete(id);
            vm.postIOData('joystick', {id, direction, distance});
        },
        getMonitoredKeys: () => live ? vm.getMonitoredKeys() : [],
        getVirtualControlConfig: () => live ? controlConfig(vm.getGandiConfigProperty('virtualControl')) : {},
        setVirtualControlConfig(config) {
            if (live && config && typeof config === 'object') {
                vm.setGandiConfigProperty('virtualControl', controlConfig(config));
            }
        },
        async screenshotAsync() {
            if (!live) return null;
            if (pendingShot) return pendingShot;
            const canvas = vm.renderer?.canvas;
            if (!canvas?.width || !canvas.height) return null;
            const current = generation;
            pendingShot = stage.screenshotAsync(canvas.width, canvas.height, 'png')
                .then(shot => live && current === generation ? shot : null);
            try {
                return await pendingShot;
            } finally {
                if (current === generation) pendingShot = undefined;
            }
        },
        closePanel(panel) {
            if (!live) return;
            if (panel === 'leaderboard') vm.runtime.emit('GANDI_EVENT_CLOSE_LEADERBOARD');
            if (panel === 'achievement') vm.runtime.emit('GANDI_EVENT_CLOSE_ACHIEVEMENT');
        },
        showLog() {
            if (live) vm.runtime.logSystem.show();
        },
        on<K extends keyof ReleaseEvents>(event: K, listener: (data: ReleaseEvents[K]) => void) {
            return live ? stage.on(event, listener) : () => undefined;
        }
    };
    return {
        controls,
        setUsername(username) {
            if (live && typeof username === 'string') vm.postIOData('userData', {username});
        },
        async load(data) {
            if (!live) throw new Error('Player destroyed');
            generation++;
            pendingShot = undefined;
            releaseInputs();
            await stage.load(data);
        },
        destroy() {
            if (!live) return;
            live = false;
            window.removeEventListener('blur', releaseInputs);
            releaseInputs();
            stage.destroy();
        }
    };
};
