import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { normReadsb, ognSource } from '../server/sources.js';
import { Tracker } from '../server/tracker.js';

test('Werte fremder Datenquellen: nur echte Zahlen, Texte und Hex-Codes', () => {
  const a = { hex: '3c6444', lat: 50, lon: 8, flight: 'DLH1 ', gs: 400, seen_pos: 1 };
  const ok = normReadsb(a, 5000, 'x');
  assert.deepEqual([ok.callsign, ok.gsKt, ok.posTime], ['DLH1', 400, 4000]);
  assert.equal(normReadsb({ ...a, hex: '"><img>' }, 0, 'x'), null);
  assert.equal(normReadsb({ ...a, lat: '50' }, 0, 'x'), null);
  const bad = normReadsb({ ...a, mach: '<img>', track: '<img>', true_heading: 90, flight: 5 }, 0, 'x');
  assert.deepEqual([bad.mach, bad.track, bad.callsign], [null, 90, null]);
});

test('OGN: Modell aus der Gerätedatenbank, sonst die Geräteart', async t => {
  const ddb = "#DEVICE_TYPE,DEVICE_ID,AIRCRAFT_MODEL,REGISTRATION,CN,TRACKED,IDENTIFIED,AIRCRAFT_TYPE\r\n'O','F5DD24','DJI Matrice','NH TD','','Y','Y','5'\r\n'F','F5DD25','Unknown','','','Y','Y','5'\r\n";
  const m = (icao, hash) => `<m a="49.8,8.5,TD,NH TD,173,21:32:39,21,181,35,0.0,13,RDRH,${icao},${hash}"/>`;
  let ddbCalls = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('ddb.')) { ddbCalls++; return new Response(ddb); }
    return new Response(m('F5DD24', 'a1') + m('F5DD25', 'a2') + m('0', 'a3'));
  });
  const src = ognSource();
  const area = { lat: 49.8, lon: 8.5, radiusKm: 20 };
  await src.fetch(area);
  await new Promise(r => setImmediate(r));
  assert.deepEqual((await src.fetch(area)).list.map(a => a.desc), ['DJI Matrice', 'Drohne', 'Drohne']);
  assert.equal(ddbCalls, 1, 'nur einmal am Tag laden');
});

test('OGN hängt: Drohne bleibt stehen, nächster Versuch kommt bald', async t => {
  const src = ognSource();
  const tracker = new Tracker([src]);
  t.after(() => clearInterval(tracker.timer));
  const area = tracker.liveArea(49.8, 8.5, 20);
  const st = area.state[0];
  src.fetch = async () => ({ list: [{ id: 'f5dd24', lat: 49.8, lon: 8.5, posTime: Date.now() - 100e3, source: 'ogn', kind: 'flarm' }] });
  await area.poll(st);
  src.fetch = async () => { throw new Error('Timeout'); };
  for (let i = 0; i < 6; i++) await area.poll(st);
  assert.ok(st.nextAt - Date.now() <= 15e3);
  area.update();
  assert.equal(area.merged.length, 1);
});

test('Server: Absturz, Standortdaten, Vorschau, Schreibschutz, defekte Datei', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flugradar-'));
  fs.writeFileSync(path.join(dir, 'screens.json'), '{kaputt');
  const port = 8197;
  const srv = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: port, HOST: '127.0.0.1', DATA_DIR: dir, SOURCES: 'keine', ADMIN_PASSWORD: 'x', TRUST_PROXY: '1' } });
  t.after(() => srv.kill());
  await new Promise((res, rej) => { srv.stdout.once('data', res); srv.once('exit', () => rej(new Error('Server startet nicht'))); });
  // http.request statt fetch: fetch würde „//“ normalisieren
  const call = (p, { method = 'GET', headers = {}, body } = {}) => new Promise((res, rej) => {
    const r = http.request({ port, host: '127.0.0.1', path: p, method, headers: { 'x-forwarded-for': '203.0.113.9', ...headers } }, x => {
      let b = ''; x.on('data', d => { b += d; }); x.on('end', () => res({ status: x.statusCode, headers: x.headers, body: b }));
    });
    r.on('error', rej); r.end(body);
  });
  const json = { 'content-type': 'application/json' };

  assert.ok(fs.readdirSync(dir).some(f => f.includes('.defekt-')), 'defekte Datei gesichert');
  assert.equal((await call('//')).status, 400);
  for (const p of ['/api/screens', '/api/status']) assert.equal((await call(p)).status, 401, p);
  assert.equal((await call('/s/')).headers.location, '/login?next=%2Fs%2F');
  assert.equal((await call('/s/', { headers: { 'x-forwarded-for': '' } })).headers.location, '/s/beispiel', 'Kiosk auf demselben Rechner');
  const pub = await call('/api/screens/beispiel');
  assert.equal(pub.status, 200);
  assert.equal(JSON.parse(pub.body).locationQuery, undefined);
  assert.match(pub.headers['content-security-policy'], /default-src 'self'/);

  for (const p of ['/login', '/', '/s/beispiel']) assert.equal((await call(p)).status, 200, p);
  assert.equal((await call('/admin')).headers.location, '/login?next=%2Fadmin');
  assert.equal(fs.readdirSync('public').some(n => n.endsWith('.html')), false, 'Seiten gehören nach pages/: Passenger liefert public/*.html ohne Login aus');

  assert.equal(fs.existsSync('public/icons'), false, 'Apache belegt /icons/ mit eigenen Symbolen, Dateien dort wären auf dem Webspace 404');
  // PWA: Manifest und Icons müssen ohne Anmeldung ladbar sein
  const manifest = await call('/manifest.webmanifest');
  assert.equal(manifest.headers['content-type'], 'application/manifest+json');
  for (const i of JSON.parse(manifest.body).icons) assert.equal((await call(i.src)).headers['content-type'], 'image/png', i.src);

  const preview = `/api/aircraft?screen=beispiel&preview=${encodeURIComponent('{"lat":1,"lon":2}')}`;
  const loginRes = await call('/api/login', { method: 'POST', headers: json, body: '{"password":"x"}' });
  const cookie = loginRes.headers['set-cookie'][0].split(';')[0];
  // parallel: ohne Datenquellen wartet jede Antwort 8 s
  const [anon, admin] = await Promise.all([call(preview), call(preview, { headers: { cookie } })]);
  assert.equal(JSON.parse(anon.body).screen.lat, 50.1109);
  assert.equal(JSON.parse(admin.body).screen.lat, 1);
  assert.equal((await call('/api/screens', { method: 'POST', headers: { cookie, 'content-type': 'text/plain' }, body: '{}' })).status, 400);

  const bad = ip => call('/api/login', { method: 'POST', headers: { ...json, 'x-forwarded-for': ip }, body: '{"password":"y"}' });
  for (let i = 0; i < 10; i++) await bad('198.51.100.1');
  assert.equal((await bad('198.51.100.1')).status, 429);
  assert.equal((await bad('198.51.100.2')).status, 401, 'andere Besucher bleiben anmeldbar');
});
