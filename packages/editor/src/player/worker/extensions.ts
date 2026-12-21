import type {PlayerHandle} from '../types';
import {installCompileProfiles} from '@/vm/compileProfiles';
import {installQuestionCarrier} from '@/vm/question';
import {loadCatalog} from './catalog';
import {domExtensions, installDomExtension} from './domExtension';
import {extensionRuntime} from './extensionRuntime';
import type {Send} from './protocol';

const engines = new Map([
    ['gandiLighting', 'lighting'], ['gandiPhysics', 'physics'], ['gandiParticles', 'particles']
]);
const bundles = import.meta.glob<string>('../../../../fx/dist/gandi-*.js', {query: '?raw', import: 'default'});

const installEngine = async (vm: PlayerHandle['vm'], id: string, name: string): Promise<void> => {
    const load = bundles['../../../../fx/dist/gandi-' + name + '.js'];
    if (!load) throw new Error('Missing bundled engine: ' + id);
    const source = await load();
    const scope = globalThis as typeof globalThis & {tempExt?: {info: {extensionId: string}; Extension: unknown}};
    try {
        new Function(source)();
        const entry = scope.tempExt;
        if (entry?.info.extensionId !== id) throw new Error('Unexpected engine: ' + id);
        vm.extensionManager.registerExtension(id, entry.Extension);
    } finally {
        delete scope.tempExt;
    }
};

export const installReleaseExtensions = (vm: PlayerHandle['vm'], canvas: OffscreenCanvas, send: Send) => {
    const manager = vm.extensionManager;
    installCompileProfiles(vm);
    installQuestionCarrier(vm);
    // A later scene or an extension cannot reopen the generic URL loader.
    manager.loadExtensionURL = async (id: string) => {
        if (manager.isExtensionLoaded(id)) return id;
        if (manager.isBuiltinExtension(id)) return manager.loadExtensionIdSync(id);
        throw new Error('Extension outside the release catalog');
    };
    return async (ids: string[]): Promise<void> => {
        const requested = ids.filter(id => !manager.isExtensionLoaded(id));
        const external = requested.filter(id => !manager.isBuiltinExtension(id) && !engines.has(id) && !domExtensions.has(id));
        const catalog = external.length ? await loadCatalog(external.includes('GandiMedia')) : undefined;
        const unknown = external.filter(id => !catalog?.entries.has(id));
        if (unknown.length) throw new Error('Unknown release extension: ' + unknown.join(', '));
        if (external.length || requested.some(id => engines.has(id))) {
            const {installExtensionDocument} = await import('./extensionDocument');
            installExtensionDocument(canvas);
        }
        for (const id of requested) {
            if (manager.isBuiltinExtension(id)) {
                manager.loadExtensionIdSync(id);
                continue;
            }
            const dom = domExtensions.get(id);
            if (dom) {
                await installDomExtension(vm, id, dom, send);
                continue;
            }
            const engine = engines.get(id);
            if (engine) {
                await installEngine(vm, id, engine);
                continue;
            }
            const entry = catalog?.entries.get(id);
            if (!catalog || !entry) throw new Error('Missing release extension: ' + id);
            if (id === 'GandiSpineSkeleton') {
                const {installSpine} = await import('./spine');
                await installSpine(vm.runtime, catalog.spineModule);
            }
            const scope = await extensionRuntime(vm.runtime, id, send);
            if (id === 'GandiMedia') {
                const {mediaExtension} = await import('./mediaExtension');
                const media = await mediaExtension(vm.runtime, catalog.mediaScripts, send, scope?.services() ?? {});
                manager.registerExtension(id, media);
                continue;
            }
            manager.addOfficialExtensionInfo({...entry, info: {...entry.info, extensionId: id}});
            await manager.loadExternalExtensionById(id, false, undefined, undefined, scope?.construct);
            if (!manager._registeredExtensionInfo.has(id)) throw new Error('Extension identity mismatch: ' + id);
        }
    };
};
