'use strict';
const sep = '/';
function normalize(value) {
    if (typeof value !== 'string') throw new TypeError('Expected a path');
    const absolute = value.startsWith('/');
    const items = [];
    for (const part of value.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..' && items.length && items.at(-1) !== '..') items.pop();
        else if (part !== '..' || !absolute) items.push(part);
    }
    return (absolute ? '/' : '') + items.join('/') || '.';
}
const join = (...paths) => normalize(paths.filter(Boolean).join('/'));
const resolve = (...paths) => {
    let result = '';
    for (let i = paths.length - 1; i >= 0; --i) {
        result = paths[i] + '/' + result;
        if (paths[i].startsWith('/')) break;
    }
    return normalize('/' + result);
};
const basename = (value, suffix) => {
    const base = value.replace(/\/+$/, '').split('/').pop() || '';
    return suffix && base.endsWith(suffix) ? base.slice(0,-suffix.length) : base;
};
const dirname = value => {
    const trimmed = value.replace(/\/+$/, '');
    const index = trimmed.lastIndexOf('/');
    return index < 0 ? (value.startsWith('/') ? '/' : '.') : trimmed.slice(0,index) || '/';
};
const extname = value => { const base = basename(value); const i = base.lastIndexOf('.'); return i <= 0 ? '' : base.slice(i); };
const relative = (from, to) => {
    const a = resolve(from).split('/'), b = resolve(to).split('/');
    while (a.length && a[0] === b[0]) { a.shift(); b.shift(); }
    return [...a.map(() => '..'), ...b].join('/');
};
const api = {sep, delimiter: ':', normalize, join, resolve, dirname, basename, extname, isAbsolute: value => value.startsWith('/'), relative};
module.exports = Object.assign(api, { posix: api });
