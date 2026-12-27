import test from 'node:test';
import assert from 'node:assert/strict';
import { withEarlier } from '../server/tracks.js';

test('OpenSky-Spur: vor die eigene gehängt, sparsam abgefragt, bei Limit nur die eigene', async t => {
  const T = 1_800_000_000;
  t.mock.timers.enable({ apis: ['Date'], now: T * 1000 });
  let path = [[T - 600, 50, 8, 1000, 90, false], [T - 300, null, 8, 1000, 90, false], [T - 60, 50.2, 8, null, 90, false], [T, 50.3, 8, 3000, 90, false]];
  let status = 200;
  const calls = t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ path }), { status, headers: { 'x-rate-limit-retry-after-seconds': '7200' } })).mock;
  const own = [[50.25, 8, 9000, (T - 30) * 1000, 400]];
  const want = [[50, 8, 3281, (T - 600) * 1000, null], [50.2, 8, null, (T - 60) * 1000, null], ...own];

  assert.deepEqual(await withEarlier('ogn-123', own), own);
  assert.equal(calls.callCount(), 0, 'ohne ICAO-Hex keine Abfrage');
  const both = await Promise.all([withEarlier('3c6444', own), withEarlier('3c6444', own)]);
  assert.deepEqual(both, [want, want]);
  assert.equal(calls.callCount(), 1, 'gleichzeitige Klicks teilen sich die Abfrage');
  t.mock.timers.tick(11 * 60e3);
  await withEarlier('3c6444', own);
  assert.equal(calls.callCount(), 1, 'lückenlos: keine neue Abfrage');
  const later = [[51, 8, 9000, (T + 600) * 1000, 400]];
  await withEarlier('3c6444', later);
  assert.equal(calls.callCount(), 2, 'Lücke: neu laden');

  path = [[T - 60, 50, 8, 0, 90, true]];
  assert.deepEqual(await withEarlier('3c6445', own), own, 'voriger Flug zählt nicht');

  status = 429;
  assert.deepEqual(await withEarlier('3c6446', own), own);
  const n = calls.callCount();
  assert.deepEqual(await withEarlier('3c6447', own), own);
  assert.equal(calls.callCount(), n, 'Tageslimit erreicht: Pause');
  t.mock.timers.tick(7201e3);
  await withEarlier('3c6447', own);
  assert.equal(calls.callCount(), n + 1);
});
