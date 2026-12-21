// SPDX-License-Identifier: MIT
// node tests/e2e/pixel-collision.mjs
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import puppeteer from 'puppeteer-core';
import {browserPath} from './lib.mjs';

const editor = new URL('../../packages/editor/', import.meta.url);
const {build} = createRequire(new URL('package.json', editor))('esbuild');
const bundle = await build({
    entryPoints: [fileURLToPath(new URL('src/worker-runtime/pixelCollision.js', editor))],
    bundle: true, write: false, platform: 'browser', globalName: 'collision'
});
const server = createServer((req, res) => res.end('<!doctype html><title>Pixel collision</title>'));
const browser = await puppeteer.launch({
    executablePath: browserPath(), headless: true,
    args: ['--enable-unsafe-webgpu', '--enable-unsafe-swiftshader', '--use-angle=swiftshader']
});
try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.addScriptTag({content: bundle.outputFiles[0].text});
    const result = await page.evaluate(async () => {
        const device = await (await navigator.gpu.requestAdapter()).requestDevice();
        const gpu = window.collision.pixelCollision(device);
        const region = {left: -97, bottom: -83, right: 96, top: 83};
        const make = (version, swap, fill) => {
            const stride = 9;
            const words = new Uint32Array(stride * 257);
            for (let y = 0; y <= 256; y++) {
                for (let x = 0; x <= 256; x++) {
                    if (fill(x - 128, y - 128)) words[y * stride + (x >>> 5)] |= 1 << (x & 31);
                }
            }
            return {maskVersion: version, words, stride, pw: 257, ph: 257, wm1: 256, hm1: 256, offX: 0, offY: 0,
                m0: swap ? 0 : -1 / 256, m1: swap ? 1 / 256 : 0, m4: swap ? -1 / 256 : 0,
                m5: swap ? 0 : 1 / 256, m12: 0, m13: 0};
        };
        const ring = make(1, false, (x, y) => x*x + y*y >= 64*64);
        const disk = make(2, true, (x, y) => x*x + y*y <= 54*54);
        const edge = make(3, false, (x, y) => x === 96 && y === 83);
        const wait = async count => {
            for (let i = 0; i < 300 && gpu.completed < count; i++) await new Promise(r => setTimeout(r, 10));
            if (gpu.completed !== count) throw new Error('Missing GPU readback');
        };
        gpu.prepare(region, ring, [disk], false);
        // The renderer reuses its plans and rectangles immediately after submission.
        disk.maskVersion++;
        if (gpu.lookup(region, ring, [disk]) !== null) throw new Error('Read before completion');
        await wait(1);
        if (gpu.lookup(region, ring, [disk]) !== null) throw new Error('Stale silhouette');
        disk.maskVersion--;
        let checks = 0;
        for (let dy = -12; dy <= 12; dy++) {
            for (let dx = -12; dx <= 12; dx++) {
                disk.m12 = dy / 256;
                disk.m13 = -dx / 256;
                let hit = false;
                for (let y = -68; y <= 68 && !hit; y++) {
                    for (let x = -68; x <= 68; x++) {
                        if (x*x + y*y >= 4096 && (x-dx)**2 + (y-dy)**2 <= 2916) {
                            hit = true;
                            break;
                        }
                    }
                }
                if (gpu.lookup(region, ring, [disk]) !== hit) throw new Error('Incorrect translated overlap');
                checks++;
            }
        }
        disk.m12 = disk.m13 = 0;
        gpu.prepare(region, ring, [disk, edge], true);
        await wait(2);
        for (let right = -60; right <= 96; right++) {
            const hit = gpu.lookup({...region, right}, ring, [disk, edge]);
            if (hit !== (right === 96)) throw new Error('Incorrect final word');
            checks++;
        }
        if (gpu.lookup(region, ring, [edge, disk]) !== null) throw new Error('Changed candidates');
        if (gpu.lookup(region, ring, [{...disk, m1: 0.2}]) !== null) throw new Error('Changed transform');
        device.destroy();
        return {checks, hits: gpu.hits};
    });
    assert.deepEqual(result, {checks: 782, hits: 782});
    console.log(result);
} finally {
    server.close();
    await browser.close();
}
