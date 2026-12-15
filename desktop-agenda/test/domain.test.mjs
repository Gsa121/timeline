import test from 'node:test';
import assert from 'node:assert/strict';
import { chinaDate, shiftDate, at, validateDay, activeBlock, dueBlocks, reminderKey } from '../public/domain.mjs';

const block = { id: 'task-1', start: '08:30', end: '09:00', title: '设计任务', note: '', kind: 'focus' };
const day = { date: '2026-12-16', blocks: [block] };

test('Shanghai dates do not depend on the machine time zone', () => {
  assert.equal(chinaDate(new Date('2026-12-15T16:05:00Z')), '2026-12-16');
  assert.equal(shiftDate('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDate('2026-01-01', -1), '2025-12-31');
  assert.equal(at(day.date, block.start), Date.parse('2026-12-16T00:30:00Z'));
});
test('validation rejects impossible dates, overlap, duplicate IDs, and reversed times', () => {
  assert.throws(() => validateDay({ ...day, date: '2026-02-30' }));
  assert.throws(() => validateDay({ ...day, blocks: [block, { ...block, id: 'task-2', start: '08:45' }] }), /重叠/);
  assert.throws(() => validateDay({ ...day, blocks: [block, block] }), /重复/);
  assert.throws(() => validateDay({ ...day, blocks: [{ ...block, end: '08:00' }] }), /结束时间/);
  assert.throws(() => validateDay({ ...day, blocks: [{ ...block, start: '24:00' }] }));
  assert.throws(() => validateDay({ ...day, blocks: [{ ...block, title: ' ' }] }));
});
test('adjacent blocks are valid and sorted without mutating caller data', () => {
  const later = { ...block, id: 'task-2', start: '09:00', end: '10:00' };
  const input = { ...day, blocks: [later, block] };
  assert.deepEqual(validateDay(input).blocks.map(b => b.id), ['task-1', 'task-2']);
  assert.equal(input.blocks[0].id, 'task-2');
  assert.deepEqual(validateDay({ ...day, blocks: [] }).blocks, []);
});
test('reminders fire only for the current day, within ten minutes of a start', () => {
  assert.equal(dueBlocks([day], at(day.date, '08:29')).length, 0);
  assert.equal(dueBlocks([day], at(day.date, '08:30')).length, 1);
  assert.equal(dueBlocks([day], at(day.date, '08:39')).length, 1);
  assert.equal(dueBlocks([day], at(day.date, '08:40')).length, 0);
  assert.equal(dueBlocks([day], at('2026-12-15', '08:30')).length, 0);
  assert.equal(dueBlocks([{ ...day, blocks: [{ ...block, end: '08:32' }] }], at(day.date, '08:33')).length, 0);
});
test('boundary switches to the next task and updated start times have distinct reminder keys', () => {
  const later = { ...block, id: 'task-2', start: '09:00', end: '10:00' };
  assert.equal(activeBlock({ ...day, blocks: [block, later] }, at(day.date, '09:00')).id, 'task-2');
  assert.notEqual(reminderKey(day.date, block), reminderKey(day.date, { ...block, start: '08:40' }));
});
