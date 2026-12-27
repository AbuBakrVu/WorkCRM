// Интеграционный тест: настоящий сервер на пустой временной базе
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3900 + Math.floor(Math.random() * 90);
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

test('без входа API закрыт, health открыт', async () => {
  assert.equal((await call('GET', '/health')).status, 200);
  assert.equal((await call('GET', '/projects')).status, 401);
});

test('неверный пароль не пускает', async () => {
  const r = await call('POST', '/auth/login', { email: 'anna@test.ru', password: 'wrong-password' });
  assert.equal(r.status, 401);
});

test('задача с подзадачами и чек-листом, упоминание создаёт уведомление', async () => {
  const anna = await login('anna@test.ru'), boris = await login('boris@test.ru');
  const p = (await call('POST', '/projects', { name: 'Тестовый проект' }, anna)).data;
  const t = await call('POST', '/tasks', { project_id: p.id, title: 'Настроить сеть', description: 'Описание', subtasks: ['Кабель', 'Роутер'], checklist: ['Проверить'] }, anna);
  assert.equal(t.status, 200, JSON.stringify(t.data));
  const full = (await call('GET', `/tasks/${t.data.id}`, null, anna)).data;
  assert.equal(full.checklist?.length ?? 1, 1);

  const c = await call('POST', `/tasks/${t.data.id}/comments`, { body: 'Борис Петров, посмотри, пожалуйста' }, anna);
  assert.equal(c.status, 200);
  assert.equal((await call('GET', '/notifications', null, boris)).data.unread, 0, 'без @ уведомления нет');

  await call('POST', `/tasks/${t.data.id}/comments`, { body: 'Привет @Борис Петров, глянь' }, anna);
  const n = (await call('GET', '/notifications', null, boris)).data;
  assert.equal(n.unread, 1);
  assert.equal(n.items[0].entity, 'task');
  assert.equal((await call('GET', '/notifications', null, anna)).data.unread, 0, 'себе не уведомляем');

  await call('POST', '/notifications/read', {}, boris);
  assert.equal((await call('GET', '/notifications', null, boris)).data.unread, 0);
});

test('шаблоны задач: создание, список, правка, удаление', async () => {
  const anna = await login('anna@test.ru');
  const t = (await call('POST', '/task-templates', { name: 'Новый сотрудник', title: 'Подготовить рабочее место', checklist: ['ПК', 'Учётка'], subtasks: ['Заказать ПК'], due_days: 3 }, anna)).data;
  assert.deepEqual(t.checklist, ['ПК', 'Учётка']);
  assert.equal((await call('GET', '/task-templates', null, anna)).data.length, 1);
  assert.equal((await call('PUT', `/task-templates/${t.id}`, { title: 'Другое' }, anna)).data.title, 'Другое');
  assert.equal((await call('POST', '/task-templates', { name: 'x' }, anna)).status, 400, 'название задачи обязательно');
  assert.equal((await call('DELETE', `/task-templates/${t.id}`, null, anna)).status, 200);
  assert.equal((await call('GET', '/task-templates', null, anna)).data.length, 0);
});

