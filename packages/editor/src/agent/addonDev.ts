import {useSyncExternalStore} from 'react';
import {engine} from '@/vm/engine';
import {getCollabState} from '@/collab/session';
import {installModule, listPlugins, uninstallPlugin} from '@/plugins/loader';
import {listEntries, listPanels} from '@/plugins/registry';
import {t} from '@/i18n';
import {ask} from '@/ui/ask';
import {bindAddonCommand, importAddon, setRunnerAddon, type AddonRequest, type Upload} from './addonSession';

export const address = '127.0.0.1:17397';
type Kind = 'plugin' | 'extension';
interface Manifest {
    id: string; name: string; types: Kind[]; revision: number; key: string; error: string; protocol: number;
}
interface State {
    enabled: boolean; hot: boolean; found?: Manifest; trusted: boolean; busy: boolean;
    loadedRevision?: number; error?: string; blocks?: number; paused: boolean;
    filename?: string;
}
const preference = (key: string, fallback: boolean) => {
    try { return (localStorage.getItem(`gandi3.addon.${key}`) ?? String(fallback)) === 'true'; }
    catch { return fallback; }
};
let state: State = {enabled: preference('enabled', false), hot: preference('hot', true), trusted: false, busy: false, paused: false};
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const update = (patch: Partial<State>) => {
    state = {...state, ...patch};
    listeners.forEach(fn => fn());
};
export const useAddonDev = () => useSyncExternalStore(subscribe, () => state);
const logs: string[] = [];
function log(message: string) {
    logs.push(`${new Date().toISOString()} ${message.slice(0, 2000)}`);
    if (logs.length > 50) logs.shift();
}
const identity = (m: Manifest) => JSON.stringify([m.key, m.id, m.name, m.types]);
const bytes = (value: string) => Uint8Array.from(atob(value), c => c.charCodeAt(0));
let active: {manifest: Manifest; plugin?: Awaited<ReturnType<typeof importAddon>>; dispose?: () => void;
    extension?: Awaited<ReturnType<typeof importAddon>>; instance?: object; pluginRow?: ReturnType<typeof installModule>} | undefined;
let attempted = 0;
let epoch = 0;
let timer: number | undefined;
let running = false;
let upload: Upload | undefined;
let pending: Upload | undefined;
let uploading = false;
// VM refuses to remove blocks referenced by scripts. Only reclaim our own instance after reconnection.
const retained = new WeakSet<object>();
const request = async (path: string) => {
    const res = await fetch(`http://${address}/${path}`, {cache: 'no-store', credentials: 'omit', redirect: 'error',
        referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(4000)});
    if (!res.ok || Number(res.headers.get('content-length')) > 16 * 1024 * 1024) throw Error(`HTTP ${res.status}`);
    return res.json();
};
function valid(m: Manifest) {
    return m?.protocol === 1 && typeof m.id === 'string' && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(m.id) && !(m.id in Object.prototype) &&
        typeof m.name === 'string' && m.name.length <= 80 && typeof m.key === 'string' && m.key.length === 124 &&
        Number.isSafeInteger(m.revision) && m.revision > 0 && typeof m.error === 'string' && m.error.length <= 2000 &&
        ['plugin', 'extension', 'extension,plugin'].includes(Array.isArray(m.types) ? m.types.join(',') : '') &&
        m.types.every(type => type === 'extension' || type === 'plugin');
}
// Settings reloads and automatic updates have no CLI operation to enforce room permissions.
function checkCollabPermission() {
    const room = getCollabState();
    if (room.joining || (room.room && !room.perms.includes('edit.project'))) {
        throw Object.assign(Error(t('当前无法加载开发模块')), {code:'E_PERM'});
    }
}
function guard(token: number) {
    if (token !== epoch || !running || !state.enabled || !state.trusted || state.paused) throw Error(t('当前无法加载开发模块'));
    checkCollabPermission();
}
function remove() {
    if (!active) return;
    const {manifest: {id}, pluginRow, instance} = active;
    if (pluginRow && listPlugins().includes(pluginRow)) uninstallPlugin(id, false);
    if (instance && engine.vm.runtime.extensionInstances?.[id] === instance) {
        try { engine.vm.extensionManager.deleteExtensionById(id); }
        catch { retained.add(instance); log(t('作品仍在使用此扩展，已停止更新并保留积木。')); }
    }
    setRunnerAddon(undefined);
    active.dispose?.();
    active = undefined;
}
async function load(m: Manifest, token: number) {
    guard(token);
    const {payload, signature} = await request(`bundle/${m.revision}`);
    const key = await crypto.subtle.importKey('spki', bytes(m.key), {name:'ECDSA', namedCurve:'P-256'}, false, ['verify']);
    if (!await crypto.subtle.verify({name:'ECDSA', hash:'SHA-256'}, key, bytes(signature), new TextEncoder().encode(payload))) {
        throw Error(t('本地服务签名无效'));
    }
    const bundle = JSON.parse(payload);
    if (identity(bundle) !== identity(m) || bundle.revision !== m.revision) throw Error(t('本地服务版本已变化'));
    guard(token);
    const extension = m.types.includes('extension') ? await importAddon(bundle.files.extension) : undefined;
    guard(token);
    const plugin = m.types.includes('plugin') ? await importAddon(bundle.files.plugin) : undefined;
    guard(token);
    const instance = extension && new extension.default(engine.vm.runtime);
    install(m, {plugin, extension, instance}, bundle.files.extension, () => guard(token));
}

