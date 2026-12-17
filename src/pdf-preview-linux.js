'use strict';
const {ipcRenderer,shell}=require('electron');
const {observeDisconnect}=require('./dom-lifecycle');
function mountPdfPreview(container,file,lang){
    const zh=lang==='zh',doc=container.ownerDocument;
    const bar=doc.createElement('div'),view=doc.createElement('div'),image=doc.createElement('img'),label=doc.createElement('span');
    const button=text=>{const b=doc.createElement('button');b.type='button';b.textContent=text;b.className='r-viewer-action-btn';return b;};
    const previous=button(zh?'上一页':'Previous'),next=button(zh?'下一页':'Next'),open=button(zh?'使用系统应用打开':'Open externally');
    bar.className='r-viewer-footer';label.setAttribute('role','status');view.style.cssText='flex:1;overflow:auto;text-align:center;min-height:0';
    image.style.cssText='max-width:100%;height:auto;vertical-align:top';image.alt=zh?'PDF 页面':'PDF page';
    view.append(image);bar.append(previous,label,next,open);
    container.style.cssText+=';display:flex;flex-direction:column;';
    container.replaceChildren(view,bar);
    let page=1,pages=1,closed=false;
    let stop=()=>{};stop=observeDisconnect(container,()=>{closed=true;stop();});
    async function render(n){
        previous.disabled=next.disabled=true;label.textContent=zh?'正在加载…':'Loading…';
        try{
            const result=await ipcRenderer.invoke('pdf-preview-page',{file,page:n});
            if(closed)return;
            page=n;pages=result.pages;label.textContent=page+' / '+pages;image.src='data:image/png;base64,'+result.png;view.scrollTop=0;
        }catch(error){if(!closed)label.textContent=error.message||String(error);}
        finally{if(!closed){previous.disabled=page<=1;next.disabled=page>=pages;}}
    }
    previous.onclick=()=>render(page-1);next.onclick=()=>render(page+1);open.onclick=()=>shell.openPath(file);
    render(1);
}
module.exports={mountPdfPreview};
