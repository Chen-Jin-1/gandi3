import SoundBank from 'scratch-audio/src/SoundBank';
import {inRange, type Send, type Sound} from './protocol';

interface Mix {
    volume: number;
    soundEffects?: {pitch: number; pan: number};
}

// SoundBank retains ownership, clone overlap, tag gains and play-until-done in the VM.
// The document receives a new voice number per play, never a sprite or a sound name.
class Effects {
    private player?: Voice;
    clone(): Effects { return new Effects(); }
    addSoundPlayer(player: Voice): void { this.player = player; }
    setEffectsFromTarget(target: Mix): void { this.player?.mix(target); }
    dispose(): void { this.player = undefined; }
}

class Voice extends EventTarget {
    on(type: string, listener: () => void): void { this.addEventListener(type, listener); }
    emit(type: string): void { this.dispatchEvent(new Event(type)); }
    readonly buffer: {duration: number; sampleRate: number; length: number};
    readonly id: string;
    isPlaying = false;
    playbackRate = 1;
    private volume = 100;
    private pan = 0;
    private rate = 1;
    private voice = 0;
    readonly outputNode;
    constructor(readonly audioEngine: WorkerAudio, private sound: Sound) {
        super();
        this.id = String(sound.id);
        this.buffer = {...sound, duration: sound.length / sound.sampleRate};
        const player = this;
        this.outputNode = {
            playbackRate: {
                set value(rate: number) {
                    player.rate = rate;
                    player.update();
                }
            },
            start: (_when: number, offset: number) => this.play(offset)
        };
    }
    // The remote source is allocated on start, including SoundTransport.playFrom.
    initialize(): void {}
    connect(): void {}
    mix({volume, soundEffects}: Mix): void {
        this.volume = volume;
        this.pan = soundEffects?.pan ?? 0;
        this.setPlaybackRate(2 ** ((soundEffects?.pitch ?? 0) / 120));
        this.update();
    }
    setPlaybackRate(rate: number): void {
        this.playbackRate = this.rate = rate;
    }
    private update(): void {
        if (this.isPlaying) {
            this.audioEngine.send({type: 'effects', voice: this.voice, volume: this.volume, pan: this.pan, rate: this.rate});
        }
    }
    playSample(volume: number, rate: number, duration?: number, release = 0.01): Promise<void> {
        this.volume = volume;
        this.rate = rate;
        this.play(0, duration, release);
        return this.finished();
    }
    play(offset = 0, duration?: number, release?: number): void {
        this.stop();
        this.isPlaying = true;
        this.voice = ++this.audioEngine.nextVoice;
        this.audioEngine.active.set(this.voice, this);
        this.audioEngine.send({type: 'play', voice: this.voice, sound: this.sound.id, offset, duration, release,
            volume: this.volume, pan: this.pan, rate: this.rate});
        this.emit('play');
    }
    take(): Voice {
        const taken = new Voice(this.audioEngine, this.sound);
        taken.voice = this.voice;
        taken.isPlaying = this.isPlaying;
        taken.volume = this.volume;
        taken.pan = this.pan;
        taken.rate = this.rate;
        taken.playbackRate = this.playbackRate;
        if (this.isPlaying) this.audioEngine.active.set(this.voice, taken);
        this.isPlaying = false;
        this.rate = this.playbackRate;
        this.emit('stop');
        return taken;
    }
    finished(): Promise<void> {
        return new Promise(resolve => this.addEventListener('stop', () => resolve(), {once: true}));
    }
    stop(): void {
        if (!this.isPlaying) return;
        this.audioEngine.send({type: 'silence', voice: this.voice});
        this.end();
    }
    end(): void {
        this.audioEngine.active.delete(this.voice);
        this.isPlaying = false;
        this.rate = this.playbackRate;
        this.emit('stop');
    }
    dispose(): void { this.stop(); }
}

export class WorkerAudio {
    readonly active = new Map<number, Voice>();
    private pending = new Map<number, (voice: Voice) => void>();
    private nextSound = 0;
    nextVoice = 0;
    readonly DECAY_DURATION = 0.025;
    get currentTime(): number { return performance.now() / 1000; }
    constructor(readonly send: Send) {}
    createBank() { return new SoundBank(this, new Effects()); }
    level = -1;
    private inputEnabled = false;
    private listening = false;
    enableInput(active: boolean): void {
        this.inputEnabled = active;
        if (!active) {
            this.listening = false;
            this.level = -1;
        }
    }
    getLoudness(): number {
        if (this.inputEnabled && !this.listening) {
            this.listening = true;
            this.send({type: 'capture', device: 'microphone'});
        }
        return this.inputEnabled ? this.level : -1;
    }
    decodeSoundPlayer({data}: {data: Uint8Array | {buffer: ArrayBuffer}}): Promise<Voice> {
        const id = ++this.nextSound;
        return new Promise(resolve => {
            this.pending.set(id, resolve);
            this.send({type: 'decode', id, bytes: data instanceof Uint8Array ? data : new Uint8Array(data.buffer)});
        });
    }
    decoded(sound: Sound): void {
        const resolve = this.pending.get(sound?.id);
        if (!resolve || !Number.isInteger(sound.length) || !inRange(sound.length, 1, 0x7fffffff) ||
            !inRange(sound.sampleRate, 3000, 384000)) return;
        this.pending.delete(sound.id);
        resolve(new Voice(this, sound));
    }
}
