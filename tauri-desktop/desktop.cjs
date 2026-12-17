'use strict';
const session = require('./session.cjs');
const tauri = window.__TAURI__;
const { core, dialog } = tauri;
const local = new Map();
function emit(name, payload) {
    for (const fn of [...(local.get(name) || [])]) name === 'update-svg' ? fn({}, ...payload) : fn({}, payload);
}
tauri.event.listen('desktop-event', ({payload}) => {
    if (payload && typeof payload.name === 'string') emit(payload.name, payload.data);
}).catch(console.warn);
function openOptions(options = {}) {
    const properties = options.properties || [];
    return { title: options.title, defaultPath: options.defaultPath, filters: options.filters,
        directory: properties.includes('openDirectory'), multiple: properties.includes('multiSelections') };
}
async function invoke(name, ...args) {
    if (name === 'get-backend-port') return (await session.connect()).port;
    if (name === 'get-backend-auth') return session.connect();
    if (name === 'open-file-dialog') {
        const selected = await dialog.open(openOptions(args[0]));
        return { canceled: selected == null, filePaths: selected == null ? [] : [selected].flat() };
    }
    if (name === 'save-file-dialog') {
        const { title, defaultPath, filters } = args[0] || {};
        const filePath = await dialog.save({ title, defaultPath, filters });
        return { canceled: filePath == null, filePath };
    }
    if (name === 'create-editor-window') return core.invoke('editor_create', { payload: args[0] });
    if (name === 'update-editor-svg') return core.invoke('editor_update', { payload: args[0] });
    if (name === 'update-editor-lang') return core.invoke('editor_lang', { lang: args[0] });
    if (name === 'vector-editor-close-approved') return window.__editorStandalone ? core.invoke('editor_close') : true;
    if (name === 'vector-save-file') {
        const { name: filename, bytes } = args[0] || {};
        if (!/\.(svg|pdf|png|tiff?)$/i.test(filename) || !bytes?.byteLength) throw new Error('Invalid export');
        const file = await dialog.save({ defaultPath: require('./path.cjs').basename(filename) });
        if (!file) return null;
        args = [{file,bytes:require('buffer/').Buffer.from(bytes).toString('base64')}];
    }
    if (name === 'rendering-diagnostics') return { platform: 'linux', webview: 'WebKitGTK' };
    if (name === 'open-github-auth') {
        const url = new URL(args[0]?.url);
        if (url.origin !== 'https://github.com' || url.pathname !== '/login/device') throw new Error('Invalid GitHub device URL');
        await shell.openExternal(url.href);
        return { ok: true };
    }
    if (name === 'close-github-auth') return { ok: true };
    if (name === 'market-select-source') {
        const folder = !!args[0]?.folder;
        const selected = await dialog.open({ directory: folder, multiple: false, filters: folder ? undefined : [{name:'Plugin ZIP',extensions:['zip']}] });
        if (selected == null) return null;
        args = [{ folder, selected }];
    }
    if (name === 'market-open') {
        const url = new URL(args[0]?.url);
        if (url.origin !== 'https://github.com' || url.username || url.password) throw new Error('Invalid GitHub link');
        return shell.openExternal(url.href);
    }
    if (name === 'update-download-request' || name === 'update-install-request') {
        return { ok: false, reason: 'Install the Ubuntu package from the fork; Windows installers are not used on Linux.' };
    }
    return core.invoke('original_host', { name, args });
}
const ipcRenderer = {
    invoke, on(name, fn) { if (!local.has(name)) local.set(name, new Set()); local.get(name).add(fn); return this; },
    removeListener(name, fn) { local.get(name)?.delete(fn); return this; },
    send(name, ...args) {
        if (name === 'force-webcontents-focus') { window.focus(); return; }
        invoke(name, ...args).catch(console.warn);
    },
};
const shell = {
    openExternal: url => core.invoke('external_link', { url }),
    openPath: path => core.invoke('desktop_open_path', { path }).then(() => '', error => String(error)),
    showItemInFolder: path => core.invoke('desktop_open_path', { path: require('./path.cjs').dirname(path) }),
};
const clipboard = { writeText: text => navigator.clipboard.writeText(String(text)).catch(console.warn) };
module.exports = { ipcRenderer, shell, clipboard, emit, webUtils: {getPathForFile: file => file.path || ''} };