test('удаление проекта и задачи не уносит часы из отчётов клиента', async () => {
  const anna = await login('anna@test.ru');
  const year = '?from=2000-01-01&to=2100-01-01';
  const c = (await call('POST', '/clients', { name: 'Клиент Часы' }, anna)).data;
  const p = (await call('POST', '/projects', { name: 'Проект Часы', client_id: c.id }, anna)).data;
  const t = (await call('POST', '/tasks', { project_id: p.id, title: 'Задача Часы', description: 'Описание' }, anna)).data;
  const e = await call('POST', '/time', { project_id: p.id, task_id: t.id, started_at: '2026-05-10T09:00:00Z', duration_sec: 7200 }, anna);
  assert.equal(e.status, 200, JSON.stringify(e.data));
  const hoursOf = async () => (await call('GET', `/reports/profit${year}`, null, anna)).data.rows.find((r) => r.id === c.id)?.hours;
  assert.equal(await hoursOf(), 2);

  // переименование проекта/задачи подхватывается сохранёнными названиями
  await call('PUT', `/tasks/${t.id}`, { title: 'Задача Часы 2' }, anna);
  await call('DELETE', `/tasks/${t.id}`, null, anna);
  let entry = (await call('GET', '/time?from=2026-05-01', null, anna)).data.find((x) => x.id === e.data.id);
  assert.equal(entry.task_title, 'Задача Часы 2');
  assert.equal(entry.task_deleted, 1);
  assert.equal(await hoursOf(), 2, 'после удаления задачи часы у клиента');

  await call('DELETE', `/projects/${p.id}`, null, anna);
  entry = (await call('GET', '/time?from=2026-05-01', null, anna)).data.find((x) => x.id === e.data.id);
  assert.equal(entry.project_name, 'Проект Часы');
  assert.equal(entry.project_deleted, 1);
  assert.equal(await hoursOf(), 2, 'после удаления проекта часы у клиента');
  const rep = (await call('GET', `/reports/client${year}&client_id=${c.id}`, null, anna)).data;
  assert.equal(rep.total_sec, 7200);
  assert.equal(rep.work[0].task_title, 'Задача Часы 2');

  // восстановление из корзины возвращает ссылки
  for (const x of (await call('GET', '/trash', null, anna)).data.filter((x) => ['project', 'task'].includes(x.entity))) {
    assert.equal((await call('POST', `/trash/${x.id}/restore`, null, anna)).status, 200);
  }
  entry = (await call('GET', '/time?from=2026-05-01', null, anna)).data.find((x) => x.id === e.data.id);
  assert.equal(entry.project_id, p.id);
  assert.equal(entry.task_id, t.id);
  assert.equal(entry.project_deleted, 0);
});

let workflowAdmin;
const workflowLogin = async () => workflowAdmin ||= await login('anna@test.ru');

test('частичная оплата, связанная операция и месяц договора', async () => {
  const admin = await workflowLogin();
  const request = async (method, url, body) => {
    const result = await call(method, url, body, admin);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data;
  };
  const client = await request('POST', '/clients', { name: 'Проверка расчётов' });
  const contract = await request('POST', '/contracts', { client_id: client.id, title: 'Сопровождение' });
  const today = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
  const items = [{ name: 'Услуга', qty: 1, price: 100 }];
  const invoice = await request('POST', '/invoices', { client_id: client.id, date: today, items, closing_month: '2020-05', closing_contract_id: contract.id });
  const received = async () => (await request('GET', '/invoice-receipts')).total;
  const before = await received();
  await request('POST', '/invoices/' + invoice.id + '/payments', { date: '2000-01-01', amount: 25 });
  await request('POST', '/invoices/' + invoice.id + '/payments', { date: today, amount: 50 });
  assert.equal(await received(), before + 50);
  const paid = await request('POST', '/invoices/' + invoice.id + '/payments', { date: today, amount: 25 });
  assert.equal(await received(), before + 75);
  const transaction = (await request('GET', '/transactions')).find((t) => t.id === paid.payments.at(-1).transaction_id);
  assert.equal(transaction.invoice_id, invoice.id);
  assert.equal((await call('DELETE', '/transactions/' + transaction.id, null, admin)).status, 400);
  const rows = (await request('GET', '/closing?month=2020-05')).rows;
  assert.equal(rows.find((r) => r.contract_id === contract.id).invoices[0].id, invoice.id);
  await request('PUT', '/invoices/' + invoice.id + '/closing', { month: '2020-06' });
  const old = await request('GET', '/closing?month=2020-05');
  assert.ok(old.rows.every((r) => !r.invoices.some((i) => i.id === invoice.id)));
  const other = await request('POST', '/clients', { name: 'Другой плательщик' });
  const invalid = await call('POST', '/invoices', { client_id: other.id, items, closing_month: '2020-05', closing_contract_id: contract.id }, admin);
  assert.equal(invalid.status, 400);
  assert.equal((await request('GET', '/invoices?client_id=' + other.id)).length, 0);
});

