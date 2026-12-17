'use strict';
module.exports = { platform: () => 'linux', homedir: () => require('./session.cjs').info?.home || '/', tmpdir: () => '/tmp' };
