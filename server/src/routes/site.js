// Заявки с сайта: форма сайта отправляет POST /api/public/site/<ключ> без входа в CRM.
// Ключ виден в коде сайта, поэтому он умеет только одно — создать заявку.
import crypto from 'node:crypto';
import express, { Router } from 'express';
import { get, logActivity } from '../db.js';
import { requireRole } from '../auth.js';
import { api, HttpError, bad, wrap, insert } from './shared.js';
import { getSetting, setSetting } from './companies.js';
import { SLA_HOURS } from './tickets.js';
import { clientByPhone, notifyUsers, managers, ticketLink, esc } from './messengers.js';

/* ---------- разбор полей: у каждого конструктора сайтов свои имена ---------- */
const ALIASES = {
  name: ['name', 'fio', 'fullname', 'firstname', 'имя', 'фио', 'вашеимя', 'контактноелицо'],
  phone: ['phone', 'tel', 'telephone', 'mobile', 'phonenumber', 'телефон', 'ваштелефон', 'номертелефона'],
  email: ['email', 'mail', 'почта', 'электроннаяпочта'],
  subject: ['subject', 'title', 'theme', 'topic', 'service', 'тема', 'услуга'],
  message: ['message', 'text', 'comment', 'comments', 'description', 'textarea', 'question', 'msg', 'сообщение', 'комментарий', 'описание', 'вопрос'],
  page: ['page', 'pageurl', 'url', 'referer', 'страница'],
};
const FIELD = new Map(Object.entries(ALIASES).flatMap(([k, list]) => list.map((a) => [a, k])));
const SKIP = /^(_.*|tranid|formid|cookies|test|key|action|submit)$/i;

export function parseSiteForm(body) {
  const out = { extra: [] };
  for (const [key, raw] of Object.entries(body || {}).slice(0, 60)) {
    if (SKIP.test(key)) continue;
    const v = (Array.isArray(raw) ? raw.filter((x) => typeof x !== 'object').join(', ') : raw === null || typeof raw === 'object' ? '' : String(raw)).trim().slice(0, 4000);
    if (!v) continue;
    const field = FIELD.get(key.toLowerCase().replace(/^your[-_]/, '').replace(/[\s_-]/g, ''));
    if (field && !out[field]) out[field] = v;
    else out.extra.push(`${key.slice(0, 80)}: ${v}`);
  }
  return out;
}

/* ---------- защита от спама ---------- */
// С одного адреса 20 заявок за 10 минут, всего 100 в час
const windows = { ip: { ms: 10 * 60e3, max: 20 }, all: { ms: 60 * 60e3, max: 100 } };
for (const w of Object.values(windows)) { w.t = Date.now(); w.hits = new Map(); }
function limited(kind, key) {
  const w = windows[kind];
  if (Date.now() - w.t > w.ms) { w.t = Date.now(); w.hits.clear(); }
  const n = (w.hits.get(key) || 0) + 1;
  w.hits.set(key, n);
  return n > w.max;
}

/* ---------- скрипт для сайта ---------- */
// Подключается одной строкой. После успешной отправки формы Битрикс24 или Contact Form 7 передаёт её поля в CRM.
// Сами формы продолжают работать как раньше; ошибка CRM посетителю не видна.
function siteScript() {
  const src = document.currentScript && document.currentScript.src;
  if (!src || window.__crmSiteForms) return;
  window.__crmSiteForms = true;
  const url = src.replace(/\.js(\?.*)?$/, '');
  const send = (data) => {
    data['Страница'] = location.href.split('#')[0].slice(0, 500);
    try { fetch(url, { method: 'POST', body: new URLSearchParams(data), keepalive: true, mode: 'cors', credentials: 'omit' }).catch(() => {}); } catch (e) { /* сайт не ломаем */ }
  };
  // Поля формы Битрикс24: подпись → значение; у списков — текст выбранного пункта, а не его номер
  const readB24 = (form) => {
    const out = {}; let filled = false;
    form.getFields().forEach((f) => {
      const list = (f.items || []).filter((i) => i.selected).map((i) => i.label);
      const vals = (list.length && list.every(Boolean) ? list : f.values()).filter((v) => typeof v === 'string' || typeof v === 'number');
      const v = vals.join(', ').trim();
      if (!v) return;
      if (['name', 'phone', 'email'].includes(f.type)) filled = true;
      const known = { name: 'name', phone: 'phone', email: 'email' }[f.type];
      out[known && !out[known] ? known : f.label || f.name] = v;
    });
    if (form.title) out['Форма'] = String(form.title).replace(/<[^>]*>/g, '');
    return filled ? out : null;
  };
  const last = new WeakMap(); // снимок до отправки: после неё форма может очиститься
  const formOf = (e) => e.detail && e.detail.object;
  window.addEventListener('b24:form:submit', (e) => { try { const f = formOf(e); const d = f && readB24(f); if (d) last.set(f, d); } catch (x) { /* */ } });
  window.addEventListener('b24:form:send:success', (e) => { try { const f = formOf(e); const d = f && (readB24(f) || last.get(f)); if (d) send(d); } catch (x) { /* */ } });
  const cf7 = (e) => { try { const d = {}; e.detail.inputs.forEach((i) => { if (i.name[0] !== '_' && typeof i.value === 'string') d[i.name] = i.value; }); send(d); } catch (x) { /* */ } };
  document.addEventListener('wpcf7mailsent', cf7);
  document.addEventListener('wpcf7mailfailed', cf7); // письмо не ушло — заявка всё равно не потеряется
}

