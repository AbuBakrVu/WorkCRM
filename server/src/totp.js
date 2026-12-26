// Двухфакторная аутентификация: коды из приложения (TOTP, RFC 6238) и одноразовые резервные коды
import crypto from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SEC = 30;

export function base32(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { bits -= 5; out += ALPHABET[(val >>> bits) & 31]; }
    val &= (1 << bits) - 1;
  }
  return bits ? out + ALPHABET[(val << (5 - bits)) & 31] : out;
}
export function unbase32(s) {
  let bits = 0, val = 0; const out = [];
  for (const ch of String(s).toUpperCase().replace(/[^A-Z2-7]/g, '')) {
    val = (val << 5) | ALPHABET.indexOf(ch); bits += 5;
    if (bits >= 8) { bits -= 8; out.push((val >>> bits) & 255); }
    val &= (1 << bits) - 1;
  }
  return Buffer.from(out);
}

export const newSecret = () => base32(crypto.randomBytes(20));
export const currentStep = (now = Date.now()) => Math.floor(now / 1000 / STEP_SEC);

export function totpAt(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(msg).digest();
  const n = h.readUInt32BE(h[h.length - 1] & 15) & 0x7fffffff;
  return String(n % 1e6).padStart(6, '0');
}

// Номер 30-секундного интервала, которому соответствует код, или null. Допуск ±1 интервал — на расхождение часов
export function matchStep(secret, code, now = Date.now()) {
  const cur = currentStep(now);
  for (const step of [cur, cur - 1, cur + 1]) {
    if (crypto.timingSafeEqual(Buffer.from(totpAt(secret, step)), Buffer.from(code))) return step;
  }
  return null;
}

export const otpauthUrl = (secret, account, issuer) =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`;

// Резервный код: 10 символов (50 бит), показывается как XXXXX-XXXXX
export const newBackupCodes = (n = 10) => Array.from({ length: n }, () => {
  const s = Array.from(crypto.randomBytes(10), (b) => ALPHABET[b & 31]).join('');
  return `${s.slice(0, 5)}-${s.slice(5)}`;
});
