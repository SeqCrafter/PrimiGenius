export const label = (v, fallback = '') => typeof v === 'string' ? v : (v?.zh ?? v?.en ?? fallback);
const optionKey = x => typeof x === 'object' && x ? (x.value ?? x.id ?? '') : x;
export function fieldKind(p) {
  if (p.type === 'group_header') return 'ignore';
  if (p.showWhen !== undefined || p.type === 'button') return 'unsupported';
  if (['file','checkbox','text','number','string','input','select','dropdown','radio'].includes(p.type)) return p.type;
  return 'unsupported';
}
export function listOptions(p) {
  return Array.isArray(p.options) ? p.options.map(x => [String(optionKey(x)), label(x?.label ?? x?.name, String(optionKey(x)))]) : [];
}
export function parameterValue(p, value, checked) {
  const kind = fieldKind(p);
  if (kind === 'file') return value.split('\n').map(x => x.trim()).filter(Boolean);
  if (kind === 'checkbox') return checked ? (p.value ?? p.true_value ?? 'true') : (p.false_value ?? 'false');
  if (kind === 'number' && value !== '') {
    const n = Number(value);
    if (!Number.isFinite(n)) throw new Error('请输入有效数字');
    return n;
  }
  return value;
}
export function buildJob(plugin, fields, outDir, runId) {
  const params = Object.create(null), visible = [];
  for (const [p, value, checked] of fields) {
    const kind = fieldKind(p);
    if (kind === 'ignore') continue;
    if (kind === 'unsupported') throw new Error('此插件包含尚未移植的参数控件');
    if (kind === 'file') visible.push(p.id);
    params[p.id] = parameterValue(p, value, checked);
  }
  return { pluginId: plugin.id, params, outDir, _visibleFileParams: visible, clientRunId: runId, async: true };
}
