'use strict';
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const { createHash, createVerify } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const repo = 'jianbai-design/PrimiGenius-plugins';
const appVersion = '1.2.7';
const compare = (a,b) => {
    const parts = x => String(x || '').match(/^v?(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number) || [0,0,0];
    const x=parts(a),y=parts(b);
    return x[0]-y[0] || x[1]-y[1] || x[2]-y[2];
};
function packageUrl(raw, repository = repo) {
    const u = new URL(raw);
    if (u.origin !== 'https://github.com' || u.username || u.password || u.search || u.hash ||
        !u.pathname.startsWith('/' + repository + '/releases/download/')) throw new Error('Unexpected plug-in release URL');
    return u;
}
async function publicGet(raw, timeout=12000, request=fetch) {
    let url = new URL(raw);
    const signal = AbortSignal.timeout(timeout);
    const allowed = new Set(['github.com','api.github.com','raw.githubusercontent.com','release-assets.githubusercontent.com','objects.githubusercontent.com']);
    for (let i=0;i<5;i++) {
        if (url.protocol !== 'https:' || url.username || url.password || url.port || !allowed.has(url.hostname)) throw new Error('Untrusted download host');
        const response=await request(url,{redirect:'manual',signal,headers:{'User-Agent':'PrimiGenius-Ubuntu/1.2.7'}});
        if ([301,302,303,307,308].includes(response.status)) {
            const next=response.headers.get('location');
            await response.body?.cancel();
            if (!next) throw new Error('Release redirect missing');
            url=new URL(next,url);
        } else {
            if (!response.ok) throw new Error('HTTP '+response.status+' ('+url.hostname+')');
            return response;
        }
    }
    throw new Error('Too many release redirects');
}
async function download(raw, file, verify, progress={}, request=fetch, maximum=1024*1024*1024) {
    const response=await publicGet(raw, 300000, request);
    let size=0, last=-1;
    const total=Number(response.headers.get('content-length')) || 0;
    if (total>maximum) throw new Error('Plug-in package exceeds download limit');
    await pipeline(response.body,new Transform({transform(chunk,_enc,done){
        size+=chunk.length;
        if (size>maximum) return done(new Error('Plug-in package exceeds download limit'));
        const percent=total ? Math.min(100,Math.floor(size*100/total)) : 0;
        if (percent!==last) { last=percent; progress.onProgress?.({percent,downloaded:size,total}); }
        done(null,chunk);
    }}),fs.createWriteStream(file,{flags:'wx',mode:0o600}));
    if (verify) await verify(file);
    return size;
}
function merge(rows, installed) {
    const local=new Map(installed.filter(p=>p && p.id).map(p=>[p.id,p]));
    return rows.map(row => {
        const p=local.get(row.id), incompatible=compare(row.min_app_version,appVersion)>0;
        return {...row, localVersion:p?.version || '', remoteVersion:row.version, incompatible, installed:!!p,
            status:!p?'not_installed':compare(row.version,p.version)>0?'update_available':'installed',
            registry_label:row.registry_kind==='r'?'R':'CLI', current_app_version:appVersion,install_count_available:false};
    });
}
function createRegistry({ data, backend, emit=()=>{}, request=fetch, keyFile=path.join(__dirname,'official-plugin-key.pem') }) {
    let registry, inflight, checkedAt=0;
    const installed=()=>backend('/get-plugins').then(result=>result.plugins||[]);
    async function rows(force=false) {
        if (inflight) return inflight;
        if (!force && registry && Date.now()-checkedAt<300000) return registry;
        inflight=(async()=>{
            const loaded=await Promise.all(['cli','r'].map(async kind=>{
                const json=await (await publicGet(`https://raw.githubusercontent.com/${repo}/main/plugins-registry-${kind}.json`,12000,request)).json();
                if (!Array.isArray(json.plugins)) throw new Error('Invalid '+kind+' registry');
                return json.plugins.filter(p=>p && /^[A-Za-z0-9_.-]{1,96}$/.test(p.id) && typeof p.version==='string')
                    .map(p=>({...p,registry_kind:kind}));
            }));
            const byId=new Map(loaded.flat().map(p=>[p.id,p]));
            registry=[...byId.values()]; checkedAt=Date.now();
            return registry;
        })().catch(error=>{ if (!registry) throw error; return registry; }).finally(()=>{inflight=null;});
        return inflight;
    }
    async function counts(plugins, repository=repo) {
        const values={};
        const tags=new Map(plugins.map(p=>[p.id,0]));
        for (let page=1;page<=5;page++) {
            const releases=await (await publicGet(`https://api.github.com/repos/${repository}/releases?per_page=100&page=${page}`,12000,request)).json();
            if (!Array.isArray(releases)) throw new Error('Invalid GitHub release history');
            for (const release of releases) {
                if (release.draft || typeof release.tag_name!=='string') continue;
                const plugin=plugins.find(p=>release.tag_name.startsWith(p.id+'-'));
                if (!plugin || !tags.has(plugin.id)) continue;
                const downloads=(release.assets||[]).filter(asset=>typeof asset.name==='string' && /\.zip(?:\.part0*1)?$/i.test(asset.name))
                    .reduce((m,asset)=>Math.max(m,Number(asset.download_count)||0),0);
                values[plugin.id]=(values[plugin.id]||0)+downloads;
            }
            if (releases.length<100) break;
        }
        return {counts:values,stale:false};
    }
    async function history(id,version,source) {
        if (!/^[A-Za-z0-9_.-]{1,96}$/.test(id||'')) throw new Error('Invalid plug-in ID');
        const dir=path.join(data,'plugin-install-history');
        await fsp.mkdir(dir,{recursive:true,mode:0o700});
        try {
            await fsp.writeFile(path.join(dir,id+'.json'),JSON.stringify({version,source,installedAt:new Date().toISOString()}),{flag:'wx',mode:0o600});
            return {ok:true,first_install:true};
        } catch(error) { if (error.code==='EEXIST') return {ok:true,first_install:false}; throw error; }
    }
    const active=new Set();
    async function install({id,remoteVersion}) {
        if (active.has(id)) throw new Error('Plug-in installation is already running');
        active.add(id);
        let dir;
        try {
            // Never use any URL, digest, path or signature supplied by the renderer.
            const item=(await rows()).find(p=>p.id===id);
            if (!item || (remoteVersion && remoteVersion!==item.version)) throw new Error('Plug-in version has changed; refresh the repository');
            if (compare(item.min_app_version,appVersion)>0) throw new Error('This plug-in requires a newer PrimiGenius');
            if (!/^[a-f0-9]{64}$/i.test(item.sha256||'')) throw new Error('Plug-in SHA256 is missing');
            dir=await fsp.mkdtemp(path.join(os.tmpdir(),'primi-plugin-'));
            const archive=path.join(dir,'plugin.zip');
            const onProgress=p=>emit('plugin-update-download-progress',{id,...p});
            emit('plugin-update-download-start',{id});
            const parts=item.download_parts || item.downloadParts || item.parts;
            if (Array.isArray(parts) && parts.length) {
                if (parts.length>64) throw new Error('Invalid plug-in part count');
                await fsp.writeFile(archive,'',{flag:'wx',mode:0o600});
                let total=0;
                const sorted=parts.map((p,i)=>typeof p==='string'?{url:p,index:i+1}:{...p,index:Number(p.index||i+1)}).sort((a,b)=>a.index-b.index);
                for (const [i,part] of sorted.entries()) {
                    if (part.index!==i+1) throw new Error('Invalid plug-in part order');
                    const file=path.join(dir,String(i));
                    total+=await download(packageUrl(part.url||part.download_url||part.downloadUrl),file,null,{onProgress:p=>onProgress({...p,percent:Math.floor((i+p.percent/100)*100/sorted.length)})},request,1024*1024*1024-total);
                    for await (const chunk of fs.createReadStream(file)) await fsp.appendFile(archive,chunk);
                    await fsp.unlink(file);
                }
            } else {
                await download(packageUrl(item.download_url),archive,null,{onProgress},request);
            }
            const hash=createHash('sha256'),theVerify=createVerify('RSA-SHA256');
            for await(const chunk of fs.createReadStream(archive)) { hash.update(chunk); theVerify.update(chunk); }
            if (hash.digest('hex').toLowerCase()!==item.sha256.toLowerCase()) throw new Error('SHA256 mismatch: installation blocked');
            if (item.signature_url) {
                const sig=(await (await publicGet(packageUrl(item.signature_url),12000,request)).text()).trim();
                if (!/^[A-Za-z0-9+/=]{64,4096}$/.test(sig) || !theVerify.verify(await fsp.readFile(keyFile),sig,'base64')) throw new Error('Plug-in signature verification failed');
            }
            const result=await backend('/install-plugin-panel',{zipPath:archive});
            if (result.status!=='success') throw new Error(result.message || 'Plug-in installation failed');
            const h=await history(id,item.version,'plugin-store').catch(()=>({ok:false,first_install:false}));
            emit('plugin-update-installed',{id,version:item.version});
            return {ok:true,firstInstallOnDevice:h.first_install,installHistoryRecorded:h.ok};
        } catch(error) { return {ok:false,reason:error.message}; }
        finally { active.delete(id); if (dir) await fsp.rm(dir,{recursive:true,force:true}); }
    }
    return {rows,counts,install,history,async list(options={}) {
        const [remote,local]=await Promise.all([rows(!!options.forceRefresh),installed()]);
        return {ok:true,plugins:merge(remote,local),registry_version:'1.0',install_count_meta:{available:false}};
    }};
}
module.exports={createRegistry,merge,compare,download,packageUrl};
