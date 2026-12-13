/*
 * SPDX-License-Identifier: MIT
 * Gandi3 Music Editor Plus project files: saved as Gandi JSON files so they
 * travel with the work file instead of living in a browser-only store.
 */
export const PROJECT_PREFIX = 'GME+·'; // @i18n-ignore

export type ProjectFileLike = {id?: string; kind: string; name: string};

const ILLEGAL_FILENAME = /[\\/:*?"<>|\u0000-\u001f]/g; // @i18n-ignore

/** 文件名不能用标题原样拼：斜杠、冒号、控制字符会被宿主拒绝或生成错误路径。 */
export const safeFileTitle = (title: string): string => {
    const cleaned = String(title || '')
        .replace(ILLEGAL_FILENAME, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/[. ]+$/g, '')
        .slice(0, 60);
    return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : '未命名工程'; // @i18n-ignore
};

export const projectFileName = (title: string): string =>
    PROJECT_PREFIX + safeFileTitle(title);

export const isProjectFile = (file: ProjectFileLike): boolean =>
    file.kind === 'Json' && file.name.startsWith(PROJECT_PREFIX);

export const projectTitleOf = (file: ProjectFileLike): string =>
    file.name.slice(PROJECT_PREFIX.length) || file.name;

/** 保存时只复用“打开过的那一份”，不按名字猜。 */
export const reuseProjectFile = (
    files: ProjectFileLike[], currentId: string | null
): (ProjectFileLike & {id: string}) | null => {
    if (!currentId) return null;
    const found = files.find(file => file.id === currentId && isProjectFile(file));
    return found && found.id ? found as ProjectFileLike & {id: string} : null;
};

/** 新建工程时取一个不冲突的名字；绝不覆盖同名文件。 */
export const uniqueProjectName = (title: string, files: ProjectFileLike[]): string => {
    const base = projectFileName(title);
    if (!files.some(file => file.kind === 'Json' && file.name === base)) return base;
    for (let index = 2; index < 999; index += 1) {
        const name = `${base} ${index}`;
        if (!files.some(file => file.kind === 'Json' && file.name === name)) return name;
    }
    return `${base} ${Date.now()}`;
};

export type ExportRange = {from: number; to: number};

/** 勾了“只导出循环区”就用 loop，否则整首；非法值回退到整首。 */
export const exportRangeFor = (
    onlyLoop: boolean,
    loop: {on?: boolean; start?: number; end?: number} | null | undefined,
    totalBeats: number
): ExportRange => {
    const total = Number.isFinite(totalBeats) ? Math.max(0, totalBeats) : 0;
    if (!onlyLoop || !loop || !loop.on) return {from: 0, to: total};
    const start = Number(loop.start);
    const end = Number(loop.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
        return {from: 0, to: total};
    }
    return {from: Math.max(0, start), to: Math.min(total, end)};
};
