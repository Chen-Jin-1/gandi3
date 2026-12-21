import assert from 'node:assert/strict';
import test from 'node:test';
import {decodeMsAdpcmWav} from './msAdpcm.ts';

// 一个预测系数对 (256, 0)，每声道两个起始样本，再接一个压缩字节。
function fixture(channels) {
    const size = 7 * channels + 1;
    const buf = Buffer.alloc(54 + size + (size & 1));
    buf.write('RIFF');
    buf.writeUInt32LE(buf.length - 8, 4);
    buf.write('WAVEfmt ', 8);
    buf.writeUInt32LE(26, 16);
    buf.writeUInt16LE(2, 20);
    buf.writeUInt16LE(channels, 22);
    buf.writeUInt32LE(22050, 24);
    buf.writeUInt16LE(size, 32);
    buf.writeUInt16LE(4, 34);
    buf.writeUInt16LE(8, 36);
    buf.writeUInt16LE(2 + 2 / channels, 38);
    buf.writeUInt16LE(1, 40);
    buf.writeInt16LE(256, 42);
    buf.write('data', 46);
    buf.writeUInt32LE(size, 50);
    for (let ch = 0; ch < channels; ch++) {
        buf.writeInt16LE(16, 54 + channels + ch * 2);
        buf.writeInt16LE(100 - 200 * ch, 54 + channels * 3 + ch * 2);
        buf.writeInt16LE(10 - 20 * ch, 54 + channels * 5 + ch * 2);
    }
    buf[54 + size - 1] = 0x1f;
    return buf;
}

test('Microsoft ADPCM separates stereo nibbles and preserves sample rate', () => {
    const wav = Buffer.from(decodeMsAdpcmWav(fixture(2).buffer));
    assert.equal(wav.readUInt16LE(20), 1);
    assert.equal(wav.readUInt16LE(22), 2);
    assert.equal(wav.readUInt32LE(24), 22050);
    assert.deepEqual(Array.from({length: 6}, (_, i) => wav.readInt16LE(44 + 2 * i)), [10, -10, 100, -100, 116, -116]);
});

test('mono uses high nibble first, PCM and IMA pass through', () => {
    const input = fixture(1);
    const wav = Buffer.from(decodeMsAdpcmWav(input.buffer));
    assert.deepEqual([44, 46, 48, 50].map(i => wav.readInt16LE(i)), [10, 100, 116, 100]);
    for (const tag of [1, 17]) {
        input.writeUInt16LE(tag, 20);
        assert.equal(decodeMsAdpcmWav(input.buffer), null);
    }
});

test('invalid predictor and zero block size are rejected', () => {
    const bad = fixture(2);
    bad[54] = 1;
    assert.throws(() => decodeMsAdpcmWav(bad.buffer));
    bad[54] = 0;
    bad.writeUInt16LE(0, 32);
    assert.throws(() => decodeMsAdpcmWav(bad.buffer));
});
