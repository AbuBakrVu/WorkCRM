// Двухфакторка: алгоритм кодов и сценарии входа, базы знаний и сброса на пустой временной базе
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { base32, unbase32, totpAt, matchStep, currentStep } from '../src/totp.js';

const PORT = 3700 + Math.floor(Math.random() * 90);
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-test-'));
const env = { ...process.env, DATA_DIR: DIR, PORT: String(PORT), JWT_SECRET: 'test-secret', TWOFA_REQUIRED: '' };
const NODE = ['--disable-warning=ExperimentalWarning'];
const base = `http://localhost:${PORT}/api`;
let srv;

async function call(method, url, body, cookie) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}
const createAdmin = (name, email) => execFileSync('node', [...NODE, 'src/create-admin.js'], { env, input: `${name}\n${email}\npassword-123\n` });
const password = (email) => call('POST', '/auth/login', { email, password: 'password-123' });
const sql = (q, ...a) => { const d = new DatabaseSync(path.join(DIR, 'crm.db')); try { return d.prepare(q).run(...a); } finally { d.close(); } };
// Подключить двухфакторку; «забываем» последний интервал, чтобы не ждать 30 секунд между входами
async function enroll(cookie) {
  const { secret } = (await call('POST', '/auth/2fa/setup', {}, cookie)).data;
  const r = await call('POST', '/auth/2fa/enable', { code: totpAt(secret, currentStep()) }, cookie);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return { secret, cookie: r.cookie, backup: r.data.backup_codes, user: r.data.user };
}
const code = (s) => totpAt(s, currentStep());
const wrong = (s) => { const near = [-2, -1, 0, 1, 2].map((d) => totpAt(s, currentStep() + d)); return ['000000', '111111', '222222', '333333', '444444', '555555'].find((c) => !near.includes(c)); };

