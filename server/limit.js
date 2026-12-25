import { config } from './config.js';

/** Absender-IP; hinter einem Reverse-Proxy (TRUST_PROXY=1) der letzte, vom Proxy selbst angehängte Eintrag */
export function clientIp(req) {
  const fwd = config.trustProxy && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
  return fwd || req.socket.remoteAddress || '';
}

/** Kiosk auf demselben Rechner wie der Server (nicht über einen Proxy) */
export const isLocal = req => !req.headers['x-forwarded-for'] && /^(::1|(::ffff:)?127\.)/.test(req.socket.remoteAddress || '');

/** höchstens perIp Ereignisse pro Minute und Absender, insgesamt höchstens total */
export function limiter(perIp, total) {
  let hits = [];
  return {
    blocked(ip) {
      hits = hits.filter(h => h.t > Date.now() - 60e3);
      return hits.length >= total || hits.filter(h => h.ip === ip).length >= perIp;
    },
    add(ip) { hits.push({ ip, t: Date.now() }); },
  };
}
