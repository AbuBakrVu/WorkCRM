// Заявки с сайта: приём без входа, разбор полей, защита
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3600 + Math.floor(Math.random() * 90);
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-test-'));
const env = { ...process.env, DATA_DIR: DIR, PORT: String(PORT), JWT_SECRET: 'test-secret', TWOFA_REQUIRED: 'false' };
const NODE = ['--disable-warning=ExperimentalWarning'];
const base = `http://localhost:${PORT}/api`;
let srv, cookie, key;
async function call(method, url, body, c = cookie) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(c ? { cookie: c } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') || '').split(';')[0], headers: r.headers };
}
const form = async (fields, k = key) => { const r = await fetch(`${base}/public/site/${k}`, { method: 'POST', body: new URLSearchParams(fields) }); return { status: r.status, data: await r.json(), headers: r.headers }; };

before(async () => {
  execFileSync('node', [...NODE, 'src/create-admin.js'], { env, input: 'Анна\nanna@test.ru\npassword-123\n' });
  srv = spawn('node', [...NODE, 'src/index.js'], { env, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* ждём */ } await new Promise((r) => setTimeout(r, 200)); }
  cookie = (await call('POST', '/auth/login', { email: 'anna@test.ru', password: 'password-123' }, null)).cookie;
});
after(() => { srv?.kill(); fs.rmSync(DIR, { recursive: true, force: true }); });

test('пока приём выключен, заявки не создаются; настройки закрыты без входа', async () => {
  assert.equal((await form({ phone: '1' }, 'null')).status, 404);
  assert.equal((await call('GET', '/site-form', null, null)).status, 401);
  assert.equal((await call('POST', '/site-form', {}, null)).status, 401);
  assert.equal((await call('GET', '/public/../tickets', null, null)).status, 401);
  key = (await call('POST', '/site-form', {})).data.key;
  assert.match(key, /^[0-9a-f]{32}$/);
});

test('форма создаёт заявку, клиент находится по телефону, менеджеры получают уведомление', async () => {
  const client = (await call('POST', '/clients', { name: 'Клиент', phone: '8 928 111-22-33' })).data;
  const f = { name: 'Абу', phone: '+7 (928) 111-22-33', 'E-mail': 'a@b.ru', 'Предпочтительный способ связи': 'WhatsApp', 'Страница': 'https://site.ru/' };
  const r = await form(f);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  const t = (await call('GET', '/tickets/' + r.data.number)).data;
  assert.deepEqual([t.title, t.requester, t.requester_contact, t.source, t.status, t.client_id], ['Заявка с сайта: Абу', 'Абу', '+7 (928) 111-22-33 · a@b.ru', 'site', 'new', client.id]);
  assert.equal(t.description, 'Предпочтительный способ связи: WhatsApp\nСтраница: https://site.ru/');
  assert.equal((await form(f)).data.number, r.data.number, 'двойное нажатие не создаёт вторую заявку');
  assert.equal((await call('GET', '/notifications')).data.unread, 1);
});

test('Contact Form 7, JSON, пустые и спам-заявки', async () => {
  const a = (await form({ 'your-name': 'Иван', 'your-message': 'Нужна сеть\nв офисе', 'your-email': 'i@v.ru' })).data;
  assert.equal((await call('GET', '/tickets/' + a.number)).data.title, 'Нужна сеть');
  assert.ok((await call('POST', '/public/site/' + key, { phone: '89280000000' }, null)).data.number);
  assert.equal((await form({ name: 'Без контактов' })).status, 400);
  assert.equal((await form({ phone: '1', _hp: 'робот' })).data.number, undefined);
  assert.equal((await form({ test: 'test' })).status, 200);
  assert.equal((await form({ phone: '1' }, 'f'.repeat(32))).status, 404);
  assert.equal((await call('GET', '/tickets')).data.length, 3);
});

test('скрипт отдаётся только по ключу; новый ключ отключает прежний; поток ограничен', async () => {
  const js = async (k) => (await fetch(`${base}/public/site/${k}.js`)).text();
  const code = await js(key);
  assert.match(code, /b24:form:send:success/);
  assert.doesNotThrow(() => new Function(code));
  assert.doesNotMatch(await js('abc'), /b24/);
  const old = key;
  key = (await call('POST', '/site-form', {})).data.key;
  assert.equal((await form({ phone: '5' }, old)).status, 404);
  let last; for (let i = 0; i < 25; i++) last = await form({ phone: String(1000 + i) });
  assert.equal(last.status, 429);
});