before(async () => {
  createAdmin('Анна Админ', 'anna@test.ru');
  createAdmin('Борис Петров', 'boris@test.ru');
  srv = spawn('node', [...NODE, 'src/index.js'], { env, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${base}/health`)).ok) return; } catch { /* ждём запуска */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('сервер не запустился');
});
after(() => { srv?.kill(); fs.rmSync(DIR, { recursive: true, force: true }); });

test('коды совпадают с эталоном RFC 6238', () => {
  const secret = base32(Buffer.from('12345678901234567890'));
  assert.equal(unbase32(secret).toString(), '12345678901234567890');
  for (const [t, c] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [2000000000, '279037']]) {
    assert.equal(totpAt(secret, Math.floor(t / 30)), c);
    assert.equal(matchStep(secret, c, (t + 30) * 1000), Math.floor(t / 30), 'отставание на один интервал допустимо');
    assert.equal(matchStep(secret, c, (t + 90) * 1000), null);
  }
});

let anna, boris, kb;
test('без подключённой двухфакторки доступен только профиль', async () => {
  const r = await password('anna@test.ru');
  assert.equal(r.data.twofa_setup, true);
  for (const u of ['/projects', '/users', '/kb', '/auth-log']) {
    const x = await call('GET', u, null, r.cookie);
    assert.deepEqual([x.status, x.data.code], [403, 'twofa_setup'], u);
  }
  anna = await enroll(r.cookie);
  assert.equal(anna.user.twofa_setup, false);
  assert.equal(anna.backup.length, 10);
  assert.equal((await call('GET', '/projects', null, anna.cookie)).status, 200);
  assert.equal((await call('GET', '/projects', null, r.cookie)).status, 401, 'прежний сеанс без кода завершён');
  const me = JSON.stringify((await call('GET', '/auth/me', null, anna.cookie)).data);
  assert.ok(!/totp|backup/.test(me), 'ключ и хеши не уходят в браузер');
});

test('вход: пароля мало, код одноразовый, пропуск — не сессия', async () => {
  const r = await password('anna@test.ru');
  assert.equal(r.data.twofa_code, true);
  assert.equal(r.cookie, '', 'до кода сессии нет');
  assert.equal(r.data.email, undefined);
  const { ticket } = r.data;
  assert.equal((await call('GET', '/projects', null, `crm_token=${ticket}`)).status, 401);
  const step2 = (c, t = ticket) => call('POST', '/auth/login/code', { ticket: t, code: c });
  assert.equal((await step2(code(anna.secret))).status, 400, 'код, использованный при подключении, повторно не принимается');
  sql("UPDATE users SET totp_last_step = NULL WHERE email = 'anna@test.ru'");
  assert.equal((await step2(wrong(anna.secret))).status, 400);
  assert.equal((await step2(code(anna.secret), 'мусор')).data.code, 'ticket');
  const c = code(anna.secret);
  const ok = await step2(c);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal((await call('GET', '/projects', null, ok.cookie)).status, 200);
  assert.equal((await step2(c)).status, 400, 'второй раз тем же кодом не войти');
  // резервный код срабатывает один раз
  assert.equal((await step2(anna.backup[0].toLowerCase())).status, 200);
  assert.equal((await step2(anna.backup[0])).status, 400);
  assert.equal((await call('GET', '/auth/2fa', null, anna.cookie)).data.backup_left, 9);
});

test('база знаний: пароль открывается только по коду, просмотр в истории', async () => {
  kb = (await call('POST', '/kb', { title: 'Роутер', secret: 'admin / qwerty' }, anna.cookie)).data;
  const url = `/kb/${kb.id}/secret`;
  assert.equal((await call('GET', url, null, anna.cookie)).status, 404, 'старого адреса без кода нет');
  assert.equal((await call('POST', url, {}, anna.cookie)).status, 400);
  assert.equal((await call('POST', url, { code: wrong(anna.secret) }, anna.cookie)).status, 400);
  const views = async () => (await call('GET', `/history?entity=kb&id=${kb.id}`, null, anna.cookie)).data.filter((h) => h.field === '_secret_viewed').length;
  assert.equal(await views(), 0);
  for (let i = 0; i < 2; i++) assert.equal((await call('POST', url, { code: code(anna.secret) }, anna.cookie)).data.secret, 'admin / qwerty');
  assert.equal(await views(), 2);
  await call('PUT', `/kb/${kb.id}`, { title: 'Роутер 2' }, anna.cookie);
  assert.equal((await call('POST', url, { code: code(anna.secret) }, anna.cookie)).data.secret, 'admin / qwerty', 'правка статьи не трогает доступы');
});

test('необязательная двухфакторка: войти можно, пароли базы знаний закрыты', async () => {
  assert.equal((await call('POST', '/auth/2fa/disable', { code: code(anna.secret) }, anna.cookie)).status, 400, 'обязательную отключить нельзя');
  assert.equal((await call('PUT', '/auth/2fa/required', { required: false }, anna.cookie)).status, 400, 'нужен код');
  assert.equal((await call('PUT', '/auth/2fa/required', { required: false, code: code(anna.secret) }, anna.cookie)).data.required, false);
  boris = await password('boris@test.ru');
  assert.equal((await call('GET', '/projects', null, boris.cookie)).status, 200);
  assert.equal((await call('POST', `/kb/${kb.id}/secret`, { code: '123456' }, boris.cookie)).data.code, 'twofa_needed');
  await call('PUT', '/auth/2fa/required', { required: true }, anna.cookie);
  assert.equal((await call('GET', '/projects', null, boris.cookie)).status, 403, 'требование действует сразу');
});

test('перебор кодов блокируется, сброс администратором и из консоли', async () => {
  boris = { ...(await enroll(boris.cookie)) };
  const url = `/kb/${kb.id}/secret`;
  for (let i = 0; i < 10; i++) assert.equal((await call('POST', url, { code: wrong(boris.secret) }, boris.cookie)).status, 400);
  assert.equal((await call('POST', url, { code: code(boris.secret) }, boris.cookie)).status, 429);
  const id = boris.user.id;
  assert.equal((await call('POST', `/users/${id}/2fa-reset`, {}, anna.cookie)).status, 400, 'администратор подтверждает своим кодом');
  assert.equal((await call('POST', `/users/${anna.user.id}/2fa-reset`, { code: code(anna.secret) }, anna.cookie)).status, 400);
  assert.equal((await call('POST', `/users/${id}/2fa-reset`, { code: code(anna.secret) }, anna.cookie)).status, 200);
  assert.equal((await password('boris@test.ru')).data.twofa_setup, true);
  createAdmin('Анна Админ', 'anna@test.ru');
  assert.equal((await password('anna@test.ru')).data.twofa_setup, true);
});
