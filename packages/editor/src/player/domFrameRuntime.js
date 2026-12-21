// Loaded as raw source inside the sandbox only. No access to the host document.
window.addEventListener('message', function connect(message) {
    if (message.source !== parent || message.ports.length !== 2) return;
    window.removeEventListener('message', connect);
    const [port, layout] = message.ports;
    port.onmessage = ({data}) => {
        try {
            start(port, layout, data);
        } catch (error) {
            port.postMessage({type: 'error', error: String(error)});
        }
    };
});

function start(port, layout, {id, bytes, hat}) {
    const events = new Map();
    const on = (key, listener) => {
        if (!events.has(key)) events.set(key, new Set());
        events.get(key).add(listener);
    };
    const emit = (key, ...args) => events.get(key)?.forEach(fn => fn(...args));
    const noop = () => {};
    const once = (key, fn) => on(key, function fire(...args) {
        events.get(key).delete(fire);
        fn(...args);
    });
    const vm = {_events: {}, once, on};
    const runtime = vm.runtime = {
        // Older extensions discover the VM through the Scratch question listener.
        _events: {QUESTION: () => noop.apply({props: {vm}})},
        on, once, emit, off: (key, listener) => events.get(key)?.delete(listener),
        renderer: {canvas: document.querySelector('canvas')},
        targets: [], threads: [], stageWidth: 480, stageHeight: 360,
        getTargetForStage: () => runtime._stageTarget,
        _stageTarget: {extensionStorage: {}}, isPlayerOnly: true
    };
    const translate = x => x.default || x;
    translate.setup = noop;
    const types = new Proxy({}, {get: (_, key) => String(key).toLowerCase()});
    window.Scratch = {
        vm, runtime, translate, extensions: {unsandboxed: true},
        BlockType: types, ArgumentType: types, TargetType: types,
        Cast: {
            toString: String, toNumber: x => Number(x) || 0,
            toBoolean: x => !!x && x !== '0' && String(x).toLowerCase() !== 'false'
        }
    };
    // No host cookies, persistent storage or file handles in a release frame.
    for (const key of ['sessionStorage', 'localStorage']) {
        const storage = new Map();
        Object.defineProperty(window, key, {value: {
            getItem: k => storage.get(k) ?? null,
            setItem: (k, v) => storage.set(k, String(v)),
            removeItem: k => storage.delete(k), clear: () => storage.clear()
        }});
    }
    runtime.getFormatMessage = messages => x => messages['zh-cn']?.[x.id] || translate(x);
    // Skip WitCat's Blockly editor hook in the player.
    if (id === 'WitCatHTML') sessionStorage.setItem('uniqueKeyForHTMLHack','1');
    let serial = 0;
    const handles = new Map();
    const threads = new Map();
    runtime.startHatsWithParams = (opcode, {fields, parameters}) => {
        if (opcode !== id + '_' + hat) return [];
        const event = ++serial;
        const thread = {topBlock: String(event)};
        threads.set(event, thread);
        runtime.threads.push(thread);
        port.postMessage({type: 'hat', event, fields, parameters});
        return [thread];
    };
    const stage = runtime._stageTarget;
    stage.isStage = true;
    stage.blocks = {_blocks: {}};
    stage.comments = {};
    runtime.targets.push(stage);
    runtime.gandi = {assets: []};
    runtime.getGandiAssetFile = name => runtime.gandi.assets.find(item => item.name + '.' + item.dataFormat === name);
    runtime.storage = {
        AssetType: {Json: {runtimeFormat: 'json'}},
        createAsset: (assetType, dataFormat, data) => ({assetType, dataFormat, data})
    };
    new Function(new TextDecoder().decode(bytes))();
    const extension = new window.tempExt.Extension(runtime);
    if (id === 'kukemcWebDev') {
        // An opaque frame cannot evaluate code through its child's contentWindow.
        // Let the nested srcdoc run its own scripts under the inherited sandbox/CSP.
        extension._prepareStageHTML = html => html;
        extension._runStageScripts = noop;
        // Match the event before dispatch. The remote thread stands in for all matching scripts.
        extension._fireBridgeHat = (name, value, token) => {
            const result = runtime.startHatsWithParams(id + '_' + hat, {
                fields: {TEXT: String(name)}, parameters: {DATA: value}
            });
            extension._bridgeEventThreads.set(result[0], token);
            return result;
        };
    }
    const info = extension.getInfo();
    delete info.docsURI;
    const methods = new Set();
    info.blocks = info.blocks.filter(block => {
        if (!block.opcode || typeof extension[block.opcode] !== 'function') return false;
        methods.add(block.opcode);
        delete block.blockIconURI;
        return true;
    });
    port.onmessage = async ({data}) => {
        switch (data.type) {
        case 'project':
            if (data.storage) {
                stage.blocks._blocks = data.storage.blocks;
                stage.comments = data.storage.comments;
                const contents = data.storage.json;
                runtime.gandi.assets = contents ? [{name: 'webdev', dataFormat: 'json', asset: {
                    data: contents, decodeText: () => new TextDecoder().decode(contents)
                }}] : [];
            }
            emit('PROJECT_LOADED');
            break;
        case 'size':
            runtime.renderer.canvas.width = runtime.stageWidth = data.width;
            runtime.renderer.canvas.height = runtime.stageHeight = data.height;
            emit('STAGE_SIZE_CHANGED', data.width, data.height);
            break;
        case 'event':
            emit(data.name);
            break;
        case 'finished':
            runtime.threads = runtime.threads.filter(thread => thread !== threads.get(data.event));
            threads.delete(data.event);
            break;
        case 'release':
            handles.delete(data.key);
            break;
        case 'call': {
            const result = {type: 'result', request: data.request};
            try {
                if (!methods.has(data.opcode)) throw new Error('Unknown DOM block');
                const args = Object.fromEntries(data.input.map(([k, v, ref]) => [k, ref ? handles.get(v) : v]));
                const value = await extension[data.opcode](args, {thread: threads.get(data.event), stopThisScript: noop});
                if (value instanceof Error) throw value;
                if (value && (typeof value === 'object' || typeof value === 'function')) {
                    result.label = String(value);
                    result.key = ++serial;
                    handles.set(result.key, value);
                } else result.value = value;
            } catch (error) {
                result.error = String(error);
            }
            port.postMessage(result);
        }
        }
    };
    watchLayout(layout);
    port.postMessage({type: 'ready', info: JSON.parse(JSON.stringify(info)), events: [...events.keys()]});
}

