/// <reference lib="es2021.weakref" />
import type {PlayerHandle} from '../types';
import type {Send} from './protocol';
import {verifiedBytes} from './catalog';

interface Profile {
    file: string;
    digest: string;
    hat: string;
    result: string;
}

// Release pins only. Never use URLs, JavaScript or integrity values supplied by a project.
export const domExtensions = new Map<string, Profile>([
    ['WitCatHTML', {
        file: '0e5c8f7122eb5e856aefc611c9671371.js',
        digest: '37ffcf8370a33c5bf97d1f0b11c98e5b25a5e9a45afb1c1211be6dbf18aa87b9',
        hat: 'hatparam', result: 'returns'
    }],
    ['kukemcWebDev', {
        file: '81e713a458fd56b27dec6618104d0e99.js',
        digest: '2a972f019292e8fab34d073deda0d86897705756211bc11d6afea1e590b16b7d',
        hat: 'onHTMLJSEvent', result: 'returnHTMLJSValue'
    }]
]);

type Runtime = PlayerHandle['vm']['runtime'];
const webProject = (runtime: Runtime) => {
    const stage = runtime.getTargetForStage();
    const blocks = stage?.blocks?._blocks || {};
    const storage = new Set<string>();
    for (const [key, block] of Object.entries(blocks)) {
        if ((block as {opcode: string}).opcode === 'kukemcWebDev_webDevStorageReturn') {
            storage.add(key);
            const input = blocks[key].inputs?.DATA ?? blocks[key].inputs?.VALUE;
            if (input?.block) storage.add(input.block);
            if (input?.shadow) storage.add(input.shadow);
        }
        if ((block as {opcode: string}).opcode === 'kukemcWebDev_webDevStorageHat') storage.add(key);
    }
    return {
        blocks: Object.fromEntries([...storage].map(key => [key, blocks[key]])),
        comments: Object.fromEntries(Object.entries(stage?.comments || {})
            .filter(([key]) => key.startsWith('__kukemc_webdev_project_storage_v1'))
            .map(([key, comment]) => [key, {id: key, text: (comment as {text: string}).text}])),
        json: runtime.getGandiAssetFile?.('webdev.json')?.asset?.data
    };
};

export const installDomExtension = async (vm: PlayerHandle['vm'], id: string, profile: Profile, send: Send) => {
    const bytes = await verifiedBytes(new URL(profile.file, 'https://m.ccw.site/user_projects_assets/'), profile.digest);
    const {port1: port, port2} = new MessageChannel();
    const runtime = vm.runtime;
    const extension: Record<string, unknown> = {};
    const subscriptions = new Set<string>();
    const pending = new Map<number, (value: unknown) => void>();
    const active = new Map<object, number>();
    let serial = 0;
    // DOM nodes, functions and React components never cross the structured-clone boundary.
    class Handle {
        constructor (readonly key: number, readonly label: string) {}
        toString () { return this.label; }
    }
    const releases = typeof FinalizationRegistry === 'function' ?
        new FinalizationRegistry<number>(key => port.postMessage({type: 'release', key})) : null;
    const invoke = (opcode: string, args: Record<string, unknown>, util: {thread: object; stopThisScript(): void}) => {
        if (pending.size >= 1024) return Promise.reject(new Error(id + ' DOM queue full'));
        const request = ++serial;
        const input = Object.entries(args).map(([name, value]) => {
            if (value instanceof Handle) return [name, value.key, true];
            return [name, value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value, false];
        });
        const event = active.get(util.thread);
        const result = new Promise<unknown>((resolve, reject) => {
            const timeout = setTimeout(() => {
                pending.delete(request);
                reject(new Error(id + '.' + opcode + ' timed out'));
            }, 30000);
            pending.set(request, value => {
                clearTimeout(timeout);
                if (value instanceof Error) reject(value);
                else resolve(value);
            });
            try {
                port.postMessage({type: 'call', request, opcode, input, event});
            } catch (error) {
                pending.get(request)?.(error);
            }
        });
        if (opcode === profile.result) util.stopThisScript();
        return result;
    };
    const checkThreads = () => {
        const completed = new Set<number>();
        for (const [thread, event] of active) {
            if (runtime.threads.includes(thread)) continue;
            active.delete(thread);
            completed.add(event);
        }
        for (const event of active.values()) completed.delete(event);
        for (const event of completed) port.postMessage({type: 'finished', event});
        if (!active.size) runtime.off('AFTER_EXECUTE', checkThreads);
    };
    await new Promise<void>((resolve, reject) => {
        let ready = false;
        const timeout = setTimeout(() => reject(new Error(id + ' frame unavailable')), 15000);
        port.onmessage = ({data}) => {
            if (!ready) {
                clearTimeout(timeout);
                if (data.type !== 'ready' || data.info?.id !== id || !Array.isArray(data.info.blocks)) {
                    reject(new Error(id + ': ' + (data.error || 'Invalid DOM extension')));
                    return;
                }
                ready = true;
                for (const event of data.events) subscriptions.add(event);
                extension.getInfo = () => data.info;
                for (const {opcode, blockType} of data.info.blocks) {
                    if (!opcode || !/^[a-zA-Z]\w*$/.test(opcode) || opcode in extension) continue;
                    extension[opcode] = blockType === 'hat' ? () => true : invoke.bind(null, opcode);
                }
                resolve();
            } else if (data.type === 'result') {
                const finish = pending.get(data.request);
                pending.delete(data.request);
                if (data.error) finish?.(new Error(id + ': ' + data.error));
                else if (data.key) {
                    const handle = new Handle(data.key, data.label);
                    releases?.register(handle, data.key);
                    finish?.(handle);
                } else finish?.(data.value);
            } else if (data.type === 'hat' && Number.isSafeInteger(data.event)) {
                const name = data.fields?.TEXT;
                const threads = typeof name === 'string' ? runtime.startHatsWithParams(id + '_' + profile.hat, {
                    fields: {TEXT: name}, parameters: data.parameters
                }) : [];
                if (!threads.length) port.postMessage({type: 'finished', event: data.event});
                else {
                    if (!active.size) runtime.on('AFTER_EXECUTE', checkThreads);
                    for (const thread of threads) active.set(thread, data.event);
                }
            }
        };
        send({type: 'domFrame', id, port: port2});
        port.postMessage({type: 'init', id, bytes, hat: profile.hat}, [bytes]);
    });
    vm.extensionManager.registerExtension(id, extension);
    const resize = () => port.postMessage({type: 'size', width: runtime.stageWidth, height: runtime.stageHeight});
    resize();
    runtime.on('STAGE_SIZE_CHANGED', resize);
    if (subscriptions.has('PROJECT_LOADED')) {
        runtime.on('PROJECT_LOADED', () => port.postMessage({
            type: 'project', storage: id === 'kukemcWebDev' ? webProject(runtime) : undefined
        }));
    }
    for (const name of ['PROJECT_START', 'PROJECT_STOP_ALL']) {
        if (subscriptions.has(name)) runtime.on(name, () => port.postMessage({type: 'event', name}));
    }
};
