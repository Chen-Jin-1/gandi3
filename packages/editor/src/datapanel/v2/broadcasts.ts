/**
 * 「广播」页：作品里有哪些广播、谁发谁收，运行时每条发了几次、上次什么时候发的。
 *
 * 名单和收发积木从所有场景的原始角色里扫（和问题面板 lint/index.ts 的口径一样：发送积木只认
 * 菜单里直接选的名字，拼出来的名字数不到）。运行时的次数靠包一层 `runtime.startHats`：广播积木
 * 不管解释执行还是编译过，最后都走这个实例方法。只在这一页开着时包，关掉就还原。
 */
import {engine} from '@/vm/engine';
import {displayName} from '@/vm/displayName';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface BlockAt {
    targetId: string;
    who: string;
    blockId: string;
    sceneName: string | null;
}

export interface Broadcast {
    /** 按大写名字认（Scratch 的广播不分大小写）。 */
    key: string;
    name: string;
    senders: BlockAt[];
    receivers: BlockAt[];
}

const keyOf = (name: string): string => name.toUpperCase();

const literalOf = (block: Any, blocks: Any): string | null => {
    const input = block.inputs?.BROADCAST_INPUT;
    const shadow = input?.block ? blocks[input.block] : null;
    if (!shadow || shadow.opcode !== 'event_broadcast_menu') {
        return null;
    }
    const f = shadow.fields?.BROADCAST_OPTION;
    return f && f.value !== undefined ? String(f.value) : null;
};

