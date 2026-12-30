import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { distanceKm, bearingDeg } from './geo.js';
import { classify } from './sources.js';

const TRAIL_MS = 60 * 60e3;        // so lange merken wir uns Spuren (Live-Karte)
const SCREEN_TRAIL_MS = 6 * 60e3;  // so viel Spur zeigen die Bildschirme
const IDLE_MS = 3 * 60e3;
// Live-Karte: Abfragegebiete in Stufen, damit sich Nutzer mit ähnlichem Ausschnitt ein Gebiet teilen
const LIVE_MAX_KM = 463;           // 250 NM – Obergrenze der Datenquellen
const LIVE_STEPS = [40, 80, 160, 300, LIVE_MAX_KM];
const LIVE_MAX_AREAS = 6;
const r5 = n => Math.round(n * 1e5) / 1e5;
const statsDir = path.join(config.dataDir, 'stats');

const today = () => new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD, lokale Zeit
const labelOf = ac => ac.callsign || ac.reg || ac.cn || ac.hex || ac.id;

function emptyStats() {
  return { day: today(), seen: {}, count: 0, cls: {}, airlines: {}, military: 0, hidden: 0, flarm: 0, hours: Array(24).fill(0), maxAlt: null, maxSpeed: null, closest: null };
}

function loadStats(id) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(statsDir, `${id}.json`), 'utf8'));
    if (s.day === today()) return s;
  } catch { /* noch keine Statistik */ }
  return emptyStats();
}

function saveStats(id, s) {
  fs.mkdirSync(statsDir, { recursive: true });
  const f = path.join(statsDir, `${id}.json`);
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(s));
  fs.renameSync(`${f}.tmp`, f);
}

export function summarizeStats(s) {
  const top = Object.entries(s.airlines).sort((a, b) => b[1] - a[1]).slice(0, 5);
  return { day: s.day, count: s.count, cls: s.cls, military: s.military, hidden: s.hidden, flarm: s.flarm, hours: s.hours, maxAlt: s.maxAlt, maxSpeed: s.maxSpeed, closest: s.closest, topAirlines: top };
}

export class Tracker {
  constructor(sources) {
    this.sources = sources;
    this.areas = new Map();
    this.timer = setInterval(() => this.tick(), 1000);
  }

  /** Bildschirme mit (fast) gleichem Standort teilen sich ein Abfragegebiet */
  areaFor(screen) {
    const key = `${screen.lat.toFixed(2)}_${screen.lon.toFixed(2)}`;
    let a = this.areas.get(key);
    if (!a) {
      a = new Area(key, screen.lat, screen.lon, this.sources);
      this.areas.set(key, a);
    }
    a.attach(screen);
    return a;
  }

