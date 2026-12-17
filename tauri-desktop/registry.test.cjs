'use strict';
const assert=require('node:assert/strict'),test=require('node:test');
const { createHash, generateKeyPairSync, sign }=require('node:crypto');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const { createRegistry, packageUrl }=require('./registry.cjs');
const base='https://github.com/jianbai-design/PrimiGenius-plugins/releases/download/fasta_toolbox-1.0.0/';
async function setup(t,{tamper=false,badSignature=false}={}) {
    const data=await fs.mkdtemp(path.join(os.tmpdir(),'primi-registry-'));
    t.after(()=>fs.rm(data,{force:true,recursive:true}));
    const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
    const bytes=Buffer.from('local signed archive fixture');
    const hash=createHash('sha256').update(bytes).digest('hex');
    const sig=sign('sha256',badSignature?Buffer.from('different bytes'):bytes,privateKey).toString('base64');
    const keyFile=path.join(data,'key.pem');
    await fs.writeFile(keyFile,publicKey.export({type:'spki',format:'pem'}));
    const plugin={id:'fasta_toolbox',version:'1.0.0',sha256:hash,download_url:base+'fasta_toolbox.zip',signature_url:base+'fasta_toolbox.zip.sig'};
    const backendCalls=[],requests=[];
    const registry=createRegistry({data,keyFile,backend:async(route,payload)=>{
        backendCalls.push(route);
        if(route==='/get-plugins')return {plugins:[{id:'fasta_toolbox',version:'0.9.0'}]};
        assert.equal(route,'/install-plugin-panel');
        assert.deepEqual(await fs.readFile(payload.zipPath),bytes);
        return {status:'success'};
    },request:async(url)=>{
        requests.push(url.href);
        if(url.pathname.endsWith('plugins-registry-cli.json'))return Response.json({plugins:[plugin]});
        if(url.pathname.endsWith('plugins-registry-r.json'))return Response.json({plugins:[]});
        if(url.href===plugin.download_url)return new Response(tamper?Buffer.from('tampered'):bytes);
        if(url.href===plugin.signature_url)return new Response(sig);
        throw Error('Unexpected download '+url);
    }});
    return {registry,backendCalls,requests};
}
test('official registry joins installed state and installs only a verified artifact',async t=>{
    const {registry,backendCalls,requests}=await setup(t);
    const [plugin]=(await registry.list()).plugins;
    assert.equal(plugin.status,'update_available');
    const result=await registry.install({id:plugin.id,remoteVersion:plugin.version,download_url:'https://example.invalid/malicious.zip'});
    assert.deepEqual(result,{ok:true,firstInstallOnDevice:true,installHistoryRecorded:true});
    assert.deepEqual(backendCalls,['/get-plugins','/install-plugin-panel']);
    assert.ok(requests.every(url=>!/example\.invalid/.test(url)));
});
test('registry rejects changed package bytes and invalid signatures before installation',async t=>{
    for(const options of [{tamper:true},{badSignature:true}]){
        const {registry,backendCalls}=await setup(t,options);
        const result=await registry.install({id:'fasta_toolbox',remoteVersion:'1.0.0'});
        assert.equal(result.ok,false);assert.match(result.reason,/SHA256|signature/);
        assert.deepEqual(backendCalls,[]);
    }
});
test('registry download URLs cannot leave the official repository',()=>{
    assert.throws(()=>packageUrl('https://github.com/another/project/releases/download/v1/p.zip'),/Unexpected/);
    assert.throws(()=>packageUrl('https://username@github.com/jianbai-design/PrimiGenius-plugins/releases/download/v1/p.zip'),/Unexpected/);
});
