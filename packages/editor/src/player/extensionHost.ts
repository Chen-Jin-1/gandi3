import type {MountReleaseOptions} from '@/embed/types';
import {policyFor, type ExtensionContext, type ExtensionRequest, type ExtensionResponse} from './extensionPolicy';

type Handler = (...args: unknown[]) => unknown;

const pickUser = (value: unknown, community: boolean): ExtensionContext['user'] => {
    if (!value || typeof value !== 'object') return null;
    const user = value as Record<string, unknown>;
    if (typeof user.userId !== 'string' && typeof user.userId !== 'number') return null;
    const profile: Record<string, string | number> = {};
    if (community) {
        for (const key of ['avatar', 'uuid', 'constellation', 'following', 'followers', 'liked', 'gender']) {
            const field = user[key];
            if (typeof field === 'string') profile[key] = field.slice(0, 2048);
            if (typeof field === 'number' && Number.isFinite(field)) profile[key] = field;
        }
    }
    return {
        userId: String(user.userId).slice(0, 128),
        userName: String(user.userName ?? '').slice(0, 256),
        ...profile
    };
};

const scalar = (value: unknown, limit = 65536): boolean =>
    (typeof value === 'string' && value.length <= limit) || Number.isFinite(value);

const validMap = (value: unknown): boolean => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const entries = Object.entries(value);
    return entries.length <= 1024 && entries.every(([key, item]) =>
        key.length <= 512 && !['__proto__', 'constructor', 'prototype'].includes(key) &&
        (typeof item === 'boolean' || scalar(item))) && JSON.stringify(value).length <= 1048576;
};

// Rebuild the body here. Only reads can target a linked project. The server
// checks the access grant using the current project as the access key.
const cloudBody = (method: string, value: unknown, context: ExtensionContext) => {
    if (!context.project || !value || typeof value !== 'object') throw new Error('Missing cloud context');
    const {DBType, primaryKey, secondaryKey, secondaryKeys, filterKeys = [], value: data} =
        value as Record<string, unknown>;
    const user = DBType === 'user';
    if ((!user && DBType !== 'project') || typeof primaryKey !== 'string' || !primaryKey ||
        primaryKey.length > 128 || primaryKey.endsWith('-u')) throw new Error('Invalid database');
    if (user && (!context.user || secondaryKey !== context.user.userId)) throw new Error('Invalid user');
    const key = user ? primaryKey + '-u' : primaryKey;
    const keys = (list: unknown): boolean => Array.isArray(list) && list.length <= 1024 &&
        list.every(item => typeof item === 'string' && item.length <= 512);
    if (method === 'getList' && !user && keys(secondaryKeys)) {
        return {accessKey: context.project, primaryKey: key, secondaryKeys, filterKeys: []};
    }
    if (typeof secondaryKey !== 'string' || secondaryKey.length > 512) throw new Error('Invalid cloud key');
    if (method === 'get' && keys(filterKeys)) {
        return {accessKey: context.project, primaryKey: key, secondaryKey, filterKeys};
    }
    if (method !== 'set' || primaryKey !== context.project || !validMap(data)) throw new Error('Invalid cloud write');
    return {primaryKey: key, secondaryKey, value: data};
};

const validArgs = (id: string, method: string, args: unknown[]): boolean => {
    if (!Array.isArray(args) || args.length > 4) return false;
    if (method === 'sendPlayEventCode') {
        const [codes, event] = args;
        const {code, data} = (event ?? {}) as Record<string, unknown>;
        return args.length === 2 && Array.isArray(codes) && codes.length === 2 && codes[1] === 1 &&
            codes[0] === (id === 'CCWMMO' ? 8590983174 : 8592293917) &&
            scalar(code, 128) && scalar(data, 8192) && Object.keys(event as object).length === 2;
    }
    if (method === 'preActionInterceptor') return args.length === 0;
    if (id === 'GandiMedia') return args.length === 0;
    if (id === 'CCWData') return args.length === 1;
    if (method === 'requestExecuteSmartContract') {
        return args.length === 4 && args.slice(0, 3).every(arg => scalar(arg, 256)) && validMap(args[3]);
    }
    if (method === 'showSmartContractInjectionModal') return args.length === 1 && scalar(args[0], 256);
    if (method === 'redirect') {
        return args.length === 1 && typeof args[0] === 'string' && /^https?:\/\//i.test(args[0]);
    }
    if (method === 'insertLeaderboard') {
        return args.length === 3 && typeof args[0] === 'string' && args[0].length <= 256 &&
            Number.isFinite(args[1]) && typeof args[2] === 'string' && args[2].length <= 65536;
    }
    return args.every(arg => arg == null || typeof arg === 'boolean' ||
        (typeof arg === 'number' && Number.isFinite(arg)) || (typeof arg === 'string' && arg.length <= 65536));
};