  /** Gebiet für einen Kartenausschnitt (Mittelpunkt + Radius); bestehende Gebiete werden mitbenutzt, null = gerade keine neuen erlaubt */
  liveArea(lat, lon, needKm, mayCreate = () => true) {
    needKm = Math.min(LIVE_MAX_KM, Math.max(20, needKm));
    let best = null;
    for (const a of this.areas.values()) {
      if (a.radiusKm && distanceKm(a.lat, a.lon, lat, lon) + needKm <= a.radiusKm && (!best || a.radiusKm < best.radiusKm)) best = a;
    }
    if (best) { best.lastUsed = Date.now(); return best; }

    const step = LIVE_STEPS.find(s => s >= needKm) ?? LIVE_MAX_KM;
    const gKm = step === LIVE_MAX_KM ? step / 12 : step / 5;     // Raster für den Mittelpunkt
    const gLat = gKm / 111;
    const gLon = gKm / (111 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
    const clat = Math.max(-85, Math.min(85, Math.round(lat / gLat) * gLat));
    const clon = Math.round(lon / gLon) * gLon;
    const radius = Math.min(LIVE_MAX_KM, distanceKm(clat, clon, lat, lon) + needKm);
    const key = `live_${step}_${clat.toFixed(3)}_${clon.toFixed(3)}`;
    let a = this.areas.get(key);
    if (!a) {
      if (!mayCreate()) return null;
      const live = [...this.areas.values()].filter(x => x.live).sort((x, y) => x.lastUsed - y.lastUsed);
      while (live.length >= LIVE_MAX_AREAS) { const old = live.shift(); old.flush(); this.areas.delete(old.key); }
      a = new Area(key, clat, clon, this.sources);
      a.live = true;
      this.areas.set(key, a);
    }
    if (radius > a.radiusKm) a.radiusKm = radius;
    a.lastUsed = Date.now();
    return a;
  }

  /** Flugzeug in allen Gebieten suchen */
  find(pred, limit = 50) {
    const out = new Map();
    for (const a of this.areas.values()) {
      for (const ac of a.merged) {
        if (!out.has(ac.id) && pred(ac)) out.set(ac.id, ac);
        if (out.size >= limit) return [...out.values()];
      }
    }
    return [...out.values()];
  }

  /** längste bekannte Spur eines Flugzeugs: [[lat, lon, altFt, t, gsKt]] */
  trailFor(id) {
    let best = [];
    for (const a of this.areas.values()) {
      const t = a.trails.get(id);
      if (t && t.pts.length > best.length) best = t.pts;
    }
    return best.map(p => [r5(p[0]), r5(p[1]), p[2], p[3], p[4]]);
  }

  tick() {
    const now = Date.now();
    for (const [k, a] of this.areas) {
      if (now - a.lastUsed > IDLE_MS) {
        a.flush();
        this.areas.delete(k);
      } else {
        a.tick(now);
      }
    }
  }

  flush() {
    for (const a of this.areas.values()) a.flush();
  }

  status() {
    return [...this.areas.values()].map(a => ({
      key: a.key, live: !!a.live, lat: a.lat, lon: a.lon, radiusKm: Math.round(a.radiusKm), aircraft: a.merged.length,
      screens: [...a.screens.keys()], sources: a.sourceStatus(),
    }));
  }
}

class Area {
  constructor(key, lat, lon, sources) {
    Object.assign(this, { key, lat, lon, radiusKm: 0, lastUsed: Date.now() });
    this.state = sources.map(src => ({ src, nextAt: 0, inflight: false, fails: 0, lastOk: 0, lastErr: null, count: 0, maxAge: src.maxAgeMs || 60e3 }));
    this.recs = new Map();     // sourceId -> Map(id -> record)
    this.trails = new Map();   // id -> { pts: [[lat, lon, altFt, t]], last }
    this.screens = new Map();  // screenId -> { cfg, stats, dirty, lastUsed }
    this.merged = [];
    this.ready = new Promise(r => { this._ready = r; });
    setTimeout(() => this._ready(), 8000);
  }

  attach(screen) {
    const now = Date.now();
    this.lastUsed = now;
    const need = distanceKm(this.lat, this.lon, screen.lat, screen.lon) + screen.radiusKm;
    if (need > this.radiusKm) {
      const first = this.radiusKm === 0;
      this.radiusKm = need;
      // größeres Gebiet: schnelle Quellen sofort neu abfragen
      if (!first) for (const s of this.state) if (s.src.intervalMs < 60e3) s.nextAt = 0;
    }
    let sc = this.screens.get(screen.id);
    if (!sc) {
      sc = { stats: loadStats(screen.statsId || screen.id), dirty: false, savedAt: now };
      this.screens.set(screen.id, sc);
    }
    sc.cfg = screen;
    sc.lastUsed = now;
  }

  tick(now) {
    for (const st of this.state) {
      if (!st.inflight && now >= st.nextAt) this.poll(st);
    }
    for (const [id, sc] of this.screens) {
      if (sc.dirty && now - sc.savedAt > 60e3) this.saveScreen(id, sc);
      if (now - sc.lastUsed > IDLE_MS) {
        this.saveScreen(id, sc);
        this.screens.delete(id);
      }
    }
  }

  async poll(st) {
    st.inflight = true;
    try {
      const { list, nextMs } = await st.src.fetch({ lat: this.lat, lon: this.lon, radiusKm: this.radiusKm * 1.05, live: !!this.live });
      const m = new Map();
      for (const r of list) m.set(r.id, r);
      this.recs.set(st.src.id, m);
      const interval = nextMs || st.src.intervalMs;
      Object.assign(st, { fails: 0, lastOk: Date.now(), lastErr: null, count: list.length, nextAt: Date.now() + interval, maxAge: st.src.maxAgeMs || Math.max(60e3, interval + 30e3) });
      this.update();
    } catch (e) {
      st.fails++;
      st.lastErr = e.message;
      let wait = st.src.retryMs || Math.min(st.src.intervalMs * 2 ** st.fails, 10 * 60e3);
      const reset = Number(e.headers?.get?.('x-ratelimit-reset'));
      if (e.status === 429 && reset > 0) wait = reset * 1000;
      st.nextAt = Date.now() + wait;
    } finally {
      st.inflight = false;
      // erste Antwort erst liefern, wenn jede Quelle einmal geantwortet hat (oder nach 8 s)
      st.tried = true;
      if (this.state.every(s => s.tried)) this._ready();
    }
  }

