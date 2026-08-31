'use strict';
const contributionId = new URLSearchParams(location.search).get('contributionId')
  ?? 'local.photography.storage-inspector.workspace';
const instanceId = decodeURIComponent(location.pathname.split('/')[1] || '');
const waiting = new Map();
const fields = ['originalsPath', 'libraryPath'];
let mounted = false;
let themeRevision = -1;
let working = false;

function message(text) { document.getElementById('message').textContent = text; }
function disable(value) { document.querySelectorAll('button').forEach(button => { button.disabled = value; }); }
function request(type, extra) {
  if (!mounted) return Promise.reject(new Error('请在 Serpent 中打开此插件页面。'));
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const timer = setTimeout(() => { waiting.delete(requestId); reject(new Error('宿主暂未响应；未自动重试检查，请稍后读取结果。')); }, 15000);
    waiting.set(requestId, {resolve, reject, timer});
    window.parent.postMessage({type, requestId, ...extra}, '*');
  });
}
function gib(bytes) { return `${(Number(bytes) / 1073741824).toFixed(1)} GiB`; }
function paragraph(text, className) {
  const element = document.createElement('p'); element.textContent = text;
  if (className) element.className = className;
  return element;
}
async function refresh() {
  const report = await request('plugin-ui.storage.get', {key: 'storage-report'});
  document.getElementById('results').replaceChildren();
  document.getElementById('notes').replaceChildren();
  if (!report) { message('尚未检查。填写目录后点击「检查存储」。'); return; }
  const timestamp = new Date(report.checkedAt).toLocaleString();
  message(`上次检查：${timestamp} · ${report.libraryName || '当前库'}。仅代表该时刻，不会自动重复扫描。`);
  for (const item of Array.isArray(report.items) ? report.items.slice(0, 2) : []) {
    const card = document.createElement('article');
    const title = document.createElement('h2'); title.textContent = item.label; card.append(title);
    if (item.ok) {
      card.append(paragraph(item.directory, 'location'));
      card.append(paragraph(`可用 ${gib(item.availableBytes)}`, 'capacity'));
      card.append(paragraph(`${item.volume} 卷 · 总计 ${gib(item.totalBytes)} · 可用 ${item.availablePercent}%`));
      card.append(paragraph(item.lowSpaceWarning ? '空间偏少：请先核对容量，再安排新批次。' : '未触发低空间阈值；不等于导入容量保证。', item.lowSpaceWarning ? 'warning' : 'hint'));
    } else card.append(paragraph(item.message || '该项检查失败。', 'error'));
    document.getElementById('results').append(card);
  }
  for (const text of Array.isArray(report.notes) ? report.notes.slice(0, 8) : []) {
    const note = document.createElement('li'); note.textContent = text; document.getElementById('notes').append(note);
  }
}
window.addEventListener('message', async event => {
  if (event.source !== window.parent) return;
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'plugin-ui.view-mounted' || data.type === 'plugin-ui.theme-changed' || data.type === 'plugin-ui.view-unmounted') {
    if (data.contributionId !== contributionId || data.instanceId !== instanceId) return;
  }
  if (data.type === 'plugin-ui.theme-changed') {
    if (Number.isInteger(data.revision) && data.revision > themeRevision) {
      themeRevision = data.revision; document.body.classList.toggle('dark', data.theme === 'dark');
    }
    return;
  }
  if (data.type === 'plugin-ui.view-unmounted') {
    mounted = false; disable(true);
    for (const pending of waiting.values()) { clearTimeout(pending.timer); pending.reject(new Error('插件页面已关闭。')); }
    waiting.clear(); return;
  }
  if (data.type === 'plugin-ui.view-mounted') {
    if (mounted || data.scope !== 'library' || typeof data.libraryId !== 'string') return;
    mounted = true;
    try {
      const config = await request('plugin-ui.storage.get', {key: 'storage-config'});
      if (config) for (const key of fields) document.getElementById(key).value = typeof config[key] === 'string' ? config[key] : '';
      await refresh();
    } catch (error) { message(error.message); }
    finally { disable(!mounted); }
    return;
  }
  if (!['plugin-ui.command-result', 'plugin-ui.storage.result'].includes(data.type)) return;
  const pending = waiting.get(data.requestId); if (!pending) return;
  clearTimeout(pending.timer); waiting.delete(data.requestId);
  if (data.ok) pending.resolve(data.value); else pending.reject(new Error(data.errorCode || '宿主操作未完成。'));
});
document.getElementById('config').addEventListener('submit', async event => {
  event.preventDefault(); if (working) return; working = true; disable(true);
  try {
    const config = Object.fromEntries(fields.map(key => [key, document.getElementById(key).value.trim()]));
    await request('plugin-ui.storage.set', {key: 'storage-config', value: config});
    message('正在只读检查指定目录…');
    await request('plugin-ui.invoke-command', {commandId: 'check'});
    await refresh();
  } catch (error) { message(error.message); }
  finally { working = false; disable(!mounted); }
});
document.getElementById('refresh').addEventListener('click', async () => {
  if (working) return; working = true; disable(true);
  try { await refresh(); } catch (error) { message(error.message); }
  finally { working = false; disable(!mounted); }
});
window.parent.postMessage({type: 'plugin-ui.ready', contributionId, instanceId, scope: 'library'}, '*');
