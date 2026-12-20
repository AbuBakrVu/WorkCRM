import { all, get, run, tx } from '../db.js';
import { trashDelete } from '../audit.js';
import { parseOutline, isDay, ITEM_STATUS, ITEM_PRIORITY } from '../roadmaps.js';
import { api, HttpError, bad, notFound, wrap, pick, insert, update, idParam, required, nowIso } from './shared.js';
import { mentionedUsers } from './tasks.js';
import { notifyUsers, roadmapLink } from './messengers.js';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const userName = (id) => get('SELECT name FROM users WHERE id = ?', id)?.name || '';

/* ---------- доступ ----------
   Видят: администраторы, автор карты и все сотрудники либо выбранные люди (visibility).
   Видящий может комментировать, голосовать, предлагать и менять статусы.
   Наполняют карту: администратор, автор и менеджер, которому карта видна. */
const VISIBLE = `(m.visibility = 'all' OR m.created_by = ? OR EXISTS (SELECT 1 FROM roadmap_members rm WHERE rm.roadmap_id = m.id AND rm.user_id = ?))`;
const canSee = (m, u) => u.role === 'admin' || !!get(`SELECT 1 FROM roadmaps m WHERE m.id = ? AND ${VISIBLE}`, m.id, u.id, u.id);
const canEdit = (m, u) => u.role === 'admin' || u.role === 'manager' || m.created_by === u.id;
// Недоступная карта отвечает так же, как несуществующая
function mapFor(id, user, edit = false) {
  const m = get('SELECT * FROM roadmaps WHERE id = ?', id);
  if (!m || !canSee(m, user)) throw notFound();
  if (edit && !canEdit(m, user)) throw new HttpError(403, 'Изменять карту может её автор, менеджер или администратор');
  return m;
}
function itemFor(req, edit = false) {
  const item = get('SELECT * FROM roadmap_items WHERE id = ?', idParam(req));
  if (!item) throw notFound();
  return { item, map: mapFor(item.roadmap_id, req.user, edit) };
}
const functionFor = (req, edit) => { const r = itemFor(req, edit); if (!r.item.parent_id && !r.item.proposed) throw bad('Это модуль, а не функция'); return r; };

/* ---------- выборки ---------- */
const MAP_SELECT = `SELECT m.*, p.name project_name, u.name created_by_name,
    ${Object.keys(ITEM_STATUS).map((s) => `(SELECT COUNT(*) FROM roadmap_items i WHERE i.roadmap_id = m.id AND i.parent_id IS NOT NULL AND i.proposed = 0 AND i.status = '${s}') n_${s}`).join(',\n    ')},
    (SELECT COUNT(*) FROM roadmap_items i WHERE i.roadmap_id = m.id AND i.proposed = 1) n_proposed
  FROM roadmaps m LEFT JOIN projects p ON p.id = m.project_id LEFT JOIN users u ON u.id = m.created_by`;
const ITEM_SELECT = `SELECT i.*, u.name assignee_name, u.color assignee_color, c.name created_by_name,
    (SELECT COUNT(*) FROM roadmap_votes v WHERE v.item_id = i.id) votes,
    EXISTS (SELECT 1 FROM roadmap_votes v WHERE v.item_id = i.id AND v.user_id = ?) voted,
    (SELECT COUNT(*) FROM roadmap_comments k WHERE k.item_id = i.id AND k.kind = 'text') comments_count,
    (SELECT COUNT(*) FROM roadmap_item_tasks x WHERE x.item_id = i.id) tasks_total,
    (SELECT COUNT(*) FROM roadmap_item_tasks x JOIN tasks t ON t.id = x.task_id WHERE x.item_id = i.id AND t.status = 'done') tasks_done
  FROM roadmap_items i LEFT JOIN users u ON u.id = i.assignee_id LEFT JOIN users c ON c.id = i.created_by`;
const itemOut = (id, userId) => get(`${ITEM_SELECT} WHERE i.id = ?`, userId, id);
function mapOut(id, user) {
  const m = get(`${MAP_SELECT} WHERE m.id = ?`, id);
  m.can_edit = canEdit(m, user);
  m.member_ids = all('SELECT user_id FROM roadmap_members WHERE roadmap_id = ?', id).map((x) => x.user_id);
  m.items = all(`${ITEM_SELECT} WHERE i.roadmap_id = ? ORDER BY i.position, i.id`, user.id, id);
  return m;
}