  update() {
    const now = Date.now();
    const groups = new Map();
    for (const st of this.state) {
      const m = this.recs.get(st.src.id);
      if (!m) continue;
      for (const r of m.values()) {
        if (now - r.posTime > st.maxAge) continue;
        let g = groups.get(r.id);
        if (!g) groups.set(r.id, (g = []));
        g.push(r);
      }
    }

    // Felder zusammenführen: neueste Position gewinnt, fehlende Felder aus anderen Quellen auffüllen
    const merged = [];
    for (const g of groups.values()) {
      g.sort((a, b) => a.posTime - b.posTime);
      const out = { sources: [] };
      for (const r of g) {
        for (const [k, v] of Object.entries(r)) {
          if (typeof v === 'boolean') out[k] = out[k] || v;
          else if (v != null) out[k] = v;
        }
        if (!out.sources.includes(r.source)) out.sources.push(r.source);
      }
      // Flugzeug mit ICAO-Hex aus OGN → Kennung als FLARM-Kind nur, wenn keine ADS-B-Quelle
      out.onGround = g[g.length - 1].onGround;
      const nonOgn = g.filter(r => r.source !== 'ogn');
      if (nonOgn.length) out.kind = nonOgn[nonOgn.length - 1].kind;
      out.cls = classify(out);
      merged.push(out);
    }
    // OGN-Empfänger melden auch ADS-B-Flugzeuge, teils ohne ICAO-Hex → Dubletten per Nähe entfernen
    const adsb = merged.filter(a => a.kind !== 'flarm');
    this.merged = merged.filter(a => {
      if (a.kind !== 'flarm') return true;
      return !adsb.some(b =>
        (a.reg && b.reg && a.reg.replace('-', '') === b.reg.replace('-', ''))
        || (Math.abs((a.altFt ?? 0) - (b.altFt ?? 0)) < 1500
          && distanceKm(a.lat, a.lon, b.lat, b.lon) < 1.5 + ((b.gsKt || 0) * 1.852 * Math.abs(b.posTime - a.posTime)) / 3.6e6 * 1.1));
    });

    // Spuren
    for (const ac of this.merged) {
      if (ac.onGround) continue;
      let t = this.trails.get(ac.id);
      if (!t) this.trails.set(ac.id, (t = { pts: [] }));
      const last = t.pts[t.pts.length - 1];
      if (!last || ac.posTime - last[3] > 8000 || distanceKm(last[0], last[1], ac.lat, ac.lon) > 0.4) {
        if (!last || ac.posTime > last[3]) t.pts.push([ac.lat, ac.lon, Math.round(ac.altFt ?? 0), ac.posTime, ac.gsKt == null ? null : Math.round(ac.gsKt)]);
      }
      t.last = now;
    }
    for (const [id, t] of this.trails) {
      while (t.pts.length && now - t.pts[0][3] > TRAIL_MS) t.pts.shift();
      if (!t.pts.length || now - t.last > 5 * 60e3) { this.trails.delete(id); continue; }
      // ältere Punkte ausdünnen (alle 30 s einer), die letzten Minuten bleiben fein aufgelöst
      if (t.pts.length > 300) {
        const kept = [];
        for (const p of t.pts) {
          const prev = kept[kept.length - 1];
          if (!prev || now - p[3] < SCREEN_TRAIL_MS || p[3] - prev[3] >= 30e3) kept.push(p);
        }
        t.pts = kept;
      }
    }

    // Tagesstatistik je Bildschirm
    for (const sc of this.screens.values()) this.updateStats(sc, now);
  }

