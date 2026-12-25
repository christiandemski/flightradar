import crypto from 'node:crypto';
import { config } from './config.js';
import { clientIp, limiter } from './limit.js';

const COOKIE = 'flugradar_session';
const MAX_AGE = 30 * 24 * 3600; // Sekunden
const fails = limiter(10, 300); // Fehlversuche pro Minute: je Absender / insgesamt

// Schlüssel hängt am Passwort: Passwort ändern meldet alle Geräte ab. scrypt bremst Durchprobieren mit einem erbeuteten Cookie.
const key = config.adminPassword ? crypto.scryptSync(config.adminPassword, 'flugradar-session', 32) : null;
const hmac = v => crypto.createHmac('sha256', key).update(v).digest();
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

export function authorized(req) {
  if (!key) return true;
  const m = (req.headers.cookie || '').match(/(?:^|;\s*)flugradar_session=(\d+)\.([\w-]+)/);
  return !!m && Number(m[1]) > Date.now() && same(Buffer.from(m[2], 'base64url'), hmac(m[1]));
}

function cookie(req, value, maxAge) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

/** liefert { status, error } oder { status: 200, cookie } */
export function login(req, password) {
  const ip = clientIp(req);
  if (fails.blocked(ip)) return { status: 429, error: 'Zu viele Versuche. Bitte eine Minute warten.' };
  if (key && !same(hmac(String(password ?? '')), hmac(config.adminPassword))) {
    fails.add(ip);
    return { status: 401, error: 'Das Passwort stimmt nicht.' };
  }
  if (!key) return { status: 200, cookie: cookie(req, '', 0) };
  const exp = String(Date.now() + MAX_AGE * 1000);
  return { status: 200, cookie: cookie(req, `${exp}.${hmac(exp).toString('base64url')}`, MAX_AGE) };
}

export const logoutCookie = req => cookie(req, '', 0);
