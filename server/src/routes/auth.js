import { all, get, run, logActivity } from '../db.js';
import QRCode from 'qrcode';
import { requestUser, recordEvent } from '../audit.js';
import { requireAuth, requireRole, issueToken, clearToken, hashPassword, checkPassword, publicUser, loginRateLimit,
  sessionUser, menuList, twofaRequired, issueTicket, readTicket, checkSecondFactor, codeBlocked, codeFailed, hashBackup, encryptSecret, decryptSecret } from '../auth.js';
import { newSecret, matchStep, otpauthUrl, newBackupCodes } from '../totp.js';
import { api, HttpError, bad, notFound, wrap, wrapAsync, pick, insert, update, idParam, required, requireCode, codeError } from './shared.js';

/* ---------- auth ---------- */
api.get('/health', (req, res) => res.json({ ok: true }));

// Веб-форма первого запуска. На сервере отключена (ALLOW_WEB_SETUP=false) — администратор создаётся через install.sh
const WEB_SETUP = process.env.ALLOW_WEB_SETUP !== 'false';
api.get('/auth/setup', wrap(() => ({ needsSetup: WEB_SETUP && get('SELECT COUNT(*) c FROM users').c === 0 })));

// Первый запуск: создание администратора (работает только при пустой таблице users)
api.post('/auth/setup', wrap((req, res) => {
  if (!WEB_SETUP || get('SELECT COUNT(*) c FROM users').c > 0) throw new HttpError(403, 'Система уже настроена');
  const { name, email, password } = req.body || {};
  if (!name || !email || !password || password.length < 8) throw bad('Укажите имя, email и пароль от 8 символов');
  const id = insert('users', { name, email, password_hash: hashPassword(password), role: 'admin', color: '#4f46e5', position: 'Администратор' });
  const user = get('SELECT * FROM users WHERE id = ?', id);
  issueToken(res, user);
  return sessionUser(user);
}));

function logLogin(req, user, email, reason = null) {
  const ip = String(req.ip || req.socket?.remoteAddress || '').replace(/^::ffff:/, '').slice(0, 64);
  run('INSERT INTO auth_log (user_id, email, ok, ip, user_agent, reason) VALUES (?,?,?,?,?,?)', user?.id ?? null, String(email || '').slice(0, 120), reason ? 0 : 1, ip, String(req.get('user-agent') || '').slice(0, 300), reason);
}

api.post('/auth/login', loginRateLimit, wrap((req, res) => {
  const { email, password } = req.body || {};
  const user = email && get('SELECT * FROM users WHERE email = ? AND active = 1', String(email).trim());
  if (!user && email) { // вход клиента в личный кабинет
    const p = get('SELECT * FROM portal_users WHERE email = ? AND active = 1', String(email).trim());
    if (p && checkPassword(String(password || ''), p.password_hash)) {
      issueToken(res, p, true);
      run("UPDATE portal_users SET last_login_at = datetime('now') WHERE id = ?", p.id);
      return { portal: true, id: p.id, name: p.name, email: p.email, client_id: p.client_id };
    }
  }
  const ok = !!user && checkPassword(String(password || ''), user.password_hash);
  if (!ok) { logLogin(req, user, email, 'password'); throw new HttpError(401, 'Неверный email или пароль'); }
  // Пароль верный, но сессии ещё нет: нужен код из приложения
  if (user.totp_enabled_at) return { twofa_code: true, ticket: issueTicket(user) };
  logLogin(req, user, email);
  issueToken(res, user);
  return sessionUser(user);
}));

// Второй шаг входа
api.post('/auth/login/code', wrap((req, res) => {
  const uid = readTicket(req.body?.ticket);
  const user = uid && get('SELECT * FROM users WHERE id = ? AND active = 1', uid);
  if (!user?.totp_enabled_at) throw new HttpError(401, 'Время на ввод кода вышло. Введите пароль ещё раз', 'ticket');
  const r = checkSecondFactor(user.id, req.body?.code, { once: true });
  if (r !== 'ok') { logLogin(req, user, user.email, r === 'used' ? 'code_used' : 'code'); throw codeError(r); }
  logLogin(req, user, user.email);
  issueToken(res, user);
  return sessionUser(user);
}));

api.post('/auth/logout', wrap((req, res) => { clearToken(res); return { ok: true }; }));