export const extensionHost = (options: MountReleaseOptions, signal: AbortSignal) => {
    const active = new Map<string, () => Promise<void>>();
    // A download can finish after the host has already selected a new work.
    const project = options.extensionApi?.getProjectUUID?.() ?? null;
    const currentProject = () => (options.extensionApi?.getProjectUUID?.() ?? null) === project;
    const refresh = (): void => {
        for (const update of active.values()) void update();
    };
    const detach = options.onExtensionContextChanged?.(refresh);
    signal.addEventListener('abort', () => {
        active.clear();
        detach?.();
    });
    const attach = (id: string, port: MessagePort): void => {
        const policy = policyFor(id);
        if (!policy || active.has(id) || signal.aborted) {
            port.close();
            return;
        }
        const respond = (message: ExtensionResponse): void => {
            if (!signal.aborted) port.postMessage(message);
        };
        let requests = new AbortController();
        signal.addEventListener('abort', () => {
            requests.abort();
            port.close();
        });
        const handlers = new Map<string, Handler>();
        let context: ExtensionContext;
        let revision = 0;
        const update = async (): Promise<void> => {
            const current = ++revision;
            requests.abort();
            requests = new AbortController();
            handlers.clear();
            try {
                const api = options.extensionApi;
                const allHosts = policy.hosts ? options.extensionHosts?.() : undefined;
                const hosts: Record<string, string> = {};
                for (const name of policy.hosts ?? []) {
                    const raw = allHosts?.[name];
                    if (typeof raw !== 'string' || !raw) continue;
                    const url = new URL(raw, location.href);
                    if (url.username || url.password || !['https:', 'wss:', 'http:', 'ws:'].includes(url.protocol)) continue;
                    if (location.protocol === 'https:' && !['https:', 'wss:'].includes(url.protocol)) continue;
                    if (url.search || url.hash) continue;
                    hosts[name] = url.href.replace(/\/$/, '');
                }
                if (!currentProject()) throw new Error('Project changed');
                const user = policy.identity ? await api?.getUserInfo?.(false) : null;
                if (current !== revision || signal.aborted) return;
                const section = policy.services ? options.extensionServices?.()?.[id] as {api?: Record<string, Handler>} : undefined;
                const bind = (names: string[] = [], source?: Record<string, Handler>): string[] =>
                    names.filter(name => {
                        if (!source || !Object.prototype.hasOwnProperty.call(source, name) || typeof source[name] !== 'function') return false;
                        handlers.set(name, source[name].bind(source));
                        return true;
                    });
                context = {
                    project: policy.project && typeof project === 'string' ? project : null,
                    user: pickUser(user, id === 'community'), hosts,
                    methods: bind(policy.methods, api), services: bind(policy.services, section?.api)
                };
                respond({type: 'context', context});
            } catch {
                if (current === revision) respond({type: 'unavailable'});
            }
        };
        active.set(id, update);
        let last = 0;
        let pending = 0;
        port.onmessage = async ({data}: MessageEvent<ExtensionRequest>) => {
            if (signal.aborted || !Number.isSafeInteger(data?.request) || data.request <= last) return;
            const {request, method, args} = data;
            last = request;
            const call = handlers.get(method);
            if (!call || pending >= 32 || !validArgs(id, method, args)) {
                respond({type: 'result', request, ok: false});
                return;
            }
            pending++;
            const version = revision;
            try {
                if (!currentProject()) throw new Error('Project changed');
                let result: unknown;
                if (id === 'CCWData' && context.services.includes(method)) {
                    const body = cloudBody(method, args[0], context);
                    result = await call(body, requests.signal);
                } else if (method === 'showSmartContractInjectionModal') {
                    result = await new Promise(resolve => call({
                        smartContractId: args[0], onConfirm: resolve, onCancel: () => resolve(null)
                    }));
                } else {
                    result = await call(...args);
                }
                if (version !== revision || !currentProject()) throw new Error('Context changed');
                const discard = method === 'sendPlayEventCode' || method === 'preActionInterceptor' || method === 'set';
                respond({type: 'result', request, ok: true, result: discard ? undefined : result});
            } catch {
                respond({type: 'result', request, ok: false});
            } finally {
                pending--;
            }
        };
        void update();
    };
    return {attach, refresh};
};
