import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

// Watch the path rather than an inode: editors commonly save by renaming a temporary file.
export async function uploadAddon({file, kind, watch, request, output, readUtf8, binding}) {
    const filename = path.basename(file);
    const read = () => {
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.size > 4 * 1024 * 1024)
            throw {code:'E_INPUT', message:'Expected a regular JavaScript file up to 4 MiB'};
        return readUtf8(file);
    };
    const send = async (source, pinned) => {
        const args = {action:'upload', filename, kind, source, watched:!!pinned};
        output(await request('dev_addon', args, pinned ? {session:pinned.session} : {}));
    };
    let previous = read();
    await send(previous);
    if (!watch) return;
    const pinned = binding();
    if (!pinned?.session) throw {code:'E_NOT_BOUND', message:'Bind the editor before watching'};
    console.error(`Watching ${file} (Ctrl+C to stop)`);
    let stamp = '';
    for (;;) {
        await delay(350);
        const current = binding();
        if (current?.session !== pinned.session || current.endpoint !== pinned.endpoint || current.generation !== pinned.generation)
            throw {code:'E_PROJECT_CHANGED', message:'Binding changed; restart the watcher'};
        try {
            const stat = fs.statSync(file, {bigint:true});
            const next = `${stat.ino}:${stat.mtimeNs}:${stat.size}`;
            if (stamp === next) continue;
            stamp = next;
            const source = read();
            if (source === previous) continue;
            previous = source;
            await send(source, pinned);
        } catch (error) {
            if (error.code === 'ENOENT') { stamp = ''; continue; }
            if (!['E_INPUT','E_ADDON_LOAD','E_ARGS'].includes(error.code)) throw error;
            console.error(JSON.stringify({code:error.code,message:error.message}));
        }
    }
}
