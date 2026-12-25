import test from 'node:test';
import assert from 'node:assert/strict';

process.env.ADMIN_PASSWORD = 'geheim-ä';
const { authorized, login, logoutCookie } = await import('../server/auth.js');
const req = (cookie, extra = {}) => ({ headers: { cookie, ...extra }, socket: { remoteAddress: '192.0.2.1' } });

test('Login, Cookie-Prüfung und Bremse', () => {
  assert.equal(authorized(req()), false);
  const ok = login(req(), 'geheim-ä');
  assert.equal(ok.status, 200);
  assert.match(ok.cookie, /HttpOnly; SameSite=Lax/);
  assert.doesNotMatch(ok.cookie, /Secure/);
  assert.match(login(req('', { 'x-forwarded-proto': 'https' }), 'geheim-ä').cookie, /; Secure/);

  const value = ok.cookie.split(';')[0];
  assert.equal(authorized(req(`x=1; ${value}`)), true);
  assert.equal(authorized(req(value.replace(/=\d/, '=9'))), false, 'verlängertes Ablaufdatum');
  assert.equal(authorized(req(`${value.split('.')[0]}.AAAA`)), false, 'falsche Signatur');
  assert.equal(authorized(req(logoutCookie(req()).split(';')[0])), false);

  for (const bad of [undefined, '', 'falsch', {}, ...Array(6).fill('x')]) assert.equal(login(req(), bad).status, 401);
  assert.equal(login(req(), 'geheim-ä').status, 429, 'nach 10 Fehlversuchen gesperrt');
});
