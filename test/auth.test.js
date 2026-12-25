import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

process.env.ADMIN_PASSWORD = 'geheim-ä';
process.env.PUBLIC_MAP = '0';
const { authorized, guestCookie, login, logoutCookie, mapAccess, shareKey } = await import('../server/auth.js');
const req = (cookie, extra = {}) => ({ headers: { cookie, ...extra }, socket: { remoteAddress: '192.0.2.1' } });

test('Teilen-Link: nur Live-Karte, nicht fälschbar, läuft ab', t => {
  assert.equal(shareKey(req()), null, 'Fremde bekommen keinen Schlüssel');
  const session = login(req(), 'geheim-ä').cookie.split(';')[0];
  const k = shareKey(req(session));
  const guest = guestCookie(req(), k).split(';')[0];
  assert.equal(mapAccess(req()), false);
  assert.equal(mapAccess(req(guest)), true);
  assert.equal(authorized(req(guest)), false);
  assert.equal(authorized(req(`flugradar_session=${k}`)), false, 'Schlüssel ist keine Anmeldung');
  assert.equal(guestCookie(req(), session.split('=')[1]), null, 'Anmeldung ist kein Schlüssel');
  assert.equal(shareKey(req(guest)), k, 'Gäste verlängern nicht');
  for (const bad of [null, '', 'x', `9${k}`, `${k}A`, `${k.split('.')[0]}.AAAA`]) assert.equal(guestCookie(req(), bad), null, String(bad));
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 14 * 24 * 3600e3 + 1000 });
  assert.equal(mapAccess(req(guest)), false, 'abgelaufen');
  assert.equal(guestCookie(req(), k), null, 'abgelaufen');
});

test('Server: Teilen-Link öffnet die Karte, sonst nichts; Flugdetails begrenzt', async t => {
  const base = 'http://127.0.0.1:8196';
  const srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: 8196, HOST: '127.0.0.1', DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'flugradar-')), SOURCES: 'keine', TRUST_PROXY: '1' } });
  t.after(() => srv.kill());
  await new Promise((res, rej) => { srv.stdout.once('data', res); srv.once('exit', () => rej(new Error('Server startet nicht'))); });
  const get = (p, headers = {}) => fetch(base + p, { redirect: 'manual', headers: { 'x-forwarded-for': '203.0.113.9', ...headers } });
  const k = shareKey(req(login(req(), 'geheim-ä').cookie.split(';')[0]));

  assert.equal((await get('/f/LH400')).status, 302);
  assert.equal((await get('/f/LH400?k=1.x')).status, 302);
  const page = await get(`/f/LH400?k=${k}`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('x-robots-tag'), /noindex/);
  const cookie = page.headers.get('set-cookie').split(';')[0];
  assert.equal((await get('/api/trail?id=abc')).status, 401);
  assert.equal((await get('/api/trail?id=abc', { cookie })).status, 200);
  assert.equal((await get('/admin', { cookie })).status, 302);
  for (const p of ['/api/status', '/api/screens', '/api/geocode?q=x', '/api/favorites', '/api/flights/x']) assert.equal((await get(p, { cookie })).status, 401, p);

  for (let i = 0; i < 60; i++) assert.equal((await get('/api/details')).status, 200);
  assert.equal((await get('/api/details')).status, 429);
  assert.equal((await get('/api/details', { 'x-forwarded-for': '203.0.113.10' })).status, 200, 'andere Besucher');
});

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
