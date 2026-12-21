// Microsoft ADPCM (WAVE_FORMAT_ADPCM = 2) 与 Scratch 的 IMA ADPCM (17) 编码不同。
// 导入时展开为 PCM16，后续播放、编辑和导出都走普通 WAV。
const factors = [230, 230, 230, 230, 307, 409, 512, 614, 768, 614, 512, 409, 307, 230, 230, 230];

export function decodeMsAdpcmWav(buffer: ArrayBuffer): Uint8Array | null {
    const src = new DataView(buffer);
    const u16 = (i: number) => src.getUint16(i, true);
    const i16 = (i: number) => src.getInt16(i, true);
    const u32 = (i: number) => src.getUint32(i, true);
    if (buffer.byteLength < 12 || u32(0) !== 0x46464952 || u32(8) !== 0x45564157) return null;
    let fmt = 0;
    let fmtSize = 0;
    let data = 0;
    let size = 0;
    let fact = 0;
    for (let at = 12; at + 8 <= buffer.byteLength;) {
        const id = u32(at);
        const n = u32(at + 4);
        at += 8;
        if (id === 0x20746d66 && n >= 2 && at + 2 <= buffer.byteLength) { // fmt
            if (u16(at) !== 2) return null;
            fmt = at;
            fmtSize = n;
        }
        if (at + n > buffer.byteLength) break;
        if (id === 0x74636166 && n >= 4) fact = u32(at); // fact
        if (id === 0x61746164) { // data
            data = at;
            size = n;
        }
        at += n + (n & 1);
    }
    if (!fmt) return null;
    if (!data || fmtSize < 22 || fmt + fmtSize > buffer.byteLength) throw new Error('Invalid ADPCM header');
    const channels = u16(fmt + 2);
    const rate = u32(fmt + 4);
    const block = u16(fmt + 12);
    const frames = u16(fmt + 18);
    const count = u16(fmt + 20);
    const header = channels * 7;
    if ((channels !== 1 && channels !== 2) || !rate || rate > 768000 || u16(fmt + 14) !== 4 ||
        !count || 22 + count * 4 > fmtSize || block < header || frames < 2 ||
        frames !== 2 + (block - header) * 2 / channels || size < header) throw new Error('Invalid ADPCM format');
    const tail = size % block;
    const available = Math.floor(size / block) * frames + (tail >= header ? 2 + (tail - header) * 2 / channels : 0);
    // 有的编码器逐块漏算了开头两个采样。fact 只用来裁掉最后一块的填充。
    const length = fact > available - frames && fact > 0 && fact <= available ? fact : available;
    const bytes = length * channels * 2;
    if (bytes > 0xffffffff - 44) throw new Error('WAV too large');
    const result = new Uint8Array(44 + bytes);
    const out = new DataView(result.buffer);
    out.setUint32(0, 0x52494646); // RIFF
    out.setUint32(4, bytes + 36, true);
    out.setUint32(8, 0x57415645); // WAVE
    out.setUint32(12, 0x666d7420); // fmt
    out.setUint32(16, 16, true);
    out.setUint16(20, 1, true);
    out.setUint16(22, channels, true);
    out.setUint32(24, rate, true);
    out.setUint32(28, rate * channels * 2, true);
    out.setUint16(32, channels * 2, true);
    out.setUint16(34, 16, true);
    out.setUint32(36, 0x64617461); // data
    out.setUint32(40, bytes, true);
    for (let pos = data, start = 0; start < length; pos += block, start += frames) {
        const n = Math.min(frames, length - start);
        for (let ch = 0; ch < channels; ch++) {
            const predictor = src.getUint8(pos + ch);
            if (predictor >= count) throw new Error('Invalid ADPCM predictor');
            const a = i16(fmt + 22 + predictor * 4);
            const b = i16(fmt + 24 + predictor * 4);
            let delta = u16(pos + channels + ch * 2);
            let last = i16(pos + channels * 3 + ch * 2);
            let prev = i16(pos + channels * 5 + ch * 2);
            let dest = 44 + (start * channels + ch) * 2;
            out.setInt16(dest, prev, true);
            dest += channels * 2;
            if (n > 1) out.setInt16(dest, last, true);
            for (let i = 2; i < n; i++) {
                const half = (i - 2) * channels + ch;
                const packed = src.getUint8(pos + header + (half >> 1));
                const code = half & 1 ? packed & 15 : packed >> 4;
                const sample = Math.trunc((last * a + prev * b) / 256) + (code < 8 ? code : code - 16) * delta;
                prev = last;
                last = Math.max(-32768, Math.min(32767, sample));
                delta = Math.max(16, Math.floor(delta * factors[code] / 256));
                dest += channels * 2;
                out.setInt16(dest, last, true);
            }
        }
    }
    return result;
}
