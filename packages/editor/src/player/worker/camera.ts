import type {Send} from './protocol';

interface Frame {
    dimensions: number[];
    mirror: boolean;
    format: string;
}

export const cameraProvider = (send: Send) => {
    let image: ImageBitmap | undefined;
    let enabled = false;
    let playing = false;
    const canvas = new OffscreenCanvas(480, 360);
    const context = canvas.getContext('2d', {willReadFrequently: true})!;
    const update = () => {
        if (enabled && playing) send({type: 'capture', device: 'camera'});
        else {
            send({type: 'capture', device: 'disableCamera'});
            image?.close();
            image = undefined;
        }
    };
    return {
        get videoReady() { return !!image; },
        async enableVideo() {
            enabled = true;
            update();
        },
        disableVideo() {
            enabled = false;
            update();
        },
        play(active: boolean) {
            playing = active;
            update();
        },
        receive(frame: ImageBitmap) {
            if (playing && enabled) {
                image?.close();
                image = frame;
            } else frame.close();
            send({type: 'capture', device: 'received'});
        },
        getFrame({dimensions: [width, height], mirror, format}: Frame) {
            if (!image || width <= 0 || height <= 0 || width > 2048 || height > 2048) return null;
            if (canvas.width !== width) canvas.width = width;
            if (canvas.height !== height) canvas.height = height;
            context.setTransform(mirror ? -1 : 1, 0, 0, 1, mirror ? width : 0, 0);
            context.drawImage(image, 0, 0, width, height);
            return format === 'canvas' ? canvas : context.getImageData(0, 0, width, height);
        }
    };
};
