import { config } from './config.js';

const HEADERS = { 'user-agent': config.userAgent, accept: 'application/json' };
const nm = km => Math.min(250, Math.max(5, Math.ceil(km / 1.852)));
const f4 = n => n.toFixed(4);

// Manche Dienste erlauben nur ~1 Abfrage/s pro IP – alle Abfragen an denselben Dienst laufen durch ein "Tor"
const gates = new Map();
export function gate(key, gapMs) {
  const prev = gates.get(key) || Promise.resolve();
  gates.set(key, prev.then(() => new Promise(r => setTimeout(r, gapMs))));
  return prev;
}

export async function get(url, { text = false, timeout = 12000 } = {}) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) {
    const e = new Error(`HTTP ${res.status}`);
    e.status = res.status;
    e.headers = res.headers;
    throw e;
  }
  return { res, body: text ? await res.text() : await res.json() };
}

function kindOf(t = '') {
  if (t.startsWith('mlat')) return 'mlat';
  if (t.startsWith('tisb')) return 'tisb';
  if (t.startsWith('adsr')) return 'adsr';
  if (t.startsWith('adsc')) return 'adsc';
  if (t.startsWith('mode_s')) return 'modes';
  if (t.startsWith('other')) return 'other';
  return 'adsb';
}

// Die Werte landen in HTML und Berechnungen: nur echte Zahlen und Texte übernehmen (erster brauchbarer Wert, sonst null)
const num = (...v) => v.find(Number.isFinite) ?? null;
const str = v => (typeof v === 'string' && v) || null;

/** readsb/tar1090-JSON (adsb.fi, adsb.lol, airplanes.live, eigener Empfänger) → einheitliches Format */
export function normReadsb(a, now, source) {
  if (num(a.lat) == null || num(a.lon) == null || !/^~?[0-9a-f]{6}$/i.test(a.hex)) return null;
  const ground = a.alt_baro === 'ground';
  const alt = ground ? 0 : num(a.alt_baro, a.alt_geom);
  const flags = a.dbFlags || 0;
  return {
    id: a.hex.toLowerCase(),
    hex: a.hex.replace('~', '').toLowerCase(),
    callsign: str(a.flight)?.trim() || null,
    reg: str(a.r),
    icaoType: str(a.t),
    desc: str(a.desc),
    lat: a.lat,
    lon: a.lon,
    altFt: alt,
    onGround: ground,
    gsKt: num(a.gs),
    track: num(a.track, a.true_heading, a.mag_heading),
    vrFpm: num(a.baro_rate, a.geom_rate),
    altGeomFt: num(a.alt_geom),
    navAltFt: num(a.nav_altitude_mcp, a.nav_altitude_fms),
    ias: num(a.ias),
    tas: num(a.tas),
    mach: num(a.mach),
    heading: num(a.true_heading, a.mag_heading),
    windDir: num(a.wd),
    windKt: num(a.ws),
    oatC: num(a.oat),
    squawk: str(a.squawk),
    emergency: a.emergency !== 'none' ? str(a.emergency) : null,
    category: str(a.category),
    military: !!(flags & 1),
    pia: !!(flags & 4),
    ladd: !!(flags & 8),
    kind: kindOf(str(a.type) || ''),
    posTime: now - (num(a.seen_pos, a.seen) ?? 0) * 1000,
    source,
  };
}

function readsbSource(id, name, intervalMs, urlFn, { adaptRate = false, gapMs = 0 } = {}) {
  let quota = null; // { remaining, until } laut letzter Antwort
  return {
    id, name, intervalMs,
    async fetch(area) {
      // Tageskontingent: den Rest für die Bildschirme aufheben
      if (area.live && quota && quota.remaining < 150 && Date.now() < quota.until) throw new Error('Tageskontingent fast verbraucht');
      if (gapMs) await gate(id, gapMs);
      const { res, body } = await get(urlFn(area));
      const now = Date.now();
      const list = (body.ac || body.aircraft || []).map(a => normReadsb(a, now, id)).filter(Boolean);
      let nextMs;
      if (adaptRate) {
        // adsb.lol: 500 Abfragen/Tag – Intervall an verbleibendes Kontingent anpassen
        const rem = Number(res.headers.get('x-ratelimit-remaining'));
        const reset = Number(res.headers.get('x-ratelimit-reset'));
        if (Number.isFinite(rem) && Number.isFinite(reset) && reset > 0) {
          quota = { remaining: rem, until: Date.now() + reset * 1000 };
          nextMs = Math.max(intervalMs, (reset * 1000) / Math.max(0.5, rem - 20));
        }
      }
      return { list, nextMs };
    },
  };
}

// OGN-Gerätetypen (live.glidernet.org)
const OGN_TYPES = {
  1: 'Segelflugzeug', 2: 'Schleppflugzeug', 3: 'Hubschrauber', 4: 'Fallschirmspringer', 5: 'Absetzflugzeug',
  6: 'Hängegleiter', 7: 'Gleitschirm', 8: 'Motorflugzeug', 9: 'Jet', 10: 'Unbekannt', 11: 'Ballon',
  12: 'Luftschiff', 13: 'Drohne', 15: 'Hindernis',
};

