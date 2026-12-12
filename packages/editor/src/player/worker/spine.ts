import type {PlayerHandle} from '../types';

// A host that ships the legacy skeleton renderer supplies its matching
// modules in the same digest-checked catalog as the extension.
export const installSpine = async (
    runtime: PlayerHandle['vm']['runtime'],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    load: (file: string, dependencies: Record<string, unknown>) => Promise<any>
): Promise<void> => {
    const {renderer, gandi} = runtime;
    const spine = await load('spine-webgl.js', {});
    const Manager = await load('SpineManager.js', {
        './spine_runtime/spine-webgl': spine,
        './RenderConstants': {Events: {NativeSizeChanged: 'NativeSizeChanged'}}
    });
    const SpineSkin = await load('SpineSkin.js', {'./Skin': renderer.getSkinClass()});
    SpineSkin.prototype.renderSkeleton = SpineSkin.prototype.render;
    gandi.getSpineAsset = (name: string) => Object.prototype.hasOwnProperty.call(gandi.spine, name) ?
        gandi.spine[name] : undefined;
    renderer.initSpineManager = (prefix: string) => {
        const manager = new Manager(renderer, renderer.gl, prefix);
        renderer.spineManager = manager;
        manager.onResize(renderer.getNativeSize());
        runtime.on('BEFORE_EXECUTE', () => {
            manager.updateTime();
            if (manager.isDirty()) runtime.requestRedraw();
        });
    };
    renderer.createSpineSkin = () => {
        const id = renderer._nextSkinId++;
        const skin = new SpineSkin(id, renderer.spineManager);
        renderer._allSkins[id] = skin;
        return [id, skin];
    };
    renderer.requestRenderSkeleton = () => runtime.requestRedraw();
};
