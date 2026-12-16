import http from 'node:http';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { validateDay } from './public/domain.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const files = { '/': ['index.html', 'text/html'], '/app.mjs': ['app.mjs', 'text/javascript'], '/domain.mjs': ['domain.mjs', 'text/javascript'], '/styles.css': ['styles.css', 'text/css'], '/icon.svg': ['icon.svg', 'image/svg+xml'], '/icon-192.png': ['icon-192.png', 'image/png'], '/icon-512.png': ['icon-512.png', 'image/png'], '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'] };

export async function createAgendaServer({ dataFile = process.env.AGENDA_DATA_FILE || resolve(root, '.data/agenda.json') } = {}) {
  await mkdir(dirname(dataFile), { recursive: true, mode: 0o700 });
  try { await writeFile(dataFile, JSON.stringify({ revision: randomUUID(), updatedAt: null, days: [] }), { flag: 'wx', mode: 0o600 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  async function load() {
    const store = JSON.parse(await readFile(dataFile, 'utf8'));
    if (!store || !Array.isArray(store.days) || typeof store.revision !== 'string') throw new Error('日程数据格式错误');
    return { revision: store.revision, updatedAt: store.updatedAt, days: store.days.map(validateDay) };
  }
  const receiptFile = `${dataFile}.sync.json`;
  async function receipts() {
    try {
      const rows = JSON.parse(await readFile(receiptFile, 'utf8'));
      if (!Array.isArray(rows)) throw new Error('同步回执格式错误');
      return rows;
    } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  }
  async function syncStatus() {
    // Read the current revision again on every check: an old successful receipt
    // must become stale immediately when Carl publishes a new agenda.
    const [store, rows] = await Promise.all([load(), receipts()]);
    const now = Date.now();
    return {
      checkedAt: new Date(now).toISOString(), currentRevision: store.revision,
      devices: rows.map(row => ({
        ...row, matchesCurrentRevision: row.revision === store.revision,
        secondsSinceLastSuccess: Math.max(0, Math.floor((now - Date.parse(row.lastSuccessAt)) / 1000)),
        seenRecently: now - Date.parse(row.lastSuccessAt) < 120000
      })).sort((a, b) => b.lastSuccessAt.localeCompare(a.lastSuccessAt))
    };
  }
  let writes = Promise.resolve();
  return http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'");
    const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); };
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (path === '/api/agenda' && req.method === 'GET') return send(200, await load());
      if (path === '/api/sync-status' && req.method === 'GET') return send(200, await syncStatus());
      const isReceipt = path === '/api/sync-receipt' && req.method === 'POST';
      if ((path === '/api/day' && req.method === 'PUT') || isReceipt) {
        // The deployment proxy supplies sign-in/access control. JSON + same-origin
        // requests prevent cross-site form submissions; do not expose this port publicly.
        if (!req.headers['content-type']?.startsWith('application/json') || req.headers['sec-fetch-site'] === 'cross-site') return send(403, { error: '请从议程页面更新日程。' });
        const origin = req.headers.origin;
        const host = req.headers['x-forwarded-host']?.split(',')[0].trim() || req.headers.host;
        if (origin && new URL(origin).host !== host) return send(403, { error: '不允许跨站更新。' });
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 65536) return send(413, { error: '日程内容过大。' }); chunks.push(chunk); }
        const body = Buffer.concat(chunks).toString('utf8');
        let input, day;
        try {
          input = JSON.parse(body);
          if (isReceipt) {
            if (!input || typeof input !== 'object' || Array.isArray(input) ||
                typeof input.deviceId !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.deviceId) ||
                typeof input.revision !== 'string' || !input.revision.length || input.revision.length > 100 ||
                typeof input.remindersEnabled !== 'boolean' || typeof input.appVersion !== 'string' ||
                !/^[0-9A-Za-z.+-]{1,40}$/.test(input.appVersion)) throw new Error('同步回执格式错误');
          } else day = validateDay(input.day);
        } catch (e) { return send(400, { error: e.message }); }
        const operation = writes.then(async () => {
          const store = await load();
          if (isReceipt) {
            // No task titles, user names, client-supplied timestamps, or browser
            // visits are recorded. This is a client's persistence acknowledgement,
            // not proof that macOS delivered a notification.
            const deviceId = input.deviceId.toLowerCase();
            const receipt = { deviceId, revision: input.revision, remindersEnabled: input.remindersEnabled,
              appVersion: input.appVersion, lastSuccessAt: new Date().toISOString() };
            const rows = [...(await receipts()).filter(row => row.deviceId !== deviceId), receipt].slice(-32);
            const temp = `${receiptFile}.${randomUUID()}.tmp`;
            await writeFile(temp, JSON.stringify(rows, null, 2), { mode: 0o600 });
            await rename(temp, receiptFile);
            return send(200, { recorded: true, receivedAt: receipt.lastSuccessAt,
              currentRevision: store.revision, matchesCurrentRevision: input.revision === store.revision });
          }
          if (input.revision !== store.revision) return send(409, { error: '日程刚被更新，请关闭编辑器后重新打开，避免覆盖其他更改。' });
          const days = [...store.days.filter(d => d.date !== day.date), day].sort((a, b) => a.date.localeCompare(b.date));
          if (days.length > 366) return send(400, { error: '最多保存 366 天日程。' });
          const next = { revision: randomUUID(), updatedAt: new Date().toISOString(), days };
          const temp = `${dataFile}.${randomUUID()}.tmp`;
          await writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
          await rename(temp, dataFile);
          send(200, next);
        });
        writes = operation.catch(() => {});
        await operation;
        return;
      }
      if (req.method !== 'GET') return send(405, { error: '不支持此操作。' });
      if (!Object.hasOwn(files, path)) return send(404, { error: '页面不存在。' });
      const [name, type] = files[path];
      const contents = await readFile(resolve(root, 'public', name));
      res.writeHead(200, { 'Content-Type': `${type}${type.startsWith('text/') ? '; charset=utf-8' : ''}` });
      res.end(contents);
    } catch { if (!res.headersSent) send(500, { error: '暂时无法读取或保存日程，请稍后重试。' }); else res.end(); }
  });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = await createAgendaServer();
  server.listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1', () => console.log(`Agenda ready on port ${server.address().port}`));
}
