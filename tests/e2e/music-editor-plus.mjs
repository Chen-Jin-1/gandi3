// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {launch, boot, URL} from './lib.mjs';

const {browser, page} = await launch();
try {
    await boot(page);
    // Warm the module before testing edits made inside the host's autosave window.
    await page.addScriptTag({url: new globalThis.URL('gandi3-music-editor-plus.js', URL).href});
    const soundButton = 'button[data-entry="sounds"][data-where="bar"]';
    if (!await page.$('.s2-sl-add')) {
        if (await page.$(`${soundButton}.is-on`)) await page.click(soundButton);
        await page.click(soundButton);
    }
    const enter = async () => {
        await page.waitForSelector('.s2-sl-add button', {visible: true});
        await page.click('.s2-sl-add button');
        const handle = await page.waitForFunction(() => [...document.querySelectorAll('.s2-sl-drop-item')]
            .find(el => /^(新建乐曲Plus|New Song Plus)$/.test(el.textContent.trim())));
        await handle.asElement().click();
        await page.waitForSelector('.gmw-title', {visible: true});
    };
    const leave = async () => {
        await page.click('.s2-shell button:is([title="返回声音库"],[title="Back to sound library"])');
        await page.waitForSelector('.s2-sl-add button', {visible: true});
    };
    const oldId = await page.evaluate(() => window.__sound2.loadedId);
    await enter();
    const menu = '.gmw-project-btn';
    await page.waitForFunction(selector => {
        const button = document.querySelector(selector);
        if (!button) return false;
        const rect = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    }, {}, menu);
    await page.click(menu);
    const title = await page.waitForFunction(() => [...document.querySelectorAll('.gmw-drawer.open .gmw-field')]
        .find(el => el.querySelector('label')?.textContent === '标题')?.querySelector('input'));
    await title.asElement().evaluate(el => {
        el.value = 'Autosave regression';
        el.dispatchEvent(new Event('change', {bubbles: true}));
    });
    const newIdHandle = await page.waitForFunction(id => {
        const loaded = window.__sound2.loadedId;
        return loaded && loaded !== id ? loaded : false;
    }, {}, oldId);
    const newId = await newIdHandle.jsonValue();
    assert.match(await page.$eval('.gmw-title', el => el.textContent), /Autosave regression/);
    const soundName = await page.evaluate(id => window.__engine.vm.runtime.targets
        .flatMap(target => target.sprite?.sounds ?? []).find(sound => sound.id === id)?.name, newId);
    assert.ok(soundName);
    await leave();
    await enter();
    assert.doesNotMatch(await page.$eval('.gmw-title', el => el.textContent), /Autosave regression/);
    await leave();
    const row = await page.waitForFunction(name => [...document.querySelectorAll('.s2-sl-card, .s2-sl-row')]
        .find(el => el.title === name), {}, soundName);
    await row.asElement().click({clickCount: 2});
    const plus = '.s2-float.is-shapes button[title="Plus"]';
    await page.waitForSelector(plus, {visible: true});
    await page.click(plus);
    await page.waitForSelector('.gmw-title', {visible: true});
    assert.match(await page.$eval('.gmw-title', el => el.textContent), /Autosave regression/);
    await page.click('.s2-float.is-shapes button:is([title="波形"],[title="Waveform"])');
    await page.waitForSelector('.s2-plus-workshop[inert]');
    await page.click(plus);
    await page.waitForSelector('.s2-plus-workshop.is-active:not([inert])');
    assert.match(await page.$eval('.gmw-title', el => el.textContent), /Autosave regression/);
    // Use an actual portable project file + the real VM, then pack/reload the .sb3.
    await page.evaluate(() => {
        const {Model, Wav} = window.__GMW__;
        const project = Model.applyTemplate('blank');
        project.title = 'Portable browser sample';
        const track = project.tracks[0];
        track.audio.push({id: 'test-clip', sampleId: 'test-wav', start: 0, dur: 2, offset: 0, gain: 1});
        const audio = Float32Array.from({length: 800}, (_, i) => 0.1 * Math.sin(i * 0.17));
        const wav = Wav.encode([audio], 8000);
        const data = btoa(String.fromCharCode(...wav));
        const file = new File([JSON.stringify({...JSON.parse(Model.serialize(project)),
            samples: [{id: 'test-wav', name: 'test.wav', data}]})], 'test.gmw.json');
        document.querySelector('.gmw-project-btn').click();
        const open = [...document.querySelectorAll('.gmw-drawer.open button')]
            .find(el => el.textContent === '打开工程');
        const click = HTMLInputElement.prototype.click;
        try {
            HTMLInputElement.prototype.click = function () {
                if (this.type !== 'file') return click.call(this);
                const files = new DataTransfer();
                files.items.add(file);
                this.files = files.files;
                this.dispatchEvent(new Event('change'));
            };
            open.click();
        } finally {
            HTMLInputElement.prototype.click = click;
        }
    });
    await page.waitForFunction(() => document.querySelector('.gmw-title').textContent === 'Portable browser sample');
    await page.evaluate(() => [...document.querySelectorAll('.gmw-drawer.open button')]
        .find(el => el.textContent === '保存到作品').click());
    await page.waitForFunction(() => window.__engine.vm.runtime.gandi.assets
        .some(file => file.name.endsWith('Portable browser sample')));
    const sample = await page.evaluate(async () => {
        const {vm} = window.__engine;
        const lookup = () => vm.runtime.gandi.assets.find(file => file.name.endsWith('Portable browser sample'));
        const saved = JSON.parse(lookup().asset.decodeText()).samples[0];
        const bytes = await (await vm.saveProjectSb3()).arrayBuffer();
        await window.__engine.loadProject(bytes);
        const reloaded = JSON.parse(lookup().asset.decodeText()).samples[0];
        return {sameBytes: reloaded.data === saved.data, name: reloaded.name, header: atob(reloaded.data).slice(0, 4)};
    });
    assert.deepEqual(sample, {sameBytes: true, name: 'test.wav', header: 'RIFF'});
    assert.deepEqual(page.errs, []);
    console.log('Plus browser: autosave promotion, independent drafts and portable SB3 samples passed');
} finally {
    await browser.close();
}
