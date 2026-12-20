import {invoke} from '@tauri-apps/api/core';

const chunkSize = 2 * 1024 * 1024;
const pending = new Map<string, Promise<void>>();

export async function writeFileAtomic(path: string, bytes: Uint8Array): Promise<void> {
    // A slower, older snapshot must not replace a newer save to the same file.
    const previous = pending.get(path);
    const write = previous
        ? previous.catch(() => undefined).then(() => writeChunks(path, bytes))
        : writeChunks(path, bytes);
    pending.set(path, write);
    try {
        await write;
    } finally {
        if (pending.get(path) === write) pending.delete(path);
    }
}

async function writeChunks(path: string, bytes: Uint8Array): Promise<void> {
    const id = await invoke<number>('begin_save', {path, size: bytes.byteLength});
    try {
        // Only a top-level binary body bypasses Tauri's JSON serialization.
        for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
            await invoke('append_save', bytes.subarray(offset, offset + chunkSize), {
                headers: {'x-save-id': String(id)}
            });
        }
        await invoke('finish_save', {id, commit: true});
    } catch (error) {
        await invoke('finish_save', {id, commit: false}).catch(() => undefined);
        throw error;
    }
}