/* ---------- уведомления и лента ---------- */
const systemNote = (itemId, userId, body) => insert('roadmap_comments', { item_id: itemId, user_id: userId, kind: 'system', body });
// Только тем, кому карта видна: закрытая карта не должна «просочиться» через упоминание
function notify(map, item, userIds, { kind, text, title, from }) {
  const ids = [...new Set(userIds.filter(Boolean))].filter((id) => {
    const u = get('SELECT id, role FROM users WHERE id = ? AND active = 1', id);
    return u && canSee(map, u);
  });
  notifyUsers(ids, { kind, entity: 'roadmap_item', entityId: item.id, fromUserId: from, text,
    html: `🗺 <b>${esc(userName(from))} ${title}</b>: ${esc(item.title)}\nКарта: ${esc(map.title)}${text && text !== item.title ? `\n\n${esc(String(text).slice(0, 500))}` : ''}`,
    link: roadmapLink(map.id, item.id) });
}

/* ---------- карты ---------- */
function mapData(req) {
  const data = pick(req.body, ['title', 'description', 'project_id', 'visibility']);
  if (data.title) data.title = String(data.title).trim().slice(0, 160);
  if ('title' in data) required(data, 'title');
  if ('visibility' in data && !['all', 'members'].includes(data.visibility)) throw bad('Неизвестная видимость карты');
  return data;
}
function setMembers(id, ids) {
  if (!Array.isArray(ids)) return;
  run('DELETE FROM roadmap_members WHERE roadmap_id = ?', id);
  for (const u of new Set(ids.map(Number).filter(Boolean))) run('INSERT INTO roadmap_members (roadmap_id, user_id) VALUES (?,?)', id, u);
}
const nextPos = (mapId, parentId) => get('SELECT COALESCE(MAX(position), -1) + 1 n FROM roadmap_items WHERE roadmap_id = ? AND parent_id IS ?', mapId, parentId).n;
// Добавить функции из текста. Одноимённые модули и функции не дублируются
function importOutline(mapId, text, userId) {
  const modules = parseOutline(String(text || '').slice(0, 300000));
  const key = (s) => s.trim().toLowerCase();
  let added = 0, skipped = 0;
  const known = new Map(all('SELECT id, title FROM roadmap_items WHERE roadmap_id = ? AND parent_id IS NULL AND proposed = 0', mapId).map((x) => [key(x.title), x.id]));
  for (const m of modules) {
    let id = known.get(key(m.title));
    if (!id) { id = insert('roadmap_items', { roadmap_id: mapId, title: m.title, position: nextPos(mapId, null), created_by: userId }); known.set(key(m.title), id); }
    const have = new Set(all('SELECT title FROM roadmap_items WHERE parent_id = ?', id).map((x) => key(x.title)));
    let pos = nextPos(mapId, id);
    for (const it of m.items) {
      if (have.has(key(it.title))) { skipped++; continue; }
      have.add(key(it.title));
      insert('roadmap_items', { ...it, roadmap_id: mapId, parent_id: id, position: pos++, created_by: userId });
      added++;
    }
  }
  return { added, skipped };
}

// Обновить только описания уже добавленных функций. Ищем по названию: сначала в том же модуле, затем во всей карте
// (функцию могли перенести). Статусы, обсуждение и голоса не меняются, новые функции не добавляются
function updateBodies(mapId, text) {
  const key = (s) => s.trim().toLowerCase();
  const have = all(`SELECT i.id, i.title, i.body, p.title module FROM roadmap_items i JOIN roadmap_items p ON p.id = i.parent_id WHERE i.roadmap_id = ?`, mapId);
  let updated = 0, same = 0, missing = 0;
  for (const m of parseOutline(String(text || '').slice(0, 300000))) for (const it of m.items) {
    if (!it.body) continue;
    const named = have.filter((x) => key(x.title) === key(it.title));
    const found = named.find((x) => key(x.module) === key(m.title)) || (named.length === 1 ? named[0] : null);
    if (!found) missing++;
    else if (found.body === it.body) same++;
    else { update('roadmap_items', found.id, { body: it.body }); updated++; }
  }
  return { updated, same, missing };
}

