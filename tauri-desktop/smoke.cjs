'use strict';
const fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const assert=require('node:assert/strict');
const dist=path.resolve(__dirname,'../dist/tauri-ui');
const sample={id:'fasta_toolbox',name:{zh:'FASTA 工具箱',en:'FASTA Toolbox'},version:'1.0.0',
    type:'linux',description:{en:'FASTA utilities'},parameters:[
        {id:'operation',type:'select',label:'Operation',default:'stats',options:[{value:'stats',label:'Statistics'},{value:'filter',label:'Filter'}]},
        {id:'input_files',type:'file',label:'Input FASTA files',required:true},
        {id:'stats_text',type:'textarea',label:'Statistics options',showWhen:{param:'operation',op:'eq',value:'stats'}},
    ]};
const injection=`<script>
const mark = label => { const el=document.createElement('meta');el.name='desktop-smoke';el.content=label;document.head.append(el); };
addEventListener('error', e=>mark('error: '+e.message));
addEventListener('unhandledrejection', e=>mark('rejection: '+e.reason));
let installed=false;
window.__TAURI__={core:{invoke:async(cmd,{name,args}={})=>{
    if(cmd==='desktop_session')return {port:location.port,token:'fixture',home:'/tmp'};
    if(cmd==='original_host' && name==='plugin-store-list'){
        mark('registry-invoked');
        return {ok:true,plugins:[{...${JSON.stringify(sample)},type:'cli',registry_kind:'cli',registry_label:'CLI',status:installed?'installed':'not_installed',installed,remoteVersion:'1.0.0'}],install_count_meta:{available:true}};
    }
    if(cmd==='original_host' && name==='plugin-update-download'){installed=true;mark('registry-install-invoked');return {ok:true};}
    if(cmd==='original_host' && name==='market-session')return {};
    if(cmd==='original_host' && name==='market-list')return {plugins:[]};
    if(cmd==='original_host' && name==='plugin-store-install-counts')return {ok:true,counts:{}};
    if(cmd==='external_link')return;
    throw new Error('Unexpected IPC '+cmd+'/'+name);
}},event:{listen:async()=>()=>{}},dialog:{open:async()=>[],save:async()=>null}};
addEventListener('DOMContentLoaded',()=>{
    const columns = Array.from(document.querySelectorAll('.right-panel > .right-panel-col'));
    const buttons = columns.map(col => Array.from(col.children, item => item.id));
    if (!document.querySelector('#menu-community, .right-panel-col-community')
        && JSON.stringify(buttons) === JSON.stringify([
            ['menu-plugin-store','menu-marketplace'],
            ['menu-docker-images','menu-r-packages'],
            ['menu-install-plugin','lang-menu'],
        ])) mark('no-community-gap');
    document.querySelector('#menu-plugin-store').click();
    setTimeout(()=>{
        const list=document.querySelector('.plugin-store-list');
        if(!list?.textContent.includes('FASTA Toolbox')) {mark('no-store-card');return;}
        mark('store-visible');
        const button=list.querySelector('[data-action="install"],.plugin-store-action');
        if(button){button.click();mark('install-clicked');}
    },300);
    setTimeout(()=>{
        document.querySelector('[data-plugin-id="fasta_toolbox"].menu-item')?.click();
        const field=document.querySelector('[data-dyn-param-id=stats_text]');
        const select=document.querySelector('select[data-param-id=operation]');
        if(field?.dataset.dynVisible==='1' && select){
            select.value='filter';select.dispatchEvent(new Event('change',{bubbles:true}));
            if(field.dataset.dynVisible==='0')mark('conditional-cli-ui');
        }
    },900);
});
</script>`;
const server=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');
    if(url.pathname==='/logs/stream'){res.writeHead(200,{'content-type':'text/event-stream'});res.write('data: {"type":"hello"}\n\n');return;}
    if(url.pathname==='/get-app-paths'||url.pathname==='/get-plugins'||url.pathname.startsWith('/r/')||url.pathname.startsWith('/podman/')||url.pathname==='/logs/events'){
        res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({status:'success',plugins:[sample],outputsDir:'/tmp',runtime:{engine_ready:true,state:'ready'}}));return;
    }
    const file=path.resolve(dist,'.'+(url.pathname==='/'?'/index.html':url.pathname));
    if(!file.startsWith(dist+path.sep)||!fs.existsSync(file)){res.writeHead(404).end();return;}
    const mime={'.html':'text/html','.js':'application/javascript','.css':'text/css','.woff2':'font/woff2'}[path.extname(file)]||'application/octet-stream';
    res.writeHead(200,{'content-type':mime});
    if(file.endsWith('/index.html'))res.end(fs.readFileSync(file,'utf8').replace('</head>',injection+'</head>'));
    else fs.createReadStream(file).pipe(res);
});
(async()=>{
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const browser=process.env.CHROMIUM_BIN||'chromium';
    const p=spawn(browser,['--headless','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--no-proxy-server',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--dump-dom','--virtual-time-budget=4500',`http://127.0.0.1:${server.address().port}`]);
    let html='',stderr='';
    p.stdout.on('data',data=>html+=data);p.stderr.on('data',data=>stderr+=data);
    const timer=setTimeout(()=>p.kill(),20000);
    try {
        const [code]=await once(p,'close');
        assert.equal(code,0,stderr.slice(-1800));
        if(process.env.PG_SMOKE_DUMP)fs.writeFileSync(process.env.PG_SMOKE_DUMP,html);
        const marks=[...html.matchAll(/<meta name="desktop-smoke" content="([^"]*)"/g)].map(m=>m[1]);
        assert.ok(marks.includes('no-community-gap'), JSON.stringify(marks));
        assert.ok(marks.includes('registry-invoked')&&marks.includes('store-visible'),JSON.stringify(marks));
        assert.ok(marks.includes('registry-install-invoked'),JSON.stringify(marks));
        assert.ok(marks.includes('conditional-cli-ui'),JSON.stringify(marks));
        assert.ok(!marks.some(m=>m.startsWith('error:')),JSON.stringify(marks));
        console.log('Original renderer opened the store, installed the fixture, and displayed the conditional CLI form.');
    } finally {clearTimeout(timer);server.closeAllConnections();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
