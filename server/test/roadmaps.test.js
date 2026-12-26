// Дорожные карты проектов: разбор списка функций и API на пустой временной базе
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseOutline } from '../src/roadmaps.js';

const PORT = 3800 + Math.floor(Math.random() * 90);
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-test-'));
const env = { ...process.env, DATA_DIR: DIR, PORT: String(PORT), JWT_SECRET: 'test-secret', TWOFA_REQUIRED: 'false' };
const NODE = ['--disable-warning=ExperimentalWarning'];
let srv;
const base = `http://localhost:${PORT}/api`;

async function call(method, url, body, cookie) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}
const login = async (email) => (await call('POST', '/auth/login', { email, password: 'password-123' })).cookie;

before(async () => {
  for (const [n, e] of [['Анна Админ', 'anna@test.ru'], ['Борис Петров', 'boris@test.ru']]) {
    execFileSync('node', [...NODE, 'src/create-admin.js'], { env, input: `${n}\n${e}\npassword-123\n` });
  }
  srv = spawn('node', [...NODE, 'src/index.js'], { env, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${base}/health`)).ok) return; } catch { /* ждём запуска */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('сервер не запустился');
});
after(() => { srv?.kill(); fs.rmSync(DIR, { recursive: true, force: true }); });

test('список функций: статусы, версия, приоритет, срок', () => {
  const r = parseOutline('# Серверы\n[x] Агент Linux — метрики — каждые 30 с {0.3; высокий; 31.01.2027}\n- [~] Windows\n[ ] ARM {низкий}\n[?] Telegram\n- Без отметки\nпросто текст');
  assert.deepEqual(r[0].items.map((i) => i.status), ['done', 'in_progress', 'planned', 'idea', 'planned']);
  assert.deepEqual(r[0].items[0], { title: 'Агент Linux', body: 'Метрики — каждые 30 с', status: 'done', version: '0.3', priority: 'high', due_date: '2027-01-31' });
  assert.equal(r[0].items[2].priority, 'low');
  assert.equal(parseOutline('- Раз {31.02.2027}')[0].items[0].due_date, null, 'несуществующая дата — не срок');
  assert.deepEqual(parseOutline(''), []);
});

test('дорожные карты: доступ, статусы, голоса, предложения, комментарии, задачи, корзина', async () => {
  const admin = await login('anna@test.ru');
  const add = async (name, email, role) => { const u = (await call('POST', '/users', { name, role, email, password: 'password-123' }, admin)).data; return { id: u.id, c: await login(email) }; };
  const dir = await add('Директор Иван', 'dir@test.ru', 'member');
  const dev = await add('Разработчик Олег', 'dev@test.ru', 'member');
  const man = await add('Менеджер Ира', 'man@test.ru', 'manager');
  const p = (await call('POST', '/projects', { name: 'Сентра' }, admin)).data;
  const outline = '# Серверы\n[x] Агент Linux {0.3}\n[ ] Агент macOS — описание\n# Сеть\n[~] SNMP';
  const made = await call('POST', '/roadmaps', { title: 'Сентра', project_id: p.id, visibility: 'members', member_ids: [dir.id], outline }, admin);
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const map = made.data;
  assert.deepEqual([map.n_done, map.n_planned, map.n_in_progress, map.n_idea], [1, 1, 1, 0]);
  const mod = map.items.find((i) => !i.parent_id), item = map.items.find((i) => i.title === 'Агент macOS');

  // закрытая карта: выбранному видна, остальным — как будто её нет
  const list = async (who) => (await call('GET', '/roadmaps', null, who)).data.length;
  assert.deepEqual([await list(dir.c), await list(dev.c), await list(man.c)], [1, 0, 0]);
  for (const [m, u, b] of [['GET', `/roadmaps/${map.id}`], ['GET', `/roadmap-items/${item.id}/comments`], ['GET', `/roadmap-items/${item.id}/tasks`],
    ['PUT', `/roadmap-items/${item.id}/status`, { status: 'done' }], ['PUT', `/roadmap-items/${item.id}/vote`, { on: true }],
    ['POST', `/roadmap-items/${item.id}/comments`, { body: 'x' }], ['POST', `/roadmaps/${map.id}/propose`, { title: 'x' }]]) {
    assert.equal((await call(m, u, b, dev.c)).status, 404, `${m} ${u}`);
    assert.equal((await call(m, u, b, man.c)).status, 404, `менеджер ${m} ${u}`);
  }

  // директор: статус, голос, комментарий, предложение — да; правка и удаление — нет
  assert.equal((await call('PUT', `/roadmap-items/${item.id}/status`, { status: 'in_progress' }, dir.c)).data.status, 'in_progress');
  assert.equal((await call('PUT', `/roadmap-items/${mod.id}/status`, { status: 'done' }, dir.c)).status, 400, 'у модуля нет статуса');
  await call('PUT', `/roadmap-items/${item.id}/vote`, { on: true }, dir.c);
  assert.equal((await call('PUT', `/roadmap-items/${item.id}/vote`, { on: true }, dir.c)).data.votes, 1, 'один человек — один голос');
  assert.equal((await call('PUT', `/roadmap-items/${item.id}`, { title: 'x' }, dir.c)).status, 403);
  assert.equal((await call('DELETE', `/roadmaps/${map.id}`, null, dir.c)).status, 403);
  assert.equal((await call('POST', '/roadmaps', { title: 'x' }, dir.c)).status, 403);
  assert.equal((await call('POST', `/roadmap-items/${item.id}/comments`, { body: 'Когда будет? @Разработчик Олег' }, dir.c)).status, 200);
  assert.equal((await call('GET', '/notifications', null, dev.c)).data.unread, 0, 'упоминание не раскрывает закрытую карту');
  const bell = (await call('GET', '/notifications', null, admin)).data.items.filter((n) => n.entity === 'roadmap_item');
  assert.deepEqual(bell.map((n) => [n.kind, n.entity_title, n.roadmap_id]), [['roadmap_comment', 'Агент macOS', map.id], ['roadmap_status', 'Агент macOS', map.id]]);

  // открыли всем
  await call('PUT', `/roadmaps/${map.id}`, { visibility: 'all' }, admin);
  assert.equal(await list(dev.c), 1);
  const idea = (await call('POST', `/roadmaps/${map.id}/propose`, { title: 'Оповещения в Telegram', body: 'Нужны дежурному' }, dev.c)).data;
  assert.equal(idea.proposed, 1);
  assert.equal((await call('PUT', `/roadmap-items/${idea.id}/status`, { status: 'done' }, dev.c)).status, 400, 'предложение ещё не принято');
  assert.equal((await call('POST', `/roadmap-items/${idea.id}/accept`, { parent_id: mod.id }, dev.c)).status, 403);
  const ok = (await call('POST', `/roadmap-items/${idea.id}/accept`, { parent_id: mod.id, status: 'planned' }, admin)).data;
  assert.deepEqual([ok.proposed, ok.parent_id, ok.status], [0, mod.id, 'planned']);
  assert.equal((await call('GET', '/notifications', null, dev.c)).data.items[0].kind, 'roadmap_accepted');

  // задачи
  const t = (await call('POST', '/tasks', { project_id: p.id, title: 'Бот', description: 'x' }, admin)).data;
  assert.equal((await call('POST', `/roadmap-items/${idea.id}/tasks`, { task_id: t.id }, admin)).data.length, 1);
  assert.equal((await call('POST', `/roadmap-items/${idea.id}/tasks`, { task_id: 99999 }, admin)).status, 400);
  // повторная загрузка того же списка ничего не дублирует
  assert.deepEqual((await call('POST', `/roadmaps/${map.id}/import`, { outline: `${outline}\n[ ] NetFlow` }, admin)).data, { added: 1, skipped: 3 });

  // только описания: статусы и состав карты не меняются, перенесённая функция находится по названию
  const was = (await call('GET', `/roadmaps/${map.id}`, null, admin)).data.items;
  const upd = await call('POST', `/roadmaps/${map.id}/import`, { bodies_only: true, outline: '# Серверы\n[ ] Агент Linux — новое описание\n[x] Агент macOS\n# Другой модуль\n[x] SNMP — опрос\n[x] Удалённая — текст' }, admin);
  assert.deepEqual(upd.data, { updated: 2, same: 0, missing: 1 });
  const now = (await call('GET', `/roadmaps/${map.id}`, null, admin)).data.items;
  const strip = (l) => l.map(({ body, ...x }) => x);
  assert.deepEqual(strip(now), strip(was));
  assert.deepEqual(['Агент Linux', 'SNMP', 'Агент macOS'].map((t) => now.find((i) => i.title === t).body), ['Новое описание', 'Опрос', was.find((i) => i.title === 'Агент macOS').body]);
  assert.equal((await call('POST', `/roadmaps/${map.id}/import`, { bodies_only: true, outline: '- SNMP — x' }, dir.c)).status, 403);

  // корзина возвращает всё: функции, голоса, комментарии, связи
  const before = (await call('GET', `/roadmaps/${map.id}`, null, admin)).data;
  await call('DELETE', `/roadmaps/${map.id}`, null, admin);
  assert.equal((await call('GET', `/roadmaps/${map.id}`, null, admin)).status, 404);
  const trash = (await call('GET', '/trash', null, admin)).data.find((x) => x.entity === 'roadmap');
  const rs = await call('POST', `/trash/${trash.id}/restore`, {}, admin);
  assert.equal(rs.status, 200, JSON.stringify(rs.data));
  assert.deepEqual((await call('GET', `/roadmaps/${map.id}`, null, admin)).data, before);
  assert.equal((await call('GET', '/roadmaps')).status, 401);
});
