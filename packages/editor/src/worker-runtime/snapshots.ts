/**
 * One writer, one reader. Only complete numeric snapshots may be coalesced.
 * Edits, input and lifecycle events always travel on the ordered command channel.
 */
export interface Subscription {
    ids: string[];
    port: MessagePort;
    shared?: SharedArrayBuffer;
}

interface Sprite {
    x: number;
    y: number;
    direction: number;
    size: number;
    currentCostume: number;
    visible: boolean;
}

const HEADER = 2; // Step number and absolute sample time in milliseconds.
const STRIDE = 7; // Present, x, y, direction, size, costume, visible.
const length = (count: number) => HEADER + count * STRIDE;
const FRESH = 4;

// Initially the reader owns 0, the writer owns 1 and the exchange slot holds 2.
// Exchanging ownership keeps even Float64 reads race-free without a retry loop.
const views = (buffer: SharedArrayBuffer, size: number) => ({
    slot: new Int32Array(buffer, 0, 1),
    frames: [0, 1, 2].map(i => new Float64Array(buffer, 8 + i * size * 8, size))
});

export const subscribe = (ids: string[], useShared = globalThis.crossOriginIsolated) => {
    const {port1, port2} = new MessageChannel();
    const size = length(ids.length);
    const shared = useShared && globalThis.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined' ?
        new SharedArrayBuffer(8 + 3 * size * 8) : undefined;
    const ring = shared && views(shared, size);
    let front = 0;
    let current: Float64Array<ArrayBuffer> | undefined;
    let pending: Float64Array<ArrayBuffer> | undefined;
    const recycle = (frame: Float64Array<ArrayBuffer>) => port1.postMessage(frame, [frame.buffer]);
    if (ring) {
        Atomics.store(ring.slot, 0, 2);
    } else {
        port1.onmessage = ({data}) => {
            if (pending) recycle(pending);
            pending = data;
        };
    }
    return {
        request: {ids, port: port2, shared},
        close: () => port1.close(),
        // Borrowed until the next successful read. Copy only values a panel retains.
        read(): Readonly<Float64Array> | null {
            if (ring) {
                if (!(Atomics.load(ring.slot, 0) & FRESH)) return null;
                front = Atomics.exchange(ring.slot, 0, front) & ~FRESH;
                return ring.frames[front];
            }
            if (!pending) return null;
            if (current) recycle(current);
            current = pending;
            pending = undefined;
            return current;
        }
    };
};

export const publisher = ({ids, port, shared}: Subscription, lookup: (id: string) => Sprite | undefined) => {
    const size = length(ids.length);
    const ring = shared && views(shared, size);
    const pool = ring ? [] : [new Float64Array(size), new Float64Array(size), new Float64Array(size)];
    let back = 1;
    let step = 0;
    let deferred = false;
    const send = () => {
        const frame = ring ? ring.frames[back] : pool.pop();
        deferred = !frame;
        if (!frame) return;
        frame[0] = step;
        frame[1] = performance.timeOrigin + performance.now();
        for (let i = 0, p = HEADER; i < ids.length; i++, p += STRIDE) {
            const target = lookup(ids[i]);
            if (!target) {
                frame.fill(0, p, p + STRIDE);
                continue;
            }
            frame[p] = 1;
            frame[p + 1] = target.x;
            frame[p + 2] = target.y;
            frame[p + 3] = target.direction;
            frame[p + 4] = target.size;
            frame[p + 5] = target.currentCostume;
            frame[p + 6] = Number(target.visible);
        }
        if (ring) back = Atomics.exchange(ring.slot, 0, back | FRESH) & ~FRESH;
        else port.postMessage(frame, [frame.buffer]);
    };
    if (!ring) port.onmessage = ({data}) => {
        pool.push(data);
        // A stopped VM may have no next step to flush the latest state.
        if (deferred) send();
    };
    return {
        close: () => port.close(),
        publish() {
            step++;
            send();
        }
    };
};
