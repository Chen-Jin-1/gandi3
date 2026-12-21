import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {uploadAddon} from '../lib/addon-upload.mjs';
import {validateToolArgs} from '../lib/tool-contract.mjs';

test('watch follows atomic saves, serializes uploads and stops when another project is bound', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'gandi-addon-'));
    const file = path.join(dir,'demo.js');
    const binding = {session:'initial', generation:'1', endpoint:'fixture'};
    const calls = [];
    try {
        fs.writeFileSync(file,'export default 1');
        await assert.rejects(uploadAddon({file, kind:'plugin', watch:true, output:()=>{}, binding:()=>({...binding}),
            readUtf8:f=>fs.readFileSync(f,'utf8'), request:async (method, args, options) => {
                validateToolArgs(method, args);
                calls.push([args.source, args.watched, options.session]);
                if (calls.length === 1) {
                    fs.writeFileSync(file+'.tmp','export default 2');
                    fs.renameSync(file+'.tmp',file);
                } else binding.generation = '2';
            }}), {code:'E_PROJECT_CHANGED'});
        assert.deepEqual(calls,[['export default 1',false,undefined],['export default 2',true,'initial']]);
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('the bridge refuses path-based reads, empty uploads and source on non-upload actions', () => {
    const payload = {action:'upload', filename:'demo.js', kind:'extension', source:'export default {}'};
    for (const patch of [{filename:'../demo.js'}, {filename:'C:\\x.js'}, {source:'  '}, {kind:'other'},
        {action:'test', id:'demo'}, {source:'汉'.repeat(1500000)}]) {
        assert.throws(()=>validateToolArgs('dev_addon',{...payload,...patch}), {code:'E_ARGS'});
    }
});