api.use(requireAuth);
// Клиент из личного кабинета видит только /portal/*, /auth/me и выход
api.use((req, res, next) => {
  if (!req.portal) return requestUser.run({ userId: req.user.id }, next);
  if (req.path === '/auth/me') return res.json({ portal: true, ...req.portal });
  if (req.path.startsWith('/portal/')) return next();
  // Из файлов клиенту доступен только логотип нашей компании (для шапки кабинета и отчётов)
  const f = req.method === 'GET' && req.path.match(/^\/files\/(\d+)$/);
  if (f && get('SELECT 1 FROM companies WHERE logo_file_id = ?', Number(f[1]))) return next();
  return res.status(403).json({ error: 'Недостаточно прав' });
});

// Двухфакторка обязательна, но не подключена: доступны только свой профиль и её подключение
api.use((req, res, next) => {
  if (!req.user?.twofa_setup || req.path.startsWith('/auth/')) return next();
  return res.status(403).json({ error: 'Подключите двухфакторную защиту', code: 'twofa_setup' });
});

api.get('/auth/me', wrap((req) => req.user));

/* ---------- двухфакторка ---------- */
const FRESH_LOGIN = 10 * 60e3; // пароль только что введён — второй раз не спрашиваем
const freshLogin = (req) => Date.now() - req.loginAt < FRESH_LOGIN;
const userRow = (id) => get('SELECT * FROM users WHERE id = ?', id);
function saveBackupCodes(userId) {
  const codes = newBackupCodes();
  run('UPDATE users SET totp_backup = ? WHERE id = ?', JSON.stringify(codes.map((c) => hashBackup(c.replace('-', '')))), userId);
  return codes;
}
const CLEAR_2FA = 'UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_enabled_at = NULL, totp_last_step = NULL, totp_backup = NULL WHERE id = ?';

api.get('/auth/2fa', wrap((req) => {
  const u = userRow(req.user.id);
  return { enabled: !!u.totp_enabled_at, required: twofaRequired(), need_password: !u.totp_enabled_at && !freshLogin(req), backup_left: JSON.parse(u.totp_backup || '[]').length };
}));

// Новый ключ. Начинает работать только после проверки кода в /auth/2fa/enable; до этого действует прежний
api.post('/auth/2fa/setup', wrapAsync(async (req) => {
  const u = userRow(req.user.id);
  if (u.totp_enabled_at) requireCode(req); // перенос на другой телефон
  else if (!freshLogin(req)) {
    if (codeBlocked(u.id)) throw codeError('blocked');
    if (!checkPassword(String(req.body?.password || ''), u.password_hash)) { codeFailed(u.id); throw bad('Неверный пароль'); }
  }
  const secret = newSecret();
  run('UPDATE users SET totp_pending = ? WHERE id = ?', encryptSecret(secret), u.id);
  const qr = await QRCode.toDataURL(otpauthUrl(secret, u.email, `CRM ${req.hostname}`), { margin: 1, width: 360 });
  return { secret, qr };
}));

api.post('/auth/2fa/enable', wrap((req, res) => {
  const u = userRow(req.user.id);
  if (!u.totp_pending) throw bad('Начните подключение заново');
  if (codeBlocked(u.id)) throw codeError('blocked');
  const code = String(req.body?.code || '').replace(/\s/g, '');
  const step = /^\d{6}$/.test(code) ? matchStep(decryptSecret(u.totp_pending), code) : null;
  if (step == null) { codeFailed(u.id); throw bad('Код не подошёл. Проверьте, что на телефоне включено автоматическое время'); }
  run('UPDATE users SET totp_secret = totp_pending, totp_pending = NULL, totp_enabled_at = ?, totp_last_step = ? WHERE id = ?', new Date().toISOString(), step, u.id);
  const backup_codes = saveBackupCodes(u.id);
  recordEvent('user', u.id, '_2fa_on', null);
  const fresh = userRow(u.id);
  issueToken(res, fresh); // этот сеанс продолжается, остальные завершены
  return { backup_codes, user: sessionUser(fresh) };
}));

api.post('/auth/2fa/backup', wrap((req) => { requireCode(req); return { backup_codes: saveBackupCodes(req.user.id) }; }));

api.post('/auth/2fa/disable', wrap((req) => {
  if (twofaRequired()) throw bad('Двухфакторка обязательна для всех сотрудников');
  requireCode(req);
  run(CLEAR_2FA, req.user.id);
  recordEvent('user', req.user.id, '_2fa_off', null);
  return sessionUser(userRow(req.user.id));
}));

