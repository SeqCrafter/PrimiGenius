'use strict';
const { Buffer } = require('buffer/');
module.exports = {
    randomBytes: size => Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(size))),
    randomUUID: () => globalThis.crypto.randomUUID(),
};
