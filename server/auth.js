import crypto from 'node:crypto';
import { config } from './config.js';
import { clientIp, limiter } from './limit.js';

const COOKIE = 'flugradar_session';
const GUEST = 'flugradar_gast';
const SHARE_MS = 14 * 24 * 3600e3; // so lange gilt ein geteilter Link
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

function cookie(req, value, maxAge, name = COOKIE) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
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

// ---------- Teilen-Links: Zugang zur Live-Karte ohne Passwort ----------
// eigenes Präfix: ein Gastschlüssel darf nie als Anmeldung durchgehen
const signShare = exp => `${exp}.${hmac(`gast:${exp}`).toString('base64url')}`;
function validShare(k) {
  const exp = key && /^(\d+)\.[\w-]+$/.exec(k || '')?.[1];
  return !!exp && Number(exp) > Date.now() && same(Buffer.from(k), Buffer.from(signShare(exp)));
}
const guestKey = req => (req.headers.cookie || '').match(/(?:^|;\s*)flugradar_gast=([\w.-]+)/)?.[1];

/** darf die Live-Karte sehen: angemeldet oder über einen Teilen-Link gekommen */
export const mapAccess = req => config.publicMap || authorized(req) || validShare(guestKey(req));

/** Schlüssel für neue Teilen-Links; Gäste geben ihren eigenen weiter und verlängern ihn so nicht */
export function shareKey(req) {
  if (config.publicMap || !key) return null;
  if (authorized(req)) return signShare(String(Date.now() + SHARE_MS));
  const k = guestKey(req);
  return validShare(k) ? k : null;
}

/** Cookie für den Schlüssel aus einem Teilen-Link, null wenn er ungültig oder abgelaufen ist */
export const guestCookie = (req, k) => (validShare(k) ? cookie(req, k, Math.floor((Number(k.split('.')[0]) - Date.now()) / 1000), GUEST) : null);

export const logoutCookie = req => cookie(req, '', 0);
