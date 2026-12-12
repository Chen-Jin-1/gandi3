// This file runs only in an opaque-origin frame. It owns Web Audio, videos,
// and temporary canvases. The VM sends block arguments over one private port.
window.addEventListener('message', async function connect(event) {
    if (event.source !== parent || event.ports.length !== 1) return;
    window.removeEventListener('message', connect);
    const port = event.ports[0];
    const listeners = new Map();
    const surfaces = new Map();
    const targets = new Map();
    const menus = new Map();
    const menu = name => () => new Promise(resolve => {
        menus.set(name, resolve);
        send({type: 'menu', name});
    });
    let next = 0;
    let muted = event.data.muted;
    let extension;
    const send = (message, transfer = []) => port.postMessage(message, transfer);
    const renderer = {
        getNativeSize: () => [runtime.stageWidth, runtime.stageHeight],
        createCanvasSkin() {
            const canvas = document.createElement('canvas');
            canvas.width = runtime.stageWidth;
            canvas.height = runtime.stageHeight;
            const id = ++next;
            surfaces.set(id, {canvas, id, order: -1});
            return id;
        },
        getCanvasSkin: id => ({getCanvas: () => surfaces.get(id).canvas}),
        createDrawable: () => next,
        updateDrawableSkinId() {},
        updateDrawablePosition() {},
        getDrawableOrder: id => surfaces.get(id).order,
        setDrawableOrder(id, order) {
            surfaces.get(id).order = order;
        },
        async updateCanvasSkin(id) {
            const surface = surfaces.get(id);
            if (surface.pending) return;
            surface.pending = true;
            const image = await createImageBitmap(surface.canvas);
            send({type: 'frame', id, image, order: surface.order}, [image]);
        }
    };
    const runtime = {
        renderer, audioEngine: {}, targets: [],
        ccwAPI: {
            getOnlineExtensionsConfig: () => ({GandiMedia: {api: {
                fetchMediaAudioList: menu('fetchMediaAudioList'),
                fetchMediaVideoList: menu('fetchMediaVideoList')
            }}})
        },
        requestRedraw() {},
        getSpriteTargetByName: name => runtime.targets.find(target => target.name === name),
        getFormatMessage: messages => message => message.default || messages.en?.[message.id] || message.id,
        on(name, fn) {
            if (!listeners.has(name)) listeners.set(name, []);
            listeners.get(name).push(fn);
        }
    };
    const updateTargets = message => {
        runtime.stageWidth = message.width;
        runtime.stageHeight = message.height;
        runtime.targets = message.targets.map(data => {
            if (!targets.has(data.id)) {
                const state = new Map();
                targets.set(data.id, {
                    getName() { return this.name; },
                    getCustomState: key => state.get(key),
                    setCustomState: (key, value) => state.set(key, value)
                });
            }
            return Object.assign(targets.get(data.id), data);
        });
    };
    const util = {
        startHats: (opcode, args) => send({type: 'hat', opcode, args}),
        startHatsWithParams: (opcode, args) => send({type: 'hat', opcode, args, parameters: true})
    };
    const setMuted = value => {
        muted = value;
        if (runtime.Tone) runtime.Tone.getDestination().mute = value;
    };
    const allowed = new Set();
    port.onmessage = async ({data}) => {
        try {
            if (data.type === 'mute') return setMuted(data.muted);
            if (data.type === 'menu') {
                menus.get(data.name)?.(data.items);
                menus.delete(data.name);
                return;
            }
            if (data.type === 'drawn') {
                const surface = surfaces.get(data.id);
                if (surface) surface.pending = false;
                return;
            }
            if (data.type === 'init') {
                updateTargets(data);
                // All modules were fetched and verified in the Worker. No script
                // URL from the project is used to load code in this frame.
                for (const source of data.scripts) new Function(source)();
                const service = await window.scratchExtensions.default();
                const entry = Object.values(service.default).find(item => item.info?.extensionId === 'GandiMedia');
                const module = await entry.Extension();
                extension = new module.default(runtime);
                setMuted(muted);
                const info = extension.getInfo();
                for (const block of info.blocks) {
                    if (block.opcode && typeof extension[block.opcode] === 'function') allowed.add(block.opcode);
                }
                send({type: 'ready', info: JSON.parse(JSON.stringify(info)), hats: extension.getHats()});
                return;
            }
            if (!extension) return;
            if (data.type === 'event') {
                for (const fn of listeners.get(data.name) || []) fn();
            } else if (data.type === 'call' && allowed.has(data.opcode)) {
                updateTargets(data);
                const target = targets.get(data.target);
                const result = await extension[data.opcode](data.args, {...util, target});
                send({type: 'result', id: data.id, result});
            }
        } catch (error) {
            send({type: 'error', id: data.id, message: String(error).slice(0, 180)});
        }
    };
    send({type: 'connected'});
});
