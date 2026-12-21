import {invoke} from '@tauri-apps/api/core';
import {confirm, save, type SaveDialogOptions} from '@tauri-apps/plugin-dialog';
import {t} from '@/i18n';

/** A failed destination never consumes the build. Only a successful save or cancellation does. */
export async function saveNativeOutput(
    token: string, options: SaveDialogOptions, signal: AbortSignal
): Promise<string | null> {
    while (!signal.aborted) {
        let dest: string | null;
        try {
            dest = await save(options);
            if (!dest || signal.aborted) break;
            await invoke('packager_native_take', {token, dest});
            return dest;
        } catch (cause) {
            if (signal.aborted) break;
            const reason = cause instanceof Error ? cause.message : String(cause);
            const retry = await confirm(`${reason}\n\n${t('已保留构建产物，可以换个位置保存，无需重新打包。')}`, {
                title: t('保存失败'), kind: 'warning',
                okLabel: t('重新选择保存位置'), cancelLabel: t('放弃保存')
            });
            if (!retry) break;
        }
    }
    await invoke('packager_native_take', {token, dest: null});
    return null;
}
