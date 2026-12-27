import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { config } from './config.js';
import { authorized, guestCookie, login, logoutCookie, mapAccess, shareKey } from './auth.js';
import { clientIp, isLocal, limiter } from './limit.js';
import { geocode, distanceKm } from './geo.js';
import { airportsIn, loadAirports, metar } from './airports.js';
import { search, resolve } from './search.js';
import { buildSources } from './sources.js';
import { Tracker } from './tracker.js';
import { withEarlier } from './tracks.js';
import { details, weather } from './details.js';
import { getLogo } from './logos.js';
import { FlightLog } from './flights.js';
import { ScreenStore, VIEWS, THEMES, normalizeScreen } from './store.js';

// nicht in public/: Passenger würde /admin sonst direkt als admin.html ausliefern, an Login und Headern vorbei
const pagesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'pages');
const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
// Auf dem Webhosting (Plesk startet Node über Passenger) lieber gar nicht starten als mit offener Verwaltung
if (globalThis.PhusionPassenger && !config.adminPassword) throw new Error('ADMIN_PASSWORD fehlt (Plesk → Node.js → Umgebungsvariablen)');

// beim Start gelesen: zeigt, ob die App nach einem Deploy wirklich neu gestartet ist
const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const store = new ScreenStore(config.dataDir);
const sources = buildSources();
const tracker = new Tracker(sources);
const flightLog = new FlightLog(config.dataDir, q => resolve(q, tracker, 'aufzeichnung'), async ac => (await details({ callsign: ac.callsign })).route);
setInterval(() => flightLog.tick(), 15e3);

if (!store.list().length) {
  store.create({ name: 'Beispiel', locationQuery: 'Frankfurt am Main', label: 'Frankfurt am Main', lat: 50.1109, lon: 8.6821, radiusKm: 60 });
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2',
};

// Bilder kommen von wechselnden Karten- und Fotodiensten, alles andere nur von hier. frame-ancestors 'self': Vorschau in der Verwaltung
const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https://api.rainviewer.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'";
const newAreas = limiter(20, 60); // neue Abfragegebiete der Live-Karte pro Minute: je Absender / insgesamt
const detailHits = limiter(60, 300); // Flugdetails sind ohne Anmeldung abrufbar (Bildschirme) und fragen fremde Dienste ab

/** Bildschirm ohne den eingegebenen Ort (kann eine Adresse sein) und ohne Verwaltungsdaten */
const publicScreen = ({ locationQuery, aliases, createdAt, updatedAt, ...s }) => s;

function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  let data = isObj ? JSON.stringify(body) : body;
  const h = { 'content-type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers };
  // große Antworten (Live-Karte mit vielen Flugzeugen) komprimieren
  if (isObj && data.length > 4096 && /\bgzip\b/.test(res.req?.headers['accept-encoding'] || '')) {
    data = zlib.gzipSync(data, { level: 5 });
    h['content-encoding'] = 'gzip';
    h.vary = 'accept-encoding';
  }
  res.writeHead(status, h);
  res.end(data);
}

/** "s,w,n,e" → Ausschnitt oder null */
function parseBbox(v) {
  const b = String(v || '').split(',').map(Number);
  if (b.length !== 4 || b.some(n => !Number.isFinite(n))) return null;
  const [s, w, n, e] = b;
  if (s >= n) return null;
  const clampLon = x => ((((x + 180) % 360) + 360) % 360) - 180;
  // weiter als einmal um die Erde → ganze Welt
  return e - w >= 360 ? { s: Math.max(-90, s), w: -180, n: Math.min(90, n), e: 180 } : { s: Math.max(-90, s), w: clampLon(w), n: Math.min(90, n), e: clampLon(e) };
}

