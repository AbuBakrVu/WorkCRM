import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { get, run } from './db.js';
import { matchStep } from './totp.js';

function loadSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  // Генерируем и сохраняем секрет рядом с БД, чтобы сессии переживали перезапуск
  const dir = process.env.DATA_DIR || path.resolve('data');
  const f = path.join(dir, '.jwt_secret');
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
  const s = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(f, s, { mode: 0o600 });
  return s;
}
const SECRET = loadSecret();

// Шифрование секретов (пароли в базе знаний): AES-256-GCM, ключ выводится из секрета приложения
const ENC_KEY = crypto.createHash('sha256').update(`crm-secrets:${SECRET}`).digest();
export function encryptSecret(text) {
  if (text == null || text === '') return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const data = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${data.toString('base64')}`;
}
export function decryptSecret(blob) {
  if (!blob) return null;
  const [v, iv, tag, data] = String(blob).split(':');
  if (v !== 'v1') return null;
  const d = crypto.createDecipheriv('aes-256-gcm', ENC_KEY, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}
const COOKIE = 'crm_token';
const TTL_DAYS = 14;

export const hashPassword = (p) => bcrypt.hashSync(p, 10);
export const checkPassword = (p, h) => bcrypt.compareSync(p, h);

// mfa — отметка, что вход подтверждён вторым фактором; привязана к моменту его подключения,
// поэтому включение или перенос двухфакторки завершает остальные сеансы сотрудника
export function issueToken(res, user, portal = false) {
  const claims = portal ? { pid: user.id } : { uid: user.id, ...(user.totp_enabled_at ? { mfa: user.totp_enabled_at } : {}) };
  const token = jwt.sign(claims, SECRET, { expiresIn: `${TTL_DAYS}d` });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.COOKIE_SECURE === 'true',
    maxAge: TTL_DAYS * 864e5,
  });
}
export const clearToken = (res) => res.clearCookie(COOKIE);

export function publicUser(u) {
  if (!u) return null;
  const { password_hash, totp_secret, totp_pending, totp_enabled_at, totp_last_step, totp_backup, ...rest } = u;
  return rest;
}

/* ---------- двухфакторка ---------- */
// Обязательна для всех сотрудников, пока администратор не выключил это в «Команде».
// TWOFA_REQUIRED=false — аварийное отключение требования (уже подключённая двухфакторка продолжает работать)
export const twofaRequired = () => process.env.TWOFA_REQUIRED !== 'false'
  && get("SELECT value FROM app_settings WHERE key = 'twofa_required'")?.value !== '0';

// Сотрудник для интерфейса: twofa — подключена, twofa_setup — без подключения работать нельзя
export const menuList = (s) => (s ? s.split(',') : []);
export const sessionUser = (u) => ({ ...publicUser(u), hidden_menu: menuList(u.hidden_menu), twofa: !!u.totp_enabled_at, twofa_setup: !u.totp_enabled_at && twofaRequired() });

// Пароль верный, ждём код: короткий пропуск, который не является сессией
export const issueTicket = (user) => jwt.sign({ t2: user.id }, SECRET, { expiresIn: '10m' });
export function readTicket(t) {
  try { return jwt.verify(String(t || ''), SECRET).t2 || null; } catch { return null; }
}

export const hashBackup = (code) => crypto.createHmac('sha256', ENC_KEY).update(code).digest('hex');

// Перебор кодов: 10 ошибок за 15 минут на сотрудника, общий счётчик для входа и базы знаний
const codeFails = new Map();
const FAIL_WINDOW = 15 * 60e3;
export function codeBlocked(userId) {
  const r = codeFails.get(userId);
  if (r && Date.now() - r.t > FAIL_WINDOW) { codeFails.delete(userId); return false; }
  return !!r && r.n >= 10;
}
export function codeFailed(userId) {
  const r = codeFails.get(userId) || { n: 0, t: Date.now() };
  r.n++;
  codeFails.set(userId, r);
}

// Проверка второго фактора: 'ok' | 'bad' | 'used' | 'blocked'. Принимает код приложения или резервный код.
// once — код нельзя использовать повторно (вход); внутри открытой сессии тот же код действует, пока не сменится
export function checkSecondFactor(userId, input, { once = false } = {}) {
  if (codeBlocked(userId)) return 'blocked';
  const u = get('SELECT totp_secret, totp_enabled_at, totp_last_step, totp_backup FROM users WHERE id = ?', userId);
  if (!u?.totp_enabled_at) return 'bad';
  const code = String(input || '').replace(/[\s-]/g, '').toUpperCase();
  if (/^\d{6}$/.test(code)) {
    const step = matchStep(decryptSecret(u.totp_secret), code);
    if (step != null) {
      const last = u.totp_last_step ?? -1;
      if (once ? step <= last : step < last) return 'used';
      run('UPDATE users SET totp_last_step = ? WHERE id = ?', step, userId);
      codeFails.delete(userId);
      return 'ok';
    }
  } else if (/^[A-Z2-7]{10}$/.test(code)) {
    const list = JSON.parse(u.totp_backup || '[]');
    const h = hashBackup(code);
    if (list.includes(h)) {
      run('UPDATE users SET totp_backup = ? WHERE id = ?', JSON.stringify(list.filter((x) => x !== h)), userId);
      codeFails.delete(userId);
      return 'ok';
    }
  }
  codeFailed(userId);
  return 'bad';
}

export function requireAuth(req, res, next) {
  const token = req.cookies?.[COOKIE];
  if (!token) return res.status(401).json({ error: 'Требуется вход' });
  try {
    const { uid, pid, mfa, iat } = jwt.verify(token, SECRET);
    if (!uid && !pid) return res.status(401).json({ error: 'Требуется вход' });
    if (pid) { // сотрудник клиента — только личный кабинет
      const p = get(`SELECT p.*, c.name client_name FROM portal_users p JOIN clients c ON c.id = p.client_id WHERE p.id = ? AND p.active = 1`, pid);
      if (!p) return res.status(401).json({ error: 'Пользователь не найден' });
      req.portal = publicUser(p);
      return next();
    }
    const user = get('SELECT * FROM users WHERE id = ? AND active = 1', uid);
    if (!user) return res.status(401).json({ error: 'Пользователь не найден' });
    if (user.totp_enabled_at && mfa !== user.totp_enabled_at) return res.status(401).json({ error: 'Войдите заново с кодом подтверждения' });
    req.user = sessionUser(user);
    req.loginAt = iat * 1000;
    next();
  } catch {
    return res.status(401).json({ error: 'Сессия истекла' });
  }
}

export const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.user?.role) ? next() : res.status(403).json({ error: 'Недостаточно прав' });

// Простая защита от перебора паролей: 10 попыток за 15 минут на IP
const attempts = new Map();
export function loginRateLimit(req, res, next) {
  const key = req.ip;
  const now = Date.now();
  const rec = attempts.get(key) || { n: 0, t: now };
  if (now - rec.t > 15 * 60e3) { rec.n = 0; rec.t = now; }
  rec.n++;
  attempts.set(key, rec);
  if (rec.n > 10) return res.status(429).json({ error: 'Слишком много попыток, попробуйте через 15 минут' });
  next();
}
