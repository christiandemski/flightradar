import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FlightLog } from '../server/flights.js';

const MIN = 60e3, HOUR = 60 * MIN;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'flugradar-'));
const at = s => Date.parse(`${s}Z`);
const plane = (t, o = {}) => ({ id: '3c1', callsign: 'DLH400', lat: 50, lon: 8, altFt: 30000, gsKt: 450, posTime: t, onGround: false, ...o });

test('Merkliste: speichern, Notiz ersetzen, löschen, ungültiges Datum', () => {
  const dir = tmp();
  const log = new FlightLog(dir, async () => null, async () => null);
  log.add([{ q: 'lh 400', note: 'Anna' }, { q: 'LH400', date: '2026-12-27' }, { q: '!' }]);
  log.add([{ q: 'LH400', note: 'Ben' }]);
  assert.deepEqual(new FlightLog(dir).items, [{ q: 'LH400', note: 'Ben', date: '' }, { q: 'LH400', note: '', date: '2026-12-27' }]);
  assert.throws(() => log.add([{ q: 'LH400', date: '2026-02-30' }]), /Datum/);
  log.remove('LH 400', '');
  assert.deepEqual(log.items.map(i => i.date), ['2026-12-27']);
});

test('Aufzeichnung: nur der gemerkte Tag, Lücke über dem Ozean, Landung', async () => {
  const dir = tmp();
  let ac = null, asked = 0;
  const jfk = { origin: { iata: 'JFK', lon: -73.8 }, destination: { iata: 'FRA', lon: 8.6 } };
  const log = new FlightLog(dir, async () => { asked++; return ac; }, async () => jfk);
  const step = async (t, o) => { ac = o && plane(t, o); await log.tick(t); };
  log.add([{ q: 'LH400', note: 'Anna', date: '2026-12-27' }]);

  await step(at('2026-12-20T12:00'), {});
  assert.equal(asked, 0, 'Tage vorher keine Abfragen');
  // Vortag: Start 22 Uhr New York, also schon 27.12. in UTC
  await step(at('2026-12-27T03:00'), {});
  await step(at('2026-12-27T08:00'), {});
  assert.equal(log.flights.length, 0, 'Flug vom Vortag');
  // gemerkter Flug: Start 27.12. 22 Uhr New York
  await step(at('2026-12-28T03:00'), { id: '3c2', lon: -73 });
  await step(at('2026-12-28T03:02'), null);
  await step(at('2026-12-28T08:00'), { id: '3c2', lon: 0 });
  const [f] = log.view(at('2026-12-28T08:01')).flights;
  assert.deepEqual([f.date, f.note, f.from, f.to, f.over], ['2026-12-27', 'Anna', 'JFK', 'FRA', false]);
  assert.equal(new FlightLog(dir).get(f.id).pts.length, 2, 'übersteht einen Neustart');
  await step(at('2026-12-28T09:30'), { id: '3c2', onGround: true });
  assert.equal(log.flights[0].landed, true);
  asked = 0;
  await step(at('2026-12-28T10:00'), {});
  assert.equal(asked, 0, 'nach der Landung fertig');
  assert.equal(log.removeFlight(f.id), true);
  assert.equal(log.removeFlight('../favorites'), false);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'flights')), []);
});

test('Tief verschwunden gilt als gelandet, hoch verschwunden nicht', async () => {
  for (const [altFt, over] of [[2000, true], [35000, false]]) {
    const log = new FlightLog(tmp(), async () => plane(HOUR, { altFt }), async () => null);
    log.add([{ q: 'DLH400' }]);
    await log.tick(HOUR);
    assert.equal(log.view(HOUR + 30 * MIN).flights[0].over, over);
  }
});
