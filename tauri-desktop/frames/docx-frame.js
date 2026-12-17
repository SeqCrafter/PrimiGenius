'use strict';
let received=false;
document.addEventListener('click',event=>{if(event.target.closest('a'))event.preventDefault();});
addEventListener('message',async event=>{
    const {token,buffer}=event.data||{};
    if(received||event.source!==parent||!(/^[a-f0-9]{32}$/.test(token||''))||!(buffer instanceof ArrayBuffer))return;
    received=true;
    try{
        await docx.renderAsync(buffer,document.getElementById('document'),null,{renderAltChunks:false});
        parent.postMessage({token,type:'rendered'},'*');
    }catch{parent.postMessage({token,type:'error'},'*');}
});