function serveFile(res, file) {
  const resolved = path.resolve(file);
  if (![publicDir, pagesDir].some(d => resolved.startsWith(d + path.sep))) return send(res, 403, 'Forbidden');
  fs.readFile(resolved, (err, data) => {
    if (err) return send(res, 404, 'Not found');
    res.writeHead(200, { 'content-type': MIME[path.extname(resolved)] || 'application/octet-stream', 'cache-control': resolved.startsWith(path.join(publicDir, 'vendor')) ? 'max-age=604800' : 'no-cache' });
    res.end(data);
  });
}

async function readBody(req) {
  // fremde Webseiten können ohne Erlaubnis nur Formulare und Text senden, kein JSON
  if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw new Error('Content-Type application/json erwartet');
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 1e5) throw new Error('Body zu groß');
  }
  return (data && JSON.parse(data)) || {};
}

const server = http.createServer(async (req, res) => {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('content-security-policy', CSP);
  res.setHeader('x-robots-tag', 'noindex, nofollow');
  if (!URL.canParse(req.url, 'http://localhost')) return send(res, 400, 'Ungültige Adresse'); // z. B. „//“
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const q = k => url.searchParams.get(k);

  try {
    const mapApi = ['/', '/api/live', '/api/trail', '/api/search', '/api/airports', '/api/metar', '/api/watch'].includes(p) || p.startsWith('/f/');
    // Liste und Status verraten alle Standorte; der Kiosk auf demselben Rechner braucht /s/ und die Liste
    const listing = p === '/s' || p === '/s/' || (p === '/api/screens' && req.method === 'GET');
    const needsAuth = (listing && !isLocal(req)) || p === '/api/status' || p === '/admin' || p === '/admin/' || p === '/api/geocode' || p === '/api/favorites' || p.startsWith('/api/flights/') || (p.startsWith('/api/screens') && req.method !== 'GET');
    // Teilen-Link (?k=…): gilt sofort für diese Seite, das Cookie danach für die Abfragen der Karte
    const guest = (p === '/' || p.startsWith('/f/')) && !authorized(req) && guestCookie(req, q('k'));
    if (guest) res.setHeader('set-cookie', guest);
    if ((needsAuth && !authorized(req)) || (mapApi && !guest && !mapAccess(req))) {
      if (p.startsWith('/api/')) return send(res, 401, { error: 'Nicht angemeldet. Bitte unter /login anmelden.' });
      return send(res, 302, '', { location: `/login?next=${encodeURIComponent(p + url.search)}` });
    }

    if (p === '/login') return config.adminPassword ? serveFile(res, path.join(pagesDir, 'login.html')) : send(res, 302, '', { location: '/admin' });
    if (p === '/api/login' && req.method === 'POST') {
      const r = login(req, (await readBody(req)).password);
      return r.cookie ? send(res, 200, { ok: true }, { 'set-cookie': r.cookie }) : send(res, r.status, { error: r.error });
    }
    if (p === '/api/logout' && req.method === 'POST') return send(res, 200, { ok: true }, { 'set-cookie': logoutCookie(req) });

    // Live-Karte; /f/<Flug> ist der Direktlink zu einem Flug (Flugnummer, Rufzeichen oder Kennzeichen)
    if (p === '/' || /^\/f\/[\w%.-]{2,40}\/?$/.test(p)) return serveFile(res, path.join(pagesDir, 'live.html'));
    if (p === '/admin' || p === '/admin/') return serveFile(res, path.join(pagesDir, 'admin.html'));
    if (/^\/s\/[\w-]+\/?$/.test(p)) return serveFile(res, path.join(pagesDir, 'screen.html'));
    // /s/ ohne Namen → erster Bildschirm (praktisch für den Kiosk-Start)
    if (p === '/s' || p === '/s/') {
      const first = store.list()[0];
      return send(res, 302, '', { location: first ? `/s/${encodeURIComponent(first.id)}${url.search}` : '/' });
    }

    if (p === '/api/meta') return send(res, 200, { version, views: VIEWS, themes: THEMES, sources: sources.map(s => ({ id: s.id, name: s.name })), openaipKey: (mapAccess(req) && config.openaipKey) || null, login: !!config.adminPassword, admin: authorized(req) });

    // ---------- Live-Karte ----------
    if (p === '/api/live') {
      // b = geladener Bereich (etwas größer als sichtbar), v = sichtbarer Ausschnitt
      const b = parseBbox(q('b'));
      if (!b) return send(res, 400, { error: 'Ausschnitt (b=s,w,n,e) fehlt' });
      const v = parseBbox(q('v')) || b;
      // Mittelpunkt und Radius des sichtbaren Ausschnitts (Datenquellen fragen im Umkreis ab)
      const clat = (v.s + v.n) / 2;
      let clon = v.w <= v.e ? (v.w + v.e) / 2 : (v.w + v.e + 360) / 2;
      if (clon > 180) clon -= 360;
      const need = Math.max(distanceKm(clat, clon, v.n, v.w), distanceKm(clat, clon, v.s, v.w), distanceKm(clat, clon, v.n, v.e), distanceKm(clat, clon, v.s, v.e));
      const area = tracker.liveArea(clat, clon, need * 1.15, () => {
        const ip = clientIp(req);
        if (newAreas.blocked(ip)) return false;
        newAreas.add(ip);
        return true;
      });
      if (!area) return send(res, 429, { error: 'Zu viele neue Kartenausschnitte. Bitte kurz warten.' });
      await area.ready;
      const partial = distanceKm(area.lat, area.lon, clat, clon) + need > area.radiusKm * 1.02;
      return send(res, 200, {
        serverTime: Date.now(),
        shareKey: shareKey(req),
        coverage: { lat: area.lat, lon: area.lon, radiusKm: Math.round(area.radiusKm) },
        partial,
        aircraft: area.liveView(b),
        sources: area.sourceStatus(),
      });
    }
    if (p === '/api/trail') {
      const id = String(q('id') || '').toLowerCase();
      if (!/^[\w~-]{3,20}$/.test(id)) return send(res, 400, { error: 'id fehlt' });
      const own = tracker.trailFor(id);
      // nur bekannte Flugzeuge nachschlagen: das Tageskontingent bei OpenSky ist klein
      const known = own.length || tracker.find(ac => ac.id === id && !ac.onGround, 1).length;
      return send(res, 200, { id, trail: known ? await withEarlier(id, own) : own });
    }
    if (p === '/api/search') return send(res, 200, await search(q('q'), tracker, { global: q('global') !== '0', ip: clientIp(req) }));
    if (p === '/api/airports') {
      const b = parseBbox(q('b'));
      if (!b) return send(res, 400, { error: 'Ausschnitt (b=s,w,n,e) fehlt' });
      return send(res, 200, await airportsIn(b, Number(q('z')) || 6), { 'cache-control': 'max-age=600' });
    }
    if (p === '/api/metar') return send(res, 200, { metar: await metar(q('icao')) });
    // Favoriten: Status mehrerer Flüge auf einmal (?q=LH400,DLH12,D-AIXA)
    if (p === '/api/watch') {
      const list = [...new Set(String(q('q') || '').split(',').map(s => s.trim()).filter(Boolean))].slice(0, 25);
      const results = await Promise.all(list.map(async x => {
        const ac = await resolve(x, tracker, clientIp(req));
        return ac === undefined ? { q: x, ac: null, busy: true } : { q: x, ac };
      }));
      return send(res, 200, { serverTime: Date.now(), results });
    }

    // Merkliste und aufgezeichnete Flüge (nur angemeldet)
    if (p === '/api/favorites') {
      if (req.method === 'POST') flightLog.add((await readBody(req)).items);
      else if (req.method === 'DELETE') flightLog.remove(q('q'), q('date'));
      return send(res, 200, flightLog.view());
    }
    const fm = p.match(/^\/api\/flights\/([\w-]+)$/);
    if (fm && req.method === 'DELETE') return flightLog.removeFlight(fm[1]) ? send(res, 200, flightLog.view()) : send(res, 404, { error: 'Flug nicht gefunden' });
    if (fm) { const f = flightLog.get(fm[1]); return f ? send(res, 200, f) : send(res, 404, { error: 'Flug nicht gefunden' }); }

    if (p === '/api/screens') {
      if (req.method === 'GET') return send(res, 200, store.list());
      if (req.method === 'POST') return send(res, 201, store.create(await readBody(req)));
    }
    const sm = p.match(/^\/api\/screens\/([\w-]+)$/);
    if (sm) {
      const id = sm[1];
      if (req.method === 'GET') { const s = store.get(id); return s ? send(res, 200, authorized(req) ? s : publicScreen(s)) : send(res, 404, { error: 'Bildschirm nicht gefunden' }); }
      if (req.method === 'PUT') { const s = store.update(id, await readBody(req)); return s ? send(res, 200, s) : send(res, 404, { error: 'Bildschirm nicht gefunden' }); }
      if (req.method === 'DELETE') return send(res, store.remove(id) ? 200 : 404, { ok: true });
    }

    if (p === '/api/geocode') return send(res, 200, await geocode(q('q')));

    if (p === '/api/aircraft') {
      let screen = store.get(q('screen'));
      if (!screen) return send(res, 404, { error: 'Bildschirm nicht gefunden' });
      // Live-Vorschau aus der Verwaltung: ungespeicherte Einstellungen anwenden (wird nicht gespeichert)
      const draft = q('preview');
      if (draft && authorized(req)) {
        try {
          screen = { ...normalizeScreen(JSON.parse(draft), screen), id: `${screen.id}~preview`, statsId: screen.id };
        } catch { /* ungültiger Entwurf (z. B. Standort leer) → gespeicherte Einstellungen zeigen */ }
      }
      const area = tracker.areaFor(screen);
      await area.ready;
      return send(res, 200, { serverTime: Date.now(), screen: publicScreen(screen), ...area.viewFor(screen) });
    }

    if (p === '/api/details') {
      const ip = clientIp(req);
      if (detailHits.blocked(ip)) return send(res, 429, { error: 'Zu viele Abfragen. Bitte kurz warten.' });
      detailHits.add(ip);
      return send(res, 200, await details({ hex: q('hex'), callsign: q('cs') }), { 'cache-control': 'max-age=3600' });
    }

    const lm = p.match(/^\/api\/logo\/([A-Za-z]{3})$/);
    if (lm) {
      const buf = await getLogo(lm[1]);
      if (!buf) return send(res, 404, 'kein Logo', { 'cache-control': 'max-age=3600' });
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=604800' });
      return res.end(buf);
    }

    if (p === '/api/weather') {
      const lat = Number(q('lat')), lon = Number(q('lon'));
      if (!q('lat') || !q('lon') || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) return send(res, 400, { error: 'lat/lon fehlen' });
      return send(res, 200, await weather(lat, lon));
    }

    if (p === '/api/status') return send(res, 200, { areas: tracker.status() });

    if (req.method === 'GET') return serveFile(res, path.join(publicDir, p));
    send(res, 405, 'Method not allowed');
  } catch (e) {
    send(res, 400, { error: e.message });
  }
});

server.listen(config.port, config.host, () => {
  console.log(`Flugradar läuft: http://localhost:${config.port}/  (Bildschirme: http://localhost:${config.port}/admin)`);
  setTimeout(() => loadAirports(), 3000); // Flughafenliste im Hintergrund vorbereiten (für Suche und Karte)
  console.log(`Quellen: ${sources.map(s => s.name).join(', ')}`);
  if (!config.adminPassword) console.log('Hinweis: Verwaltung ohne Passwort (ADMIN_PASSWORD setzen, bevor es ins Internet geht).');
});

const shutdown = () => { tracker.flush(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
