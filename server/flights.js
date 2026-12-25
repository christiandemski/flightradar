import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { distanceKm } from './geo.js';
import { readJson, writeJson } from './store.js';

// Merkliste auf dem Server und Aufzeichnung der gemerkten Flüge
const MIN = 60e3, HOUR = 3600e3;
const MAX_ITEMS = 100;
const RESUME_MS = 12 * HOUR; // so lange darf der Empfang abreißen (Ozean), bis derselbe Flug als neuer zählt

const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const same = (a, b) => norm(a.q) === norm(b.q) && a.date === b.date;
const isoDay = t => new Date(t).toISOString().slice(0, 10);

function normalizeItem(i) {
  const q = String(i?.q || '').trim().toUpperCase().replace(/\s+/g, ' ').slice(0, 20);
  if (norm(q).length < 2) return null; // ein unbrauchbarer Alteintrag darf die übrigen nicht aufhalten
  const date = String(i.date || '');
  if (date && (!/^\d{4}-\d\d-\d\d$/.test(date) || Number.isNaN(Date.parse(date)) || isoDay(Date.parse(date)) !== date)) throw new Error('Ungültiges Datum');
  return { q, note: String(i.note || '').trim().slice(0, 40), date };
}

/** vorbei? Viele Landungen sieht kein Empfänger: tief und dann weg gilt auch als gelandet */
const isOver = (f, now) => f.landed || now - f.end > RESUME_MS || (f.altFt < 10000 && now - f.end > 20 * MIN);

export class FlightLog {
  /** resolve(q) → Flugzeug, null = nicht gefunden, undefined = überlastet; routeOf(ac) → Route oder null */
  constructor(dir, resolve, routeOf) {
    this.file = path.join(dir, 'favorites.json');
    this.dir = path.join(dir, 'flights');
    this.resolve = resolve;
    this.routeOf = routeOf;
    this.items = readJson(this.file, []);
    this.flights = []; // ohne Flugspur, die liegt nur in der Datei
    fs.mkdirSync(this.dir, { recursive: true });
    for (const n of fs.readdirSync(this.dir).filter(x => x.endsWith('.json'))) {
      const f = readJson(path.join(this.dir, n), null);
      if (f) { const { pts, ...meta } = f; this.flights.push(meta); }
    }
    this.next = new Map(); // norm(q) → nächste Abfrage
    this.seen = new Map(); // Flugzeug|Rufzeichen → { start, last } (auch Flüge an einem anderen als dem gemerkten Tag)
    this.busy = false;
  }

  view(now = Date.now()) {
    return { items: this.items, flights: this.flights.map(f => ({ ...f, over: isOver(f, now) })).sort((a, b) => b.start - a.start) };
  }

  /** neue Einträge hinzufügen; gibt es Flug und Datum schon, wird nur die Notiz ersetzt */
  add(list) {
    if (!Array.isArray(list)) throw new Error('Liste fehlt');
    const items = [...this.items];
    for (const i of list.map(normalizeItem).filter(Boolean)) {
      const at = items.findIndex(x => same(x, i));
      if (at < 0) items.push(i); else if (i.note) items[at] = i;
      this.next.delete(norm(i.q));
    }
    if (items.length > MAX_ITEMS) throw new Error(`Höchstens ${MAX_ITEMS} Flüge auf der Merkliste`);
    writeJson(this.file, items);
    this.items = items;
  }

  remove(q, date) {
    const items = this.items.filter(x => !same(x, { q, date: date || '' }));
    writeJson(this.file, items);
    this.items = items;
  }

  path(id) { return path.join(this.dir, `${id}.json`); }
  get(id) { return this.flights.some(f => f.id === id) ? readJson(this.path(id), null) : null; }
  removeFlight(id) {
    if (!this.flights.some(f => f.id === id)) return false;
    fs.rmSync(this.path(id), { force: true });
    this.flights = this.flights.filter(f => f.id !== id);
    return true;
  }

  /** muss der Eintrag gerade beobachtet werden? */
  due(i, now) {
    const own = this.flights.filter(f => f.q === norm(i.q) && (!i.date || f.date === i.date));
    if (!i.date || own.some(f => !isOver(f, now))) return true;
    if (own.some(f => f.landed)) return false;
    // irgendwo auf der Welt ist dieser Tag; ab dem Vortag, um dessen Flug nicht mit dem gesuchten zu verwechseln
    const day = Date.parse(i.date);
    return now > day - 26 * HOUR && now < day + 36 * HOUR;
  }

  async tick(now = Date.now()) {
    if (this.busy) return;
    this.busy = true;
    try {
      const qs = new Map(this.items.filter(i => this.due(i, now)).map(i => [norm(i.q), i.q]));
      for (const [key, q] of qs) {
        if ((this.next.get(key) || 0) > now) continue;
        try {
          const ac = await this.resolve(q);
          this.next.set(key, now + (ac ? MIN : 5 * MIN));
          if (ac) await this.record(key, ac, now);
        } catch (e) {
          this.next.set(key, now + 5 * MIN);
          console.error(`Aufzeichnung ${q}: ${e.message}`);
        }
      }
    } finally { this.busy = false; }
  }

  async record(key, ac, now) {
    const cs = ac.callsign || '';
    const open = this.flights.find(f => f.acId === ac.id && f.callsign === cs && !f.landed && now - f.end < RESUME_MS);
    if (ac.onGround) {
      this.seen.delete(`${ac.id}|${cs}`);
      if (open) this.write({ ...this.get(open.id), landed: true, end: Math.max(open.end, ac.posTime) });
      return;
    }
    const pt = [ac.lat, ac.lon, Math.round(ac.altFt ?? 0), ac.posTime, ac.gsKt == null ? null : Math.round(ac.gsKt)];
    if (open) {
      if (ac.posTime <= open.end) return;
      const f = this.get(open.id);
      if (!f) return;
      const last = f.pts.at(-1);
      f.pts.push(pt);
      return this.write({ ...f, end: ac.posTime, altFt: pt[2], maxAltFt: Math.max(f.maxAltFt, pt[2]), km: f.km + distanceKm(last[0], last[1], ac.lat, ac.lon) });
    }
    for (const [k, s] of this.seen) if (now - s.last > RESUME_MS) this.seen.delete(k);
    const start = this.seen.get(`${ac.id}|${cs}`)?.start ?? ac.posTime;
    this.seen.set(`${ac.id}|${cs}`, { start, last: now });
    const route = await this.routeOf(ac);
    // Abflugtag am Startort, genähert über den Längengrad (15° = 1 Stunde)
    const date = isoDay(start + Math.round((route?.origin?.lon ?? ac.lon) / 15) * HOUR);
    const item = this.items.find(i => norm(i.q) === key && i.date === date) || this.items.find(i => norm(i.q) === key && !i.date);
    if (!item) return; // Flug von einem anderen Tag
    const ap = a => (a ? a.iata || a.icao || null : null);
    this.write({
      id: `${date}-${norm(cs || key).toLowerCase()}-${crypto.randomBytes(3).toString('hex')}`, q: key, label: item.q, note: item.note, date,
      acId: ac.id, callsign: cs, reg: ac.reg || null, type: ac.icaoType || null, from: ap(route?.origin), to: ap(route?.destination),
      start, end: ac.posTime, altFt: pt[2], maxAltFt: pt[2], km: 0, landed: false, pts: [pt],
    });
  }

  write(f) {
    if (!f.id) return; // inzwischen gelöscht
    writeJson(this.path(f.id), f);
    const { pts, ...meta } = f;
    this.flights = [...this.flights.filter(x => x.id !== f.id), meta];
  }
}
