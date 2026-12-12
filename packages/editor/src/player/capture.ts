import type {Post} from './worker/protocol';

// Devices are acquired only while playing. Stop a late permission grant if
// the user already stopped playback, changed projects or closed the player.
export const capture = (post: Post, signal: AbortSignal) => {
    let camera: AbortController | undefined;
    let microphone: AbortController | undefined;
    let pending = false;
    const open = async (type: 'video' | 'audio', lifetime: AbortSignal) => {
        const stream = await navigator.mediaDevices.getUserMedia({[type]: true});
        const stop = () => stream.getTracks().forEach(track => track.stop());
        if (lifetime.aborted) {
            stop();
            return;
        }
        lifetime.addEventListener('abort', stop);
        if (type === 'audio') {
            const context = new AudioContext();
            const analyser = context.createAnalyser();
            context.createMediaStreamSource(stream).connect(analyser);
            const samples = new Float32Array(analyser.fftSize);
            let peak = 0;
            const timer = setInterval(() => {
                analyser.getFloatTimeDomainData(samples);
                let sum = 0;
                for (const sample of samples) sum += sample * sample;
                peak = Math.max(Math.sqrt(sum / samples.length), peak * 0.6);
                post({type: 'level', value: Math.min(100, Math.round(Math.sqrt(peak * 1.63) * 100))});
            }, 33);
            lifetime.addEventListener('abort', () => {
                clearInterval(timer);
                void context.close();
            });
            return;
        }
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        lifetime.addEventListener('abort', () => {
            video.pause();
            video.srcObject = null;
        });
        await video.play();
        if (lifetime.aborted) return;
        const canvas = document.createElement('canvas');
        canvas.width = 480;
        canvas.height = 360;
        const context = canvas.getContext('2d')!;
        const timer = setInterval(async () => {
            if (pending || video.readyState < 2) return;
            pending = true;
            try {
                context.drawImage(video, 0, 0, 480, 360);
                const image = await createImageBitmap(canvas);
                if (lifetime.aborted) image.close();
                else post({type: 'camera', image}, [image]);
            } catch {
                pending = false;
            }
        }, 33);
        lifetime.addEventListener('abort', () => clearInterval(timer));
    };
    const acquire = (type: 'audio' | 'video') => {
        const session = new AbortController();
        void open(type, session.signal).catch(() => session.abort());
        return session;
    };
    const stop = () => {
        camera?.abort();
        microphone?.abort();
        camera = microphone = undefined;
        pending = false;
    };
    signal.addEventListener('abort', stop);
    return {
        stop,
        request(device: 'camera' | 'microphone' | 'received' | 'disableCamera') {
            if (device === 'received') pending = false;
            if (device === 'camera') camera ??= acquire('video');
            if (device === 'microphone') microphone ??= acquire('audio');
            if (device === 'disableCamera') {
                camera?.abort();
                camera = undefined;
                pending = false;
            }
        }
    };
};
