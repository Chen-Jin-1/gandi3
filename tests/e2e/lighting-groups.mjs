// SPDX-License-Identifier: MIT
// 在编辑器开发服务器上运行 node tests/e2e/lighting-groups.mjs
import assert from 'node:assert/strict';
import {launch, boot, sleep} from './lib.mjs';

const {browser, page} = await launch();
try {
    page.on('console', m => {
        if (m.text().startsWith('lighting:')) console.log(m.text().slice(0, 350));
    });
    await boot(page, {timeout: 60000});
    await page.evaluate(async () => {
        const vm = window.__engine.vm;
        if (!vm.extensionManager.isExtensionLoaded('gandiLighting')) {
            await vm.extensionManager.loadExtensionURL(location.origin + '/engine/gandi-lighting.js');
        }
        const m = await import('/src/engine/pages/fx/data.ts');
        const a = m.sprites()[0];
        await vm.duplicateSprite(a.id);
        const b = m.sprites().find(t => t !== a);
        a.setVisible(false);
        b.setVisible(false);
        m.setScene({on: true, ambientIntensity: 0, bloom: 0, sun: false, mist: 0});
        for (const [name, color] of [['red', '#ff0000'], ['blue', '#0000ff']]) {
            m.addLight({x: 0, y: 0}, null, {...m.lightingModel().fresh.sceneLight(), color,
                lightGroup: name, intensity: 100, radius: 500, falloff: 0, halo: 100}, name);
        }
        m.setMaterial(a, '', {lightGroups: [['red', 100]], relief: 0});
        m.setMaterial(b, '', {lightGroups: [['blue', 100]], relief: 0});
        window.testNames = [a.getName(), b.getName()];
        console.log('lighting:', window.__GANDI_ENGINE_BUILD__, JSON.stringify(window.testNames));
    });
    await sleep(300);
    const sample = () => page.evaluate(async () => {
        const vm = window.__engine.vm;
        const r = vm.runtime.renderer;
        const m = await import('/src/engine/pages/fx/data.ts');
        const ext = m.lightingHandle().extension;
        const [a, b] = window.testNames.map(name => m.sprites().find(t => t.getName() === name));
        // 模拟高级画笔 v2 首次落笔，画布在材质同步以后才创建，两个角色都隐藏。
        [a, b].forEach((target, i) => {
            const skinID = r.createCanvasSkin();
            const drawableID = r.createDrawable('sprite');
            r.updateDrawableSkinId(drawableID, skinID);
            r.updateDrawablePosition(drawableID, [-240, 180]);
            target.setCustomState('CCW.CanvasV2', {skinID, drawableID});
            const ctx = r.getCanvasSkin(skinID).getCanvas().getContext('2d');
            ctx.resetTransform();
            ctx.fillStyle = '#aaa';
            ctx.fillRect(180 + 60 * i, 150, 60, 60);
            r.updateCanvasSkin(skinID);
        });
        const read = () => {
            ext.lightRig.refresh();
            ext.materialRig.refresh();
            ext.lighting.flush();
            r.dirty = true;
            r.draw();
            const gl = r.gl;
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            const px = [-30, 30, 90].map(x => {
                const out = new Uint8Array(4);
                gl.readPixels((x + 240) * gl.canvas.width / 480, gl.canvas.height / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
                return Array.from(out.slice(0, 3));
            });
            if (gl.getError() || r.lighting.error) throw Error(r.lighting.error || 'GL error');
            return px;
        };
        const initial = read();
        ext.setGroupReceive({GROUP: 'red', VALUE: 50}, {target: a});
        const half = read();
        ext.setGroupReceive({GROUP: 'blue', VALUE: 100}, {target: a});
        const both = read();
        ext.switchLight({NAME: 'blue', ONOFF: 'off'}, {target: b});
        const off = read();
        ext.setMine({PROP: 'receive', VALUE: 0}, {target: b});
        const ui = read();
        ext.setGroupReceive({GROUP: 'blue', VALUE: 0}, {target: a});
        ext.setLightGroup({NAME: 'red', GROUP: 'blue'}, {target: a});
        const moved = read();
        ext.setLightGroup({NAME: 'red', GROUP: ''}, {target: a});
        ext.setLight({NAME: 'red', PROP: 'halo', VALUE: 0}, {target: a});
        const global = read();
        return {initial, half, both, off, ui, moved, global};
    });
    const first = await sample();
    console.log(first);
    await page.evaluate(async () => {
        const e = window.__engine;
        const blob = await e.vm.saveProjectSb3();
        await e.loadProject(await blob.arrayBuffer());
    });
    await sleep(600);
    assert.deepEqual(await sample(), first);
    const {initial, half, both, off, ui, moved, global} = first;
    assert.ok(initial[0][0] > 100 && initial[0][2] < 3);
    assert.ok(initial[1][2] > 100 && initial[1][0] < 3);
    assert.ok(initial[2].every(v => v < 3));
    assert.ok(Math.abs(half[0][0] * 2 - initial[0][0]) < 4);
    assert.deepEqual(half[1], initial[1]);
    assert.deepEqual(both[0], [half[0][0], 0, initial[1][2]]);
    assert.deepEqual(both[1], initial[1]);
    assert.deepEqual(global[0], initial[0]);
    assert.ok(global[2][0] > 100);
    assert.deepEqual(off[0], half[0]);
    assert.ok(off[1].every(v => v < 3));
    assert.ok(ui[1].every(v => Math.abs(v - 170) < 3));
    assert.deepEqual(ui[1], moved[1]);
    assert.ok(moved[0].every(v => v < 3));
    assert.deepEqual(page.errs, []);
    console.log('灯组、画布和 SB3 往返通过');
} finally {
    await browser.close();
}
