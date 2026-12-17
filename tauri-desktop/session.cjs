'use strict';
const ipc = window.__TAURI__.core;
const nativeFetch = window.fetch.bind(window);
const state = { info: null };
let pending;
function connect() {
    if (state.info) return Promise.resolve(state.info);
    return pending ??= ipc.invoke('desktop_session').then(info => state.info = info).finally(() => { pending = null; });
}
function localApi(target) {
    return state.info && ['http://127.0.0.1:', 'http://localhost:'].some(host => target.origin === host + state.info.port);
}
function fileUrl(path) {
    const target = new URL(`http://127.0.0.1:${state.info.port}/r/serve-file`);
    target.searchParams.set('path', path);
    target.searchParams.set('_pg_token', state.info.token);
    return target.href;
}
function installFetch() {
    const NativeEventSource = window.EventSource;
    window.fetch = (input, init) => {
        const target = new URL(input instanceof Request ? input.url : input, document.baseURI);
        if (!localApi(target)) return nativeFetch(input, init);
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        headers.set('X-PrimiGenius-Desktop', state.info.token);
        // Never forward the desktop session to a redirect target.
        return nativeFetch(input, { ...init, headers, redirect: 'error', credentials: 'omit' });
    };
    window.EventSource = class extends NativeEventSource {
        constructor(input, options) {
            const target = new URL(input, document.baseURI);
            if (localApi(target)) target.searchParams.set('_pg_token', state.info.token);
            super(target.href, options);
        }
    };
}
module.exports = Object.assign(state, { connect, fileUrl, installFetch });
