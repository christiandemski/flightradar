import { get } from './sources.js';

// Flugverlauf, bevor der Server das Flugzeug selbst gesehen hat (OpenSky, ohne Anmeldung rund 100 Abfragen/Tag)
const RETRY_MS = 10 * 60e3;
const cache = new Map(); // hex -> { at, pts: Promise<[[lat, lon, altFt, t, gsKt]]> }
let blockedUntil = 0;

async function load(hex) {
  try {
    const { body } = await get(`https://opensky-network.org/api/tracks/all?icao24=${hex}&time=0`, { timeout: 5000 });
    const path = Array.isArray(body?.path) ? body.path : [];
    if (path.at(-1)?.[5]) return []; // endet am Boden: das war der vorige Flug
    return path.filter(p => [p[0], p[1], p[2]].every(Number.isFinite))
      .map(([t, lat, lon, altM]) => [lat, lon, Number.isFinite(altM) ? Math.round(altM * 3.28084) : null, t * 1000, null]);
  } catch (e) {
    if (e.status === 429) blockedUntil = Date.now() + (Number(e.headers.get('x-rate-limit-retry-after-seconds')) || 3600) * 1000;
    return []; // dann bleibt es bei der eigenen Spur
  }
}

/** own = eigene Spur; davor kommt, was OpenSky über den laufenden Flug weiß */
export async function withEarlier(hex, own) {
  if (!/^[0-9a-f]{6}$/.test(hex)) return own;
  const start = own[0]?.[3] ?? Infinity;
  const now = Date.now();
  let hit = cache.get(hex);
  // neu laden nur, wenn zwischen OpenSky und eigener Spur eine Lücke klafft
  if (!hit || (now - hit.at > RETRY_MS && !((await hit.pts).at(-1)?.[3] >= start))) {
    if (now >= blockedUntil) {
      hit = { at: now, pts: load(hex) };
      cache.delete(hex);
      cache.set(hex, hit);
      if (cache.size > 300) cache.delete(cache.keys().next().value);
    }
  }
  return [...(hit ? await hit.pts : []).filter(p => p[3] < start), ...own];
}
