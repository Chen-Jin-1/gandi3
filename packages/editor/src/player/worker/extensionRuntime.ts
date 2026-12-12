import {policyFor, type ExtensionContext, type ExtensionResponse} from '../extensionPolicy';
import type {Send} from './protocol';
import type {PlayerHandle} from '../types';

type Runtime = PlayerHandle['vm']['runtime'];

interface OnlineExtension {
    cloudDB?: Record<string, (...args: unknown[]) => Promise<unknown>>;
    _batchSetValuesToUser?: {cancel(): void};
    disconnectRoomAndWait?(): Promise<void>;
}

export const extensionRuntime = async (runtime: Runtime, id: string, send: Send) => {
    const policy = policyFor(id);
    if (!policy) return undefined;
    const {port1, port2} = new MessageChannel();
    const pending = new Map<number, (ok: boolean, result?: unknown) => void>();
    let serial = 0;
    const call = (method: string) => (...args: unknown[]): Promise<unknown> => new Promise((resolve, reject) => {
        if (pending.size >= 32) throw new Error('Too many pending extension operations');
        const request = ++serial;
        const timer = setTimeout(() => pending.get(request)?.(false), 30000);
        pending.set(request, (ok, result) => {
            clearTimeout(timer);
            pending.delete(request);
            if (ok) resolve(result);
            else reject(new Error('Extension operation failed: ' + method));
        });
        try {
            port1.postMessage({request, method, args});
        } catch {
            pending.get(request)?.(false);
        }
    });
    let instance: OnlineExtension | undefined;
    let context: ExtensionContext = {project: null, user: null, hosts: {}, methods: [], services: []};
    let connected = false;
    const clearSession = () => {
        if (id === 'CCWData') instance?._batchSetValuesToUser?.cancel();
        if (id === 'CCWMMO') void instance?.disconnectRoomAndWait?.().catch(() => {});
    };
    const ready = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Extension host timeout: ' + id)), 15000);
        port1.onmessage = ({data}: MessageEvent<ExtensionResponse>) => {
            if (data.type === 'result') {
                pending.get(data.request)?.(data.ok, data.result);
                return;
            }
            clearTimeout(timer);
            if (data.type === 'unavailable') {
                if (connected) {
                    context = {project: null, user: null, hosts: {}, methods: [], services: []};
                    clearSession();
                    runtime.emit('CCWAPI_CHANGED');
                } else {
                    reject(new Error('Extension context unavailable: ' + id));
                }
                return;
            }
            const previous = context;
            context = data.context;
            if (!connected) {
                connected = true;
                resolve();
                return;
            }
            const changed = previous.project !== context.project || previous.user?.userId !== context.user?.userId;
            if (changed) clearSession();
            if (changed || previous.user?.userName !== context.user?.userName) {
                runtime.emit('CCWAPI_CHANGED');
            }
        };
    });
    send({type: 'extension', id, port: port2});
    await ready;
    const bind = (names: string[]) => Object.fromEntries(names.map(name => [name, call(name)]));
    const services = () => {
        const methods = bind(context.services);
        if (id === 'GandiEconomy' && methods.showSmartContractInjectionModal) {
            const show = methods.showSmartContractInjectionModal;
            methods.showSmartContractInjectionModal = async input => {
                const options = input as {
                    smartContractId: string; onConfirm(value: unknown): void; onCancel(): void;
                };
                const value = await show(options.smartContractId).catch(() => null);
                if (value == null) options.onCancel();
                else options.onConfirm(value);
            };
        }
        return methods;
    };
    const api = Object.freeze({
        ...(policy.project && {getProjectUUID: () => context.project}),
        ...(policy.identity && {
            getUserInfo: async () => context.user ? {...context.user} :
                (id === 'CCWMMO' || id === 'CCWData') ? {userId: 'not_found', userName: 'guest'} : null,
            isLogin: () => Boolean(context.user)
        }),
        ...bind(context.methods),
        getOnlineExtensionsConfig: () => ({
            // CCWData only initializes its caches if a host is present. The
            // adapter below routes its three operations to the document.
            hosts: id === 'CCWData' ? {cloudDBHost: 'ccwdata:host'} : {...context.hosts},
            ...(policy.services && id !== 'CCWData' && {[id]: {api: services()}})
        })
    });
    // The VM and Scratch.runtime keep their original unprivileged runtime.
    const scoped = new Proxy(runtime, {
        get(target, key) {
            if (key === 'ccwAPI') return api;
            return Reflect.get(target, key, target);
        }
    });
    const construct = (Extension: new (runtime: Runtime) => OnlineExtension) => {
        instance = new Extension(scoped);
        if (id === 'CCWData') {
            if (!instance.cloudDB) throw new Error('Unsupported cloud data extension version');
            instance.cloudDB = bind(['get', 'getList', 'set']);
        }
        return instance;
    };
    return {construct, services};
};
