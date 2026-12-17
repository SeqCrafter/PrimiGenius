import assert from 'node:assert/strict';
import {test} from 'node:test';
import {buildJob, listOptions} from './parameters.mjs';
test('keeps UTF-8 paths, checkbox values and visible file IDs', () => {
    const fields = [[{type:'file',id:'reads'},'/data/中文 文件.fastq\n',false],
        [{type:'checkbox',id:'gzip',value:'yes'},'',true],
        [{type:'number',id:'threads'},'8',false]];
    const job = buildJob({id:'fixture'},fields,'/tmp/out','test');
    assert.deepEqual(job.params.reads,['/data/中文 文件.fastq']);
    assert.deepEqual(job._visibleFileParams,['reads']);
    assert.equal(job.params.gzip,'yes');
    assert.equal(job.params.threads,8);
    assert.equal(job.async,true);
});
test('fails closed for conditional or unknown plugin controls', () => {
    for (const p of [{type:'file',showWhen:{foo:true}},{type:'unknown'}])
        assert.throws(()=>buildJob({id:'fixture'},[[p,'',false]],'','test'));
});
test('normalizes simple select labels',()=>assert.deepEqual(listOptions({options:[{value:'a',label:{zh:'选项'}}]}),[['a','选项']]));
