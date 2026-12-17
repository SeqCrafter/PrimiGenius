import { label, fieldKind, listOptions, buildJob } from './parameters.mjs';
const $ = id => document.getElementById(id);
const { core, dialog } = window.__TAURI__;
const call = (op, data) => core.invoke('backend', { op, data });
const displayError = e => { $('error').textContent = String(e); };
const click = (id, fn) => $(id).addEventListener('click', () => {
  $('error').textContent = '';
  Promise.resolve().then(fn).catch(displayError);
});
let plugins = [], fields = [], selectedRun = '', currentRun = '', seq = 0, previewId = '', page = 0, busy = false, polling = false, engine = false;
let engineCheck;
const selectedPlugin = () => plugins.find(x => x.id === $('plugins').value);
function pluginSupported(p) {
  return p && !String(p.type ?? '').toLowerCase().startsWith('r') &&
    !String(p.run_mode ?? '').startsWith('native') &&
    Array.isArray(p.parameters) && p.parameters.every(x => fieldKind(x) !== 'unsupported');
}
function updateRunButton() {
  $('start').disabled = !engine || busy || !pluginSupported(selectedPlugin());
}
function addOptions(el, entries) {
  el.replaceChildren(...entries.map(([id, name]) => new Option(name, id)));
}
function renderParameters() {
  const plugin = selectedPlugin();
  fields = [];
  $('parameters').replaceChildren();
  updateRunButton();
  if (!pluginSupported(plugin)) {
    $('parameters').textContent = plugin ? '这个插件需要尚未移植的运行模式或控件。' : '请先安装本地插件。';
    return;
  }
  for (const p of plugin.parameters) {
    const kind = fieldKind(p);
    if (kind === 'ignore') continue;
    const row = document.createElement('label'), title = document.createElement('span');
    title.textContent = label(p.label ?? p.name, p.id);
    row.append(title);
    const options = listOptions(p);
    const input = document.createElement(options.length ? 'select' : kind === 'file' ? 'textarea' : 'input');
    if (options.length) addOptions(input, options);
    if (kind === 'checkbox') { input.type = 'checkbox'; input.checked = p.default === true || p.default === 'true'; }
    else {
      if (kind === 'number' && !options.length) { input.type = 'number'; input.step = 'any'; }
      if (p.default !== undefined) input.value = Array.isArray(p.default) ? p.default.join('\n') : String(p.default);
      input.required = p.required === true;
    }
    row.append(input);
    if (kind === 'file') {
      const pick = document.createElement('button'); pick.type = 'button'; pick.textContent = '选择文件';
      pick.onclick = async () => { try { const v = await dialog.open({ multiple: true }); if (v) input.value = v.join('\n'); } catch (e) { displayError(e); } };
      row.append(pick);
    }
    $('parameters').append(row);
    fields.push([p, input]);
  }
}
function reconnect() {
  if (engineCheck) return engineCheck;
  engine = false;
  $('engine').textContent = '正在连接本机 Podman…';
  $('refresh').disabled = true;
  updateRunButton();
  engineCheck = (async () => {
    // The backend can serve requests while its first Podman probe is still running.
    // Retry briefly: a negative response at startup is not a confirmed outage.
    let deadline;
    for (;;) {
      let failed = false;
      try { engine = (await call('engine')).ready === true; }
      catch { failed = true; }
      if (engine) {
        $('engine').textContent = '已连接 rootless Podman';
        return;
      }
      const now = performance.now();
      deadline ??= now + 12000;
      if (now >= deadline) {
        $('engine').textContent = failed
          ? '无法检查 Podman 状态。请重新连接。'
          : '未连接。请在终端启用 podman.socket，然后重试。';
        return;
      }
      await new Promise(resolve => setTimeout(resolve, Math.min(1000, deadline - now)));
    }
  })().finally(() => {
    engineCheck = undefined;
    $('refresh').disabled = false;
    updateRunButton();
  });
  return engineCheck;
}
async function refreshPlugins() {
  const previous = $('plugins').value;
  plugins = (await call('plugins')).plugins ?? [];
  addOptions($('plugins'), plugins.map(p => [p.id, label(p.name, p.id)]));
  if (plugins.some(p => p.id === previous)) $('plugins').value = previous;
  renderParameters();
}
$('plugins').addEventListener('change', renderParameters);
click('refresh', reconnect);
click('help', () => core.invoke('external_link', { url:'https://github.com/SeqCrafter/PrimiGenius/tree/tauri' }));
click('output-pick', async () => { const result = await dialog.open({ directory: true }); if (result) $('output').value = result; });
click('install', async () => {
  const path = await dialog.open({ filters: [{ name: 'ZIP', extensions: ['zip'] }] });
  if (!path) return;
  if (!window.confirm('安装此插件？只安装你信任的代码。\n' + path)) return;
  await call('install_plugin', { zipPath:path });
  await refreshPlugins();
});
function showRun(id) {
  selectedRun = id; seq = 0; $('logs').textContent = ''; $('job').textContent = id || '尚未运行任务。';
}
$('run').addEventListener('submit', async e => {
  e.preventDefault(); $('error').textContent = '';
  if (busy || !engine || !pluginSupported(selectedPlugin())) return;
  busy = true; $('start').disabled = true;
  const id = 'run-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join('');
  try {
    const payload = buildJob(selectedPlugin(), fields.map(([p, node]) => [p, node.value, node.checked]), $('output').value, id);
    await call('run', payload);
    currentRun = id; showRun(id); $('cancel').disabled = false;
  } catch (err) { busy = false; renderParameters(); displayError(err); }
});
click('cancel', async () => { if (currentRun) { await call('cancel', { runId: currentRun }); $('cancel').disabled = true; } });
$('history').addEventListener('change', () => showRun($('history').value));
async function poll() {
  if (polling) return;
  polling = true;
  try {
    const res = await call('jobs');
    const jobs = Array.isArray(res.jobs) ? res.jobs : [];
    const entries = [['', '选择任务']];
    for (const j of jobs) {
      const id = j.run_id ?? j.runId ?? j.id;
      if (!id) continue;
      const status = j.status ?? j.state ?? '';
      entries.push([id, id + (status ? ' · ' + status : '')]);
      if (id === selectedRun) $('job').textContent = entries.at(-1)[1];
      if (id === currentRun && ['done','completed','success','failed','error','cancelled','canceled','stopped','interrupted'].includes(status)) {
        currentRun = ''; busy = false; $('cancel').disabled = true;
        updateRunButton();
      }
    }
    if (selectedRun && !entries.some(x => x[0] === selectedRun)) entries.push([selectedRun, selectedRun]);
    addOptions($('history'), entries); $('history').value = selectedRun;
    const id = selectedRun;
    if (id) {
      const logs = await call('logs',{runId:id,afterSeq:String(seq),limit:'100'});
      if (id === selectedRun) {
        seq = logs.nextSeq ?? seq;
        const block = (logs.events ?? []).map(x => x.line ?? x.text ?? x.message ?? JSON.stringify(x)).join('\n');
        if (block) $('logs').textContent = ($('logs').textContent + block + '\n').slice(-100000);
      }
    }
  } catch (e) { if (currentRun) displayError(e); }
  finally { polling = false; }
}
async function readPage() {
  const p = await call('preview_page', { id:previewId, page });
  if (p.error) throw new Error(p.error);
  $('page').textContent = '第 ' + (page+1) + ' 页';
  $('preview-data').textContent = Array.isArray(p.rows) ? [...(Array.isArray(p.header) ? [p.header] : []), ...p.rows].map(r => Array.isArray(r) ? r.join('\t') : JSON.stringify(r)).join('\n') : p.text ?? (Array.isArray(p.lines) ? p.lines.join('\n') : JSON.stringify(p, null, 2));
  $('previous').disabled = page === 0;
  const totalPages = p.totalPages ?? p.total_pages;
  $('next').disabled = typeof totalPages === 'number' ? page + 1 >= totalPages : !(p.hasNext ?? p.hasMore ?? p.has_more ?? $('preview-data').textContent);
}
click('preview', async () => {
  const path = await dialog.open({ filters: [{ name:'Table / text', extensions:['tsv','csv','txt','log'] }] });
  if (!path) return;
  if (previewId) { await call('preview_close',{id:previewId}); previewId = ''; }
  previewId = (await call('preview_open',{path,kind:/\.(tsv|csv)$/i.test(path) ? 'table' : 'text'})).id;
  page=0; await readPage();
});
click('previous', async () => { if (previewId && page > 0) { --page; await readPage(); } });
click('next', async () => { if (previewId) { ++page; await readPage(); } });
reconnect().catch(displayError);
refreshPlugins().then(() => { poll(); setInterval(poll, 1600); }).catch(displayError);
