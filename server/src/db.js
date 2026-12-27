import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
fs.mkdirSync(DATA_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'crm.db'));
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
// Регистронезависимый поиск по кириллице (встроенный LIKE понимает только ASCII)
db.function('ulower', { deterministic: true }, (s) => (s == null ? null : String(s).toLowerCase()));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin','manager','member')),
  position TEXT,
  phone TEXT,
  color TEXT,
  hourly_rate REAL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'company' CHECK (type IN ('company','person','internal')),
  contact_name TEXT,
  phone TEXT,
  email TEXT,
  inn TEXT,
  address TEXT,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','in_progress','in_review','stuck','done')),
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  start_date TEXT,
  due_date TEXT,
  budget REAL DEFAULT 0,
  manual_progress INTEGER,
  visible INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS project_members (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, user_id)
);

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','done')),
  assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  start_date TEXT,
  due_date TEXT,
  position INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT,
  category TEXT NOT NULL DEFAULT 'other',
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','critical')),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','in_progress','waiting','resolved','closed')),
  location TEXT,
  requester TEXT,
  requester_contact TEXT,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  due_at TEXT,
  resolved_at TEXT,
  resolution TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS ticket_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS deals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  amount REAL DEFAULT 0,
  stage TEXT NOT NULL DEFAULT 'lead' CHECK (stage IN ('lead','qualified','proposal','negotiation','won','lost')),
  owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  expected_close TEXT,
  notes TEXT,
  position INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS time_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
  description TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('income','expense')),
  amount REAL NOT NULL,
  category TEXT,
  date TEXT NOT NULL,
  description TEXT,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  entity TEXT NOT NULL,
  entity_id INTEGER,
  action TEXT NOT NULL,
  text TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_time_user ON time_entries(user_id, started_at);
