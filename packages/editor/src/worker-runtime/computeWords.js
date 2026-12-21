export const computeWords = (device, code) => {
    let pipeline;
    let busy = false;
    return async (input, size, jobs = size) => {
        if (busy) return null;
        busy = true;
        const buffers = [];
        const allocate = (size, usage) => {
            const buffer = device.createBuffer({size, usage});
            buffers.push(buffer);
            return buffer;
        };
        try {
            pipeline ||= await device.createComputePipelineAsync({layout: 'auto',
                compute: {module: device.createShaderModule({code}), entryPoint: 'main'}});
            const bytes = size * 4;
            const data = allocate(input.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
            const result = allocate(bytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
            const read = allocate(bytes, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
            device.queue.writeBuffer(data, 0, input);
            const encoder = device.createCommandEncoder();
            const pass = encoder.beginComputePass();
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, device.createBindGroup({layout: pipeline.getBindGroupLayout(0),
                entries: [data, result].map((buffer, binding) => ({binding, resource: {buffer}}))}));
            pass.dispatchWorkgroups(Math.ceil(jobs / 64));
            pass.end();
            encoder.copyBufferToBuffer(result, 0, read, 0, bytes);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            return new Uint32Array(read.getMappedRange().slice(0));
        } finally {
            for (const buffer of buffers) buffer.destroy();
            busy = false;
        }
    };
};
