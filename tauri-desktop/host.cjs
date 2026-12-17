'use strict';
const http=require('node:http'),path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const fsp=fs.promises;
const {EventEmitter}=require('node:events');
const {createRegistry,download,packageUrl}=require('./registry.cjs');
const {registerPreviewService}=require('../src/file-preview-service');
const {register:registerMarket,REPOSITORY}=require('../src/github-market-main');
const {AsyncLocalStorage}=require('node:async_hooks');
const {spawn,spawnSync,execFile}=require('node:child_process');
const {promisify}=require('node:util');
const unzip=promisify(require('node:zlib').gunzip), exec=promisify(execFile);
const input=new AsyncLocalStorage();
const data=process.env.PG_HOST_DATA, token=process.env.PG_HOST_TOKEN, port=Number(process.env.PG_BACKEND_PORT);
if (!data || !/^[0-9a-f]{32,64}$/.test(token||'') || !Number.isInteger(port) || port<1 || port>65535) throw Error('Missing native host session');
const handlers=new Map(),app=new EventEmitter(),sender=new EventEmitter();
const ipcMain={handle(name,fn){if(handlers.has(name)&&!['file-preview-source-open','file-preview-source-close'].includes(name)) throw Error('Duplicate host operation: '+name); handlers.set(name,fn);}};
sender.mainFrame={}; sender.isDestroyed=()=>false;
function emit(name,data){process.stdout.write('PG_HOST_EVENT='+JSON.stringify({name,data})+'\n');}
sender.send=emit;
const win={webContents:sender};
app.getPath=name=>{if(name!=='userData') throw Error('Unknown app path'); return data;};
app.getVersion=()=> '1.2.7';
const backend=async (route,body)=>{
    const response=await fetch(`http://127.0.0.1:${port}${route}`,{
        method:body===undefined?'GET':'POST',
        headers:{'X-PrimiGenius-Desktop':token,'Content-Type':'application/json'},
        body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(120000)
    });
    const result=await response.json();
    if(!response.ok)throw Error(result.message||result.error||'Backend HTTP '+response.status);
    return result;
};
const registry=createRegistry({data,backend,emit});
const fsPath=value=>{
    if(typeof value!=='string' || !path.isAbsolute(value) || value.includes('\0'))throw Error('Expected an absolute local path');
    // /proc, /sys and devices are not regular workspace files and can bypass read budgets.
    const normalized=path.resolve(value);
    if (/^\/(?:dev|proc|sys)(?:\/|$)/.test(normalized)) throw Error('Not a workspace file');
    return normalized;
};
async function readPath(value) {
    const p=fsPath(await fsp.realpath(fsPath(value)));
    const st=await fsp.stat(p);
    if(!st.isFile())throw Error('Expected a regular file');
    return [p,st];
}
const hostFs={
    async exists(file){try{await fsp.access(fsPath(file));return true;}catch{return false;}},
    async stat(file){const s=await fsp.stat(fsPath(file));return {size:s.size,mtimeMs:s.mtimeMs,isFile:s.isFile(),isDirectory:s.isDirectory()};},
    async read(file,encoding){
        const [p,s]=await readPath(file);
        if(s.size>64*1024*1024)throw Error('File exceeds 64 MiB text/preview read limit');
        return (await fsp.readFile(p)).toString(encoding);
    },
    async gz(file){
        let bytes=Buffer.from(await hostFs.read(file,'base64'),'base64');
        if(bytes[0]===31&&bytes[1]===139)bytes=await unzip(bytes,{maxOutputLength:64*1024*1024});
        if(bytes.includes(0))throw Error('Not a text file');
        return bytes.toString('utf8');
    },
    async sample(file,position,length){
        if(!Number.isSafeInteger(position)||position<0||!Number.isSafeInteger(length)||length<1||length>65536)throw Error('Invalid file sample');
        const [p]=await readPath(file);
        const fd=await fsp.open(p,'r'),bytes=Buffer.alloc(length);
        try {const {bytesRead}=await fd.read(bytes,0,length,position);return bytes.subarray(0,bytesRead).toString('base64');}
        finally {await fd.close();}
    },
    async copy(from,to){const [p]=await readPath(from);await fsp.copyFile(p,fsPath(to));return null;},
    async readdir({path:dir,recursive}){
        const out=[],todo=[fsPath(dir)];
        for(let folders=0;todo.length&&folders<2000&&out.length<20000;folders++){
            const base=todo.pop();
            for(const entry of await fsp.readdir(base,{withFileTypes:true})){
                const full=path.join(base,entry.name);
                if(entry.isFile())out.push(full);
                if(entry.isDirectory()&&recursive)todo.push(full);
                if(out.length>=20000||todo.length>=2000)break;
            }
        }
        return out;
    }
};
for(const [name,action] of Object.entries({
    'host-fs-exists':hostFs.exists,'host-fs-stat':hostFs.stat,'host-fs-readdir':hostFs.readdir,
    'host-fs-read-text':p=>hostFs.read(p,'utf8'),'host-fs-read-text-maybe-gz':hostFs.gz,
    'file-read-bytes':p=>hostFs.read(p,'base64'),'file-read-sample':hostFs.sample,'file-copy':hostFs.copy,
    'preview-image-thumbnail':async p=>{
        const mime={'.png':'image/png','.jpeg':'image/jpeg','.jpg':'image/jpeg','.webp':'image/webp','.bmp':'image/bmp'}[path.extname(p).toLowerCase()];
        if(!mime)throw Error('Unsupported preview image');
        return `data:${mime};base64,${await hostFs.read(p,'base64')}`;
    },
    'vector-save-file':async({file,bytes})=>{if(typeof bytes!=='string'||bytes.length>128*1024*1024)throw Error('Invalid vector export');await fsp.writeFile(fsPath(file),Buffer.from(bytes,'base64'));return file;},
    'vector-recovery':async({key,action,svg})=>{
        if(typeof key!=='string'||key.length>8192)throw Error('Invalid recovery key');
        const dir=path.join(data,'vector-recovery'),target=path.join(dir,crypto.createHash('sha256').update(key).digest('hex')+'.svg');
        if(action==='read'){try{const st=await fsp.stat(target);return {svg:await hostFs.read(target,'utf8'),time:st.mtimeMs};}catch(error){if(error.code==='ENOENT')return null;throw error;}}
        if(action==='clear'){await fsp.rm(target,{force:true});return true;}
        if(action!=='write'||typeof svg!=='string'||Buffer.byteLength(svg)>64*1024*1024)throw Error('Invalid vector recovery');
        await fsp.mkdir(dir,{recursive:true,mode:0o700});
        const temp=target+'.'+crypto.randomUUID();
        try{await fsp.writeFile(temp,svg,{flag:'wx',mode:0o600});await fsp.rename(temp,target);}finally{await fsp.rm(temp,{force:true});}
        return true;
    },
    'pdf-preview-page':async({file,page})=>{
        if(typeof file!=='string'||!/\.pdf$/i.test(file)||!Number.isSafeInteger(page)||page<1||page>100000)throw Error('Invalid PDF page');
        const [pdf]=await readPath(file);
        const meta=await exec('pdfinfo',[pdf],{timeout:12000,maxBuffer:262144,env:{...process.env,LC_ALL:'C'}});
        const pages=Number(/^Pages:\s+(\d+)/m.exec(meta.stdout)?.[1]);
        if(!pages||page>pages)throw Error('PDF page not found');
        const result=await exec('pdftoppm',['-f',String(page),'-l',String(page),'-singlefile','-scale-to','1600','-png',pdf],{timeout:20000,maxBuffer:16000000,encoding:'buffer'});
        return {pages,png:result.stdout.toString('base64')};
    },
    'vector-export-pdf':async({svg,width,height})=>{
        if(typeof svg!=='string'||Buffer.byteLength(svg)>64*1024*1024||!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0||width>200||height>200)throw Error('Invalid SVG export');
        return await new Promise((resolve,reject)=>{
            const child=spawn('rsvg-convert',['-f','pdf','--width',width+'in','--height',height+'in'],{stdio:['pipe','pipe','pipe']});
            const timer=setTimeout(()=>child.kill(),30000),out=[];
            let size=0,fail='';
            child.on('error',reject);child.stdin.on('error',reject);
            child.stdout.on('data',chunk=>{size+=chunk.length;if(size>64*1024*1024)child.kill();else out.push(chunk);});
            child.stderr.on('data',chunk=>{fail=(fail+chunk).slice(0,2000);});
            child.once('close',status=>{clearTimeout(timer);if(status===0)resolve([...Buffer.concat(out)]);else reject(Error(fail||'PDF export failed'));});
            child.stdin.end(svg);
        });
    },
    'plugin-store-list':registry.list,'plugin-update-download':registry.install,
    'record-plugin-install-history':p=>registry.history(p.pluginId||p.id,p.version,p.source),
    'plugin-store-install-counts':async()=>({ok:true,...await registry.counts(await registry.rows())}),
    'check-plugin-updates':async()=>{
        const plugins=(await registry.list()).plugins.filter(p=>p.status==='update_available'&&!p.incompatible);
        if(plugins.length)emit('plugin-updates-available',plugins);
        return {ok:true};
    }
}))ipcMain.handle(name,(_e,...args)=>action(...args));

