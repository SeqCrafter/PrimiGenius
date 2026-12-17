'use strict';
class EventEmitter {
    constructor() { this.listeners = new Map(); }
    on(name, fn) {
        if (!this.listeners.has(name)) this.listeners.set(name, new Set());
        this.listeners.get(name).add(fn);
        return this;
    }
    removeListener(name, fn) { this.listeners.get(name)?.delete(fn); return this; }
    once(name, fn) { const wrap = (...args) => { this.removeListener(name, wrap); fn(...args); }; return this.on(name, wrap); }
    emit(name, ...args) {
        const list = this.listeners.get(name);
        for (const fn of [...(list || [])]) fn(...args);
        return !!list?.size;
    }
}
module.exports = { EventEmitter };
