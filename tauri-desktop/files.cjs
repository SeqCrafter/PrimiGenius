'use strict';
const { Buffer } = require('buffer/');
const { core } = window.__TAURI__;
const stat = async path => {
    const out = await core.invoke('original_host', { name: 'host-fs-stat', args: [path] });
    return { ...out, isFile: () => out.isFile, isDirectory: () => out.isDirectory };
};
const readFile = async (path, encoding) => {
    const data = Buffer.from(await core.invoke('original_host', { name: 'file-read-bytes', args: [path] }), 'base64');
    return encoding ? data.toString(encoding) : data;
};
module.exports = { promises: {
    stat, readFile,
    copyFile: (from, to) => core.invoke('original_host', { name: 'file-copy', args: [from, to] }),
    open: async (path, mode) => {
        if (mode !== 'r') throw new Error('Read-only preview handle');
        return { close: async () => {}, read: async (buffer, offset, length, position) => {
            const data = Buffer.from(await core.invoke('original_host', { name: 'file-read-sample', args: [path, position, length] }), 'base64');
            data.copy(buffer, offset); return { bytesRead: data.length, buffer };
        }};
    },
} };
