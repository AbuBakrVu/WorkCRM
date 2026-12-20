// Убрать из базы записи, добавленные demo.js: демо-клиентов, демо-сотрудников и всё, что к ним привязано.
// Без параметров только показывает список, с --yes удаляет. Запускает ./try.sh clean (он сначала делает копию базы).
import { all, run, tx } from './db.js';

const CLIENTS = ['Клиника «Здоровье»', 'ООО «Альфа-Строй»', 'Гимназия №7', 'ТЦ «Гранд Парк»', 'Логистик-Юг', 'Автосалон «Вектор»', 'Стоматология «Дента»'];
const DEMO_TASKS = ['Проверить резервные копии', 'Обновить прошивки коммутаторов', 'Инвентаризация рабочих мест'];
// id — только целые числа из самой базы, поэтому подставляются прямо в запрос
const ids = (sql, ...p) => all(sql, ...p).map((r) => Number(r.id));
const inIds = (list) => `(${list.join(',') || 'NULL'})`;

const clients = ids(`SELECT id FROM clients WHERE phone = '+7 900 000-00-00' AND name IN (${CLIENTS.map(() => '?').join(',')})`, ...CLIENTS);
const users = ids("SELECT id FROM users WHERE email LIKE 'demo-%@demo.invalid'");
const C = inIds(clients), U = inIds(users);
const projects = ids(`SELECT id FROM projects WHERE client_id IN ${C}`), P = inIds(projects);
const tasks = ids(`SELECT id FROM tasks WHERE project_id IN ${P}`), T = inIds(tasks);
const tickets = ids(`SELECT id FROM tickets WHERE client_id IN ${C} OR project_id IN ${P}`), K = inIds(tickets);
const deals = ids(`SELECT id FROM deals WHERE client_id IN ${C}`), D = inIds(deals);
const invoices = ids(`SELECT id FROM invoices WHERE client_id IN ${C} OR deal_id IN ${D}`), I = inIds(invoices);

// [подпись, таблица, условие] — в порядке удаления
const PLAN = [
  ['Часы', 'time_entries', `user_id IN ${U} OR client_id IN ${C} OR project_id IN ${P} OR task_id IN ${T} OR ticket_id IN ${K}`],
  ['Запущенные таймеры', 'timer_sessions', `user_id IN ${U} OR project_id IN ${P} OR task_id IN ${T} OR ticket_id IN ${K}`],
  ['Документы', 'documents', `client_id IN ${C} OR deal_id IN ${D} OR invoice_id IN ${I}`],
  ['Доходы и расходы', 'transactions', `client_id IN ${C} OR project_id IN ${P} OR id IN (SELECT transaction_id FROM invoice_payments WHERE invoice_id IN ${I})`],
  ['Счета', 'invoices', `id IN ${I}`],
  ['Договоры', 'support_contracts', `client_id IN ${C} OR project_id IN ${P} OR deal_id IN ${D}`],
  ['Сделки', 'deals', `id IN ${D}`],
  ['Заявки', 'tickets', `id IN ${K}`],
  ['Задачи', 'tasks', `id IN ${T}`],
  ['Проекты', 'projects', `id IN ${P}`],
  ['Клиенты', 'clients', `id IN ${C}`],
  ['Сотрудники', 'users', `id IN ${U}`],
];
const found = PLAN.map(([label, table, where]) => [label, all(`SELECT COUNT(*) n FROM ${table} WHERE ${where}`)[0].n]).filter(([, n]) => n);
if (!clients.length && !users.length) { console.log('Демо-данных в базе нет.'); process.exit(0); }

if (!process.argv.includes('--yes')) {
  console.log('Будет удалено:');
  for (const [label, n] of found) console.log(`  ${label}: ${n}`);
  const show = (title, rows) => { if (rows.length) { console.log(title); for (const r of rows) console.log(`  - ${r.title}`); } };
  show('Среди них добавленное вами (привязано к демо-клиентам):', [
    ...all(`SELECT 'проект: ' || name title FROM projects WHERE id IN ${P} AND name NOT IN (SELECT name FROM clients WHERE id IN ${C})`),
    ...all(`SELECT 'задача: ' || title title FROM tasks WHERE id IN ${T} AND title NOT IN (${DEMO_TASKS.map(() => '?').join(',')})`, ...DEMO_TASKS),
    ...all(`SELECT 'заявка: ' || title title FROM tickets WHERE id IN ${K} AND COALESCE(description, '') <> 'Демо-заявка.'`),
  ]);
  show('Эти дорожные карты останутся, но без привязки к проекту:', all(`SELECT title FROM roadmaps WHERE project_id IN ${P}`));
  process.exit(10); // есть что удалять — try.sh спросит подтверждение
}

tx(() => {
  const demoNumbers = all(`SELECT substr(date, 1, 4) year, MAX(CAST(number AS INTEGER)) last FROM invoices WHERE id IN ${I} AND company_id IS NULL GROUP BY 1`);
  // Следы удаляемых записей: иначе в колокольчике и ленте останутся пустые строки
  for (const [entity, list] of [['task', T], ['ticket', K], ['project', P], ['client', C], ['deal', D], ['invoice', I], ['user', U]])
    for (const table of ['notifications', 'activity', 'entity_history']) run(`DELETE FROM ${table} WHERE entity = ? AND entity_id IN ${list}`, entity);
  for (const [, table, where] of PLAN) run(`DELETE FROM ${table} WHERE ${where}`);
  // Настоящих счетов без компании в этом году не было — нумерация снова начнётся с 1
  for (const { year, last } of demoNumbers) run(`DELETE FROM doc_counters WHERE company_id = 0 AND kind = 'invoice' AND year = ? AND last = ?
    AND NOT EXISTS (SELECT 1 FROM invoices WHERE company_id IS NULL AND substr(date, 1, 4) = ?)`, Number(year), last, year);
  run("DELETE FROM app_settings WHERE key = 'demo_loaded'");
});
console.log('✓ Демо-данные убраны');
process.exit(0);
