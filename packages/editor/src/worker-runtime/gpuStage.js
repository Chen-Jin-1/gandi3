import {pixelCollision} from './pixelCollision';
import {circleCompute} from './circleCompute';

// Fractional nearest-neighbour sampling can disagree with WebGL at texel boundaries.
const aligned = (scale, texels) => {
    if (!scale || !texels) return false;
    const ratio = Math.max(scale / texels, texels / scale);
    return Math.abs(ratio - Math.round(ratio)) < 1e-5;
};

const code = `
struct Vertex {
    @builtin(position) pos: vec4f,
    @location(0) uv: vec2f,
    @location(1) @interpolate(flat) info: vec2f,
    @location(2) @interpolate(flat) color: vec4f,
    @location(3) @interpolate(flat) shape: vec4f,
    @location(4) @interpolate(flat) grid: vec2f
}
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var nearest: sampler;
@vertex fn vertex(@builtin(vertex_index) id: u32, @location(0) m: vec4f, @location(1) t: vec4f,
    @location(2) color: vec4f, @location(3) shape: vec4f) -> Vertex {
    let corner = vec2f(f32(id & 1u), f32(id >> 1u));
    let p = corner - vec2f(0.5);
    return Vertex(vec4f(m.xy * p.x + m.zw * p.y + t.xy, 0, 1), vec2f(1 - corner.x, corner.y),
        t.zw, color, shape, vec2f(textureDimensions(image)) / max(shape.w, 0.000001));
}
@fragment fn fragment(v: Vertex) -> @location(0) vec4f {
    let flags = u32(v.info.y);
    var uv = v.uv;
    if ((flags & 16u) != 0u) { uv = fract(v.shape.z * uv); }
    if ((flags & 8u) != 0u) { uv = (floor(uv * v.grid) + 0.5) / v.grid; }
    if ((flags & 4u) != 0u) {
        let d = uv - 0.5;
        let scale = max(1.0 - 2.0 * length(d), 0.0);
        let angle = v.shape.y * scale * scale;
        uv = cos(angle) * d + sin(angle) * vec2f(d.y, -d.x) + 0.5;
    }
    if ((flags & 2u) != 0u) {
        let d = (uv - 0.5) * 2.0;
        let radius = length(d);
        if (radius > 0.0) {
            uv = 0.5 + 0.5 * pow(min(radius, 1.0), v.shape.x) * max(radius, 1.0) * (d / radius);
        }
    }
    let c = textureSampleLevel(image, nearest, uv, 0);
    var rgb = round(c.rgb * c.a * 255.0) / 255.0;
    if ((flags & 417u) != 0u) {
        let alpha = c.a + 0.001;
        rgb = clamp(rgb / alpha, vec3f(0), vec3f(1));
        if ((flags & 385u) != 0u) {
            let q = select(vec4f(rgb.gb, 0, -1.0/3.0), vec4f(rgb.bg, -1, 2.0/3.0), rgb.b > rgb.g);
            let h = select(vec4f(q.xyw, rgb.r), vec4f(rgb.r, q.yzx), rgb.r > q.x);
            let chroma = h.x - min(h.y, h.w);
            var hue = abs(h.z + (h.w - h.y) / (6.0 * chroma + 0.001));
            var sat = chroma / (h.x + 0.001);
            var value = h.x;
            if ((flags & 1u) != 0u) {
                if (value < 0.055) { hue = 0; sat = 1; value = 0.055; }
                else if (sat < 0.09) { hue = 0; sat = 0.09; }
                hue = fract(hue + v.color.x);
            }
            sat = clamp(sat * v.color.z, 0.0, 1.0);
            value += v.color.w * select(1.0 - value, value, v.color.w < 0);
            let a = hue * 6.0;
            let pure = clamp(vec3f(abs(a - 3.0) - 1.0, 2.0 - abs(a - 2.0), 2.0 - abs(a - 4.0)), vec3f(0), vec3f(1));
            rgb = pure * (value * sat) + value - value * sat;
        }
        rgb = clamp(rgb + v.color.y, vec3f(0), vec3f(1)) * alpha;
    }
    return vec4f(rgb, c.a) * v.info.x;
}`;