CREATE INDEX IF NOT EXISTS idx_time_project ON time_entries(project_id);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date);
CREATE INDEX IF NOT EXISTS idx_activity_date ON activity(created_at);
`);

// Миграции схемы. Выполняются и на старых, и на новых базах (CREATE TABLE выше — базовая схема v0,
// её НЕ меняем: все новые колонки/таблицы/индексы — только миграцией).
// Только ДОБАВЛЯЙТЕ элементы в конец массива; существующие не меняйте и не удаляйте.
// Номер миграции = индекс + 1 (хранится в PRAGMA user_version).
const addColumn = (d, table, col, def) => {
  const cols = d.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(col)) d.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
};
const MIGRATIONS = [
  // 1. Задачи: когда закрыта и кто создал
  (d) => {
    addColumn(d, 'tasks', 'completed_at', 'TEXT');
    addColumn(d, 'tasks', 'created_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
    d.exec("UPDATE tasks SET completed_at = created_at WHERE status = 'done' AND completed_at IS NULL");
    d.exec('CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, due_date)');
  },
  // 2. Комментарии к задачам (чат). kind: 'text' — сообщение, 'system' — событие (смена статуса, исполнителя)
  (d) => d.exec(`CREATE TABLE IF NOT EXISTS task_comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','system')),
      body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX IF NOT EXISTS idx_task_comments_task ON task_comments(task_id, id);`),
  // 3. Файлы в задачах (вложения в чате). Сами файлы лежат в DATA_DIR/uploads
  (d) => {
    d.exec(`CREATE TABLE IF NOT EXISTS files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      size INTEGER NOT NULL DEFAULT 0,
      mime TEXT,
      stored TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX IF NOT EXISTS idx_files_task ON files(task_id);`);
    addColumn(d, 'task_comments', 'file_id', 'INTEGER REFERENCES files(id) ON DELETE SET NULL');
  },
  // 4. Участники задачи: соисполнители и наблюдатели
  (d) => d.exec(`CREATE TABLE IF NOT EXISTS task_members (
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('coassignee','observer')),
      PRIMARY KEY (task_id, user_id, role)
    );
    CREATE INDEX IF NOT EXISTS idx_task_members_user ON task_members(user_id);`),
  // 5. Сессия таймера (для паузы): что учитываем и сколько уже накоплено до паузы
  (d) => d.exec(`CREATE TABLE IF NOT EXISTS timer_sessions (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
      ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
      description TEXT,
      accumulated_sec INTEGER NOT NULL DEFAULT 0,
      paused INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );`),
  // 6. Отчёт о работе в чате задачи: report = 'pause' | 'close', report_sec — сколько времени проработано
  (d) => {
    addColumn(d, 'task_comments', 'report', 'TEXT');
    addColumn(d, 'task_comments', 'report_sec', 'INTEGER');
  },
  // 7. Документы по сделкам: мои компании (реквизиты), реквизиты клиента, позиции сделки
  (d) => {
    d.exec(`CREATE TABLE IF NOT EXISTS companies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      full_name TEXT,
      inn TEXT, kpp TEXT, ogrn TEXT,
      address TEXT, phone TEXT, email TEXT, site TEXT,
      bank_name TEXT, bik TEXT, account TEXT, corr_account TEXT,
      director_name TEXT, director_title TEXT, accountant_name TEXT,
      vat_rate TEXT,
      logo_file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
      sign_file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
      stamp_file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS deal_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deal_id INTEGER NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
      position INTEGER NOT NULL DEFAULT 0,
      name TEXT NOT NULL,
      unit TEXT NOT NULL DEFAULT 'шт',
      qty REAL NOT NULL DEFAULT 1,
      price REAL NOT NULL DEFAULT 0,
      vat_rate TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_deal_items_deal ON deal_items(deal_id, position);`);
    for (const c of ['full_name', 'kpp', 'ogrn', 'bank_name', 'bik', 'account', 'corr_account', 'director_name', 'director_title'])
      addColumn(d, 'clients', c, 'TEXT');
    addColumn(d, 'deals', 'company_id', 'INTEGER REFERENCES companies(id) ON DELETE SET NULL');
    addColumn(d, 'deals', 'vat_mode', "TEXT NOT NULL DEFAULT 'above'"); // above — НДС сверху цены, included — в т.ч. НДС
    addColumn(d, 'deals', 'contract_no', 'TEXT');
    addColumn(d, 'deals', 'contract_date', 'TEXT');
  },
  // 8. Задачи: чек-листы, подзадачи, зависимости, повторения
  (d) => {
    d.exec(`CREATE TABLE IF NOT EXISTS task_checklist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      position INTEGER NOT NULL DEFAULT 0,
      text TEXT NOT NULL,
      done INTEGER NOT NULL DEFAULT 0,
      done_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      done_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_checklist_task ON task_checklist(task_id, position);
    CREATE TABLE IF NOT EXISTS task_deps (
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      blocked_by_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      PRIMARY KEY (task_id, blocked_by_id)
    );
    CREATE INDEX IF NOT EXISTS idx_deps_blocker ON task_deps(blocked_by_id);
    CREATE TABLE IF NOT EXISTS task_recurrences (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT,
      assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      coassignee_ids TEXT,
      observer_ids TEXT,
      checklist TEXT,
      freq TEXT NOT NULL CHECK (freq IN ('daily','weekly','monthly','yearly')),
      every INTEGER NOT NULL DEFAULT 1,
      weekdays TEXT,
      monthday INTEGER,
      due_days INTEGER NOT NULL DEFAULT 0,
      next_date TEXT NOT NULL,
      end_date TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );`);
    addColumn(d, 'tasks', 'parent_id', 'INTEGER REFERENCES tasks(id) ON DELETE CASCADE');
    addColumn(d, 'tasks', 'recurrence_id', 'INTEGER REFERENCES task_recurrences(id) ON DELETE SET NULL');
    d.exec('CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_id)');
  },
  // 9. Настройки приложения (ключи интеграций) и каталог товаров/услуг
  (d) => d.exec(`CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS catalog_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL DEFAULT 'service' CHECK (kind IN ('goods','service')),
      name TEXT NOT NULL,
      sku TEXT,
      unit TEXT NOT NULL DEFAULT 'шт',
      price REAL NOT NULL DEFAULT 0,
      vat_rate TEXT,
      description TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );`),
  // 10. Счета: позиции, оплаты, повторяющиеся счета, нумерация документов по компаниям
  (d) => d.exec(`CREATE TABLE IF NOT EXISTS doc_counters (
      company_id INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL,
      year INTEGER NOT NULL,
      last INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (company_id, kind, year)
    );
    CREATE TABLE IF NOT EXISTS invoice_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
      client_id INTEGER REFERENCES clients(id) ON DELETE CASCADE,
      deal_id INTEGER REFERENCES deals(id) ON DELETE SET NULL,
      title TEXT,
      items TEXT NOT NULL,
      vat_mode TEXT NOT NULL DEFAULT 'above',
      every INTEGER NOT NULL DEFAULT 1,
      monthday INTEGER NOT NULL DEFAULT 1,
      due_days INTEGER NOT NULL DEFAULT 5,
      next_date TEXT NOT NULL,
      end_date TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL,
      company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
      client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
      deal_id INTEGER REFERENCES deals(id) ON DELETE SET NULL,
      schedule_id INTEGER REFERENCES invoice_schedules(id) ON DELETE SET NULL,
      date TEXT NOT NULL,
      due_date TEXT,
      vat_mode TEXT NOT NULL DEFAULT 'above',
      net REAL NOT NULL DEFAULT 0,
      vat REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL DEFAULT 0,
      paid REAL NOT NULL DEFAULT 0,
      paid_at TEXT,
      cancelled INTEGER NOT NULL DEFAULT 0,
      title TEXT,
      notes TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_invoices_client ON invoices(client_id);
    CREATE INDEX IF NOT EXISTS idx_invoices_deal ON invoices(deal_id);
    CREATE TABLE IF NOT EXISTS invoice_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      position INTEGER NOT NULL DEFAULT 0,
      name TEXT NOT NULL,
      unit TEXT NOT NULL DEFAULT 'шт',
      qty REAL NOT NULL DEFAULT 1,
      price REAL NOT NULL DEFAULT 0,
      vat_rate TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_invoice_items ON invoice_items(invoice_id, position);
    CREATE TABLE IF NOT EXISTS invoice_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      amount REAL NOT NULL,
      note TEXT,
      transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_invoice_payments ON invoice_payments(invoice_id);`),
  // 11. Сделки: причина проигрыша, вероятность, дата закрытия
  (d) => {
    addColumn(d, 'deals', 'lost_reason', 'TEXT');
    addColumn(d, 'deals', 'lost_comment', 'TEXT');
    addColumn(d, 'deals', 'probability', 'INTEGER');
    addColumn(d, 'deals', 'closed_at', 'TEXT');
  },
  // 12. Абонентское обслуживание: лимит часов в месяц, абонплата, ставка перерасхода
  (d) => d.exec(`CREATE TABLE IF NOT EXISTS support_contracts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER REFERENCES clients(id) ON DELETE CASCADE,
      project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      title TEXT,
      hours_limit REAL NOT NULL DEFAULT 0,
      monthly_fee REAL NOT NULL DEFAULT 0,
      overage_rate REAL NOT NULL DEFAULT 0,
      start_date TEXT,
      end_date TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );`),
  // 13. Сохранённые фильтры (виды) страниц: личные или общие для команды
  (d) => d.exec(`CREATE TABLE IF NOT EXISTS saved_views (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      page TEXT NOT NULL,
      name TEXT NOT NULL,
      state TEXT NOT NULL,
      shared INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_views_page ON saved_views(page);`),
  // 14. Журнал входов, история изменений, корзина
  (d) => d.exec(`CREATE TABLE IF NOT EXISTS auth_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      email TEXT,
      ok INTEGER NOT NULL,
      ip TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX IF NOT EXISTS idx_auth_log_user ON auth_log(user_id, id);
    CREATE TABLE IF NOT EXISTS entity_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      field TEXT NOT NULL,
      old_value TEXT,
      new_value TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX IF NOT EXISTS idx_history_entity ON entity_history(entity, entity_id, id);
    CREATE TABLE IF NOT EXISTS trash (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      title TEXT,
      snapshot TEXT NOT NULL,
      deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      deleted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );`),
  // 15. Оборудование клиентов и база знаний
  (d) => {
    d.exec(`CREATE TABLE IF NOT EXISTS assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
      project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      type TEXT NOT NULL DEFAULT 'other',
      name TEXT NOT NULL,
      model TEXT, serial TEXT, inventory_no TEXT, ip TEXT, mac TEXT,
      location TEXT, owner TEXT,
      purchase_date TEXT, warranty_until TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_assets_client ON assets(client_id);
    CREATE TABLE IF NOT EXISTS kb_articles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      category TEXT,
      body TEXT,
      secret TEXT,
      client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
      project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      asset_id INTEGER REFERENCES assets(id) ON DELETE SET NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );`);
    addColumn(d, 'tickets', 'asset_id', 'INTEGER REFERENCES assets(id) ON DELETE SET NULL');
  },
  // 16. Личный кабинет клиента: отдельные учётные записи сотрудников клиента
  (d) => {
    d.exec(`CREATE TABLE IF NOT EXISTS portal_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      phone TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      last_login_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );`);
    addColumn(d, 'tickets', 'portal_user_id', 'INTEGER REFERENCES portal_users(id) ON DELETE SET NULL');
    addColumn(d, 'ticket_comments', 'portal_user_id', 'INTEGER REFERENCES portal_users(id) ON DELETE SET NULL');
    addColumn(d, 'ticket_comments', 'internal', 'INTEGER NOT NULL DEFAULT 0');
  },
  // 17. Документы по шаблонам: КП, счёт, акт (Word/PDF) и УПД (XML)
  (d) => {
    d.exec(`CREATE TABLE IF NOT EXISTS doc_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL CHECK (kind IN ('offer','invoice','act')),
      name TEXT NOT NULL,
      company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
      file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      tags TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      number TEXT NOT NULL,
      date TEXT NOT NULL,
      deal_id INTEGER REFERENCES deals(id) ON DELETE SET NULL,
      invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
      client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
      company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
      template_id INTEGER REFERENCES doc_templates(id) ON DELETE SET NULL,
      docx_file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
      pdf_file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
      xml_file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
      with_stamp INTEGER NOT NULL DEFAULT 0,
      total REAL,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX IF NOT EXISTS idx_documents_invoice ON documents(invoice_id);
    CREATE INDEX IF NOT EXISTS idx_documents_deal ON documents(deal_id);`);
    addColumn(d, 'invoices', 'period', 'TEXT');
    addColumn(d, 'companies', 'edo_id', 'TEXT');
    addColumn(d, 'clients', 'edo_id', 'TEXT');
  },
  // 18. Уведомления «вас упомянули» и шаблоны задач
  (d) => d.exec(`
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      entity TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      from_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      text TEXT,
      read_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at, id);
    CREATE TABLE IF NOT EXISTS task_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      coassignee_ids TEXT,
      observer_ids TEXT,
      checklist TEXT,
      subtasks TEXT,
      due_days INTEGER,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );`),
  // 19. Запись времени помнит клиента и названия проекта/задачи/заявки — после удаления проекта или задачи
  //     часы не «теряются» из отчётов клиента и абонентских договоров. Поля держат в актуальном виде триггеры:
  //     при привязке записи — копируются, при переименовании проекта/задачи — обновляются,
  //     при удалении (ссылка → NULL) — остаются как были.
  (d) => {
    addColumn(d, 'time_entries', 'client_id', 'INTEGER REFERENCES clients(id) ON DELETE SET NULL');
    addColumn(d, 'time_entries', 'project_name', 'TEXT');
    addColumn(d, 'time_entries', 'task_title', 'TEXT');
    addColumn(d, 'time_entries', 'ticket_title', 'TEXT');
    // Снимок по ссылкам записи: пустая ссылка не затирает сохранённое значение
    const snap = (row) => `UPDATE time_entries SET
        client_id = CASE WHEN ${row}.project_id IS NOT NULL OR ${row}.ticket_id IS NOT NULL
          THEN COALESCE((SELECT client_id FROM projects WHERE id = ${row}.project_id), (SELECT client_id FROM tickets WHERE id = ${row}.ticket_id))
          ELSE client_id END,
        project_name = COALESCE((SELECT name FROM projects WHERE id = ${row}.project_id), project_name),
        task_title = COALESCE((SELECT title FROM tasks WHERE id = ${row}.task_id), task_title),
        ticket_title = COALESCE((SELECT title FROM tickets WHERE id = ${row}.ticket_id), ticket_title)
      WHERE id = ${row}.id;`;
    d.exec(`
      UPDATE time_entries SET
        client_id = COALESCE((SELECT client_id FROM projects WHERE id = time_entries.project_id), (SELECT client_id FROM tickets WHERE id = time_entries.ticket_id)),
        project_name = (SELECT name FROM projects WHERE id = time_entries.project_id),
        task_title = (SELECT title FROM tasks WHERE id = time_entries.task_id),
        ticket_title = (SELECT title FROM tickets WHERE id = time_entries.ticket_id);
      CREATE INDEX IF NOT EXISTS idx_time_client ON time_entries(client_id);
      CREATE TRIGGER IF NOT EXISTS trg_time_snap_ins AFTER INSERT ON time_entries BEGIN ${snap('NEW')} END;
      CREATE TRIGGER IF NOT EXISTS trg_time_snap_upd AFTER UPDATE OF project_id, task_id, ticket_id ON time_entries BEGIN ${snap('NEW')} END;
      CREATE TRIGGER IF NOT EXISTS trg_time_project_upd AFTER UPDATE OF name, client_id ON projects BEGIN
        UPDATE time_entries SET project_name = NEW.name,
          client_id = COALESCE(NEW.client_id, (SELECT client_id FROM tickets WHERE id = time_entries.ticket_id))
        WHERE project_id = NEW.id;
      END;
      CREATE TRIGGER IF NOT EXISTS trg_time_task_upd AFTER UPDATE OF title ON tasks BEGIN
        UPDATE time_entries SET task_title = NEW.title WHERE task_id = NEW.id;
      END;
      CREATE TRIGGER IF NOT EXISTS trg_time_ticket_upd AFTER UPDATE OF title, client_id ON tickets BEGIN
        UPDATE time_entries SET ticket_title = NEW.title,
          client_id = COALESCE((SELECT client_id FROM projects WHERE id = time_entries.project_id), NEW.client_id)
        WHERE ticket_id = NEW.id;
      END;`);
  },
  // 20. Комментарий записи времени можно скрыть из отчёта для клиента (часы при этом учитываются)
  (d) => {
    addColumn(d, 'time_entries', 'hide_note', 'INTEGER NOT NULL DEFAULT 0');
  },
  // 21. Задача: дата, которая выводится в отчёте для клиента вместо дат записей времени
  (d) => {
    addColumn(d, 'tasks', 'report_date', 'TEXT');
  },
  // 22. Мессенджеры: чаты Telegram/WhatsApp, переписка в заявках, уведомления сотрудникам в Telegram
  (d) => {
    d.exec(`CREATE TABLE IF NOT EXISTS messenger_chats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL CHECK (channel IN ('telegram','whatsapp')),
      external_id TEXT NOT NULL,
      name TEXT,
      phone TEXT,
      username TEXT,
      client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
      last_message_at TEXT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      UNIQUE (channel, external_id)
    )`);
    addColumn(d, 'tickets', 'messenger_chat_id', 'INTEGER REFERENCES messenger_chats(id) ON DELETE SET NULL');
    addColumn(d, 'tickets', 'sla_notified_at', 'TEXT');
    addColumn(d, 'ticket_comments', 'channel', 'TEXT');
    addColumn(d, 'ticket_comments', 'inbound', 'INTEGER NOT NULL DEFAULT 0');
    addColumn(d, 'ticket_comments', 'sender_name', 'TEXT');
    addColumn(d, 'ticket_comments', 'delivery', 'TEXT');
    addColumn(d, 'ticket_comments', 'delivery_error', 'TEXT');
    addColumn(d, 'users', 'tg_chat_id', 'TEXT');
    addColumn(d, 'users', 'tg_notify', 'INTEGER NOT NULL DEFAULT 1');
    d.exec('CREATE INDEX IF NOT EXISTS idx_tickets_chat ON tickets(messenger_chat_id)');
  },
  // 23. Отчётные часы, закрытие месяца и явно опубликованные копии счетов
  (d) => {
    addColumn(d, 'time_entries', 'deleted_task_report_date', 'TEXT');
    addColumn(d, 'documents', 'portal_visible', 'INTEGER NOT NULL DEFAULT 0');
    addColumn(d, 'documents', 'diadoc_sent_at', 'TEXT');
    d.exec(`CREATE INDEX idx_time_task ON time_entries(task_id);
      CREATE TRIGGER preserve_task_report_date BEFORE DELETE ON tasks BEGIN
        UPDATE time_entries SET deleted_task_report_date = OLD.report_date WHERE task_id = OLD.id;
      END;
      CREATE TRIGGER clear_detached_date AFTER UPDATE OF task_id ON time_entries WHEN NEW.task_id IS NOT NULL BEGIN
        UPDATE time_entries SET deleted_task_report_date = NULL WHERE id = NEW.id;
      END;
      CREATE TABLE invoice_closings (
        id INTEGER PRIMARY KEY,
        invoice_id INTEGER NOT NULL UNIQUE REFERENCES invoices(id) ON DELETE CASCADE,
        month TEXT NOT NULL,
        contract_id INTEGER REFERENCES support_contracts(id) ON DELETE SET NULL
      );`);
    // Корзина ещё хранит связи с записями времени, удалёнными до обновления.
    const saveDate = d.prepare('UPDATE time_entries SET deleted_task_report_date = ? WHERE id = ? AND task_id IS NULL');
    function restoreDates(node) {
      if (node.table === 'tasks') {
        const dates = new Map(node.rows.map((t) => [t.id, t.report_date]));
        for (const link of node.relinks) {
          if (link.table === 'time_entries' && link.col === 'task_id') {
            for (const [entry, task] of link.links) if (dates.get(task)) saveDate.run(dates.get(task), entry);
          }
        }
      }
      node.children.forEach(restoreDates);
    }
    for (const row of d.prepare('SELECT snapshot FROM trash ORDER BY id').all()) restoreDates(JSON.parse(row.snapshot));
  },
  // 24. Дорожные карты проектов: карта → модули (parent_id IS NULL) → функции; обсуждение, голоса, связанные задачи.
  //     visibility: 'all' — видят все сотрудники, 'members' — только выбранные (roadmap_members), автор и администраторы.
  //     proposed = 1 — предложение сотрудника, ждёт решения редактора карты
  (d) => {
    const now = "DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))";
    d.exec(`CREATE TABLE roadmaps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT,
        project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        visibility TEXT NOT NULL DEFAULT 'all' CHECK (visibility IN ('all','members')),
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL ${now}
      );
      CREATE TABLE roadmap_members (
        roadmap_id INTEGER NOT NULL REFERENCES roadmaps(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (roadmap_id, user_id)
      );
      CREATE TABLE roadmap_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        roadmap_id INTEGER NOT NULL REFERENCES roadmaps(id) ON DELETE CASCADE,
        parent_id INTEGER REFERENCES roadmap_items(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        body TEXT,
        status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('idea','planned','in_progress','done')),
        priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('high','normal','low')),
        version TEXT,
        assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        due_date TEXT,
        done_at TEXT,
        proposed INTEGER NOT NULL DEFAULT 0,
        position INTEGER NOT NULL DEFAULT 0,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL ${now}
      );
      CREATE INDEX idx_roadmap_items ON roadmap_items(roadmap_id, parent_id, position);
      CREATE INDEX idx_roadmap_items_parent ON roadmap_items(parent_id);
      CREATE TABLE roadmap_votes (
        item_id INTEGER NOT NULL REFERENCES roadmap_items(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (item_id, user_id)
      );
      CREATE TABLE roadmap_comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id INTEGER NOT NULL REFERENCES roadmap_items(id) ON DELETE CASCADE,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','system')),
        body TEXT NOT NULL,
        created_at TEXT NOT NULL ${now}
      );
      CREATE INDEX idx_roadmap_comments ON roadmap_comments(item_id, id);
      CREATE TABLE roadmap_item_tasks (
        item_id INTEGER NOT NULL REFERENCES roadmap_items(id) ON DELETE CASCADE,
        task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        PRIMARY KEY (item_id, task_id)
      );
      CREATE INDEX idx_roadmap_item_tasks ON roadmap_item_tasks(task_id);`);
  },
  // 25. Продажи → обслуживание: тип сделки (разовая / ежемесячная), следующий шаг, договор создаётся из выигранной сделки
  (d) => {
    addColumn(d, 'deals', 'deal_type', "TEXT NOT NULL DEFAULT 'once'");
    addColumn(d, 'deals', 'next_step', 'TEXT');
    addColumn(d, 'deals', 'next_step_date', 'TEXT');
    addColumn(d, 'deals', 'hours_limit', 'REAL NOT NULL DEFAULT 0');
    addColumn(d, 'deals', 'overage_rate', 'REAL NOT NULL DEFAULT 0');
    addColumn(d, 'support_contracts', 'deal_id', 'INTEGER REFERENCES deals(id) ON DELETE SET NULL');
    d.exec('CREATE INDEX IF NOT EXISTS idx_contracts_deal ON support_contracts(deal_id)');
  },
  // 26. Двухфакторный вход: ключ приложения-аутентификатора (зашифрован), новый ключ до подтверждения,
  //     последний использованный интервал кода (защита от повтора), хеши резервных кодов
  (d) => {
    addColumn(d, 'users', 'totp_secret', 'TEXT');
    addColumn(d, 'users', 'totp_pending', 'TEXT');
    addColumn(d, 'users', 'totp_enabled_at', 'TEXT');
    addColumn(d, 'users', 'totp_last_step', 'INTEGER');
    addColumn(d, 'users', 'totp_backup', 'TEXT');
    addColumn(d, 'auth_log', 'reason', 'TEXT');
  },
  // 27. Скрытые администратором пункты меню сотрудника: адреса разделов через запятую
  (d) => addColumn(d, 'users', 'hidden_menu', 'TEXT'),
  // 28. Откуда пришла заявка: 'site' — форма на сайте (мессенджеры определяются по messenger_chat_id)
  (d) => addColumn(d, 'tickets', 'source', 'TEXT'),
];

{
  const current = db.prepare('PRAGMA user_version').get().user_version;
  for (let i = current; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    try {
      MIGRATIONS[i](db);
      db.exec(`PRAGMA user_version = ${i + 1}`);
      db.exec('COMMIT');
      console.log(`Миграция ${i + 1} применена`);
    } catch (e) {
      db.exec('ROLLBACK');
      throw new Error(`Миграция ${i + 1} не применилась: ${e.message}`);
    }
  }
}

export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const get = (sql, ...p) => db.prepare(sql).get(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);

// Транзакция; вложенные вызовы выполняются как точки сохранения (SAVEPOINT)
let txDepth = 0;
export function tx(fn, { immediate = false } = {}) {
  const sp = txDepth ? `sp${txDepth}` : null;
  db.exec(sp ? `SAVEPOINT ${sp}` : immediate ? 'BEGIN IMMEDIATE' : 'BEGIN');
  txDepth++;
  try {
    const r = fn();
    txDepth--;
    db.exec(sp ? `RELEASE ${sp}` : 'COMMIT');
    return r;
  } catch (e) {
    txDepth--;
    db.exec(sp ? `ROLLBACK TO ${sp}; RELEASE ${sp}` : 'ROLLBACK');
    throw e;
  }
}

export function logActivity(userId, entity, entityId, action, text) {
  run('INSERT INTO activity (user_id, entity, entity_id, action, text) VALUES (?,?,?,?,?)',
    userId ?? null, entity, entityId ?? null, action, text ?? null);
}