function secretTool(action,args=[],key) {
    return spawnSync('secret-tool',[action,...args],{input:key,encoding:'utf8',timeout:5000,maxBuffer:4096});
}
const attributes=['application','com.primigenius.ubuntu','profile',crypto.createHash('sha256').update(data).digest('hex').slice(0,16)];
function getKey(create=false) {
    const existing=secretTool('lookup',attributes).stdout?.trim();
    if(/^[a-f0-9]{64}$/.test(existing||''))return Buffer.from(existing,'hex');
    if(!create)throw Error('Could not read key from Secret Service');
    const key=crypto.randomBytes(32);
    if(secretTool('store',['--label=PrimiGenius GitHub credential key',...attributes],key.toString('hex')).status!==0)throw Error('Desktop Secret Service is not available');
    return key;
}
const safeStorage={
    isEncryptionAvailable:()=>!!process.env.DBUS_SESSION_BUS_ADDRESS && secretTool('--version').error?.code!=='ENOENT',
    encryptString(value){const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',getKey(true),iv);const out=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),out]);},
    decryptString(bytes){if(bytes.length<29)throw Error('Invalid credential');const d=crypto.createDecipheriv('aes-256-gcm',getKey(),bytes.subarray(0,12));d.setAuthTag(bytes.subarray(12,28));return Buffer.concat([d.update(bytes.subarray(28)),d.final()]).toString('utf8');}
};
const preview=registerPreviewService(ipcMain,()=>win,{getBackendPort:()=>port,getDesktopToken:()=>token});
ipcMain.handle('file-preview-source-open',async(_event,file)=>{
    const [p,st]=await readPath(file);
    if (sources.size>=256) throw Error('Too many preview sources');
    const id=crypto.randomUUID();
    sources.set(id,p);
    return {id,name:path.basename(p),size:st.size,url:`http://127.0.0.1:${server.address().port}/source/${id}`};
});
ipcMain.handle('file-preview-source-close',(_event,id)=>{sources.delete(id);});
registerMarket({app,ipcMain,safeStorage,getWindow:()=>win,getBackendPort:()=>port,getBackendToken:()=>token,
    dialog:{async showOpenDialog(){const selected=input.getStore()?.[0]?.selected;return {canceled:!selected,filePaths:selected?[fsPath(selected)]:[]};}},
    shell:{openExternal:url=>new Promise((resolve,reject)=>{const child=spawn('xdg-open',[url],{stdio:'ignore'});child.once('error',reject);child.once('spawn',resolve);})},
    getDownloadCounts:(plugins)=>registry.counts(plugins,REPOSITORY),
    download:(url,file,verify,progress)=>download(packageUrl(url,REPOSITORY),file,verify,progress)
});
const namesToSerialize=new Set(['market-login','market-logout']);
let vaultQueue=Promise.resolve();
const sources=new Map();
function serveSource(req,res) {
    const id=new URL(req.url,'http://localhost').pathname.slice('/source/'.length), file=sources.get(id);
    if(!file||!['GET','HEAD','OPTIONS'].includes(req.method)){res.writeHead(404).end();return;}
    const headers={'access-control-allow-origin':'null','access-control-allow-headers':'range','access-control-expose-headers':'Content-Range,Accept-Ranges,Content-Length','cache-control':'no-store','accept-ranges':'bytes','content-type':'application/octet-stream','x-content-type-options':'nosniff'};
    if(req.method==='OPTIONS'){res.writeHead(204,headers).end();return;}
    fs.stat(file,(err,st)=>{
        if(err||!st.isFile()){res.writeHead(404,headers).end();return;}
        const range=req.headers.range, r=range&&/^bytes=(\d*)-(\d*)$/.exec(range);
        const start=r?(r[1]?Number(r[1]):Math.max(0,st.size-Number(r[2]))):0;
        const end=r?.[1]&&r[2]?Math.min(st.size-1,Number(r[2])):st.size-1;
        if(range&&(!r||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=st.size)){
            res.writeHead(416,{...headers,'content-range':`bytes */${st.size}`}).end();return;
        }
        if(r)headers['content-range']=`bytes ${start}-${end}/${st.size}`;
        res.writeHead(r?206:200,{...headers,'content-length':Math.max(0,end-start+1)});
        if(req.method==='HEAD'||st.size===0){res.end();return;}
        const stream=fs.createReadStream(file,{start,end});stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);
    });
}
const server=http.createServer(async(req,res)=>{
    if(req.headers.host!==`127.0.0.1:${server.address().port}`){res.writeHead(403).end();return;}
    if(req.url?.startsWith('/source/')){serveSource(req,res);return;}
    if(req.method!=='POST'||req.url!=='/rpc'||req.headers.origin||req.headers['x-primigenius-desktop']!==token){
        res.writeHead(403).end();return;
    }
    try{
        const chunks=[];let length=0;
        for await(const chunk of req){length+=chunk.length;if(length>64*1024*1024)throw Error('Request too large');chunks.push(chunk);}
        const {name,args}=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if(!Array.isArray(args)||!handlers.has(name)) throw Error('Unavailable native operation: '+name);
        const call=()=>input.run(args,()=>handlers.get(name)({sender,senderFrame:sender.mainFrame},...args));
        let value;
        if(namesToSerialize.has(name)){const task=vaultQueue.then(call);vaultQueue=task.catch(()=>{});value=await task;}
        else value=await call();
        res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({value:value??null}));
    }catch(error){res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({error:error.message||String(error)}));}
});
server.listen(0,'127.0.0.1',()=>process.stdout.write('PG_HOST_PORT='+server.address().port+'\n'));
process.stdin.resume();
process.stdin.once('end',()=>{app.emit('will-quit');preview.closeAll().finally(()=>process.exit(0));});
