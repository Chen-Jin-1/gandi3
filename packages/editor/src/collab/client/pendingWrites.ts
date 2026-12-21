import * as Y from 'yjs';

const STORE = 'updates';
const LOCK = 'gandi.collab.writer.';
type Entry = {scope: string; writer: string; seq: number; update: Uint8Array};

const openDb = (): Promise<IDBDatabase> => new Promise((resolve, reject) => {
    const request = indexedDB.open('gandi.collab.pending', 1);
    // 存储被浏览器阻塞时仍允许进房，超时后不再使用迟到的连接。
    let timedOut = false;
    const timer = window.setTimeout(() => {
        timedOut = true;
        reject(new Error('pending writes storage timeout'));
    }, 5000);
    request.onupgradeneeded = () => {
        const store = request.result.createObjectStore(STORE, {keyPath: ['writer', 'seq']});
        store.createIndex('scope', 'scope');
    };
    request.onerror = () => {
        window.clearTimeout(timer);
        reject(request.error);
    };
    request.onsuccess = () => {
        window.clearTimeout(timer);
        if (timedOut) request.result.close();
        else resolve(request.result);
    };
});

/**
 * 每个窗口只清理自己已收到回执的批次。重进时只接管已关闭窗口留下的记录。
 * 保留 Yjs 的原始操作 ID 和删除集，重复收到同一条不会再次执行编辑。
 */
export class PendingWrites {
    private seq = 0;
    private confirmed = 0;
    private recovered: Entry[] = [];
    private release?: () => void;
    private closed = false;

    private constructor (
        private db: IDBDatabase,
        private scope: string,
        private writer: string,
        private warn: (error: unknown) => void
    ) {}

    static async open (scope: string, writer: string, warn: (error: unknown) => void): Promise<PendingWrites> {
        const journal = new PendingWrites(await openDb(), scope, writer, warn);
        if (globalThis.navigator?.locks) {
            await new Promise<void>((resolve, reject) => {
                void navigator.locks.request(LOCK + writer, {ifAvailable: true}, lock => {
                    if (!lock) throw new Error('writer already active');
                    return new Promise<void>(release => {
                        journal.release = release;
                        resolve();
                    });
                }).catch(reject);
            }).catch(error => {
                journal.close();
                throw error;
            });
        }
        return journal;
    }

    private write (fn: (store: IDBObjectStore) => void): void {
        try {
            const tx = this.db.transaction(STORE, 'readwrite');
            tx.onabort = () => this.warn(tx.error);
            fn(tx.objectStore(STORE));
        } catch (err) {
            this.warn(err);
        }
    }

    append (update: Uint8Array): void {
        const seq = ++this.seq;
        this.write(store => store.add({scope: this.scope, writer: this.writer, seq, update}));
    }

    get dirty (): boolean {
        return this.seq > this.confirmed || this.recovered.length > 0;
    }

    /** 发送回执请求时固定上界，不能删除请求发出后才产生的编辑。 */
    receipt (): () => void {
        const seq = this.seq;
        const rows = this.recovered;
        return () => {
            if (this.closed) return;
            if (rows === this.recovered) this.recovered = [];
            this.confirmed = Math.max(this.confirmed, seq);
            this.write(store => {
                if (seq) store.delete(IDBKeyRange.bound([this.writer, 1], [this.writer, seq]));
                for (const row of rows) store.delete([row.writer, row.seq]);
            });
        };
    }

    async recover (doc: Y.Doc, ready: () => boolean, approve: () => boolean,
        apply: (update: Uint8Array) => void): Promise<void> {
        const rows = await new Promise<Entry[]>((resolve, reject) => {
            const tx = this.db.transaction(STORE, 'readonly');
            const req = tx.objectStore(STORE).index('scope').getAll(this.scope);
            const timer = window.setTimeout(() => {
                try { tx.abort(); } catch { /* already complete */ }
            }, 5000);
            tx.oncomplete = () => {
                window.clearTimeout(timer);
                resolve(req.result);
            };
            tx.onabort = () => {
                window.clearTimeout(timer);
                reject(tx.error);
            };
        });
        if (!rows.length || !ready()) return;
        const active = globalThis.navigator?.locks ? (await navigator.locks.query()).held ?? [] : [];
        const pending = rows.filter(row => row.writer !== this.writer &&
            !active.some(lock => lock.name === LOCK + row.writer));
        if (!pending.length || !ready()) return;
        // 在副本上检查重复写入和缺失依赖。仅比较 state vector 会漏掉纯删除。
        const trial = new Y.Doc();
        const changes: Uint8Array[] = [];
        try {
            Y.applyUpdate(trial, Y.encodeStateAsUpdate(doc));
            trial.on('update', (update: Uint8Array) => changes.push(update));
            for (const row of pending) Y.applyUpdate(trial, row.update);
            if (trial.store.pendingStructs || trial.store.pendingDs) throw new Error('missing update dependencies');
        } finally {
            trial.destroy();
        }
        if (changes.length && !approve()) return;
        if (!ready()) return;
        for (const update of changes) apply(update);
        this.recovered = pending;
    }

    close (): void {
        this.closed = true;
        this.db.close();
        this.release?.();
    }
}