export const scanBroadcasts = (): Broadcast[] => {
    const rt = (engine.vm as Any)?.runtime;
    const scenes = rt?.scenes;
    const targets: Any[] = scenes?.allOriginalTargets ? scenes.allOriginalTargets() : (rt?.targets ?? []);
    const map = new Map<string, Broadcast>();
    const ensure = (name: string): Broadcast => {
        const key = keyOf(name);
        let b = map.get(key);
        if (!b) {
            b = {key, name, senders: [], receivers: []};
            map.set(key, b);
        }
        return b;
    };
    for (const target of targets) {
        for (const id of Object.keys(target?.variables ?? {})) {
            const v = target.variables[id];
            if (v?.type === 'broadcast_msg') {
                ensure(String(v.name));
            }
        }
        const blocks = target?.blocks?._blocks;
        if (!blocks) {
            continue;
        }
        let who: string | null = null;
        let sceneName: string | null = null;
        for (const id in blocks) {
            const block = blocks[id];
            const op = block?.opcode;
            if (op !== 'event_broadcast' && op !== 'event_broadcastandwait' && op !== 'event_whenbroadcastreceived') {
                continue;
            }
            if (who === null) {
                who = target.isStage ? '' : displayName(target.sprite?.name ?? '', true);
                try {
                    sceneName = scenes?.isEditing?.(target) === false ? String(scenes.sceneOf?.(target)?.name ?? '') : null;
                } catch {
                    sceneName = null;
                }
            }
            const at: BlockAt = {targetId: target.id, who, blockId: id, sceneName};
            if (op === 'event_whenbroadcastreceived') {
                const f = block.fields?.BROADCAST_OPTION;
                if (f && f.value !== undefined) {
                    ensure(String(f.value)).receivers.push(at);
                }
            } else {
                const name = literalOf(block, blocks);
                if (name !== null) {
                    ensure(name).senders.push(at);
                }
            }
        }
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN', {numeric: true}));
};

/* ---- 运行时次数 ------------------------------------------------------------- */

export interface Fired {
    total: number;
    lastAt: number;
    /** 最近 10 秒每一秒发了几次（环形，按整秒落格）。 */
    perSec: number[];
    secOf: number[];
}

const fired = new Map<string, Fired>();
let unhook: (() => void) | null = null;
let hookUsers = 0;

const record = (name: string): void => {
    const key = keyOf(name);
    let f = fired.get(key);
    if (!f) {
        f = {total: 0, lastAt: 0, perSec: new Array(10).fill(0), secOf: new Array(10).fill(-1)};
        fired.set(key, f);
    }
    const now = performance.now();
    const sec = Math.floor(now / 1000);
    const slot = sec % 10;
    if (f.secOf[slot] !== sec) {
        f.secOf[slot] = sec;
        f.perSec[slot] = 0;
    }
    f.perSec[slot]++;
    f.total++;
    f.lastAt = now;
};

export const startCounting = (): (() => void) => {
    hookUsers++;
    if (!unhook) {
        const rt = (engine.vm as Any)?.runtime;
        if (rt && typeof rt.startHats === 'function') {
            const own = Object.prototype.hasOwnProperty.call(rt, 'startHats') ? rt.startHats : null;
            const original = rt.startHats;
            rt.startHats = function (this: Any, opcode: string, fields: Any, ...rest: Any[]) {
                if (opcode === 'event_whenbroadcastreceived' && fields && fields.BROADCAST_OPTION !== undefined) {
                    record(String(fields.BROADCAST_OPTION));
                }
                return original.call(this, opcode, fields, ...rest);
            };
            unhook = () => {
                if (own) {
                    rt.startHats = own;
                } else {
                    delete rt.startHats;
                }
            };
        }
    }
    return () => {
        hookUsers--;
        if (hookUsers === 0 && unhook) {
            unhook();
            unhook = null;
        }
    };
};

export const firedOf = (key: string): Fired | undefined => fired.get(key);

/** 最近 10 秒一共发了几次。 */
export const recentOf = (f: Fired): number => {
    const sec = Math.floor(performance.now() / 1000);
    let n = 0;
    for (let i = 0; i < 10; i++) {
        if (f.secOf[i] > sec - 10) {
            n += f.perSec[i];
        }
    }
    return n;
};

/** 最近 10 秒每一秒各几次，旧的在前。 */
export const barsOf = (f: Fired | undefined): number[] => {
    const sec = Math.floor(performance.now() / 1000);
    const out: number[] = [];
    for (let s = sec - 9; s <= sec; s++) {
        const slot = ((s % 10) + 10) % 10;
        out.push(f && f.secOf[slot] === s ? f.perSec[slot] : 0);
    }
    return out;
};

export const resetCounts = (): void => fired.clear();

/* ---- 从面板发送时带的参数（#798） ------------------------------------------- */

/*
 * 「原版增强」里的广播积木能带参数（ARG1、ARG2…），收的那头按位置交给「当接收到」上的椭圆。
 * 面板里每条广播记一份要带的值，只在这一次会话里（不进作品）；原版增强关着时不带。
 */
const argValues = new Map<string, string[]>();
const argListeners = new Set<() => void>();

/** 没记过的给同一个空数组：界面用 useSyncExternalStore 读它，每次给新数组会无限重画。 */
const NO_ARGS: string[] = [];

export const argsOf = (key: string): string[] => argValues.get(key) ?? NO_ARGS;

export const setArgs = (key: string, values: string[]): void => {
    if (values.length === 0) {
        argValues.delete(key);
    } else {
        argValues.set(key, values);
    }
    for (const fn of [...argListeners]) {
        fn();
    }
};

export const onArgsChanged = (fn: () => void): (() => void) => {
    argListeners.add(fn);
    return () => {
        argListeners.delete(fn);
    };
};

/** 从面板发一次广播，和「广播」积木一样；原版增强开着时带上这条广播记着的参数。 */
export const sendBroadcast = (name: string): void => {
    const rt = (engine.vm as Any)?.runtime;
    const values = rt?.enhancedBlocks ? argsOf(keyOf(name)) : [];
    // 和积木一样：没带参数时第四个参数是 undefined，走原版那条路（见 VM 的 broadcastValues）
    rt?.startHats?.('event_whenbroadcastreceived', {BROADCAST_OPTION: name}, null, values.length ? values.slice() : undefined);
};
