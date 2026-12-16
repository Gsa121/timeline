import { readFile } from 'node:fs/promises';
import { validateDay } from './public/domain.mjs';

const [inputFile, endpoint = 'http://127.0.0.1:3000'] = process.argv.slice(2);
if (!inputFile) throw new Error('Usage: node update-day.mjs /private/day.json [http://127.0.0.1:3000]');
const target = new URL(endpoint);
if (target.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname)) throw new Error('管理脚本只能连接本机服务；远程更新请使用已登录的日程页面。');
const day = validateDay(JSON.parse(await readFile(inputFile, 'utf8')));
const loaded = await fetch(new URL('/api/agenda', target));
if (!loaded.ok) throw new Error(`读取日程失败：${loaded.status}`);
const store = await loaded.json();
const saved = await fetch(new URL('/api/day', target), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: store.revision, day }) });
if (!saved.ok) throw new Error((await saved.json()).error);
console.log(`Updated ${day.date}: ${day.blocks.length} blocks`);