function install(m: Manifest, modules: Omit<NonNullable<typeof active>, 'manifest' | 'pluginRow'>,
    source: string | undefined, check: () => void, uploaded = false) {
    const {plugin, extension, instance} = modules;
    const {id} = m;
    const manager = engine.vm.extensionManager;
    const info = (instance as {getInfo(): {id:string; blocks:unknown[]}} | undefined)?.getInfo();
    const existing = engine.vm.runtime.extensionInstances?.[id];
    if (instance && (info?.id !== id || !Array.isArray(info.blocks) || manager.isBuiltinExtension(id) ||
        (manager.isExtensionLoaded(id) && !retained.has(existing) && (!existing || existing !== active?.instance)))) {
        throw Error(t('扩展 ID 冲突或积木定义无效'));
    }
    if (plugin && (plugin.default?.id !== id || typeof plugin.default.setup !== 'function' ||
        listPlugins().some(p => p.id === id && p !== active?.pluginRow))) throw Error(t('插件 ID 冲突或入口无效'));
    const url = `devkit:${id}`;
    check();
    let pluginRow;
    try {
        if (plugin) pluginRow = installModule(plugin.default, url, false);
        if (instance) manager.registerExtension(id, instance, !!existing, check);
    } catch (error) {
        if (pluginRow) uninstallPlugin(id, false);
        if (active?.plugin) active.pluginRow = installModule(active.plugin.default, url, false);
        throw error;
    }
    active?.dispose?.();
    active = {manifest:m, extension, instance, plugin, pluginRow, dispose:modules.dispose};
    if (instance && source) setRunnerAddon({id, source, uploaded});
    log(`${id} #${m.revision} OK`);
    update({loadedRevision:m.revision, blocks:info?.blocks.length, error:undefined});
}

const failUpload = (code: string, message: string): never => { throw Object.assign(Error(message), {code}); };

// Support ESM, plugins assigned to window, and the DevKit IIFE output. Never pick an unrelated
// already-installed global when a script exports nothing.
async function importPlugin(source: string) {
    const before = new Map(Object.entries(Object.getOwnPropertyDescriptors(window)).map(([key, desc]) => [key, desc.value]));
    // esbuild may prepend a strict-mode directive to the standalone IIFE.
    const globalName = /^\s*(?:["']use strict["'];\s*)?var (Gandi_[a-zA-Z0-9_]+_plugin)\s*=/.exec(source)?.[1];
    const mod = await importAddon(globalName ? `${source}\nexport default ${globalName}.default;` : source);
    if (mod.default || mod.setup) return mod.default ? mod : {default:mod};
    for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(window))) {
        if (!('value' in desc) || desc.value === before.get(key)) continue;
        const plugin = desc.value?.default ?? desc.value;
        if (typeof plugin?.setup === 'function' && typeof plugin.id === 'string') return {default:plugin};
    }
    throw Error('Expected a plugin object with id and setup(ctx)');
}

