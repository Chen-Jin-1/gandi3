import svgRenderer from 'scratch-svg-renderer';
import ADPCMSoundDecoder from 'scratch-audio/src/ADPCMSoundDecoder';
import type {AudioMessage, Post} from './worker/protocol';

// DOM SVG parsing and font injection follow the normal renderer. Only pixels go back to WebGL.
export const rasterize = async (text: string, signal: AbortSignal) => {
    const svg = svgRenderer.loadSvgString(text);
    const {x, y, width, height} = svg.viewBox.baseVal;
    const resolution = Math.min(2, 4096 / Math.max(width, height), Math.sqrt(4194304 / (width * height)));
    if (!Number.isFinite(resolution) || resolution < 0.00001) throw new Error('Invalid SVG dimensions');
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * resolution));
    canvas.height = Math.max(1, Math.round(height * resolution));
    if (width > 0 && height > 0) {
        const source = new Blob([svgRenderer.serializeSvgToString(svg, true)], {type: 'image/svg+xml'});
        const url = URL.createObjectURL(source);
        const image = new Image();
        try {
            image.src = url;
            await image.decode();
            signal.throwIfAborted();
            canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
        } finally {
            URL.revokeObjectURL(url);
        }
    }
    return {image: await createImageBitmap(canvas), resolution, x, y};
};

interface Playing {
    source: AudioBufferSourceNode;
    gain: GainNode;
    stereo: StereoPannerNode;
}

export class StageAudio {
    private context?: AudioContext;
    private master?: GainNode;
    private buffers = new Map<number, AudioBuffer>();
    private playing = new Map<number, Playing>();
    private paused = false;
    private muted = false;
    constructor(private post: Post, private signal: AbortSignal) {}

    unlock = (): void => {
        if (!this.paused && this.context?.state === 'suspended') void this.context.resume();
    };
    mute(muted: boolean): void {
        this.muted = muted;
        if (this.master) this.master.gain.value = muted ? 0 : 1;
    }
    pause(paused: boolean): void {
        if (this.paused === paused) return;
        this.paused = paused;
        if (paused) void this.context?.suspend();
        else this.unlock();
    }
    private async decode(id: number, bytes: Uint8Array): Promise<void> {
        if (!this.context) {
            this.context = new AudioContext();
            this.master = this.context.createGain();
            this.master.connect(this.context.destination);
            this.mute(this.muted);
            if (this.paused) void this.context.suspend();
        }
        const ctx = this.context;
        const buffer: AudioBuffer = await ctx.decodeAudioData(new Uint8Array(bytes).buffer)
            .catch(() => new ADPCMSoundDecoder(ctx).decode(new Uint8Array(bytes).buffer))
            .catch(() => ctx.createBuffer(1, 1, ctx.sampleRate));
        if (this.signal.aborted) return;
        this.buffers.set(id, buffer);
        this.post({type: 'decoded', sound: {id, length: buffer.length, sampleRate: buffer.sampleRate}});
    }
    async receive(message: AudioMessage): Promise<void> {
        if (message.type === 'decode') return this.decode(message.id, message.bytes);
        const ctx = this.context;
        if (!ctx || !this.master) return;
        const {voice} = message;
        if (message.type === 'play') {
            const source = ctx.createBufferSource();
            const stereo = ctx.createStereoPanner();
            const gain = ctx.createGain();
            source.buffer = this.buffers.get(message.sound) ?? null;
            source.connect(stereo).connect(gain).connect(this.master);
            source.onended = () => {
                this.playing.delete(voice);
                this.post({type: 'ended', voice});
            };
            this.playing.set(voice, {source, stereo, gain});
            source.start(0, message.offset);
        }
        const nodes = this.playing.get(voice);
        if (!nodes) return;
        if (message.type === 'silence') {
            nodes.gain.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.025);
            nodes.source.stop(ctx.currentTime + 0.025);
            return;
        }
        nodes.gain.gain.value = message.volume / 100;
        nodes.stereo.pan.value = message.pan / 100;
        nodes.source.playbackRate.value = message.rate;
        if (message.type === 'play' && message.duration !== undefined) {
            const start = ctx.currentTime + message.duration;
            const end = start + (message.release ?? 0.01);
            nodes.gain.gain.setValueAtTime(message.volume / 100, start);
            nodes.gain.gain.linearRampToValueAtTime(0, end);
            nodes.source.stop(end);
        }
    }
    destroy(): void {
        for (const {source} of this.playing.values()) {
            source.onended = null;
            source.stop();
        }
        this.playing.clear();
        this.buffers.clear();
        void this.context?.close();
    }
}
