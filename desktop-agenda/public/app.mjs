import { TIMEZONE, KINDS, chinaDate, shiftDate, at, minutes, validDate, validateDay, activeBlock, upcomingBlock, dueBlocks, reminderKey } from './domain.mjs';

const $ = id => document.getElementById(id);
const memory = new Map();
const read = key => { try { return localStorage.getItem(`agenda:${key}`); } catch { return memory.get(key) || null; } };
const write = (key, value) => { memory.set(key, value); try { localStorage.setItem(`agenda:${key}`, value); } catch { /* Session-only fallback. */ } };
const text = (tag, value, className) => { const node = document.createElement(tag); node.textContent = value; if (className) node.className = className; return node; };
const dateLabel = date => new Intl.DateTimeFormat('zh-CN', { timeZone: TIMEZONE, month: 'long', day: 'numeric', weekday: 'long' }).format(new Date(at(date, '12:00')));
let store = { days: [], revision: '' };
const requestedDate = new URL(location.href).searchParams.get('date');
let selected = validDate(requestedDate) ? requestedDate : chinaDate();
let initialLoad = true;
let followToday = selected === chinaDate();
let lastToday = chinaDate();
let lastMinute = '';
let toastTimeout;
let audio;
let editingRevision = '';
let editorDate = '';
let editorDirty = false;
let refreshPending = false;