async function uploadFile(file: Upload, operation?: AddonRequest) {
    const {kind, filename, source} = file;
    if (!running || !state.enabled) return failUpload('E_ADDON_DISABLED', 'Enable Developer mode in Settings > CLI');
    if (uploading || (state.busy && state.trusted)) return failUpload('E_ADDON_BUSY', 'Another load is in progress');
    if ((active && !upload) || (state.trusted && !upload) || (upload && (upload.filename !== filename || upload.kind !== kind))) {
        return failUpload('E_ADDON_BUSY', 'Unload the current module before switching files or services');
    }
    if (file.watched && !upload) return failUpload('E_ADDON_DISCONNECTED', 'Upload session ended; restart the watcher');
    const token = ++epoch; // invalidate any in-flight discovery request
    const check = () => {
        operation?.check();
        if (token !== epoch || !running || !state.enabled) failUpload('E_ADDON_DISCONNECTED', 'Development session ended');
        checkCollabPermission();
    };
    uploading = true;
    let dispose: (() => void) | undefined;
    window.clearTimeout(timer);
    update({busy:true});
    try {
        check();
        if (!upload) {
            const ok = await ask({title:t('调试 CLI 上传的文件：{file}', {file:filename}),
                body:t('该文件和本次调试期间的同名更新将以编辑器权限运行。断开或切换作品后失效。'),
                okLabel:t('信任并加载'), signal:operation?.signal});
            check();
            if (!ok) return failUpload('E_APPROVAL', 'Upload declined');
        }
        const revision = (upload ? state.found?.revision ?? 0 : 0) + 1;
        if (file.watched && !state.hot && state.found) {
            pending = {kind, filename, source};
            update({found:{...state.found, revision}, error:undefined});
            return {id:state.found.id, revision, loadedRevision:state.loadedRevision, pending:true};
        }
        const modules = kind === 'extension' ? await engine.vm.extensionManager.readDevelopmentExtension(
            () => importAddon(source), check, operation?.signal) : undefined;
        dispose = modules?.dispose;
        check();
        const plugin = kind === 'plugin' ? await importPlugin(source) : undefined;
        check();
        const info = modules ? modules.instance.getInfo() : plugin.default;
        const id = info.id;
        if (typeof id !== 'string' || !/^[\w.-]{1,128}$/.test(id) || id in Object.prototype) throw Error('Invalid module ID');
        if (active && active.manifest.id !== id) throw Error('Module ID changed; unload the previous module first');
        const manifest: Manifest = {id, name:typeof info.name === 'string' ? info.name : id,
            types:[kind], revision, key:'', error:'', protocol:1};
        check();
        install(manifest, {extension:modules?.mod, instance:modules?.instance, plugin, dispose}, source, check, true);
        dispose = undefined;
        upload = {filename, kind, source};
        pending = undefined;
        update({filename, found:manifest, paused:false, trusted:true});
        return {id, kind, filename, revision, loadedRevision:revision, blocks:state.blocks, source:'cli'};
    } catch (error) {
        check();
        if ((error as {code?:string})?.code === 'E_APPROVAL') throw error;
        const message = `${filename}: ${String(error)}`;
        log(message);
        if (upload) update({error:message});
        return failUpload('E_ADDON_LOAD', message);
    } finally {
        dispose?.();
        uploading = false;
        if (token === epoch) update({busy:false});
        schedule();
    }
}

function schedule(delay = 1500) {
    window.clearTimeout(timer);
    if (running && state.enabled && !state.paused && !upload && !uploading) timer = window.setTimeout(() => void refresh(), delay);
}
export async function refresh(force = false) {
    if (!running || !state.enabled || state.paused || state.busy) return;
    if (upload) {
        if (force) {
            const current = upload;
            try { await uploadFile(pending ?? upload); }
            catch (error) {
                if (upload === current && (error as {code?:string})?.code === 'E_PERM') update({error:String(error)});
            }
        }
        return;
    }
    const token = epoch;
    update({busy:true});
    try {
        let found: Manifest;
        try {
            found = await request('manifest');
            if (!valid(found)) throw Error();
        } catch {
            if (token === epoch) update({found:undefined, trusted:false, error:undefined});
            return;
        }
        if (token !== epoch) return;
        if (!state.found || identity(state.found) !== identity(found)) {
            attempted = 0;
            update({found, trusted:false, error:undefined});
            return;
        }
        update({found});
        if (!state.trusted || (!force && (found.revision <= attempted || (!state.hot && attempted > 0)))) return;
        attempted = found.revision;
        if (found.error) throw Error(found.error);
        await load(found, token);
    } catch (error) {
        if (token === epoch) {
            const message = String(error);
            log(message);
            update({error:message});
        }
    } finally {
        if (token === epoch) { update({busy:false}); schedule(); }
    }
}
export function trustAddon(manifest: Manifest) {
    if (upload || uploading || !state.found || identity(manifest) !== identity(state.found) || !state.enabled) return;
    if (active && (active.manifest.id !== manifest.id || active.manifest.types.join() !== manifest.types.join())) remove();
    attempted = 0;
    update({trusted:true, loadedRevision:active?.manifest.revision});
    schedule(0);
}
export function disconnectAddon(paused = true) {
    epoch++;
    upload = undefined;
    pending = undefined;
    logs.length = 0;
    remove();
    attempted = 0;
    update({paused, trusted:false, filename:undefined, found:undefined, loadedRevision:undefined, busy:false, error:undefined, blocks:undefined});
    schedule(0);
}
export function setAddonOption(key: 'enabled' | 'hot', value: boolean) {
    try { localStorage.setItem(`gandi3.addon.${key}`,String(value)); } catch { /* session only */ }
    update({[key]:value});
    if (key === 'enabled') disconnectAddon(false);
    else if (value && pending) void refresh(true);
    else schedule(0);
}
export function startAddonDev() {
    running = true;
    bindAddonCommand(addonCommand);
    schedule(0);
    const reset = () => { disconnectAddon(false); };
    engine.vm.on('PROJECT_LOADING', reset);
    return () => { running = false; bindAddonCommand(); engine.vm.off('PROJECT_LOADING', reset); disconnectAddon(false); };
}