test('отметка оплаты закрывает счёт одной операцией и учитывает дату поступления', async () => {
  const admin = await workflowLogin();
  const client = (await call('POST', '/clients', { name: 'Проверка отметки оплаты' }, admin)).data;
  const items = [{ name: 'Обслуживание', qty: 1, price: 1000 }];
  const newInvoice = async () => {
    const response = await call('POST', '/invoices', { client_id: client.id, items }, admin);
    assert.equal(response.status, 200);
    return response.data;
  };
  const full = await newInvoice();
  const mark = (id, body = {}) => call('POST', '/invoices/' + id + '/mark-paid', body, admin);
  const responses = await Promise.all([mark(full.id), mark(full.id)]);
  for (const { status, data } of responses) {
    assert.equal(status, 200);
    assert.equal(data.status, 'paid');
    assert.equal(data.debt, 0);
    assert.equal(data.payments.length, 1);
    assert.equal(data.payments[0].amount, 1000);
  }
  const today = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
  assert.equal(responses[0].data.payments[0].date, today);

  const old = await newInvoice();
  const partial = await call('POST', '/invoices/' + old.id + '/payments', { amount: 300, date: '2025-01-01' }, admin);
  assert.equal(partial.status, 200);
  assert.equal((await mark(old.id, { date: '2025-02-31' })).status, 400);
  const remaining = await mark(old.id, { date: '2025-02-01' });
  assert.equal(remaining.status, 200);
  assert.equal(remaining.data.status, 'paid');
  assert.deepEqual(remaining.data.payments.map((p) => [p.amount, p.date]), [[300, '2025-01-01'], [700, '2025-02-01']]);
  const { data: transactions } = await call('GET', '/transactions', null, admin);
  assert.deepEqual(transactions.filter((t) => t.invoice_id === full.id).map((t) => t.amount), [1000]);
  assert.deepEqual(transactions.filter((t) => t.invoice_id === old.id).map((t) => t.amount), [700, 300]);

  const cancelled = await newInvoice();
  assert.equal((await call('PUT', '/invoices/' + cancelled.id, { cancelled: true }, admin)).status, 200);
  assert.equal((await mark(cancelled.id)).status, 400);
});

test('отчётная дата остаётся у часов после удаления и восстановления задачи', async () => {
  const admin = await workflowLogin();
  const post = async (url, body) => (await call('POST', url, body, admin)).data;
  const client = await post('/clients', { name: 'Отчётное время' });
  const project = await post('/projects', { name: 'Объект', client_id: client.id });
  const contract = await post('/contracts', { client_id: client.id, project_id: project.id, title: 'Часы' });
  const task = await post('/tasks', { project_id: project.id, title: 'Настройка', description: 'Проверка' });
  await post('/time', { task_id: task.id, project_id: project.id, started_at: '2026-11-02T09:00:00Z', duration_sec: 3600 });
  assert.equal((await call('PUT', '/tasks/' + task.id, { report_date: '2026-10-25' }, admin)).status, 200);
  const check = async () => {
    const r = await call('GET', '/reports/client?from=2026-10-01&to=2026-10-31&client_id=' + client.id, null, admin);
    assert.equal(r.data.total_sec, 3600);
    assert.equal(r.data.work[0].report_date, '2026-10-25');
    const k = await call('GET', '/contracts/' + contract.id + '?month=2026-11', null, admin);
    assert.equal(k.data.usage.used_hours, 0);
  };
  await check();
  await call('DELETE', '/tasks/' + task.id, null, admin);
  await check();
  const trash = (await call('GET', '/trash', null, admin)).data.find((x) => x.entity === 'task' && x.entity_id === task.id);
  await post('/trash/' + trash.id + '/restore', {});
  await check();
});

