/*
 * SPDX-License-Identifier: MIT
 * Gandi3 Music Editor Plus project files: saved as Gandi JSON files so they
 * travel with the work file instead of living in a browser-only store.
 */
export const PROJECT_PREFIX = 'GME+·'; // @i18n-ignore

export type ProjectFileLike = {id?: string; kind: string; name: string};

const isObject = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
const isString = (value: unknown): boolean => typeof value === 'string';
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const all = (value: unknown, check: (item: unknown) => boolean): boolean =>
    Array.isArray(value) && value.every(check);
const optionalArray = (value: unknown, check: (item: unknown) => boolean): boolean =>
    value === undefined || all(value, check);
const hasNumbers = (value: unknown, ...fields: string[]): boolean =>
    isObject(value) && fields.every(field => isNumber(value[field]));
const isFx = (value: unknown): boolean =>
    isObject(value) && isString(value.type) && isObject(value.params);

const isTrack = (track: unknown): boolean => isObject(track)
    && ['id', 'name', 'color', 'inst'].every(field => isString(track[field]))
    && hasNumbers(track, 'vol', 'pan', 'send') && hasNumbers(track.eq, 'low', 'mid', 'high')
    && all(track.fx, isFx)
    && all(track.notes, note => isObject(note) && isString(note.id) && hasNumbers(note, 'pitch', 'start', 'dur', 'vel'))
    && optionalArray(track.automation, lane => isObject(lane) && isString(lane.target)
        && all(lane.points, point => hasNumbers(point, 'beat', 'value')))
    && optionalArray(track.audio, clip => isObject(clip) && isString(clip.id) && isString(clip.sampleId)
        && hasNumbers(clip, 'start', 'dur', 'offset', 'gain') && optionalArray(clip.peaks, isNumber))
    && optionalArray(track.clipRegions, region => isObject(region) && isString(region.id) && hasNumbers(region, 'start', 'end'))
    && optionalArray(track.clipLoops, loop => hasNumbers(loop, 'start', 'baseStart', 'baseEnd', 'end'))
    && optionalArray(track.clipCuts, isNumber) && optionalArray(track.ccLinks, isObject)
    && optionalArray(track.drumPads, isNumber)
    && (track.drumSamples === undefined || (isObject(track.drumSamples) && Object.values(track.drumSamples).every(isString)));

/** Unwrap exports and check the shape before handing it to the live Workshop. Do not normalize valid data. */
export const parseProjectPayload = (json: string): Record<string, unknown> => {
    const data: unknown = JSON.parse(json);
    const project = isObject(data) && 'project' in data ? data.project : data;
    if (!isObject(project) || !isString(project.title) || !isString(project.author)
        || ![project.bpm, project.bars, project.beatsPerBar].every(value => isNumber(value) && value > 0)
        || !isObject(project.key) || !isNumber(project.key.root) || !isString(project.key.mode)
        || !isObject(project.master) || !hasNumbers(project.master, 'vol', 'pan') || !all(project.master.fx, isFx)
        || !optionalArray(project.viz, isObject) || !all(project.tracks, isTrack)) {
        throw new Error('Invalid Plus project structure');
    }
    return project;
};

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