// Требование для всех сотрудников
api.put('/auth/2fa/required', requireRole('admin'), wrap((req) => {
  const on = !!req.body?.required;
  if (!on) requireCode(req);
  run("INSERT INTO app_settings (key, value) VALUES ('twofa_required', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", on ? '1' : '0');
  logActivity(req.user.id, 'user', req.user.id, 'update', on ? 'включил обязательную двухфакторку' : 'отключил обязательную двухфакторку');
  return { required: twofaRequired() };
}));

// Сотрудник потерял телефон: администратор сбрасывает, при следующем входе подключение заново
api.post('/users/:id/2fa-reset', requireRole('admin'), wrap((req) => {
  const id = idParam(req);
  if (id === req.user.id) throw bad('Свою двухфакторку переносите на другой телефон в профиле');
  if (!userRow(id)) throw notFound();
  if (req.user.twofa) requireCode(req);
  run(CLEAR_2FA, id);
  recordEvent('user', id, '_2fa_reset', null);
  return { ok: true };
}));

api.put('/auth/me', wrap((req) => {
  const data = pick(req.body, ['name', 'phone', 'position', 'color', 'tg_notify']);
  if (req.body?.new_password) {
    const u = get('SELECT * FROM users WHERE id = ?', req.user.id);
    if (!checkPassword(String(req.body.current_password || ''), u.password_hash)) throw bad('Текущий пароль неверен');
    if (String(req.body.new_password).length < 8) throw bad('Пароль должен быть не короче 8 символов');
    data.password_hash = hashPassword(String(req.body.new_password));
  }
  update('users', req.user.id, data);
  return sessionUser(userRow(req.user.id));
}));

/* ---------- users ---------- */
const USER_FIELDS = ['name', 'email', 'role', 'position', 'phone', 'color', 'hourly_rate', 'active'];
// Скрытые пункты меню: массив адресов разделов → строка через запятую
function userData(body) {
  const data = pick(body, USER_FIELDS);
  if (body?.hidden_menu !== undefined) {
    const m = body.hidden_menu;
    if (!Array.isArray(m) || m.length > 50 || !m.every((x) => typeof x === 'string' && /^\/[a-z-]{0,30}$/.test(x))) throw bad('Неверный список пунктов меню');
    data.hidden_menu = [...new Set(m)].sort().join(',') || null;
  }
  return data;
}

api.get('/users', wrap((req) => all(`
  SELECT u.id, ${req.user.role === 'admin' ? 'u.totp_enabled_at IS NOT NULL twofa, u.hidden_menu,' : ''} u.name, u.email, u.role, u.position, u.phone, u.color, u.hourly_rate, u.active, u.created_at,
    (SELECT COUNT(*) FROM tasks t WHERE t.assignee_id = u.id AND t.status != 'done') open_tasks,
    (SELECT COUNT(*) FROM tickets k WHERE k.assignee_id = u.id AND k.status IN ('new','in_progress','waiting')) open_tickets,
    (SELECT COALESCE(SUM(duration_sec),0) FROM time_entries e WHERE e.user_id = u.id AND e.started_at >= date('now','-6 days')) week_sec
  FROM users u ORDER BY u.active DESC, u.name`).map((u) => (req.user.role === 'admin' ? { ...u, hidden_menu: menuList(u.hidden_menu) } : u))));

api.post('/users', requireRole('admin'), wrap((req) => {
  const data = userData(req.body);
  required(data, 'name', 'email');
  const pwd = String(req.body?.password || '');
  if (pwd.length < 8) throw bad('Пароль должен быть не короче 8 символов');
  if (get('SELECT id FROM users WHERE email = ?', data.email)) throw bad('Пользователь с таким email уже есть');
  data.password_hash = hashPassword(pwd);
  const id = insert('users', data);
  logActivity(req.user.id, 'user', id, 'create', `добавил сотрудника «${data.name}»`);
  return publicUser(get('SELECT * FROM users WHERE id = ?', id));
}));

api.put('/users/:id', requireRole('admin'), wrap((req) => {
  const id = idParam(req);
  const data = userData(req.body);
  if (req.body?.password) {
    if (String(req.body.password).length < 8) throw bad('Пароль должен быть не короче 8 символов');
    data.password_hash = hashPassword(String(req.body.password));
  }
  if (id === req.user.id && (data.role && data.role !== 'admin' || data.active === 0)) throw bad('Нельзя понизить или отключить самого себя');
  update('users', id, data);
  return publicUser(get('SELECT * FROM users WHERE id = ?', id));
}));