// Modell je Gerätekennung aus der OGN-Gerätedatenbank (dort tragen es die Halter selbst ein, z. B. „DJI Matrice“)
let ognModels = new Map();
let ognModelsNext = 0;
async function loadOgnModels() {
  if (Date.now() < ognModelsNext) return;
  ognModelsNext = Date.now() + 3600e3; // nach einem Fehler: in einer Stunde erneut
  try {
    const { body } = await get('https://ddb.glidernet.org/download/?t=1', { text: true, timeout: 60000 });
    const models = new Map();
    for (const line of body.split('\n')) {
      const [, id, model] = line.trim().slice(1, -1).split("','");
      if (/^[0-9A-F]{6}$/.test(id) && model && !/^(unknown|other)$/i.test(model)) models.set(id.toLowerCase(), model);
    }
    if (!models.size) throw new Error('leere Antwort');
    ognModels = models;
    ognModelsNext = Date.now() + 24 * 3600e3;
  } catch (e) {
    console.error('OGN-Gerätedatenbank laden fehlgeschlagen:', e.message);
  }
}

export function ognSource() {
  return {
    // der Dienst hängt öfter kurz und antwortet dann wieder sofort: früh abbrechen, bald erneut fragen, Positionen so lange behalten
    id: 'ogn', name: 'OGN (FLARM)', intervalMs: 15000, retryMs: 15000, maxAgeMs: 180e3,
    async fetch(area) {
      loadOgnModels(); // nicht abwarten: bis sie da ist, steht dort die Geräteart
      const dLat = area.radiusKm / 111;
      const dLon = area.radiusKm / (111 * Math.cos((area.lat * Math.PI) / 180));
      const url = `https://live.glidernet.org/lxml.php?a=0&b=${f4(area.lat + dLat)}&c=${f4(area.lat - dLat)}&d=${f4(area.lon + dLon)}&e=${f4(area.lon - dLon)}`;
      const { body } = await get(url, { text: true, timeout: 8000 });
      const now = Date.now();
      const list = [];
      for (const m of body.matchAll(/<m a="([^"]+)"/g)) {
        const f = m[1].split(',');
        if (f.length < 14) continue;
        const age = Number(f[6]);
        const type = Number(f[10]);
        if (!(age <= 180) || type === 15) continue;
        const icao = f[12] && f[12] !== '0' ? f[12].toLowerCase().padStart(6, '0') : null;
        if (icao && !/^[0-9a-f]{6}$/.test(icao)) continue;
        if ([0, 1, 4, 7, 8, 9].some(k => !Number.isFinite(Number(f[k])))) continue;
        const anon = f[2].startsWith('_');
        const regLooksLikeId = /^[0-9a-f]{6,8}$/i.test(f[3]);
        const gsKt = Number(f[8]) / 1.852;
        list.push({
          id: icao || `ogn-${f[13]}`,
          hex: icao,
          callsign: null,
          cn: anon ? null : f[2],
          reg: regLooksLikeId ? null : f[3],
          icaoType: null,
          desc: ognModels.get(icao) || OGN_TYPES[type] || null,
          lat: Number(f[0]),
          lon: Number(f[1]),
          altFt: Number(f[4]) * 3.28084,
          onGround: gsKt < 3,
          gsKt,
          track: Number(f[7]),
          vrFpm: Number(f[9]) * 196.85,
          ognType: type,
          kind: 'flarm',
          posTime: now - age * 1000,
          source: 'ogn',
        });
      }
      return { list };
    },
  };
}

export function buildSources() {
  const factories = {
    adsbfi: () => readsbSource('adsbfi', 'adsb.fi', 5000,
      a => `https://opendata.adsb.fi/api/v3/lat/${f4(a.lat)}/lon/${f4(a.lon)}/dist/${nm(a.radiusKm)}`, { gapMs: 1100 }),
    adsblol: () => readsbSource('adsblol', 'adsb.lol', 180000,
      a => `https://api.adsb.lol/v2/point/${f4(a.lat)}/${f4(a.lon)}/${nm(a.radiusKm)}`, { adaptRate: true }),
    airplaneslive: () => readsbSource('airplaneslive', 'airplanes.live', 10000,
      a => `https://api.airplanes.live/v2/point/${f4(a.lat)}/${f4(a.lon)}/${nm(a.radiusKm)}`, { gapMs: 1100 }),
    ogn: ognSource,
    readsb: () => readsbSource('readsb', 'Eigener Empfänger', 2000, () => config.readsbUrl),
  };
  const ids = [...config.sources];
  if (config.readsbUrl && !ids.includes('readsb')) ids.unshift('readsb');
  return ids.filter(id => factories[id]).map(id => factories[id]());
}

/** grobe Klasse für das Icon */
export function classify(ac) {
  const c = ac.category || '';
  const t = ac.ognType;
  if (c.startsWith('C')) return 'ground';
  if (c === 'A7' || t === 3) return 'heli';
  if (c === 'B1' || t === 1 || t === 6 || t === 7) return 'glider';
  if (c === 'B2' || t === 11 || t === 12) return 'balloon';
  if (c === 'B6' || t === 13) return 'drone';
  if (c === 'A5' || c === 'A4') return 'heavy';
  if (c === 'A3' || c === 'A2' || t === 9) return 'jet';
  if (c === 'A1' || t === 2 || t === 5 || t === 8) return 'light';
  return 'plane';
}