export async function addonCommand(action: string, id?: string, operation?: AddonRequest) {
    if (action === 'upload' && operation?.upload) return uploadFile(operation.upload, operation);
    const m = state.found;
    const status = {enabled:state.enabled, hot:state.hot, trusted:state.trusted, id:m?.id, name:m?.name, types:m?.types,
        source: upload ? 'cli' : m ? 'devkit' : undefined, filename:state.filename,
        revision:m?.revision, loadedRevision:state.loadedRevision, error:state.error, blocks:state.blocks};
    if (action === 'list') return status;
    if (!id || id !== m?.id) throw Error('No matching development module');
    if (action === 'unload') {
        if (!upload) throw Error('Use Settings > CLI to disconnect DevKit');
        disconnectAddon(false);
        return {id, disconnected:true, retained:!!engine.vm.runtime.extensionInstances?.[id]};
    }
    if (action === 'logs') return {id, logs};
    if (action === 'inspect') return {...status, panels:listPanels().filter(p => p.pluginId === id).map(p => p.id)};
    if (!state.trusted) throw Error('Trust the current DevKit session in Settings > CLI first');
    if (action === 'reload') {
        if (state.busy) throw Error('DevKit busy; retry after the current update');
        if (upload) await uploadFile(pending ?? upload, operation);
        else await refresh(true);
    }
    const row = active;
    if (!row || !state.trusted || state.error || row.manifest.id !== id || row.manifest.revision !== state.found?.revision) {
        throw Error(state.error || 'Latest revision not loaded');
    }
    if (action === 'reload') return {id,loadedRevision:row.manifest.revision};
    if (action === 'capture') {
        const panel = listPanels().find(p => p.pluginId === id);
        if (!panel) throw Error('No registered plugin panel');
        // Keep offscreen positioning outside the cloned subtree: Chromium can preserve
        // computed inset values in the SVG and paint the entire panel outside its bounds.
        const wrapper = document.createElement('div');
        wrapper.style.cssText = 'position:fixed;left:-10000px;top:0';
        const host = document.createElement('div');
        host.className = 'pp-host';
        host.style.cssText = 'width:480px;height:360px;background:var(--g-panel);color:var(--g-text)';
        wrapper.append(host);
        document.body.append(wrapper);
        let cleanup;
        try {
            cleanup = panel.render(host);
            const {toPng} = await import('html-to-image');
            const image = await toPng(host,{pixelRatio:1,skipFonts:true});
            return {image,width:480,height:360,panel:panel.id};
        } finally { wrapper.remove(); cleanup?.(); }
    }
    if (row.instance && engine.vm.runtime.extensionInstances?.[id] !== row.instance) throw Error('Extension missing');
    if (row.pluginRow && !listPlugins().includes(row.pluginRow)) throw Error('Plugin missing');
    const tests = [];
    for (const type of row.manifest.types) {
        if (action === 'test' && row[type]?.test) { await row[type].test(); tests.push(type); }
    }
    if (active !== row) throw Error('Revision changed during test');
    return {id, revision:m.revision, registered:row.manifest.types, tests, entries:listEntries().filter(e => e.pluginId === id).length};
}