  updateStats(sc, now) {
    const cfg = sc.cfg;
    if (sc.stats.day !== today()) sc.stats = emptyStats();
    const s = sc.stats;
    for (const ac of this.merged) {
      if (ac.onGround || now - ac.posTime > 60e3) continue;
      const d = distanceKm(cfg.lat, cfg.lon, ac.lat, ac.lon);
      if (d > cfg.radiusKm) continue;
      const label = labelOf(ac);
      if (!s.seen[ac.id]) {
        s.seen[ac.id] = 1;
        s.count++;
        s.cls[ac.cls] = (s.cls[ac.cls] || 0) + 1;
        const al = ac.callsign?.match(/^([A-Z]{3})\d/)?.[1];
        if (al) s.airlines[al] = (s.airlines[al] || 0) + 1;
        if (ac.military) s.military++;
        if (ac.ladd || ac.pia) s.hidden++;
        if (ac.kind === 'flarm') s.flarm++;
        s.hours[new Date().getHours()]++;
        sc.dirty = true;
      }
      if (ac.altFt != null && ac.altFt < 70000 && (!s.maxAlt || ac.altFt > s.maxAlt.v)) { s.maxAlt = { v: Math.round(ac.altFt), label, t: now }; sc.dirty = true; }
      if (ac.gsKt != null && ac.gsKt < 1000 && (!s.maxSpeed || ac.gsKt > s.maxSpeed.v)) { s.maxSpeed = { v: Math.round(ac.gsKt), label, t: now }; sc.dirty = true; }
      if (!s.closest || d < s.closest.v) { s.closest = { v: Math.round(d * 100) / 100, label, alt: Math.round(ac.altFt ?? 0), t: now }; sc.dirty = true; }
    }
  }

  saveScreen(id, sc) {
    if (!sc.dirty) return;
    if (id.endsWith('~preview')) { sc.dirty = false; return; } // Vorschau-Statistik nicht speichern
    try { saveStats(id, sc.stats); } catch (e) { console.error('Statistik speichern fehlgeschlagen:', e.message); }
    sc.dirty = false;
    sc.savedAt = Date.now();
  }

  flush() {
    for (const [id, sc] of this.screens) this.saveScreen(id, sc);
  }

  sourceStatus() {
    return this.state.map(s => ({
      id: s.src.id, name: s.src.name, ok: !!s.lastOk && !s.lastErr, lastOk: s.lastOk || null,
      error: s.lastErr, count: s.count, nextIn: Math.max(0, Math.round((s.nextAt - Date.now()) / 1000)),
    }));
  }

  /** gefilterte Liste für einen Bildschirm */
  viewFor(screen) {
    const out = [];
    for (const ac of this.merged) {
      const distKm = distanceKm(screen.lat, screen.lon, ac.lat, ac.lon);
      if (distKm > screen.radiusKm) continue;
      if (screen.hideGround && ac.onGround) continue;
      if (!screen.showOgn && ac.kind === 'flarm') continue;
      if (!ac.onGround && ac.altFt != null && (ac.altFt < screen.minAltFt || ac.altFt > screen.maxAltFt)) continue;
      const t = this.trails.get(ac.id);
      out.push({
        ...ac,
        distKm: Math.round(distKm * 100) / 100,
        bearing: Math.round(bearingDeg(screen.lat, screen.lon, ac.lat, ac.lon)),
        trail: t ? t.pts.filter(p => Date.now() - p[3] < SCREEN_TRAIL_MS).map(p => [r5(p[0]), r5(p[1]), p[2]]) : [],
      });
    }
    out.sort((a, b) => a.distKm - b.distKm);
    const sc = this.screens.get(screen.id);
    return { aircraft: out, sources: this.sourceStatus(), stats: sc ? summarizeStats(sc.stats) : null };
  }

  /** Liste für die Live-Karte: alles im Ausschnitt (ohne Spuren, die gibt es pro Flugzeug) */
  liveView({ s, w, n, e }) {
    const out = [];
    for (const ac of this.merged) {
      if (ac.lat < s || ac.lat > n) continue;
      if (w <= e ? (ac.lon < w || ac.lon > e) : (ac.lon < w && ac.lon > e)) continue;
      const { source, ...rest } = ac;
      rest.lat = r5(ac.lat);
      rest.lon = r5(ac.lon);
      if (rest.altFt != null) rest.altFt = Math.round(rest.altFt);
      if (rest.gsKt != null) rest.gsKt = Math.round(rest.gsKt);
      if (rest.vrFpm != null) rest.vrFpm = Math.round(rest.vrFpm);
      out.push(rest);
    }
    return out;
  }
}