function toast(title, body) {
  $('toast-title').textContent = title; $('toast-body').textContent = body; $('toast').hidden = false;
  clearTimeout(toastTimeout); toastTimeout = setTimeout(() => { $('toast').hidden = true; }, 18000);
}
function notificationPermission() { return 'Notification' in window ? Notification.permission : 'unsupported'; }
function reminderUI() {
  const permission = notificationPermission();
  const enabled = read('enabled') === 'yes';
  const native = permission === 'granted';
  $('enable').textContent = enabled ? (native ? '桌面提醒已开启 ✓' : '页面提醒已开启') : '开启桌面提醒';
  $('enable').disabled = enabled && native;
  $('reminder-state').textContent = enabled ? (native ? '桌面提醒已开启' : '仅页面内提醒') : '尚未开启';
  $('reminder-dot').classList.toggle('on', enabled);
  $('toggle-reminders').hidden = !enabled;
  $('permission-status').textContent = permission === 'denied' ? '通知权限被拒绝。请在地址栏的网站设置中允许通知；目前仅能在页面内提示。' : permission === 'unsupported' ? '此浏览器或预览环境不支持系统通知，可使用页面内提醒。建议在独立窗口用 Chrome / Edge 打开。' : enabled && native ? '每个时间块开始时，发送一条系统通知。' : '开启后，请在浏览器弹窗中选择「允许」。';
}
async function prepareAudio() {
  try { audio ||= new (window.AudioContext || window.webkitAudioContext)(); await audio.resume(); } catch { /* Audio is optional. */ }
}
function chime() {
  if (read('sound') !== 'yes' || !audio || audio.state !== 'running') return;
  const oscillator = audio.createOscillator(), gain = audio.createGain();
  oscillator.connect(gain); gain.connect(audio.destination); oscillator.frequency.value = 660;
  gain.gain.setValueAtTime(0.035, audio.currentTime); gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.65);
  oscillator.start(); oscillator.stop(audio.currentTime + 0.65);
}
function notify(title, body, tag) {
  toast(title, body); chime();
  if (notificationPermission() !== 'granted') return;
  try {
    const notice = new Notification(title, { body, icon: '/icon-192.png', tag });
    notice.onclick = () => { window.focus(); notice.close(); };
    setTimeout(() => notice.close(), 30000);
  } catch { toast(title, `${body}（当前浏览器无法弹出系统通知，仅显示页面提醒。）`); }
}
async function checkReminders() {
  if (read('enabled') !== 'yes') return;
  if (document.hidden && notificationPermission() !== 'granted') return;
  const run = () => {
    if (document.hidden && notificationPermission() !== 'granted') return;
    const now = Date.now(), today = chinaDate(new Date(now));
    for (const block of dueBlocks(store.days, now)) {
      const key = reminderKey(today, block);
      if (read(`sent:${key}`) || read(`done:${key}`) === 'yes') continue;
      write(`sent:${key}`, 'yes');
      notify(`该开始了 · ${block.title}`, `${block.start}—${block.end} · ${KINDS[block.kind]}${block.note ? `\n${block.note}` : ''}`, `agenda-${key}`);
    }
  };
  // Coordinate tabs to avoid repeated notifications. Notification tags are a
  // secondary deduplication mechanism on browsers without Web Locks.
  if (navigator.locks) await navigator.locks.request('daily-agenda-reminders', run); else run();
}
function statusFor(block, date, now) {
  if (read(`done:${reminderKey(date, block)}`) === 'yes') return 'done';
  if (now >= at(date, block.end)) return 'past';
  return now >= at(date, block.start) ? 'active' : 'future';
}
function renderBlocks() {
  const day = store.days.find(d => d.date === selected);
  const blocks = day?.blocks || [], now = Date.now();
  const today = chinaDate();
  const relative = selected === today ? '今天' : selected === shiftDate(today, 1) ? '明天' : '';
  $('date-heading').textContent = `${relative ? `${relative} · ` : ''}${dateLabel(selected)}`;
  $('date-meta').textContent = `${selected.slice(0, 4)} 年 · 北京时间`;
  $('summary').textContent = blocks.length ? `${blocks.length} 个时间块 · ${(blocks.reduce((sum, b) => sum + minutes(b.end) - minutes(b.start), 0) / 60).toFixed(1).replace('.0', '')} 小时安排 · 完成一件，轻一点` : '你的时间，由你安排';
  $('blocks').replaceChildren();
  $('empty').hidden = blocks.length > 0;
  const nextDay = store.days.find(d => d.date > selected && d.blocks.length);
  $('show-next').hidden = !nextDay;
  $('show-next').onclick = () => { selected = nextDay.date; followToday = false; renderBlocks(); };
  let afternoon = false;
  for (const block of blocks) {
    if (!afternoon && block.start >= '13:30') {
      if (blocks.some(b => b.end <= '11:30')) $('blocks').append(text('div', '11:30 — 13:30　午休，记得离开屏幕走一走。', 'lunch-break'));
      afternoon = true;
    }
    const status = statusFor(block, selected, now);
    const row = document.createElement('article'); row.className = `block ${status} ${block.kind}`;
    const time = text('div', block.start, 'block-time'); time.append(text('small', block.end));
    const marker = text('span', '', 'timeline-marker'); marker.setAttribute('aria-hidden', 'true');
    const content = document.createElement('div'); content.className = 'block-content';
    const meta = text('div', KINDS[block.kind], 'block-meta');
    if (status === 'active') meta.append(text('span', '进行中', 'active-label'));
    if (status === 'past') meta.append(text('span', '时间已过', 'past-label'));
    content.append(meta, text('h3', block.title));
    if (block.note) content.append(text('p', block.note));
    const label = document.createElement('label'); label.className = 'completion';
    const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = status === 'done'; checkbox.setAttribute('aria-label', `${block.title}，标为完成`);
    checkbox.addEventListener('change', () => { write(`done:${reminderKey(selected, block)}`, checkbox.checked ? 'yes' : 'no'); renderBlocks(); });
    label.append(checkbox, text('span', '完成', 'sr-only'));
    row.append(time, marker, content, label); $('blocks').append(row);
  }
}
function renderNow() {
  const now = Date.now(), today = chinaDate(new Date(now));
  const current = activeBlock(store.days.find(d => d.date === today), now);
  const next = upcomingBlock(store.days, now);
  $('clock').textContent = new Intl.DateTimeFormat('zh-CN', { timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(now));
  if (current) {
    $('now-label').textContent = '此刻 · 专心做好这一件'; $('now-heading').textContent = current.title;
    $('now-detail').textContent = `${current.start} — ${current.end} · ${current.note || KINDS[current.kind]}`;
    $('countdown').textContent = Math.ceil((at(today, current.end) - now) / 60000); $('countdown-label').textContent = '分钟后结束';
  } else if (next) {
    $('now-label').textContent = '此刻 · 给自己一点空间'; $('now-heading').textContent = '下一段专注，已经安排好。';
    $('now-detail').textContent = `${next.date === today ? '' : `${next.date.slice(5).replace('-', '月')}日 `}${next.start} · ${next.title}`;
    const remaining = Math.ceil((at(next.date, next.start) - now) / 60000);
    $('countdown').textContent = remaining >= 60 ? `${Math.floor(remaining / 60)} 小时` : remaining; $('countdown-label').textContent = remaining >= 60 ? `${remaining % 60} 分钟后开始` : '分钟后开始';
  } else {
    $('now-label').textContent = '此刻 · 享受你的空白'; $('now-heading').textContent = '暂时没有接下来的安排。';
    $('now-detail').textContent = '好好休息，或请 Carl 更新接下来的日程。'; $('countdown').textContent = '—'; $('countdown-label').textContent = '留一点从容';
  }
  document.title = current ? `${current.start} ${current.title} · 今日有序` : '今日有序 · 桌面日程';
  if (lastToday !== today) {
    if (followToday) selected = today;
    lastToday = today; renderBlocks();
  }
  const minute = String(Math.floor(now / 60000));
  if (minute !== lastMinute) { lastMinute = minute; renderBlocks(); }
}
async function refresh() {
  if (refreshPending) return;
  refreshPending = true;
  try {
    const response = await fetch('/api/agenda', { cache: 'no-store' });
    if (!response.ok) throw new Error('获取日程失败');
    const nextStore = await response.json();
    nextStore.days = nextStore.days.map(validateDay);
    store = nextStore;
    if (initialLoad) {
      const today = chinaDate();
      if (!validDate(requestedDate) && !store.days.find(d => d.date === today && d.blocks.length)) selected = store.days.find(d => d.date > today && d.blocks.length)?.date || today;
      initialLoad = false;
    }
    $('connection-error').hidden = true;
    $('sync-status').textContent = store.updatedAt ? `已同步 · ${new Intl.DateTimeFormat('zh-CN', { timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit' }).format(new Date(store.updatedAt))} 更新` : '已连接 · 等待添加日程';
    renderBlocks(); renderNow(); await checkReminders();
  } catch {
    $('connection-error').textContent = '日程同步失败，正在显示上次读取的安排；30 秒后自动重试。'; $('connection-error').hidden = false;
    $('sync-status').textContent = '连接中断 · 稍后自动重试';
    if (initialLoad) { $('now-heading').textContent = '暂时无法读取日程'; $('now-detail').textContent = '请点击刷新，或稍后重试。'; }
  } finally { refreshPending = false; void refreshPetStatus(); }
}
async function refreshPetStatus() {
  try {
    const response = await fetch('/api/sync-status', { cache: 'no-store' });
    if (!response.ok) throw new Error('无法查询');
    const status = await response.json();
    if (!Array.isArray(status.devices)) throw new Error('回执格式错误');
    $('pet-sync-status').textContent = status.devices.length ? '按设备查看最后成功回传：' : '尚未收到桌宠回执，请在新版桌宠中登录。';
    $('pet-sync-devices').replaceChildren(...status.devices.map(device => {
      const row = document.createElement('div'); row.className = 'pet-device';
      const state = !device.matchesCurrentRevision ? '等待接收新日程' : !device.seenRecently ? '已存最新版 · 近期未回传' : '最新版已保存';
      row.append(text('strong', `设备 ${device.deviceId.slice(-8)} · ${state}`));
      const when = new Intl.DateTimeFormat('zh-CN', { timeZone: TIMEZONE, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(device.lastSuccessAt));
      row.append(text('p', `最后成功：${when}（北京时间）\n${device.remindersEnabled ? '桌宠提醒开启' : '桌宠提醒已暂停'} · v${device.appVersion}`, 'fine-print'));
      return row;
    }));
  } catch {
    $('pet-sync-status').textContent = '暂时无法查询桌宠回执，不能确认接收状态。';
    $('pet-sync-devices').replaceChildren();
  }
}
function addEditorRow(block = { id: crypto.randomUUID(), start: '08:30', end: '09:00', title: '', kind: 'focus', note: '' }) {
  const row = document.createElement('div'); row.className = 'edit-row'; row.dataset.id = block.id;
  function field(caption, name, type, value) {
    const label = text('label', caption); const input = document.createElement('input'); input.type = type; input.name = name; input.value = value; input.required = true;
    if (name === 'title') input.maxLength = 140;
    label.append(input); row.append(label);
  }
  field('开始', 'start', 'time', block.start); field('结束', 'end', 'time', block.end); field('任务', 'title', 'text', block.title);
  const kindLabel = text('label', '类型'), select = document.createElement('select'); select.name = 'kind';
  for (const [value, label] of Object.entries(KINDS)) { const option = text('option', label); option.value = value; select.append(option); } select.value = block.kind; kindLabel.append(select); row.append(kindLabel);
  const remove = text('button', '移除', 'text-button'); remove.type = 'button'; remove.setAttribute('aria-label', `移除${block.title || '时间块'}`); remove.onclick = () => { row.remove(); editorDirty = true; }; row.append(remove);
  const note = text('label', '备注（选填）', 'note-input'), input = document.createElement('textarea'); input.name = 'note'; input.value = block.note; input.maxLength = 500; input.rows = 2; note.append(input); row.append(note);
  $('edit-rows').append(row);
}
function loadEditorDate() {
  editorDate = $('edit-date').value;
  $('edit-rows').replaceChildren();
  for (const block of store.days.find(d => d.date === editorDate)?.blocks || []) addEditorRow(block);
  editorDirty = false;
}
$('edit').onclick = () => { editingRevision = store.revision; $('edit-date').value = selected; loadEditorDate(); $('edit-error').hidden = true; $('editor').showModal(); };
$('edit-form').oninput = event => { if (event.target.id !== 'edit-date') editorDirty = true; };
$('edit-date').onchange = () => { if (editorDirty && !confirm('切换日期会丢弃尚未保存的修改，是否继续？')) { $('edit-date').value = editorDate; return; } loadEditorDate(); };
function closeEditor() { if (!editorDirty || confirm('放弃尚未保存的修改？')) $('editor').close(); }
$('close-editor').onclick = closeEditor;
$('editor').addEventListener('cancel', event => { event.preventDefault(); closeEditor(); });
$('add-block').onclick = () => { if ($('edit-rows').children.length >= 32) return toast('时间块已满', '一天最多 32 个时间块。'); addEditorRow(); editorDirty = true; };
$('edit-form').onsubmit = async event => {
  event.preventDefault(); $('save').disabled = true; $('save').textContent = '正在保存…'; $('edit-error').hidden = true;
  try {
    const blocks = [...$('edit-rows').children].map(row => Object.fromEntries([['id', row.dataset.id], ...['start', 'end', 'title', 'kind', 'note'].map(name => [name, row.querySelector(`[name="${name}"]`).value])]));
    const day = validateDay({ date: $('edit-date').value, blocks });
    if (!blocks.length && !confirm('这一天没有时间块，保存后将清空该日日程。继续？')) return;
    const response = await fetch('/api/day', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: editingRevision, day }) });
    const result = await response.json(); if (!response.ok) throw new Error(result.error || '保存失败，请稍后再试。');
    store = result; selected = day.date; followToday = selected === chinaDate(); $('editor').close(); renderBlocks(); renderNow();
    toast('日程已保存', '所有打开的页面会在 30 秒内同步这次更新。'); await refresh();
  } catch (error) { $('edit-error').textContent = error.message; $('edit-error').hidden = false; }
  finally { $('save').disabled = false; $('save').textContent = '保存日程'; }
};
$('enable').onclick = async () => {
  if (read('sound') === 'yes') await prepareAudio();
  if (notificationPermission() === 'default') { try { await Notification.requestPermission(); } catch { /* Inline reminders remain available. */ } }
  write('enabled', 'yes'); reminderUI();
  toast(notificationPermission() === 'granted' ? '桌面提醒已开启' : '页面内提醒已开启', '请保持页面打开、电脑唤醒；可以先点击「测试一条提醒」。');
  await checkReminders();
};
$('toggle-reminders').onclick = () => { write('enabled', 'no'); reminderUI(); toast('提醒已暂停', '需要时点击「开启桌面提醒」即可恢复。'); };
$('test-reminder').onclick = async () => { if (read('sound') === 'yes') await prepareAudio(); notify('测试提醒 · 今日有序', notificationPermission() === 'granted' ? '看到这条通知，就可以安心进入下一个时间块了。' : '这是页面内提醒。要收到系统通知，请开启桌面提醒并允许通知权限。', 'agenda-test'); };
$('sound').checked = read('sound') === 'yes';
$('sound').onchange = async () => { write('sound', $('sound').checked ? 'yes' : 'no'); if ($('sound').checked) { await prepareAudio(); chime(); } };
$('prev').onclick = () => { selected = shiftDate(selected, -1); followToday = false; renderBlocks(); };
$('next').onclick = () => { selected = shiftDate(selected, 1); followToday = false; renderBlocks(); };
$('today').onclick = () => { selected = chinaDate(); followToday = true; renderBlocks(); };
$('refresh').onclick = refresh;
$('dismiss-toast').onclick = () => { $('toast').hidden = true; };
$('compact').onclick = () => { const url = new URL(location.href); url.searchParams.set('compact', '1'); url.searchParams.set('date', selected); const popup = window.open(url, 'agenda-focus', 'popup,width=460,height=760'); if (!popup) toast('小窗未打开', '请允许此网站弹出窗口，或直接把浏览器窗口缩小。'); };
if (new URL(location.href).searchParams.has('compact')) document.body.classList.add('compact');
window.addEventListener('storage', () => { reminderUI(); $('sound').checked = read('sound') === 'yes'; renderBlocks(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { reminderUI(); refresh(); } });
window.addEventListener('focus', reminderUI);
reminderUI(); await refresh();
setInterval(() => { renderNow(); checkReminders().catch(() => {}); }, 1000);
setInterval(refresh, 30000);