api.get('/roadmaps', wrap((req) => (req.user.role === 'admin' ? all(`${MAP_SELECT} ORDER BY m.id`)
  : all(`${MAP_SELECT} WHERE ${VISIBLE} ORDER BY m.id`, req.user.id, req.user.id))));
api.get('/roadmaps/:id', wrap((req) => mapOut(mapFor(idParam(req), req.user).id, req.user)));
api.post('/roadmaps', wrap((req) => {
  if (!['admin', 'manager'].includes(req.user.role)) throw new HttpError(403, 'Создавать карты может менеджер или администратор');
  const data = mapData(req);
  required(data, 'title');
  const id = tx(() => {
    const id = insert('roadmaps', { ...data, created_by: req.user.id });
    setMembers(id, req.body.member_ids);
    importOutline(id, req.body.outline, req.user.id);
    return id;
  });
  return mapOut(id, req.user);
}));
api.put('/roadmaps/:id', wrap((req) => {
  const { id } = mapFor(idParam(req), req.user, true);
  tx(() => { update('roadmaps', id, mapData(req)); setMembers(id, req.body.member_ids); });
  const m = get('SELECT * FROM roadmaps WHERE id = ?', id);
  return canSee(m, req.user) ? mapOut(id, req.user) : { id, hidden: true }; // менеджер закрыл карту и от себя
}));
api.post('/roadmaps/:id/import', wrap((req) => {
  const { id } = mapFor(idParam(req), req.user, true);
  return tx(() => (req.body?.bodies_only ? updateBodies(id, req.body.outline) : importOutline(id, req.body?.outline, req.user.id)));
}));
api.delete('/roadmaps/:id', wrap((req) => {
  const m = mapFor(idParam(req), req.user, true);
  trashDelete('roadmap', 'roadmaps', m.id, m.title);
  return { ok: true };
}));

