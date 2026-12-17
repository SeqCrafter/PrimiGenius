import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';

let importCount = 0;
async function launch(t, probe) {
  let now = 0, calls = 0;
  const timers = [];
  const elements = new Map();
  const statusHistory = [];
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      listeners: {}, value: '', disabled: id === 'start',
      get textContent() { return this.text ?? ''; },
      set textContent(value) { this.text = value; if (id === 'engine') statusHistory.push(value); },
      addEventListener(type, fn) { this.listeners[type] = fn; },
      replaceChildren(...children) { if (id === 'plugins') this.value = children[0]?.value ?? ''; }
    });
    return elements.get(id);
  }
  const expose = (name, value) => {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => { if (original) Object.defineProperty(globalThis, name, original); else delete globalThis[name]; });
  };
  expose('document', { getElementById: element });
  expose('window', {
    __TAURI__: { core: { async invoke(command, { op }) {
      assert.equal(command, 'backend');
      if (op === 'engine') { calls++; return probe(now); }
      if (op === 'plugins') return { plugins: [{ id: 'test', parameters: [] }] };
      if (op === 'jobs') return { jobs: [] };
      assert.fail('Unexpected operation: ' + op);
    } } }
  });
  expose('Option', class { constructor(text, value) { this.value = value; } });
  t.mock.method(performance, 'now', () => now);
  t.mock.method(globalThis, 'setTimeout', (fn, delay) => { timers.push([now + delay, fn]); });
  t.mock.method(globalThis, 'setInterval', () => {});
  await import('./main.mjs?test=' + ++importCount);
  await flush();
  return {
    element, statusHistory, timers,
    calls: () => calls,
    async tick() {
      assert.equal(timers.length, 1, 'one readiness check scheduled at a time');
      let fn;
      [now, fn] = timers.shift();
      fn();
      await flush();
    }
  };
}

test('startup keeps connecting, then enables Run automatically when Podman becomes ready', async t => {
  const app = await launch(t, ms => ({ ready: ms >= 3000 }));
  assert.match(app.element('engine').textContent, /^正在连接/);
  assert.equal(app.element('start').disabled, true);
  assert.equal(app.element('refresh').disabled, true);
  app.element('refresh').listeners.click();
  await flush();
  assert.equal(app.calls(), 1);
  await app.tick();
  await app.tick();
  assert.match(app.element('engine').textContent, /^正在连接/);
  assert.equal(app.element('start').disabled, true);
  await app.tick();
  assert.match(app.element('engine').textContent, /^已连接/);
  assert.equal(app.element('start').disabled, false);
  assert.equal(app.element('refresh').disabled, false);
  assert.equal(app.timers.length, 0);
  assert.ok(app.statusHistory.every(text => !text.includes('未连接')));
});

test('a missing socket stops retrying and manual reconnect can recover', async t => {
  let ready = false;
  const app = await launch(t, () => ({ ready }));
  for (let i = 0; i < 12; i++) await app.tick();
  assert.equal(app.calls(), 13);
  assert.match(app.element('engine').textContent, /^未连接/);
  assert.equal(app.element('start').disabled, true);
  assert.equal(app.element('refresh').disabled, false);
  assert.equal(app.timers.length, 0);
  ready = true;
  app.element('refresh').listeners.click();
  await flush();
  assert.match(app.element('engine').textContent, /^已连接/);
  assert.equal(app.element('start').disabled, false);
});

test('persistent backend errors are not reported as a missing Podman socket', async t => {
  const app = await launch(t, () => { throw new Error('Backend not started'); });
  for (let i = 0; i < 12; i++) await app.tick();
  assert.match(app.element('engine').textContent, /^无法检查/);
  assert.equal(app.element('start').disabled, true);
  assert.equal(app.element('refresh').disabled, false);
  assert.equal(app.timers.length, 0);
});
