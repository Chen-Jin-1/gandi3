// Real upload state machine and VM, no device credentials or development server.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {EventEmitter} from 'node:events';

const vm = createRequire(import.meta.url)('../../../../vm/test/fixtures/make-test-vm.js')();
const root = fileURLToPath(new URL('../../../', import.meta.url));
globalThis.window = Object.assign(new EventEmitter(), {clearTimeout, setTimeout});
globalThis.fixture = {vm, approval:false, asks:0, plugins:[]};
const fixtures = {
    'react':'export const useSyncExternalStore=()=>{};',
    '@/vm/engine':'export const engine={vm:fixture.vm};',
    '@/collab/session':'export const getCollabState=()=>({});',
    '@/i18n':'export const t=s=>s;',
    '@/ui/ask':'export const ask=async()=>{fixture.asks++;return fixture.approval;};',
    '@/plugins/registry':'export const listEntries=()=>[],listPanels=()=>[];',
    '@/plugins/loader':`export const listPlugins=()=>fixture.plugins;
        export const uninstallPlugin=()=>{fixture.plugins=[];};
        export const installModule=mod=>{mod.setup({});fixture.plugins=[mod];return mod;};`,
    './addonSession':`export const bindAddonCommand=()=>{},setRunnerAddon=v=>{fixture.runner=v;};
        export const importAddon=s=>import('data:text/javascript;base64,'+Buffer.from(s).toString('base64')+'#'+Math.random());`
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
    assert.equal((await send(source(3),true)).pending,true);
    assert.equal(value(),2);
    await api.addonCommand('reload','uploadTest');
    assert.equal(value(),3);
    assert.equal(fixture.asks,2);
    await api.addonCommand('unload','uploadTest');
    assert.equal(fixture.runner,undefined);
    await assert.rejects(send(source(4),true),{code:'E_ADDON_DISCONNECTED'});
    await send('export default {id:"demo", setup(){}}',false,'plugin');
    assert.equal(fixture.plugins.length,1);
    await send('window.demo={id:"demo",setup(){},name:"updated"}',false,'plugin');
    assert.equal(fixture.plugins[0].name,'updated');
    await send('"use strict";\nvar Gandi_demo_plugin = (()=>({default:{id:"demo",setup(){},name:"bundle"}}))();',false,'plugin');
    assert.equal(fixture.plugins[0].name,'bundle');
    vm.emit('PROJECT_LOADING');
    assert.equal(fixture.plugins.length,0);
    assert.equal((await api.addonCommand('list')).trusted,false);
    console.log('Standalone upload: consent, VM replacement, failed save, pending update, plugin and project reset passed');
} finally { stop(); vm.quit(); }
