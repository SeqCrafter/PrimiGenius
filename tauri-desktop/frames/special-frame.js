'use strict';
let previewToken;
let initialized=false;
const libraries={tiff:['geotiff.js','openseadragon.min.js'],structure:['3dmol.min.js'],genome:['igv.min.js']};
function load(src){
    return new Promise((resolve,reject)=>{
        const js=document.createElement('script');js.src=src;js.onload=resolve;js.onerror=()=>reject(Error('Preview library unavailable'));document.head.append(js);
    });
}
addEventListener('message',async event=>{
    const payload=event.data||{};
    if(initialized||event.source!==parent||payload.type!=='init'||!/^[a-f0-9]{32}$/.test(payload.token||'')||!Object.hasOwn(libraries,payload.kind))return;
    initialized=true;
    previewToken=payload.token;
    try{
        for(const name of libraries[payload.kind])await load('vendor/file-preview/'+name);
        await load('special-preview-frame.js');
        // The reused controller accepts initialization only from its parent. Signal
        // readiness so the real parent can re-send the initial data to it.
        parent.postMessage({token:previewToken,type:'controller-ready'},'*');
    }catch(error){parent.postMessage({token:previewToken,type:'error',text:error.message},'*');}
});
