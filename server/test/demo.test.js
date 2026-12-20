// Демо-данные пробы: demo-clean.js убирает ровно то, что добавил demo.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('очистка демо-данных не задевает остальное', () => {
  const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-demo-'));
  const node = (args, input) => spawnSync('node', ['--disable-warning=ExperimentalWarning', ...args], { cwd: new URL('..', import.meta.url), env: { ...process.env, DATA_DIR: DIR }, input, encoding: 'utf8' });
  const open = (fn) => { const d = new DatabaseSync(path.join(DIR, 'crm.db')); try { return fn(d); } finally { d.close(); } };
  const dump = () => open((d) => Object.fromEntries(d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
    .map(({ name }) => [name, d.prepare(`SELECT * FROM ${name}`).all().map((r) => JSON.stringify(r)).sort()])));
  try {
    assert.equal(node(['src/create-admin.js'], 'Анна\na@t.ru\npassword-123\n').status, 0);
    open((d) => d.exec(`INSERT INTO clients (name, phone) VALUES ('Гимназия №7', '+7 928 111-22-33'), ('Минфин', '+7 900 000-00-00');
      INSERT INTO projects (name, client_id) VALUES ('Сентра', 2); INSERT INTO tasks (project_id, title) VALUES (1, 'Проверить резервные копии');
      INSERT INTO time_entries (user_id, project_id, task_id, started_at, duration_sec) VALUES (1, 1, 1, '2026-12-01T06:00:00.000Z', 3600);
      INSERT INTO transactions (type, amount, date, client_id) VALUES ('income', 100, '2026-12-01', 2);
      INSERT INTO roadmaps (title, project_id) VALUES ('CRM', 1); INSERT INTO roadmap_items (roadmap_id, title) VALUES (1, 'Модуль');`));
    const before = dump();
    fs.mkdirSync(path.join(DIR, 'proba')); fs.copyFileSync(path.join(DIR, 'crm.db'), path.join(DIR, 'proba', 'crm.db'));
    const demo = node(['src/demo.js']); assert.equal(demo.status, 0, demo.stderr);
    const full = dump();
    const look = node(['src/demo-clean.js']);
    assert.equal(look.status, 10, look.stderr);
    assert.match(look.stdout, /Клиенты: 7\n/); assert.match(look.stdout, /Сотрудники: 2\n/);
    assert.deepEqual(dump(), full, 'без --yes ничего не меняется');
    assert.equal(node(['src/demo-clean.js', '--yes']).status, 0);
    assert.deepEqual(dump(), before);
    open((d) => assert.equal(d.prepare('PRAGMA foreign_key_check').all().length, 0));
    assert.equal(node(['src/demo-clean.js']).status, 0, 'повторный запуск безопасен');
  } finally { fs.rmSync(DIR, { recursive: true, force: true }); }
});
