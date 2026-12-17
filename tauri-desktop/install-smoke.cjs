'use strict';
// Exercise the compatibility host against the actual packaged Rust API. This makes no
// external writes: the official ZIP + signature are read, and all app state is temporary.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process'),{once}=require('node:events'),{createInterface}=require('node:readline');
const {randomBytes}=require('node:crypto');
const token=randomBytes(16).toString('hex');
function start(executable,args,env,re){
    const child=spawn(executable,args,{env:{...process.env,...env},stdio:['pipe','pipe','pipe']});
    child.stderr.pipe(process.stderr);
    const lines=createInterface({input:child.stdout});
    const promise=new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('Startup timed out')),25000);
        lines.on('line',line=>{const match=re.exec(line);if(match){clearTimeout(timer);resolve(+match[1]);}});
        child.once('error',err=>{clearTimeout(timer);reject(err);});
        child.once('exit',code=>{clearTimeout(timer);reject(Error(executable+' exited: '+code));});
    });
    return {child,promise};
}
const backendBinary=process.argv[2]||path.resolve(__dirname,'../backend-rs/target/debug/app');
const hostEntrypoint=process.argv[3]||path.resolve(__dirname,'../src-tauri/resources/compat/host.cjs');
(async()=>{
    const data=await fs.mkdtemp(path.join(os.tmpdir(),'primi-install-smoke-'));
    const backend=start(backendBinary,[],{PRIMIGENIUS_APP_INSTALL_DIR:data,PRIMIGENIUS_DESKTOP_TOKEN:token,PRIMIGENIUS_TAURI_DESKTOP:'1'},/^PRIMIGENIUS_API_PORT=(\d+)$/);
    let host;
    const stop=async child=>{
        if(!child||child.exitCode!=null||child.signalCode!=null)return;
        const exited=once(child,'exit');
        child.kill();
        await Promise.race([exited,new Promise(r=>{const t=setTimeout(()=>{child.kill('SIGKILL');r();},2500);t.unref();})]);
    };
    try{
        const port=await backend.promise;
        host=start(process.execPath,[hostEntrypoint],{PG_HOST_DATA:data,PG_HOST_TOKEN:token,PG_BACKEND_PORT:String(port)},/^PG_HOST_PORT=(\d+)$/);
        const hostPort=await host.promise;
        const rpc=async(name,...args)=>{
            const response=await fetch(`http://127.0.0.1:${hostPort}/rpc`,{
                method:'POST',headers:{'Content-Type':'application/json','X-PrimiGenius-Desktop':token},
                body:JSON.stringify({name,args}),signal:AbortSignal.timeout(90000),
            });
            assert.equal(response.status,200);
            const json=await response.json();
            if(json.error)throw Error(json.error);
            return json.value;
        };
        const backendURL=`http://127.0.0.1:${port}`;
        assert.equal((await fetch(backendURL+'/get-plugins',{headers:{Origin:'tauri://localhost'}})).status,403);
        assert.equal((await fetch(backendURL+'/get-plugins',{headers:{Origin:'tauri://localhost','X-PrimiGenius-Desktop':token}})).status,200);
        assert.equal((await fetch(backendURL+'/get-plugins',{headers:{Origin:'https://example.invalid','X-PrimiGenius-Desktop':token}})).status,403);
        assert.equal((await fetch(`http://127.0.0.1:${hostPort}/rpc`,{method:'POST',body:'{}'})).status,403);
        const catalog=await rpc('plugin-store-list');
        const fasta=catalog.plugins.find(p=>p.id==='fasta_toolbox');
        assert.equal(fasta?.status,'not_installed');
        assert.equal(fasta?.registry_kind,'cli');
        assert.ok(catalog.plugins.some(p=>p.registry_kind==='r'));
        const ret=await rpc('plugin-update-download',{id:fasta.id,remoteVersion:fasta.remoteVersion});
        assert.ok(ret.ok,JSON.stringify(ret));
        const installed=(await rpc('plugin-store-list')).plugins.find(p=>p.id==='fasta_toolbox');
        assert.equal(installed?.status,'installed');
        const sample=path.join(data,'toy.fa');
        await fs.writeFile(sample,'>a\nACGTACGT\n>b\nGCGCAA\n');
        const preview=await rpc('file-preview-open',sample,'text');
        const page=await rpc('file-preview-page',preview,0);
        assert.match(JSON.stringify(page),/ACGTACGT/);
        await rpc('file-preview-close',preview);
        console.log('Official registry: CLI and R catalogs loaded; signed FASTA Toolbox installed; packaged backend text preview works.');
        if(process.env.PG_E2E_PODMAN==='1'){
            const api=async (route,payload)=>{
                const r=await fetch(backendURL+route,{method:payload?'POST':'GET',headers:{'Content-Type':'application/json','X-PrimiGenius-Desktop':token},body:payload?JSON.stringify(payload):undefined,signal:AbortSignal.timeout(90000)});
                const value=await r.json();assert.ok(r.ok,JSON.stringify(value));return value;
            };
            const pause=ms=>new Promise(r=>setTimeout(r,ms));
            let ready=false;
            for(let i=0;i<15;i++){ready=(await api('/check-podman')).status==='success';if(ready)break;await pause(1000);}
            assert.ok(ready,'Rootless Podman never became ready');
            const outDir=path.join(data,'FASTA 输出'),input=path.join(data,'测试 input.fa');
            await fs.mkdir(outDir);
            await fs.copyFile(sample,input);
            const runId='fasta-smoke-'+randomBytes(8).toString('hex');
            const run=await api('/run-plugin',{pluginId:'fasta_toolbox',params:{operation:'stats',stats_type:'auto',input_files:[input]},
                outDir,_visibleFileParams:['input_files'],clientRunId:runId,async:true});
            assert.ok(['queued','success','running'].includes(run.status),JSON.stringify(run));
            for(let i=0;i<120;i++){
                const result=(await fs.readdir(outDir,{recursive:true})).find(p=>p.endsWith('statistics.tsv'));
                if(result){
                    const contents=await fs.readFile(path.join(outDir,result),'utf8');
                    if(/57\.14[0-9]/.test(contents)&&/\b14\b/.test(contents)&&/\b2\b/.test(contents)){
                        console.log('Rootless Podman FASTA smoke: 2 sequences, 14 bases, 57.143% GC.');
                        return;
                    }
                }
                await pause(1000);
            }
            throw Error('No correct statistics.tsv after queued FASTA run: '+JSON.stringify(await api('/logs/history?runId='+runId+'&limit=50')));
        }
    }finally{
        await stop(host?.child);await stop(backend.child);await fs.rm(data,{recursive:true,force:true});
    }
})().catch(error=>{console.error(error);process.exitCode=1;});
