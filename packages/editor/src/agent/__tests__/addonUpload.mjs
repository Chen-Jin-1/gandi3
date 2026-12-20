// Real upload state machine and VM, no device credentials or development server.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {EventEmitter} from 'node:events';

const vm = createRequire(import.meta.url)('../../../../vm/test/fixtures/make-test-vm.js')();
const root = fileURLToPath(new URL('../../../', import.meta.url));
globalThis.window = Object.assign(new EventEmitter(), {clearTimeout, setTimeout});
globalThis.fixture = {vm, approval:false, asks:0, plugins:[], collab:{}, imports:0};
const fixtures = {
    'react':'export const useSyncExternalStore=()=>{};',
    '@/vm/engine':'export const engine={vm:fixture.vm};',
    '@/collab/session':'export const getCollabState=()=>fixture.collab;',
    '@/i18n':'export const t=s=>s;',
    '@/ui/ask':'export const ask=async()=>{fixture.asks++;return fixture.approval;};',
    '@/plugins/registry':'export const listEntries=()=>[],listPanels=()=>[];',
    '@/plugins/loader':`export const listPlugins=()=>fixture.plugins;
        export const uninstallPlugin=()=>{fixture.plugins=[];};
        export const installModule=mod=>{mod.setup({});fixture.plugins=[mod];return mod;};`,
    './addonSession':`export const bindAddonCommand=()=>{},setRunnerAddon=v=>{fixture.runner=v;};
        export const importAddon=s=>{fixture.imports++;return import('data:text/javascript;base64,'+Buffer.from(s).toString('base64')+'#'+Math.random());};`
};
const {outputFiles} = await build({entryPoints:['src/agent/addonDev.ts'],absWorkingDir:root,platform:'node',format:'esm',
    bundle:true,write:false,plugins:[{name:'addon-fixture',setup(b){
        b.onResolve({filter:/.*/},a=>Object.hasOwn(fixtures,a.path)?{path:a.path,namespace:'mock'}:undefined);
        b.onLoad({filter:/.*/,namespace:'mock'},a=>({contents:fixtures[a.path]}));
    }}]});
const api = await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
const stop = api.startAddonDev();
const source = n => `Scratch.extensions.register(new class {
    getInfo(){return {id:'uploadTest',name:'Upload',blocks:[{opcode:'value',blockType:'reporter',text:'value'}]};}
    value(){return ${n};}
});`;
const send = (code, watched=false, kind='extension') => api.addonCommand('upload',undefined,{
    check(){},signal:new AbortController().signal,upload:{filename:'demo.js',kind,source:code,watched}
});
try {
    await assert.rejects(send(source(1)),{code:'E_ADDON_DISABLED'});
    api.setAddonOption('enabled',true);
    const denied = [{joining:true}, {room:'test',perms:[]}];
    for (const collab of denied) {
        fixture.collab = collab;
        await assert.rejects(send(source(1)),{code:'E_PERM'});
    }
    assert.equal(fixture.asks,0);
    fixture.collab = {};
    await assert.rejects(send(source(1)),{code:'E_APPROVAL'});
    assert.equal(vm.extensionManager.isExtensionLoaded('uploadTest'),false);
    fixture.approval=true;
    assert.equal((await send(source(1))).id,'uploadTest');
    const value=()=>vm.runtime._primitives.uploadTest_value({});
    assert.equal(value(),1);
    await assert.rejects(send('invalid syntax !',true),{code:'E_ADDON_LOAD'});
    assert.equal(value(),1);
    await send(source(2),true);
    assert.equal(value(),2);
    assert.equal(fixture.runner.source,source(2));
    api.setAddonOption('hot',false);
    const bad = await send('invalid syntax !',true);
    for (let attempt=0; attempt<2; attempt++) {
        await assert.rejects(api.addonCommand('reload','uploadTest'),{code:'E_ADDON_LOAD'});
        const status=await api.addonCommand('list');
        assert.equal(status.revision,bad.revision);
        assert.equal(status.loadedRevision,bad.loadedRevision);
        assert.match(status.error,/SyntaxError/);
        assert.equal(value(),2);
        assert.equal(fixture.runner.source,source(2));
    }
    assert.equal((await send(source(3),true)).pending,true);
    const before=fixture.imports;
    for (const collab of denied) {
        fixture.collab=collab;
        await api.refresh(true); // Settings reload has no CLI operation context.
        assert.match((await api.addonCommand('list')).error,/当前无法加载开发模块/);
        assert.equal(fixture.imports,before);
        assert.equal(value(),2);
        await assert.rejects(api.addonCommand('reload','uploadTest'),{code:'E_PERM'});
    }
    fixture.collab={room:'test',perms:['edit.project']};
    assert.equal(value(),2);
    await api.addonCommand('reload','uploadTest');
    assert.equal(value(),3);
    assert.equal(fixture.asks,2);
    await api.addonCommand('unload','uploadTest');
    assert.equal(fixture.runner,undefined);
    await assert.rejects(send(source(4),true),{code:'E_ADDON_DISCONNECTED'});
    await send('export default {id:"demo", setup(){}}',false,'plugin');
    assert.equal(fixture.plugins.length,1);
    const original=fixture.plugins[0];
    await assert.rejects(send('fixture.collab={joining:true}; export default {id:"demo",setup(){}}',false,'plugin'),{code:'E_PERM'});
    assert.equal(fixture.plugins[0],original,'permission lost during import must block replacement');
    fixture.collab={};
    await send('window.demo={id:"demo",setup(){},name:"updated"}',false,'plugin');
    assert.equal(fixture.plugins[0].name,'updated');
    await send('"use strict";\nvar Gandi_demo_plugin = (()=>({default:{id:"demo",setup(){},name:"bundle"}}))();',false,'plugin');
    assert.equal(fixture.plugins[0].name,'bundle');
    vm.emit('PROJECT_LOADING');
    assert.equal(fixture.plugins.length,0);
    assert.equal((await api.addonCommand('list')).trusted,false);
    const manifest={protocol:1,id:'demo',name:'Demo',types:['plugin'],key:'x'.repeat(124),revision:1,error:''};
    const fetch=globalThis.fetch;
    const requests=[];
    try {
        globalThis.fetch=async url=>{
            requests.push(new URL(url).pathname);
            return Response.json(manifest);
        };
        await api.refresh();
        api.trustAddon(manifest);
        for (const collab of denied) {
            fixture.collab=collab;
            await api.refresh(true);
            assert.match((await api.addonCommand('list')).error,/当前无法加载开发模块/);
        }
        assert.deepEqual(requests,['/manifest','/manifest','/manifest'],'blocked DevKit loads stop before bundle download');
    } finally { globalThis.fetch=fetch; }
    console.log('Addon development: collaboration permissions, consent, VM replacement, pending retries, plugin and project reset passed');
} finally { stop(); vm.quit(); }
