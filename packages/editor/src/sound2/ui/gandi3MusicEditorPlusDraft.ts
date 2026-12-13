/*
 * SPDX-License-Identifier: MIT
 * Plus 的会话草稿：按“角色 + 当前乐曲”分开，标签切换/返回列表时不丢。
 */
export type PlusDraft = {json: string; fileId: string | null};

const drafts = new Map<string, PlusDraft>();
const skipCache = new Set<string>();
let draftSequence = 0;

/** Only use the persisted VM sound item ID, never the sound bank's playback ID. */
export const plusSoundSessionKey = (targetId?: string | null, soundItemId?: string | null): string =>
    targetId ? (soundItemId ? `sound:${targetId}:${soundItemId}` : `target:${targetId}`) : 'default';

export const newPlusDraftKey = (targetId?: string | null): string =>
    `draft:${targetId || ''}:${++draftSequence}`;

const keyOf = (key?: string | null): string => key || 'default';

export const loadPlusDraft = (key?: string | null): PlusDraft | undefined => {
    const id = keyOf(key);
    // 新建 Plus 后的第一次挂载：跳过缓存标记，从空白开始。
    skipCache.delete(id);
    return drafts.get(id);
};

export const savePlusDraft = (key: string | null | undefined, draft: PlusDraft): void => {
    drafts.set(keyOf(key), draft);
};

export const shouldSkipPlusCache = (key?: string | null): boolean => {
    const id = keyOf(key);
    if (!skipCache.has(id)) return false;
    skipCache.delete(id);
    return true;
};

export const hasPlusDraft = (key?: string | null): boolean => drafts.has(keyOf(key));

export const resetPlusDraft = (key?: string | null): void => {
    const id = keyOf(key);
    drafts.delete(id);
    skipCache.add(id);
};