/* ---------- модули и функции ---------- */
function moduleOf(map, parentId) {
  const p = get('SELECT * FROM roadmap_items WHERE id = ?', Number(parentId) || 0);
  if (!p || p.roadmap_id !== map.id || p.parent_id || p.proposed) throw bad('Выберите модуль этой карты');
  return p.id;
}
function itemData(req) {
  const data = pick(req.body, ['title', 'body', 'status', 'priority', 'version', 'assignee_id', 'due_date']);
  if (data.title) data.title = String(data.title).trim().slice(0, 160);
  if ('title' in data) required(data, 'title');
  if (data.body) data.body = String(data.body).slice(0, 10000);
  if (data.version) data.version = String(data.version).trim().slice(0, 40);
  if ('status' in data && !ITEM_STATUS[data.status]) throw bad('Неизвестный статус');
  if ('priority' in data && !ITEM_PRIORITY[data.priority]) throw bad('Неизвестный приоритет');
  if (data.due_date && !isDay(String(data.due_date))) throw bad('Неверная дата');
  return data;
}
function changeStatus(item, status, userId) {
  if (item.status === status) return;
  update('roadmap_items', item.id, { status, done_at: status === 'done' ? nowIso() : null });
  systemNote(item.id, userId, `статус: ${ITEM_STATUS[item.status]} → ${ITEM_STATUS[status]}`);
}
// Без parent_id — модуль, с parent_id — функция
api.post('/roadmaps/:id/items', wrap((req) => {
  const map = mapFor(idParam(req), req.user, true);
  const data = itemData(req);
  required(data, 'title');
  const parent = req.body.parent_id ? moduleOf(map, req.body.parent_id) : null;
  if (data.status === 'done') data.done_at = nowIso();
  const id = insert('roadmap_items', { ...(parent ? data : { title: data.title, body: data.body ?? null }), roadmap_id: map.id, parent_id: parent, position: nextPos(map.id, parent), created_by: req.user.id });
  if (parent && data.assignee_id) notify(map, { id, title: data.title }, [data.assignee_id], { kind: 'assigned', text: data.title, title: 'назначил(а) вас ответственным за функцию', from: req.user.id });
  return itemOut(id, req.user.id);
}));
api.put('/roadmap-items/:id', wrap((req) => {
  const { item, map } = itemFor(req, true);
  const { status, ...data } = itemData(req);
  if (item.parent_id && req.body.parent_id && Number(req.body.parent_id) !== item.parent_id) {
    data.parent_id = moduleOf(map, req.body.parent_id);
    data.position = nextPos(map.id, data.parent_id);
  }
  tx(() => {
    update('roadmap_items', item.id, data);
    if (status && item.parent_id) changeStatus(item, status, req.user.id);
    if ('due_date' in data && data.due_date !== item.due_date) systemNote(item.id, req.user.id, data.due_date ? `срок: ${data.due_date.split('-').reverse().join('.')}` : 'срок снят');
  });
  if (data.assignee_id && Number(data.assignee_id) !== item.assignee_id)
    notify(map, { id: item.id, title: data.title || item.title }, [Number(data.assignee_id)], { kind: 'assigned', text: data.title || item.title, title: 'назначил(а) вас ответственным за функцию', from: req.user.id });
  return itemOut(item.id, req.user.id);
}));
api.delete('/roadmap-items/:id', wrap((req) => {
  const { item } = itemFor(req, true);
  trashDelete('roadmap_item', 'roadmap_items', item.id, item.title);
  return { ok: true };
}));
// Сдвиг среди соседей: dir = -1 (выше) или 1 (ниже)
api.post('/roadmap-items/:id/move', wrap((req) => {
  const { item } = itemFor(req, true);
  const ids = all('SELECT id FROM roadmap_items WHERE roadmap_id = ? AND parent_id IS ? AND proposed = 0 ORDER BY position, id', item.roadmap_id, item.parent_id).map((x) => x.id);
  const from = ids.indexOf(item.id), to = from + (Number(req.body?.dir) < 0 ? -1 : 1);
  if (from < 0 || to < 0 || to >= ids.length) return { ok: true };
  [ids[from], ids[to]] = [ids[to], ids[from]];
  tx(() => ids.forEach((x, i) => run('UPDATE roadmap_items SET position = ? WHERE id = ?', i, x)));
  return { ok: true };
}));
// Статус меняет любой, кому видна карта; кто и когда — остаётся в ленте функции
api.put('/roadmap-items/:id/status', wrap((req) => {
  const { item, map } = functionFor(req);
  if (item.proposed) throw bad('Сначала примите предложение');
  const status = req.body?.status;
  if (!ITEM_STATUS[status]) throw bad('Неизвестный статус');
  if (status !== item.status) {
    tx(() => changeStatus(item, status, req.user.id));
    notify(map, item, [item.assignee_id, map.created_by], { kind: 'roadmap_status', text: `Новый статус: ${ITEM_STATUS[status]}`, title: 'изменил(а) статус функции', from: req.user.id });
  }
  return itemOut(item.id, req.user.id);
}));
api.put('/roadmap-items/:id/vote', wrap((req) => {
  const { item } = functionFor(req);
  if (req.body?.on) run('INSERT OR IGNORE INTO roadmap_votes (item_id, user_id) VALUES (?,?)', item.id, req.user.id);
  else run('DELETE FROM roadmap_votes WHERE item_id = ? AND user_id = ?', item.id, req.user.id);
  return itemOut(item.id, req.user.id);
}));