function watchLayout(layout) {
    const stage = document.getElementById('stage');
    const canvas = document.getElementById('surface');
    let scheduled = false;
    let previous = '';
    const schedule = () => {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(() => {
            scheduled = false;
            const rects = [];
            const visit = node => {
                if (node === canvas || node.matches('script,style,link')) return;
                const box = node.getBoundingClientRect();
                const style = getComputedStyle(node);
                if (style.display === 'none' || style.visibility === 'hidden') return;
                if (node === stage || node.classList.contains('witcatHTML') ||
                    !box.width || !box.height || style.pointerEvents === 'none') {
                    for (const child of node.children) visit(child);
                } else {
                    rects.push([box.left / innerWidth * 100, box.top / innerHeight * 100,
                        box.right / innerWidth * 100, box.bottom / innerHeight * 100]);
                }
            };
            for (const node of document.body.children) visit(node);
            if (rects.length > 128) rects.splice(0, rects.length, [0, 0, 100, 100]);
            const next = JSON.stringify(rects);
            if (next === previous) return;
            previous = next;
            layout.postMessage(rects);
        });
    };
    new MutationObserver(schedule).observe(document.body, {attributes: true, subtree: true, childList: true});
    window.addEventListener('resize', schedule);
    document.addEventListener('load', schedule, true);
    schedule();
}
