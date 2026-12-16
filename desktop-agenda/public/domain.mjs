export const TIMEZONE = 'Asia/Shanghai';
export const KINDS = { focus: '专注设计', meeting: '会议', review: '沟通 / 收尾' };

export function chinaDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  return ['year', 'month', 'day'].map(type => parts.find(p => p.type === type).value).join('-');
}
export function shiftDate(date, offset) {
  return new Date(Date.parse(`${date}T12:00:00+08:00`) + offset * 86400000).toISOString().slice(0, 10);
}
export function at(date, time) { return Date.parse(`${date}T${time}:00+08:00`); }
export function minutes(time) { return Number(time.slice(0, 2)) * 60 + Number(time.slice(3)); }
export function validDate(date) {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(at(date, '12:00')) && chinaDate(new Date(at(date, '12:00'))) === date;
}
export function validateDay(input) {
  if (!input || !validDate(input.date) || !Array.isArray(input.blocks) || input.blocks.length > 32) throw new Error('日期无效，或时间块超过 32 个。');
  const ids = new Set();
  const blocks = input.blocks.map(block => {
    if (!block || typeof block.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(block.id) || ids.has(block.id)) throw new Error('时间块编号无效或重复。');
    ids.add(block.id);
    if (![block.start, block.end].every(t => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t)) || block.start >= block.end) throw new Error('结束时间必须晚于开始时间。');
    if (typeof block.title !== 'string' || !block.title.trim() || block.title.length > 140) throw new Error('请填写任务名称（最多 140 字）。');
    if (typeof block.note !== 'string' || block.note.length > 500 || !Object.hasOwn(KINDS, block.kind)) throw new Error('任务类型或备注无效（备注最多 500 字）。');
    return { id: block.id, start: block.start, end: block.end, title: block.title.trim(), note: block.note, kind: block.kind };
  }).sort((a, b) => a.start.localeCompare(b.start));
  for (let i = 1; i < blocks.length; i++) if (blocks[i].start < blocks[i - 1].end) throw new Error('时间块有重叠，请先调整时间。');
  return { date: input.date, blocks };
}
export function activeBlock(day, now = Date.now()) {
  return day?.blocks.find(b => at(day.date, b.start) <= now && now < at(day.date, b.end));
}
export function upcomingBlock(days, now = Date.now()) {
  return days.flatMap(day => day.blocks.map(block => ({ ...block, date: day.date }))).filter(b => at(b.date, b.start) > now).sort((a, b) => at(a.date, a.start) - at(b.date, b.start))[0];
}
export function reminderKey(date, block) { return `${date}:${block.id}:${block.start}`; }
// Catch up after a suspended/background tab, but never announce finished or stale work.
export function dueBlocks(days, now = Date.now()) {
  const today = chinaDate(new Date(now));
  return (days.find(d => d.date === today)?.blocks || []).filter(b => {
    const elapsed = now - at(today, b.start);
    return elapsed >= 0 && elapsed < 10 * 60000 && now < at(today, b.end);
  });
}