/* ---------- предложения ---------- */
api.post('/roadmaps/:id/propose', wrap((req) => {
  const map = mapFor(idParam(req), req.user);
  const { title, body } = itemData(req);
  required({ title }, 'title');
  const id = insert('roadmap_items', { roadmap_id: map.id, title, body: body ?? null, status: 'idea', proposed: 1, created_by: req.user.id });
  const editors = map.created_by ? [map.created_by] : all("SELECT id FROM users WHERE role = 'admin' AND active = 1").map((u) => u.id);
  notify(map, { id, title }, editors, { kind: 'roadmap_proposal', text: title, title: 'предлагает функцию', from: req.user.id });
  return itemOut(id, req.user.id);
}));
api.post('/roadmap-items/:id/accept', wrap((req) => {
  const { item, map } = functionFor(req, true);
  if (!item.proposed) throw bad('Предложение уже рассмотрено');
  const status = req.body?.status || 'planned';
  if (!ITEM_STATUS[status]) throw bad('Неизвестный статус');
  const parent = moduleOf(map, req.body?.parent_id);
  tx(() => {
    update('roadmap_items', item.id, { proposed: 0, parent_id: parent, status, position: nextPos(map.id, parent), done_at: status === 'done' ? nowIso() : null });
    systemNote(item.id, req.user.id, `предложение принято: ${ITEM_STATUS[status]}`);
  });
  notify(map, item, [item.created_by], { kind: 'roadmap_accepted', text: item.title, title: 'принял(а) ваше предложение', from: req.user.id });
  return itemOut(item.id, req.user.id);
}));

/* ---------- обсуждение ---------- */
const COMMENT_SELECT = `SELECT c.*, u.name user_name, u.color user_color FROM roadmap_comments c LEFT JOIN users u ON u.id = c.user_id`;
api.get('/roadmap-items/:id/comments', wrap((req) => all(`${COMMENT_SELECT} WHERE c.item_id = ? ORDER BY c.id`, itemFor(req).item.id)));
api.post('/roadmap-items/:id/comments', wrap((req) => {
  const { item, map } = itemFor(req);
  const body = String(req.body?.body || '').trim();
  if (!body) throw bad('Пустое сообщение');
  if (body.length > 5000) throw bad('Сообщение слишком длинное (максимум 5000 символов)');
  const id = insert('roadmap_comments', { item_id: item.id, user_id: req.user.id, kind: 'text', body });
  const mentioned = mentionedUsers(body).map((u) => u.id);
  notify(map, item, mentioned, { kind: 'mention', text: body, title: 'упомянул(а) вас', from: req.user.id });
  // Остальным участникам разговора — обычное уведомление
  const others = [item.assignee_id, item.created_by, ...all("SELECT DISTINCT user_id FROM roadmap_comments WHERE item_id = ? AND kind = 'text'", item.id).map((x) => x.user_id)];
  notify(map, item, others.filter((u) => !mentioned.includes(u)), { kind: 'roadmap_comment', text: body, title: 'комментирует функцию', from: req.user.id });
  return get(`${COMMENT_SELECT} WHERE c.id = ?`, id);
}));
api.delete('/roadmap-comments/:id', wrap((req) => {
  const c = get('SELECT c.*, i.roadmap_id FROM roadmap_comments c JOIN roadmap_items i ON i.id = c.item_id WHERE c.id = ?', idParam(req));
  if (!c) throw notFound();
  const map = mapFor(c.roadmap_id, req.user);
  if (c.kind !== 'text' || (c.user_id !== req.user.id && !canEdit(map, req.user))) throw new HttpError(403, 'Можно удалить только своё сообщение');
  run('DELETE FROM roadmap_comments WHERE id = ?', c.id);
  return { ok: true };
}));

/* ---------- связанные задачи ---------- */
const linkedTasks = (id) => all(`SELECT t.id, t.title, t.status, t.due_date, t.project_id, u.name assignee_name FROM roadmap_item_tasks x JOIN tasks t ON t.id = x.task_id
  LEFT JOIN users u ON u.id = t.assignee_id WHERE x.item_id = ? ORDER BY t.status = 'done', t.id`, id);
api.get('/roadmap-items/:id/tasks', wrap((req) => linkedTasks(itemFor(req).item.id)));
api.post('/roadmap-items/:id/tasks', wrap((req) => {
  const { item } = functionFor(req, true);
  run('INSERT OR IGNORE INTO roadmap_item_tasks (item_id, task_id) VALUES (?,?)', item.id, Number(req.body?.task_id) || 0);
  return linkedTasks(item.id);
}));
api.delete('/roadmap-items/:id/tasks/:taskId', wrap((req) => {
  const { item } = functionFor(req, true);
  run('DELETE FROM roadmap_item_tasks WHERE item_id = ? AND task_id = ?', item.id, Number(req.params.taskId));
  return linkedTasks(item.id);
}));
