// Демо-данные для пробы новых разделов. Добавляются рядом с существующими записями.
// Запускает try.sh: без его копии базы (DATA_DIR/proba/crm.db) скрипт ничего не делает.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { get, run, tx } from './db.js';
import { hashPassword } from './auth.js';
import { todayMsk } from './recurrence.js';
import { insert } from './routes/shared.js';
import './routes.js';
import { createInvoice, recalcPaid } from './routes/invoices.js';

const fail = (m) => { console.error(m); process.exit(1); };
if (!fs.existsSync(path.join(process.env.DATA_DIR || path.resolve('data'), 'proba', 'crm.db'))) fail('Нет копии базы. Запускайте через ./try.sh start');
if (get("SELECT 1 FROM app_settings WHERE key = 'demo_loaded'")) fail('Демо-данные уже загружены');
const admin = get("SELECT id FROM users WHERE role = 'admin' AND active = 1 ORDER BY id LIMIT 1")?.id;
if (!admin) fail('В CRM нет администратора');

const today = todayMsk();
const month = today.slice(0, 7);
const day = (n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const at = (d, h) => `${d}T${String(h).padStart(2, '0')}:00:00.000Z`;

tx(() => {
  run("INSERT INTO app_settings (key, value) VALUES ('demo_loaded', ?)", today);
  // Войти под демо-сотрудниками нельзя: пароль случайный и нигде не показывается
  const user = (name, position, color) => insert('users', { name, position, color, role: 'member', hourly_rate: 1500,
    email: `demo-${crypto.randomUUID()}@demo.invalid`, password_hash: hashPassword(crypto.randomBytes(24).toString('hex')) });
  const team = [user('Мадина (демо)', 'Сетевой инженер', '#ec4899'), user('Руслан (демо)', 'Системный администратор', '#f59e0b')];
  const client = (name, contact_name) => insert('clients', { name, type: 'company', contact_name, phone: '+7 900 000-00-00' });

  // Обслуживание: [клиент, контакт, абонплата, лимит часов, ₽/ч сверх, потрачено часов, состояние месяца]
  const service = [
    ['Клиника «Здоровье»', 'Главврач', 38000, 20, 2500, 13, 'wait'],
    ['ООО «Альфа-Строй»', 'Офис-менеджер', 45000, 30, 2500, 19, 'paid'],
    ['Гимназия №7', 'Директор', 22000, 10, 2000, 12, 'bill'],
    ['ТЦ «Гранд Парк»', 'Служба эксплуатации', 60000, 0, 0, 16, 'bill'],
    ['Логистик-Юг', 'Управляющий', 30000, 15, 2000, 9, 'done'],
  ].map(([name, contact, fee, hours_limit, overage_rate, used, state], i) => {
    const c = client(name, contact);
    const p = insert('projects', { name, status: 'in_progress', client_id: c, owner_id: admin, description: 'Ежемесячное обслуживание: сеть, серверы, рабочие места.' });
    for (const u of [admin, ...team]) run('INSERT OR IGNORE INTO project_members VALUES (?,?)', p, u);
    const tasks = [['Проверить резервные копии', 'Убедиться, что копии создаются, и проверить восстановление.', 'done', -4], ['Обновить прошивки коммутаторов', 'Плановое обновление, согласовать окно работ.', 'in_progress', 3], ['Инвентаризация рабочих мест', 'Собрать модели и серийные номера.', 'todo', i === 2 ? -2 : 8]]
      .map(([title, description, status, due], j) => insert('tasks', { project_id: p, title, description, status, position: j, due_date: day(due), created_by: admin,
        assignee_id: team[j % 2], completed_at: status === 'done' ? at(day(-4), 12) : null }));
    // Часы этого месяца: по записи на день, начиная с первого числа
    let left = used;
    for (let k = 0; left > 0; k++) {
      const h = Math.min(6, left); left -= h;
      const d = `${month}-${String((k % Number(today.slice(8))) + 1).padStart(2, '0')}`;
      insert('time_entries', { user_id: team[k % 2], project_id: p, task_id: tasks[k % 3], started_at: at(d, 6), ended_at: at(d, 6 + h), duration_sec: h * 3600, description: 'Работы по обслуживанию' });
    }
    const k = insert('support_contracts', { client_id: c, title: 'Абонентское обслуживание', monthly_fee: fee, hours_limit, overage_rate, start_date: `${month}-01`, active: 1 });
    if (state !== 'bill') {
      const inv = createInvoice({ client_id: c, date: `${month}-01`, due_date: day(3), title: 'Обслуживание за месяц', vat_mode: 'included', closing_month: month, closing_contract_id: k,
        items: [{ name: 'Абонентское обслуживание', qty: 1, unit: 'мес', price: fee }] }, admin);
      if (state !== 'wait') {
        const t = insert('transactions', { type: 'income', amount: fee, category: 'Оплата по счёту', date: today, client_id: c, description: 'Оплата обслуживания', created_by: admin });
        insert('invoice_payments', { invoice_id: inv, date: today, amount: fee, transaction_id: t, created_by: admin });
        recalcPaid(inv);
      }
      if (state === 'done') insert('documents', { kind: 'act', number: 'Д-1', date: today, invoice_id: inv, client_id: c });
    }
    return c;
  });

  // Заявки
  [['Нет интернета в кабинете 12', 'network', 'high', 'new', 0, null, 5], ['Не печатает принтер в бухгалтерии', 'printer', 'normal', 'in_progress', 1, team[1], 20],
    ['Упал коммутатор на 2 этаже', 'network', 'critical', 'in_progress', 3, team[0], -3], ['Завести учётную запись сотруднику', 'access', 'low', 'new', 2, null, 60]]
    .forEach(([title, category, priority, status, c, assignee_id, dueH]) => insert('tickets', { title, category, priority, status, client_id: service[c], assignee_id, created_by: admin,
      requester: 'Сотрудник клиента', description: 'Демо-заявка.', due_at: new Date(Date.now() + dueH * 3600e3).toISOString() }));

  // Продажи: разовые и ежемесячные сделки, со следующим шагом и без него
  const a = client('Автосалон «Вектор»', 'Директор'), b = client('Стоматология «Дента»', 'Администратор');
  [['Видеонаблюдение склада', service[1], 240000, 'qualified', 'once', 'Выехать на замер', 1], ['Серверная под ключ', service[3], 1200000, 'proposal', 'once', 'Позвонить по КП', -1],
    ['Wi-Fi в торговом зале', a, 180000, 'lead', 'once', null, null], ['Обслуживание офиса, 25 ПК', a, 40000, 'negotiation', 'monthly', 'Согласовать договор', 2],
    ['Обслуживание клиники', b, 25000, 'proposal', 'monthly', null, null], ['Замена сервера 1С', service[4], 310000, 'won', 'once', null, null]]
    .forEach(([title, client_id, amount, stage, deal_type, next_step, n], i) => insert('deals', { title, client_id, amount, stage, deal_type, next_step, next_step_date: n === null ? null : day(n),
      owner_id: admin, position: i, expected_close: day(14 + i), hours_limit: deal_type === 'monthly' ? 20 : 0, overage_rate: deal_type === 'monthly' ? 2000 : 0, closed_at: stage === 'won' ? today : null }));
});
console.log('✓ Демо-данные загружены');
process.exit(0);