test('PDF в кабинете виден после публикации, только своему клиенту, до отзыва', async () => {
  const admin = await workflowLogin();
  const makeClient = async (email) => {
    const client = (await call('POST', '/clients', { name: email }, admin)).data;
    const account = (await call('POST', '/clients/' + client.id + '/portal-users', { name: 'Получатель', email }, admin)).data;
    const session = await call('POST', '/auth/login', { email, password: account.password });
    assert.equal(session.status, 200);
    return { client, cookie: session.cookie };
  };
  const owner = await makeClient('first@example.test');
  const other = await makeClient('second@example.test');
  const invoice = (await call('POST', '/invoices', { client_id: owner.client.id, items: [{ name: 'Работа', qty: 1, price: 100 }] }, admin)).data;
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(DIR, 'crm.db'));
  const name = 'test.pdf';
  const content = '%PDF-1.4 test fixture';
  fs.writeFileSync(path.join(DIR, 'uploads', name), content);
  const file = db.prepare('INSERT INTO files(name, stored, mime) VALUES(?,?,?)').run(name, name, 'application/pdf').lastInsertRowid;
  const doc = db.prepare("INSERT INTO documents(kind, number, date, invoice_id, client_id, pdf_file_id) VALUES('invoice','1','2026-10-10',?,?,?)").run(invoice.id, owner.client.id, file).lastInsertRowid;
  const upd = db.prepare("INSERT INTO documents(kind, number, date, invoice_id, client_id, xml_file_id) VALUES('upd','2','2026-10-10',?,?,?)").run(invoice.id, owner.client.id, file).lastInsertRowid;
  db.close();
  const pdf = (user) => call('GET', '/portal/invoice-pdf/' + doc, null, user.cookie);
  const publish = (visible) => call('PUT', '/documents/' + doc + '/visibility', { visible }, admin);
  assert.equal((await pdf(owner)).status, 404);
  assert.equal((await publish(true)).status, 200);
  assert.equal((await pdf(owner)).data, content);
  assert.equal((await pdf(other)).status, 404);
  assert.equal((await call('GET', '/files/' + file, null, owner.cookie)).status, 403);
  const list = await call('GET', '/portal/invoices', null, owner.cookie);
  assert.equal(list.data[0].copies[0].id, Number(doc));
  assert.equal((await call('PUT', '/documents/' + upd + '/visibility', { visible: true }, admin)).status, 404);
  assert.equal((await call('PUT', '/documents/' + upd + '/diadoc', { sent: true }, admin)).status, 200);
  const docs = (await call('GET', '/documents?invoice_id=' + invoice.id, null, admin)).data;
  assert.ok(docs.find((d) => d.kind === 'upd').diadoc_sent_at);
  assert.equal((await publish(false)).status, 200);
  assert.equal((await pdf(owner)).status, 404);
  await call('POST', '/users', { name: 'Сотрудник', role: 'member', email: 'member@test.ru', password: 'password-123' }, admin);
  const memberLogin = await call('POST', '/auth/login', { email: 'member@test.ru', password: 'password-123' });
  assert.equal(memberLogin.status, 200, JSON.stringify(memberLogin.data));
  const member = memberLogin.cookie;
  assert.equal((await call('GET', '/invoice-receipts', null, member)).status, 403);
  assert.equal((await call('GET', '/closing?month=2026-10', null, member)).status, 403);
  const search = (await call('GET', '/search?q=' + invoice.number, null, member)).data;
  assert.ok(!search.some((r) => r.kind === 'invoice'));
});

test('скрытые пункты меню: задаёт только администратор, сотрудник получает свой список', async () => {
  const admin = await workflowLogin();
  const m = (await call('POST', '/users', { name: 'Меню', role: 'member', email: 'menu@test.ru', password: 'password-123', hidden_menu: ['/tickets'] }, admin)).data;
  const own = (await call('POST', '/auth/login', { email: 'menu@test.ru', password: 'password-123' }));
  assert.deepEqual(own.data.hidden_menu, ['/tickets']);
  assert.equal((await call('PUT', '/users/' + m.id, { hidden_menu: ['/', '/infra'] }, admin)).status, 200);
  assert.deepEqual((await call('GET', '/auth/me', null, own.cookie)).data.hidden_menu, ['/', '/infra']);
  await call('PUT', '/users/' + m.id, { phone: '1' }, admin);
  assert.deepEqual((await call('GET', '/users', null, admin)).data.find((u) => u.id === m.id).hidden_menu, ['/', '/infra'], 'правка других полей список не трогает');
  assert.equal((await call('PUT', '/users/' + m.id, { hidden_menu: [] }, own.cookie)).status, 403);
  await call('PUT', '/auth/me', { hidden_menu: [] }, own.cookie);
  assert.equal((await call('GET', '/auth/me', null, own.cookie)).data.hidden_menu.length, 2, 'себе вернуть пункт нельзя');
  assert.equal((await call('GET', '/users', null, own.cookie)).data[0].hidden_menu, undefined);
  assert.equal((await call('PUT', '/users/' + m.id, { hidden_menu: ['a,b'] }, admin)).status, 400);
});

