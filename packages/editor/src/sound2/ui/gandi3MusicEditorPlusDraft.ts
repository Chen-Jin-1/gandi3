/*
 * SPDX-License-Identifier: MIT
 * Plus 的会话草稿：按“角色 + 当前乐曲”分开，标签切换/返回列表时不丢。
 */
export type PlusSample = {bytes: ArrayBuffer; name: string};
export type PlusDraft = {json: string; fileId: string | null; samples?: Map<string, PlusSample>};

const drafts = new Map<string, PlusDraft>();
const promotedKeys = new Map<string, string>();
let draftSequence = 0;

const soundKey = (targetId: string, soundItemId: string): string => `sound:${targetId}:${soundItemId}`;

/** A new score keeps the same Workshop key when its host sound gets a stable ID. */
export const bindPlusDraftToSound = (targetId: string, soundItemId: string, draftKey: string): void => {
    promotedKeys.set(soundKey(targetId, soundItemId), draftKey);
};

/** Only use the persisted VM sound item ID, never the sound bank's playback ID. */
export const plusSoundSessionKey = (targetId?: string | null, soundItemId?: string | null): string => {
    if (!targetId) return 'default';
    if (!soundItemId) return `target:${targetId}`;
    const key = soundKey(targetId, soundItemId);
    return promotedKeys.get(key) ?? key;
};

export const newPlusDraftKey = (targetId?: string | null): string =>
    `draft:${targetId || ''}:${++draftSequence}`;

const keyOf = (key?: string | null): string => key || 'default';

export const loadPlusDraft = (key?: string | null): PlusDraft | undefined => drafts.get(keyOf(key));

export const savePlusDraft = (key: string | null | undefined, draft: PlusDraft): void => {
    drafts.set(keyOf(key), draft);
};
