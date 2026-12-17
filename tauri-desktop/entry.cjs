'use strict';
window.Buffer = require('buffer/').Buffer;
window.__editorStandalone = /\/editor\.html$/.test(window.location.pathname);
require('./session.cjs').installFetch();
require('../src/renderer.js');

const desktop = require('./desktop.cjs');
const {core,event} = window.__TAURI__;
if (window.__editorStandalone) core.invoke('editor_initial').then(data => desktop.emit('init-editor',data)).catch(console.error);
else {
    const linkTarget = value => { try { const url=new URL(value,document.baseURI); return ['http:','https:'].includes(url.protocol) && !['127.0.0.1','localhost','tauri.localhost'].includes(url.hostname) ? url.href : null; } catch { return null; } };
    document.addEventListener('click', e => {
        const a=e.target.closest?.('a[href]');
        const url=a && linkTarget(a.href);
        if (url && !e.defaultPrevented) { e.preventDefault(); desktop.shell.openExternal(url).catch(console.warn); }
    });
    window.open = value => { const url=linkTarget(value); if(url)desktop.shell.openExternal(url).catch(console.warn); return null; };
    event.listen('tauri://drag-drop', ({payload}) => {
        const {position,paths}=payload;
        const scale=window.devicePixelRatio||1;
        const target=document.elementFromPoint(position.x/scale,position.y/scale);
        if(!target||!paths?.length)return;
        const basename=require('./path.cjs').basename;
        const files=paths.map(path=>({path,name:basename(path)}));
        const dropped=new MouseEvent('drop',{bubbles:true,cancelable:true});
        Object.defineProperty(dropped,'dataTransfer',{value:{files,types:['Files'],dropEffect:'copy'}});
        target.dispatchEvent(dropped);
    }).catch(console.warn);
}
