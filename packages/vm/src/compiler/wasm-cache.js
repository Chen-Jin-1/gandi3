// 只缓存编译器自己生成的纯计算模块。完整字节作键，不同常量和指令不会误命中。
// 同一页面的并发编译合并，浏览器不支持结构化克隆 Module 时保留内存缓存。
const pending = new Map();
let database;
const limit = 32;

const open = () => {
    if (typeof indexedDB === 'undefined') return null;
    if (!database) database = new Promise(resolve => {
        const request = indexedDB.open('gandi-numeric-kernels', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('modules', {keyPath: 'id', autoIncrement: true})
            .createIndex('bytes', 'bytes', {unique: true});
        request.onerror = request.onblocked = () => resolve(null);
        request.onsuccess = () => {
            const db = request.result;
            db.onversionchange = () => {
                db.close();
                database = null;
            };
            resolve(db);
        };
    }).catch(() => null);
    return database;
};

// 部分浏览器不能持久化 WebAssembly.Module。只保存后端选择，不从本地数据库执行 JS 或二进制代码。
const read = (db, bytes) => new Promise(resolve => {
    const tx = db.transaction('modules', 'readonly');
    const request = tx.objectStore('modules').index('bytes').get(bytes);
    request.onsuccess = () => resolve(request.result);
    tx.onabort = () => resolve(null);
});

const write = (db, bytes, wasm) => {
    try {
        const store = db.transaction('modules', 'readwrite').objectStore('modules');
        const index = store.index('bytes');
        const old = index.getKey(bytes);
        old.onsuccess = () => {
            if (old.result !== undefined) store.delete(old.result);
            store.add({bytes, wasm, time: Date.now()});
            const count = store.count();
            count.onsuccess = () => {
                if (count.result <= limit) return;
                const oldest = store.openCursor();
                oldest.onsuccess = () => {
                    if (oldest.result) oldest.result.delete();
                };
            };
        };
    } catch {
        // 存储被禁用时保留当前会话的结果。
    }
};

// A CacheStorage response can retain the browser's streaming compiler metadata.
// Never run cached bytes until they match the trusted emitter output byte for byte.
const stream = async (bytes, record) => {
    if (typeof caches === 'undefined' || !WebAssembly.compileStreaming) return WebAssembly.compile(bytes);
    try {
        let hash = 0;
        for (const byte of bytes) hash = Math.imul(31, hash) + byte | 0;
        const key = new URL('/.gandi/kernels/' + bytes.length + '-' + (hash >>> 0), location.origin);
        const cache = await caches.open('gandi-kernels-v1');
        let response = await cache.match(key);
        if (response) {
            const saved = new Uint8Array(await response.clone().arrayBuffer());
            if (saved.length === bytes.length && saved.every((x, i) => x === bytes[i])) {
                const module = await WebAssembly.compileStreaming(response);
                record.storageHit = true;
                return module;
            }
        }
        await cache.put(key, new Response(bytes, {headers: {'Content-Type': 'application/wasm'}}));
        const keys = await cache.keys();
        for (let i = 0; i < keys.length - limit; i++) await cache.delete(keys[i]);
        response = await cache.match(key);
        if (response) {
            const saved = new Uint8Array(await response.clone().arrayBuffer());
            if (saved.length === bytes.length && saved.every((x, i) => x === bytes[i])) {
                return await WebAssembly.compileStreaming(response);
            }
        }
    } catch {
        // Private browsing, quota limits and unsupported response types.
    }
    return WebAssembly.compile(bytes);
};

const compile = async bytes => {
    const db = await open();
    const cached = db && await read(db, bytes).catch(() => null);
    const record = {preferred: undefined, module: null, remember (wasm) {
        record.preferred = wasm;
        if (db) write(db, bytes, wasm);
    }};
    if (cached && typeof cached.wasm === 'boolean' && Date.now() - cached.time < 86400000) {
        record.preferred = cached.wasm;
    }
    if (record.preferred !== false) record.module = await stream(bytes, record);
    return record;
};

module.exports = bytes => {
    let key = '';
    for (let i = 0; i < bytes.length; i += 4096) key += String.fromCharCode(...bytes.subarray(i, i + 4096));
    let task = pending.get(key);
    if (task) pending.delete(key);
    else task = compile(bytes).catch(error => {
        pending.delete(key);
        throw error;
    });
    pending.set(key, task);
    if (pending.size > limit) pending.delete(pending.keys().next().value);
    return task.then(({module, preferred, remember, storageHit = false}) => ({
        storageHit,
        module, exports: module && preferred !== false ? new WebAssembly.Instance(module).exports : null, preferred, remember
    }));
};