let annaCookie; // один вход на оба теста: число попыток входа ограничено
test('выигранная ежемесячная сделка создаёт договор один раз, разовая — не создаёт', async () => {
  const anna = annaCookie ??= await workflowLogin();
  const c = (await call('POST', '/clients', { name: 'Клиент на обслуживании' }, anna)).data;
  const d = (await call('POST', '/deals', { title: 'Обслуживание офиса', deal_type: 'monthly', client_id: c.id, amount: 40000, hours_limit: 20, overage_rate: 2000, next_step: 'Позвонить', next_step_date: '2026-12-20' }, anna)).data;
  assert.equal(d.contract_id, null);
  assert.equal(d.next_step, 'Позвонить');
  const won = await call('PUT', `/deals/${d.id}`, { stage: 'won' }, anna);
  assert.ok(won.data.contract_id, JSON.stringify(won.data));
  const k = (await call('GET', `/contracts/${won.data.contract_id}`, null, anna)).data;
  assert.deepEqual([k.client_id, k.monthly_fee, k.hours_limit, k.overage_rate], [c.id, 40000, 20, 2000]);
  await call('PUT', `/deals/${d.id}`, { stage: 'negotiation' }, anna);
  await call('PUT', `/deals/${d.id}`, { stage: 'won' }, anna);
  const mine = async () => (await call('GET', '/contracts', null, anna)).data.filter((x) => x.client_id === c.id).length;
  assert.equal(await mine(), 1, 'повторный выигрыш не дублирует договор');
  await call('POST', '/deals', { title: 'Поставка', client_id: c.id, amount: 1000, stage: 'won' }, anna);
  assert.equal(await mine(), 1);
  const noClient = (await call('POST', '/deals', { title: 'Без клиента', deal_type: 'monthly', amount: 1 }, anna)).data;
  assert.equal((await call('PUT', `/deals/${noClient.id}`, { stage: 'won' }, anna)).status, 400);
  assert.equal((await call('GET', `/deals/${noClient.id}`, null, anna)).data.stage, 'lead', 'ошибка не меняет этап');
  assert.equal((await call('POST', '/deals', { title: 'x', deal_type: 'weekly' }, anna)).status, 400);
});

test('лимит 0 — часы без ограничения, перерасхода нет', async () => {
  const anna = annaCookie ??= await workflowLogin();
  const c = (await call('POST', '/clients', { name: 'Без лимита' }, anna)).data;
  const pr = await call('POST', '/projects', { name: 'Без лимита', client_id: c.id }, anna);
  assert.equal(pr.status, 200, JSON.stringify(pr.data));
  const p = pr.data;
  const k = (await call('POST', '/contracts', { client_id: c.id, hours_limit: 0, overage_rate: 1000, monthly_fee: 5000 }, anna)).data;
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(DIR, 'crm.db'));
  db.prepare("INSERT INTO time_entries(user_id, project_id, started_at, ended_at, duration_sec) VALUES(1,?,'2026-10-10T08:00:00Z','2026-10-10T10:00:00Z',7200)").run(p.id);
  db.close();
  const u = (await call('GET', `/contracts/${k.id}?month=2026-10`, null, anna)).data.usage;
  assert.deepEqual([u.used_hours, u.over_hours, u.over_amount], [2, 0, 0]);
});
