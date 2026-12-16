import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import http from 'node:http';
import { createAgendaServer } from '../server.mjs';

test('HTTP API persists schedules, prevents lost updates, and validates requests', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'agenda-test-'));
  const dataFile = join(dir, 'agenda.json');
  const server = await createAgendaServer({ dataFile });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (body, headers = {}) => fetch(`${base}/api/day`, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const original = await (await fetch(`${base}/api/agenda`)).json();
  const day = { date: '2026-12-16', blocks: [{ id: 'a', start: '08:30', end: '09:00', title: '<script>alert(1)</script>', note: '', kind: 'focus' }] };
  assert.deepEqual(original.days, []);
  const result = await request({ revision: original.revision, day }); assert.equal(result.status, 200);
  const saved = await result.json();
  assert.equal(saved.days[0].blocks[0].title, day.blocks[0].title);
  assert.deepEqual(JSON.parse(await readFile(dataFile, 'utf8')), saved);
  assert.equal((await request({ revision: original.revision, day })).status, 409);
  assert.equal((await request({ revision: saved.revision, day: { ...day, date: 'not-a-date' } })).status, 400);
  assert.equal((await request({ revision: saved.revision, day }, { Origin: 'https://other.example' })).status, 403);
  assert.equal((await request({ revision: saved.revision, day }, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await request({ revision: saved.revision, day }, { 'Content-Type': 'text/plain' })).status, 403);
  assert.equal((await fetch(`${base}/api/day`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{' })).status, 400);
  const parallel = await Promise.all([request({ revision: saved.revision, day }), request({ revision: saved.revision, day })]);
  assert.deepEqual(parallel.map(r => r.status).sort(), [200, 409]);
  assert.equal((await fetch(`${base}/server.mjs`)).status, 404);
  const page = await fetch(base); assert.equal(page.status, 200); assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal((await fetch(`${base}/domain.mjs`)).headers.get('content-type'), 'text/javascript; charset=utf-8');
  const latest = await (await fetch(`${base}/api/agenda`)).json();
  const unicodeDay = { ...day, blocks: [{ ...day.blocks[0], title: '中文任务🌱', note: '第一行\n第二行' }] };
  const bytes = Buffer.from(JSON.stringify({ revision: latest.revision, day: unicodeDay }));
  const split = bytes.indexOf(Buffer.from('中')) + 1;
  const chunked = await new Promise((resolve, reject) => {
    const req = http.request(`${base}/api/day`, { method: 'PUT', headers: { 'Content-Type': 'application/json' } }, async res => {
      let body = ''; for await (const chunk of res) body += chunk;
      resolve({ status: res.statusCode, body: JSON.parse(body) });
    });
    req.on('error', reject); req.setNoDelay(true); req.write(bytes.subarray(0, split)); setTimeout(() => req.end(bytes.subarray(split)), 20);
  });
  assert.equal(chunked.status, 200);
  assert.deepEqual(chunked.body.days[0].blocks[0], unicodeDay.blocks[0]);
  const afterUnicode = await (await fetch(`${base}/api/agenda`)).json();
  assert.equal((await request({ revision: afterUnicode.revision, day: { ...day, blocks: [] } })).status, 200);
  assert.equal((await (await fetch(`${base}/api/agenda`)).json()).days[0].blocks.length, 0);
});

test('native persistence receipts survive restart and become stale after an agenda update', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'agenda-receipt-test-'));
  const dataFile = join(dir, 'agenda.json');
  let server, base;
  async function start() {
    server = await createAgendaServer({ dataFile });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
  }
  await start();
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true }); });
  const status = async () => (await fetch(`${base}/api/sync-status`)).json();
  const post = (body, headers = {}) => fetch(`${base}/api/sync-receipt`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const agenda = await (await fetch(`${base}/api/agenda`)).json();
  await fetch(base); await fetch(`${base}/api/agenda`);
  assert.deepEqual((await status()).devices, [], 'web page and agenda reads must not fabricate a pet receipt');
  const receipt = { deviceId: 'A8AC6E64-4F47-4D46-B2DF-5DD5C371CDE1', revision: agenda.revision,
    remindersEnabled: true, appVersion: '1.1.0' };
  assert.equal((await post({ ...receipt, deviceId: 'not-a-device' })).status, 400);
  assert.equal((await post({ ...receipt, remindersEnabled: 'true' })).status, 400);
  assert.equal((await post(receipt, { Origin: 'https://other.example' })).status, 403);
  assert.equal((await post(receipt, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await post(receipt, { 'Content-Type': 'text/plain' })).status, 403);
  const accepted = await post({ ...receipt, lastSuccessAt: '2099-01-01T00:00:00.000Z', taskTitle: 'do not store this' });
  assert.equal(accepted.status, 200);
  const acknowledgement = await accepted.json();
  assert.equal(acknowledgement.recorded, true);
  assert.equal(acknowledgement.matchesCurrentRevision, true);
  const first = (await status()).devices[0];
  assert.equal(first.deviceId, receipt.deviceId.toLowerCase());
  assert.equal(first.lastSuccessAt, acknowledgement.receivedAt);
  assert.ok(Date.parse(first.lastSuccessAt) <= Date.now());
  assert.equal(first.seenRecently, true);
  assert.equal(first.remindersEnabled, true);
  const savedFile = await readFile(`${dataFile}.sync.json`, 'utf8');
  assert.doesNotMatch(savedFile, /taskTitle|do not store|2099/);
  assert.equal((await stat(`${dataFile}.sync.json`)).mode & 0o777, 0o600);

  await post({ ...receipt, remindersEnabled: false });
  assert.equal((await status()).devices.length, 1, 'one installation retains only its latest receipt');
  assert.equal((await status()).devices[0].remindersEnabled, false);
  const otherIds = ['a8ac6e64-4f47-4d46-b2df-5dd5c371cde2', 'a8ac6e64-4f47-4d46-b2df-5dd5c371cde3'];
  const simultaneous = await Promise.all(otherIds.map(deviceId => post({ ...receipt, deviceId })));
  assert.ok(simultaneous.every(response => response.ok));
  assert.equal((await status()).devices.length, 3, 'concurrent devices do not lose each other');

  const changed = await fetch(`${base}/api/day`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: agenda.revision, day: { date: '2026-01-01', blocks: [] } }) });
  assert.equal(changed.status, 200);
  const next = await changed.json();
  const stale = await status();
  assert.equal(stale.currentRevision, next.revision);
  assert.ok(stale.devices.every(device => device.matchesCurrentRevision === false));
  await new Promise(resolve => server.close(resolve)); await start();
  assert.deepEqual((await status()).devices.map(device => device.deviceId).sort(),
    [receipt.deviceId.toLowerCase(), ...otherIds].sort(), 'receipt history persists across server restart');
  await post({ ...receipt, revision: next.revision });
  const current = (await status()).devices.find(device => device.deviceId === receipt.deviceId.toLowerCase());
  assert.equal(current.matchesCurrentRevision, true);
  assert.equal(current.remindersEnabled, true);

  // A matching revision is not proof a device is still awake or connected.
  const oldRows = JSON.parse(await readFile(`${dataFile}.sync.json`, 'utf8'));
  oldRows[0].lastSuccessAt = '2020-01-01T00:00:00.000Z';
  await writeFile(`${dataFile}.sync.json`, JSON.stringify(oldRows));
  const aged = (await status()).devices.find(device => device.deviceId === oldRows[0].deviceId);
  assert.equal(aged.seenRecently, false);
});
