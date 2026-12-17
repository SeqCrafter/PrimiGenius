'use strict';
module.exports = {
    pathToFileURL(value) { if (globalThis.__TAURI__) return new URL(require('./session.cjs').fileUrl(value)); return new URL('file://' + value.split('/').map(encodeURIComponent).join('/')); },
    fileURLToPath(value) { const url = new URL(value); if (url.protocol !== 'file:' || url.host) throw new Error('Expected local file URL'); return decodeURIComponent(url.pathname); },
};
