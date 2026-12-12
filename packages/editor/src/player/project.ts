import type {MountReleaseOptions} from '@/embed/types';
import type {PlayerHandle} from './types';

/** 校验和加载用同一份字节。两个期望摘要都由挂载方从可信发布记录提供。 */
export const checkRelease = async (
    input: ArrayBuffer,
    trusted: MountReleaseOptions['trustedRelease'],
    vm: PlayerHandle['vm'],
    signal: AbortSignal
) => {
    const data = trusted ? input.slice(0) : input;
    if (trusted) {
        const digest = await crypto.subtle.digest('SHA-256', data);
        const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
        if (actual !== trusted.projectSha256.toLowerCase()) throw new Error('Project digest mismatch');
    }
    const checkProject = (json: unknown): void => {
        signal.throwIfAborted();
        if (!trusted) return;
        const info = vm.inspectCompiledRelease(json);
        if (!info.isRelease || !info.compatible) throw new Error(info.code || 'Expected a compiled release');
        vm.trustCompiledProgramDigest(trusted.programDigest);
    };
    return {data, checkProject};
};

// 虚拟按键配置是作品数据。宿主和引擎各持一份，只交换布局和按键两张表。
export const controlConfig = (value: unknown): Record<string, unknown> => {
    if (!value || typeof value !== 'object') return {};
    const {configData, keysData} = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    if (Array.isArray(configData)) result.configData = configData;
    if (Array.isArray(keysData)) result.keysData = keysData;
    return JSON.parse(JSON.stringify(result));
};