/* ---------- приём ---------- */
export const publicApi = Router();
publicApi.use('/site/:key', (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*'); // cookie сюда не передаются
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
const validKey = (k) => { const key = getSetting('site_form_key'); return !!key && k === key; };

publicApi.get('/site/:file', (req, res) => {
  const m = req.params.file.match(/^([0-9a-f]+)\.js$/);
  res.type('application/javascript').setHeader('Cache-Control', 'public, max-age=300');
  res.send(m && validKey(m[1]) ? `(${siteScript})();\n` : '/* приём заявок выключен или ключ неверный */\n');
});

publicApi.post('/site/:key', express.urlencoded({ extended: false, limit: '100kb' }), wrap((req) => {
  if (limited('ip', req.ip)) throw new HttpError(429, 'Слишком много заявок, попробуйте позже');
  if (!validKey(req.params.key)) throw new HttpError(404, 'Приём заявок выключен или ключ неверный');
  const body = req.body || {};
  if (body.test === 'test' && Object.keys(body).length === 1) return { ok: true }; // проверка адреса конструктором сайтов
  if (body._hp) return { ok: true }; // ловушка: скрытое поле заполняют только роботы
  const f = parseSiteForm(body);
  if (!f.phone && !f.email && !f.message) throw bad('Укажите телефон, email или сообщение');
  const description = [f.message, ...f.extra, f.page && `Страница: ${f.page}`].filter(Boolean).join('\n').slice(0, 5000);
  const contact = [f.phone, f.email].filter(Boolean).join(' · ').slice(0, 200) || null;
  // Повторное нажатие кнопки не создаёт вторую заявку
  const same = get(`SELECT id FROM tickets WHERE source = 'site' AND description = ? AND requester_contact IS ? AND created_at >= datetime('now','-2 minutes')`, description, contact);
  if (same) return { ok: true, number: same.id };
  if (limited('all', 'all')) throw new HttpError(429, 'Слишком много заявок, попробуйте позже');

  const line = (f.subject || f.message || '').split('\n')[0];
  const who = (f.name || f.phone || f.email || 'Посетитель сайта').slice(0, 120);
  const title = line ? line.slice(0, 80) + (line.length > 80 ? '…' : '') : `Заявка с сайта: ${who}`;
  const projectId = Number(getSetting('msg_project_id')) || null;
  const id = insert('tickets', {
    title, description, priority: 'normal', status: 'new', source: 'site', requester: who, requester_contact: contact,
    client_id: clientByPhone(f.phone), project_id: projectId && get('SELECT 1 FROM projects WHERE id = ?', projectId) ? projectId : null,
    due_at: new Date(Date.now() + SLA_HOURS.normal * 3600e3).toISOString(),
  });
  logActivity(null, 'ticket', id, 'create', `новая заявка #${id} с сайта: «${title}»`);
  notifyUsers(managers(), { kind: 'ticket', entity: 'ticket', entityId: id, text: title,
    html: `🆕 <b>Новая заявка #${id}</b> · сайт\nОт: ${esc(who)}${contact ? ` (${esc(contact)})` : ''}\n\n${esc(description.slice(0, 1000))}`, link: ticketLink(id) });
  return { ok: true, number: id };
}));
publicApi.use((req, res) => res.status(404).json({ error: 'Маршрут не найден' }));
publicApi.use((err, req, res, _next) => {
  const status = err instanceof HttpError ? err.status : err?.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: err instanceof HttpError ? err.message : 'Не удалось принять заявку' });
});

/* ---------- настройка (Настройки → Интеграции) ---------- */
api.get('/site-form', requireRole('admin'), wrap(() => ({ key: getSetting('site_form_key') })));
// Включить приём или выпустить новый ключ (прежний перестаёт работать)
api.post('/site-form', requireRole('admin'), wrap((req) => {
  setSetting('site_form_key', crypto.randomBytes(16).toString('hex'));
  logActivity(req.user.id, 'settings', null, 'update', 'включил приём заявок с сайта (новый ключ)');
  return { key: getSetting('site_form_key') };
}));
api.delete('/site-form', requireRole('admin'), wrap((req) => {
  setSetting('site_form_key', null);
  logActivity(req.user.id, 'settings', null, 'update', 'выключил приём заявок с сайта');
  return { key: null };
}));
