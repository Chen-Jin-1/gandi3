/**
 * 顶栏偏好（gandi3.barPrefs）里和「插件条目」有关的纯函数：不碰 localStorage、不碰 React，
 * 单测（src/plugins/__tests__/run.mjs）直接拿它跑。
 *
 * 插件注册的面板可以进顶栏开关条（`registerPanelWith(..., {barEntry: true})`），条目 id 就是那块面板的
 * dock id：`plugin:<插件 id>/<面板 id>`。它们和内置条目放在同一组三个名单里，区别只有一条：
 * **插件不在场时，名单里它的 id 原样留着**（不画、不报错），插件装回来（下次打开编辑器、热重载、
 * 卸了又装）就回到原来那一层的原来那个位置。读存档时把它当垃圾滤掉的话，每次开编辑器插件
 * 还没装上那一瞬间就会把用户排好的位置冲掉。
 */

/** 插件条目的 id。 */
export type PluginBarEntry = `plugin:${string}`;

export type BarTierName = 'pinned' | 'drawer' | 'hidden';

export interface BarPrefsLists<E extends string> {
    pinned: E[];
    drawer: E[];
    hidden: E[];
}

/** 一个插件条目和它的出厂位置建议。 */
export interface PluginBarSeed {
    entry: PluginBarEntry;
    /** 插件建议默认摆在顶栏上；用户的偏好里已经有它时不管这一条。 */
    pinned?: boolean;
}

/** `plugin:<插件>/<面板>`，两段都不空。 */
export const isPluginBarEntry = (x: unknown): x is PluginBarEntry => {
    if (typeof x !== 'string' || !x.startsWith('plugin:')) {
        return false;
    }
    const cut = x.indexOf('/', 'plugin:'.length);
    return cut > 'plugin:'.length && cut < x.length - 1;
};

/**
 * 存档里的一个名单 → 认得的条目。
 *
 * 内置条目只留名册里还有的（删掉的面板丢掉）；插件条目一律留着（见文件头）。
 * 重复的只留第一个，不是字符串的丢掉。
 */
export const keepKnownEntries = <E extends string>(raw: unknown, known: readonly string[],
    retired: readonly string[] = []): E[] => {
    if (!Array.isArray(raw)) {
        return [];
    }
    const out: E[] = [];
    for (const x of raw) {
        if (typeof x !== 'string' || retired.includes(x) || out.includes(x as E)) {
            continue;
        }
        if (known.includes(x) || isPluginBarEntry(x)) {
            out.push(x as E);
        }
    }
    return out;
};

/**
 * 把这一刻装着的插件条目并进偏好：已经在某个名单里的（哪怕是上次留下的）不动；没见过的
 * 放进抽屉末尾，插件建议置顶的放进顶栏（扩展库那一格之前 —— 扩展库永远排在那一排的最后）。
 *
 * 没有新条目时**原样返回同一个对象**，调用方据此判断要不要存、要不要通知。
 */
export const mergePluginEntries = <E extends string>(prefs: BarPrefsLists<E>,
    seeds: readonly PluginBarSeed[]): BarPrefsLists<E> => {
    const placed = new Set<string>([...prefs.pinned, ...prefs.drawer, ...prefs.hidden]);
    const fresh = seeds.filter((s, i) => isPluginBarEntry(s.entry) && !placed.has(s.entry) &&
        seeds.findIndex(o => o.entry === s.entry) === i);
    if (fresh.length === 0) {
        return prefs;
    }
    const pinned = [...prefs.pinned];
    const drawer = [...prefs.drawer];
    for (const seed of fresh) {
        if (seed.pinned) {
            const ext = pinned.indexOf('extensions' as E);
            pinned.splice(ext >= 0 ? ext : pinned.length, 0, seed.entry as E);
        } else {
            drawer.push(seed.entry as E);
        }
    }
    return {pinned, drawer, hidden: [...prefs.hidden]};
};

/**
 * 界面上「第几个空当」换成名单里的下标。
 *
 * 界面只画看得见的条目（装着的插件、此刻该显示的内置条目），名单里还夹着看不见的（不在场的
 * 插件留下的 id、内置积木栏模式下的「积木栏」）。拖到「看得见的第 at 个之前」，就插在名单里
 * 那一个之前；落在末尾就插在名单末尾（`stopAt` 给了就插在它之前，用于顶栏把扩展库留在最后）。
 *
 * @param list 名单（可能含正拖着的那个；先摘掉再算）。
 * @param entry 正在放的那个。
 * @param at 看得见的条目里的第几个空当。
 * @param visible 这个条目此刻画不画。
 * @param stopAt 末尾时插在它之前（不在名单里就是真的末尾）。
 */
export const visibleSlotToIndex = <E extends string>(list: readonly E[], entry: E, at: number,
    visible: (x: E) => boolean, stopAt?: E): number => {
    const rest = list.filter(x => x !== entry);
    const shown = rest.filter(x => visible(x) && x !== stopAt);
    const before = shown[Math.max(0, at)];
    if (before !== undefined) {
        return rest.indexOf(before);
    }
    const stop = stopAt === undefined ? -1 : rest.indexOf(stopAt);
    return stop >= 0 ? stop : rest.length;
};
