import type {PlayerHandle} from '../types';
import type {Send} from './protocol';

type Runtime = PlayerHandle['vm']['runtime'];
interface Block {
    opcode?: string;
    blockType: string;
}
interface Surface {
    skin: number;
    drawable: number;
}

export const mediaExtension = async (
    runtime: Runtime, scripts: string[], send: Send,
    services: Record<string, () => Promise<unknown>>
) => {
    const {port1: frame, port2} = new MessageChannel();
    const {renderer} = runtime;
    const surfaces = new Map<number, Surface>();
    const draw = (id: number, image: ImageBitmap, order: number) => {
        try {
            if (image.width !== runtime.stageWidth || image.height !== runtime.stageHeight) return;
            let surface = surfaces.get(id);
            if (!surface) {
                const skin = renderer.createCanvasSkin();
                const drawable = renderer.createDrawable('sprite');
                surface = {skin, drawable};
                surfaces.set(id, surface);
                renderer.updateDrawableSkinId(drawable, skin);
                renderer.updateDrawablePosition(drawable, [-image.width / 2, image.height / 2]);
            }
            const canvas = renderer.getCanvasSkin(surface.skin).getCanvas();
            const context = canvas.getContext('2d');
            context.clearRect(0, 0, image.width, image.height);
            context.drawImage(image, 0, 0);
            renderer.updateCanvasSkin(surface.skin);
            renderer.setDrawableOrder(surface.drawable, order, 'sprite', true);
            runtime.requestRedraw();
        } finally {
            image.close();
            frame.postMessage({type: 'drawn', id});
        }
    };
    const stage = () => ({
        width: runtime.stageWidth, height: runtime.stageHeight,
        targets: runtime.targets.map((target: {id: string; getName(): string; x: number; y: number}) => ({
            id: target.id, name: target.getName(), _x: target.x, _y: target.y
        }))
    });
    const pending = new Map<number, (result: unknown) => void>();
    let serial = 0;
    const invoke = (opcode: string, args: unknown, util: {target: {id: string}}) =>
        new Promise(resolve => {
            if (pending.size >= 32) return resolve('');
            const id = ++serial;
            const timer = setTimeout(() => pending.get(id)?.(''), 30000);
            pending.set(id, result => {
                clearTimeout(timer);
                pending.delete(id);
                resolve(result);
            });
            frame.postMessage({type: 'call', id, opcode, args, target: util.target.id, ...stage()});
        });
    const extension: Record<string, unknown> = {};
    const hats = new Set<string>();
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Media frame unavailable')), 15000);
        frame.onmessage = ({data}) => {
            switch (data.type) {
            case 'connected':
                frame.postMessage({type: 'init', scripts, ...stage()});
                frame.postMessage({type: 'mute', muted: Boolean(runtime.releaseMuted)});
                break;
            case 'menu':
                if (data.name === 'fetchMediaVideoList' || data.name === 'fetchMediaAudioList') {
                    const name = data.name as string;
                    const list = services[name]?.() ?? Promise.resolve([]);
                    void list.catch(() => []).then(items => frame.postMessage({type: 'menu', name, items}));
                }
                break;
            case 'ready':
                clearTimeout(timer);
                if (data.info.id !== 'GandiMedia') return reject(new Error('Invalid media extension'));
                extension.getInfo = () => data.info;
                extension.getHats = () => data.hats;
                for (const name of Object.keys(data.hats)) {
                    if (name.startsWith('GandiMedia_')) hats.add(name);
                }
                for (const block of data.info.blocks as Block[]) {
                    const opcode = block.opcode;
                    if (!opcode || !/^[a-zA-Z]\w+$/.test(opcode) || opcode in extension) continue;
                    extension[opcode] = hats.has('GandiMedia_' + opcode) ? () => true : invoke.bind(null, opcode);
                }
                resolve();
                break;
            case 'result':
                pending.get(data.id)?.(data.result);
                break;
            case 'error':
                if (data.id) pending.get(data.id)?.('');
                else {
                    clearTimeout(timer);
                    reject(new Error(data.message));
                }
                break;
            case 'hat':
                if (!hats.has(data.opcode)) return;
                if (data.parameters) runtime.startHatsWithParams(data.opcode, data.args);
                else runtime.startHats(data.opcode, data.args);
                break;
            case 'frame':
                if (data.image instanceof ImageBitmap) draw(data.id, data.image, data.order);
                break;
            }
        };
        send({type: 'mediaFrame', port: port2});
    });
    runtime.on('RELEASE_MUTE', (muted: boolean) => frame.postMessage({type: 'mute', muted}));
    for (const name of ['PROJECT_RUN_STOP', 'PROJECT_STOP_ALL', 'PROJECT_RUN_PAUSE', 'PROJECT_RUN_RESUME']) {
        runtime.on(name, () => frame.postMessage({type: 'event', name}));
    }
    return extension;
};
