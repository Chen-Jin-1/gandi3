import {computeWords} from './computeWords';

// One invocation produces a complete 32-bit word. Integer limits are checked by the VM.
const code = `
@group(0) @binding(0) var<storage,read> circles: array<vec4i>;
@group(0) @binding(1) var<storage,read_write> hits: array<u32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
    let total = arrayLength(&circles);
    let n = u32(circles[0].w);
    let offset = select(n, 0u, n == total);
    let words = (n + 31u) / 32u;
    let i = gid.x / words;
    if (i + offset >= total) { return; }
    let a = circles[i + offset];
    let start = (gid.x % words) * 32u;
    var bits = 0u;
    for (var k = 0u; k < 32u && start + k < n; k++) {
        let b = circles[start + k];
        let d = a.xy - b.xy;
        let r = a.z + b.z;
        if (i + offset != start + k && d.x*d.x + d.y*d.y <= r*r) { bits |= 1u << k; }
    }
    hits[gid.x] = bits;
}`;

export const circleCompute = device => {
    const compute = computeWords(device, code);
    return (input, n = input.length / 4) => {
        input[3] = n;
        const rows = input.length / 4 === n ? n : input.length / 4 - n;
        return compute(input, rows * Math.ceil(n / 32));
    };
};