export const stagePipeline = async (device, surface) => {
    const context = surface.getContext('webgpu');
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({device, format, alphaMode: 'opaque'});
    const module = device.createShaderModule({code});
    const blend = {srcFactor: 'one', dstFactor: 'one-minus-src-alpha'};
    const pipeline = await device.createRenderPipelineAsync({
        layout: 'auto',
        vertex: {module, entryPoint: 'vertex', buffers: [{arrayStride: 64, stepMode: 'instance',
            attributes: [0, 1, 2, 3].map(shaderLocation => ({shaderLocation, offset: shaderLocation * 16, format: 'float32x4'}))}]},
        fragment: {module, entryPoint: 'fragment', targets: [{format, blend: {color: blend, alpha: blend}}]},
        primitive: {topology: 'triangle-strip'}
    });
    const sampler = device.createSampler();
    const images = new WeakMap();
    const groupFor = skin => {
        const {_colorData: pixels, _width: width, _height: height} = skin._silhouette;
        const previous = images.get(skin);
        if (previous && previous.pixels === pixels && previous.version === skin.gpuVersion) return previous.group;
        if (!pixels || !width || !height || width > device.limits.maxTextureDimension2D ||
            height > device.limits.maxTextureDimension2D || pixels.length !== width * height * 4) return null;
        const texture = device.createTexture({format: 'rgba8unorm', size: [width, height],
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
        device.queue.writeTexture({texture}, pixels, {bytesPerRow: width * 4}, [width, height]);
        const group = device.createBindGroup({layout: pipeline.getBindGroupLayout(0),
            entries: [{binding: 0, resource: texture.createView()}, {binding: 1, resource: sampler}]});
        if (previous) previous.texture.destroy();
        images.set(skin, {pixels, texture, group, version: skin.gpuVersion});
        return group;
    };
    let vertices;
    let data = new Float32Array(0);
    return (renderer, eligible) => {
        const p = renderer._projection;
        if (p[1] || p[4] || p[3] || p[7] || p[15] !== 1) return false;
        const list = renderer._drawList;
        const sx = Math.abs(p[0]) * surface.width * 0.5;
        const sy = Math.abs(p[5]) * surface.height * 0.5;
        const runs = [];
        let count = 0;
        let run;
        if (data.length < list.length * 16) {
            if (vertices) vertices.destroy();
            data = new Float32Array(list.length * 32);
            vertices = device.createBuffer({size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST});
        }
        for (const id of list) {
            const d = renderer._allDrawables[id];
            if (!d || !d.getVisible()) continue;
            if (!eligible(d)) return false;
            const u = d.getUniforms();
            const alpha = d.enabledEffects ? u.u_ghost : 1;
            if (!alpha) continue;
            if (!run || run.skin !== d.skin) {
                run = {skin: d.skin, start: count, size: 0};
                runs.push(run);
            }
            run.size++;
            const m = u.u_modelMatrix;
            const pixels = d.skin._silhouette;
            if (!aligned(Math.hypot(m[0] * sx, m[1] * sy), pixels._width) ||
                !aligned(Math.hypot(m[4] * sx, m[5] * sy), pixels._height)) return false;
            const i = count++ * 16;
            data[i] = m[0] * p[0];
            data[i + 1] = m[1] * p[5];
            data[i + 2] = m[4] * p[0];
            data[i + 3] = m[5] * p[5];
            data[i + 4] = m[12] * p[0] + p[12];
            data[i + 5] = m[13] * p[5] + p[13];
            data[i + 6] = alpha;
            data[i + 7] = d.enabledEffects;
            if (d.enabledEffects) {
                data[i + 8] = u.u_color;
                data[i + 9] = u.u_brightness;
                data[i + 10] = u.u_saturation;
                data[i + 11] = u.u_lightness;
                data[i + 12] = u.u_fisheye;
                data[i + 13] = u.u_whirl;
                data[i + 14] = u.u_mosaic;
                data[i + 15] = u.u_pixelate * d.skin._costumeResolution;
            }
        }
        if (!count) return false;
        for (const batch of runs) {
            batch.group = groupFor(batch.skin);
            if (!batch.group) return false;
        }
        device.queue.writeBuffer(vertices, 0, data, 0, count * 16);
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({colorAttachments: [{view: context.getCurrentTexture().createView(),
            clearValue: renderer._backgroundColor4f, loadOp: 'clear', storeOp: 'store'}]});
        pass.setPipeline(pipeline);
        pass.setVertexBuffer(0, vertices);
        for (const batch of runs) {
            pass.setBindGroup(0, batch.group);
            pass.draw(4, batch.size, 0, batch.start);
        }
        pass.end();
        device.queue.submit([encoder.finish()]);
        return true;
    };
};

// Keep the display independent of either device so a lost GPU can return to WebGL.
export const workerStage = async (canvas, runtime) => {
    if (typeof Window !== 'undefined' || !navigator.gpu || !(canvas instanceof OffscreenCanvas)) return;
    try {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter) return;
        const device = await adapter.requestDevice();
        const surface = new OffscreenCanvas(canvas.width, canvas.height);
        const webgl = new OffscreenCanvas(canvas.width, canvas.height);
        const draw = await stagePipeline(device, surface);
        const display = canvas.getContext('bitmaprenderer');
        if (!display) return;
        let active = true;
        runtime.circleCompute = circleCompute(device);
        const pixels = pixelCollision(device);
        const disable = () => {
            active = false;
            runtime.circleCompute = null;
            runtime.renderer?.requestRedraw?.();
        };
        device.lost.then(disable);
        device.addEventListener('uncapturederror', disable);
        return {
            webgl,
            frames: 0,
            get pixels() { return active ? pixels : null; },
            draw(renderer, eligible) {
                if (!active || renderer._drawList.length < 128) return false;
                try {
                    if (surface.width !== webgl.width) surface.width = webgl.width;
                    if (surface.height !== webgl.height) surface.height = webgl.height;
                    if (!draw(renderer, eligible)) return false;
                    this.present(surface);
                    this.frames++;
                    return true;
                } catch {
                    disable();
                    return false;
                }
            },
            present(source = webgl) {
                if (canvas.width !== source.width) canvas.width = source.width;
                if (canvas.height !== source.height) canvas.height = source.height;
                display.transferFromImageBitmap(source.transferToImageBitmap());
            }
        };
    } catch {
        return undefined;
    }
};
