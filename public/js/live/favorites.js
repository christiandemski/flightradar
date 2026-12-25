// Favoriten: gespeicherte Flüge (Flugnummer, Rufzeichen oder Kennzeichen), weltweit verfolgt. Angemeldet liegt die Liste auf dem Server.
import { esc, labelOf, routeShort, airlineOf } from '../common.js';
import { settings, save, favState, isFav, isDue, flightOf, norm } from './settings.js';

const L = window.L;
const day = d => new Date(`${d}T00:00`).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: '2-digit' });
const time = t => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
const POLL_MS = 45000;

export function createFavorites(app, map, { server, onChange }) {
  const sheet = document.getElementById('favs');
  const btn = document.getElementById('btnFavs');
  const count = document.getElementById('favCount');
  const status = new Map(); // norm(q) -> { ac, checked }
  let timer, loading = false;

  /** Merkliste auf dem Server lesen oder ändern; die Kopie im Browser zeigt sie auch ohne Verbindung */
  async function api(url, method = 'GET', body) {
    const r = await fetch(url, { method, ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    const j = await r.json();
    if (!r.ok) throw Object.assign(new Error(j.error), { fromServer: true });
    return j;
  }
  function take(j) {
    const waiting = settings.favorites.filter(f => !f.synced && !j.items.some(x => norm(x.q) === norm(f.q) && x.date === (f.date || '')));
    settings.favorites = [...j.items.map(f => ({ ...f, synced: true })), ...waiting];
    favState.flights = j.flights;
    save();
  }
  async function sync() {
    if (!server) return;
    const local = settings.favorites.filter(f => !f.synced); // aus der Zeit vor dem Anmelden
    take(local.length ? await api('/api/favorites', 'POST', { items: local }) : await api('/api/favorites'));
  }

  /** Server fragen, wo die gespeicherten Flüge gerade sind */
  async function refresh() {
    clearTimeout(timer);
    try { await sync(); } catch (e) { if (e.fromServer) app.toast(`Merkliste nicht gespeichert: ${e.message}`); }
    const list = settings.favorites.filter(isDue);
    if (!list.length) { favState.ids = new Set(); onChange(); }
    if (list.length && !loading) {
      loading = true;
      try {
        const j = await (await fetch(`/api/watch?q=${encodeURIComponent(list.map(f => f.q).join(','))}`)).json();
        favState.ids = new Set();
        for (const r of j.results) {
          if (r.busy) continue; // Suche überlastet: nächstes Mal
          status.set(norm(r.q), { ac: r.ac, checked: Date.now() });
          if (r.ac) favState.ids.add(r.ac.id);
        }
        onChange();
      } catch { /* nächster Versuch */ }
      loading = false;
    }
    if (!sheet.hidden) render();
    badge();
    timer = setTimeout(refresh, document.hidden ? POLL_MS * 3 : POLL_MS);
  }

  function badge() {
    const n = settings.favorites.length;
    const air = settings.favorites.filter(f => isDue(f) && status.get(norm(f.q))?.ac).length;
    count.hidden = !n;
    count.textContent = air ? `${air}/${n}` : String(n);
    count.classList.toggle('air', air > 0);
  }

  /** aktuelle Daten: lieber aus der Live-Karte (frischer), sonst vom letzten Abgleich */
  function current(f) {
    if (!isDue(f)) return { ac: null, checked: true };
    const st = status.get(norm(f.q));
    const live = st?.ac ? app.get(st.ac.id) : [...app.aircraft.values()].find(a => isFav(a) && [a.callsign, a.reg, a.hex].some(k => norm(k) === norm(f.q)));
    return { ac: live || st?.ac || null, checked: !!st };
  }

  function render() {
    const fmt = app.fmt;
    // gleiche Notiz = eine Gruppe (Person oder Reise), darin nach Datum
    const groups = new Map();
    settings.favorites.map((f, i) => ({ f, i })).sort((a, b) => (a.f.date || '').localeCompare(b.f.date || ''))
      .forEach(x => { const k = x.f.note || ''; groups.set(k, [...(groups.get(k) || []), x]); });
    const item = ({ f, i }) => {
      const { ac, checked } = current(f);
      let line;
      if (ac) {
        const det = app.details(ac);
        const rt = routeShort(det);
        line = `<span class="air">● ${ac.onGround ? 'am Boden' : 'in der Luft'}</span> · ${esc(labelOf(ac))}${rt ? ` · ${esc(rt)}` : ''}${ac.onGround ? '' : ` · ${fmt.alt(ac.altFt)}`}`;
      } else if (flightOf(f)?.over) line = `<span class="off">geflogen · ${flightLine(flightOf(f))}</span>`;
      else if (!isDue(f)) line = `<span class="off">${new Date(`${f.date}T00:00`) > Date.now() ? 'geplant' : 'vorbei, nicht aufgezeichnet'}</span>`;
      else line = checked ? '<span class="off">nicht in der Luft</span>' : 'wird gesucht …';
      const icao = ac ? airlineOf(ac) : null;
      return `<li class="fav ${ac ? 'on' : ''}" data-i="${i}">
        <span class="ic">${icao ? `<img src="/api/logo/${icao}" alt="" data-fallback="★">` : '★'}</span>
        <button type="button" class="main"><span class="t1">${esc(f.q)}${f.date ? ` <small>${day(f.date)}</small>` : ''}</span><span class="t2">${line}</span></button>
        <button class="icon-btn sm" data-share="${i}" title="Link teilen" aria-label="Link zu ${esc(f.q)} teilen">↗</button>
        <button class="icon-btn sm" data-del="${i}" title="Entfernen" aria-label="${esc(f.q)} entfernen">✕</button></li>`;
    };
    const items = [...groups].map(([note, xs]) => `${note ? `<li class="fav-group">${esc(note)}</li>` : ''}${xs.map(item).join('')}`).join('');
    // Formular nur einmal aufbauen: Eingaben und Fokus überstehen die regelmäßige Aktualisierung der Liste
    if (!sheet.firstElementChild) sheet.innerHTML = `
      <h4>Favoriten</h4>
      <form class="fav-add" id="favForm" autocomplete="off">
        <input name="q" placeholder="Flugnummer, Rufzeichen oder Kennzeichen" maxlength="20" required aria-label="Flug">
        <input name="note" list="favNotes" placeholder="Person oder Reise, z. B. Anna nach New York" maxlength="40" aria-label="Person oder Reise">
        <datalist id="favNotes"></datalist>
        <label class="fav-date">Abflugtag (leer = jeder Tag) <input name="date" type="date"></label>
        <button class="btn" type="submit">Hinzufügen</button>
      </form>
      <div data-x="list"></div>
      <label class="opt"><input type="checkbox" id="onlyFav"><span>Nur Favoriten auf der Karte zeigen</span></label>
      ${server ? `<section data-x="hist"><h4>Vergangene Flüge</h4>
      <div class="range"><label>von <input type="date" id="histFrom"></label><label>bis <input type="date" id="histTo"></label></div>
      <div data-x="flights"></div></section>` : ''}
      <p class="muted small">${server ? 'Gespeichert auf dem Server, auf allen angemeldeten Geräten gleich. Gemerkte Flüge werden aufgezeichnet.' : 'Gespeichert in diesem Browser.'} Flüge werden weltweit gesucht, auch außerhalb des Kartenausschnitts.</p>`;
    const box = sheet.querySelector('[data-x=list]');
    const at = box.contains(document.activeElement) ? [...box.querySelectorAll('button')].indexOf(document.activeElement) : -1;
    box.innerHTML = settings.favorites.length ? `<ul class="favlist">${items}</ul>` : '<p class="muted small">Noch keine Favoriten. Flüge kannst du auch im Detail-Panel mit ☆ merken.</p>';
    if (at >= 0) box.querySelectorAll('button')[at]?.focus();
    sheet.querySelector('#favNotes').innerHTML = [...groups.keys()].filter(Boolean).map(n => `<option value="${esc(n)}">`).join('');
    renderHistory();
    sheet.querySelector('#onlyFav').checked = settings.filter.onlyFav;
  }

  const flightLine = x => `${x.from || x.to ? `${esc(x.from || '?')} → ${esc(x.to || '?')} · ` : ''}${time(x.start)}–${time(x.end)}`;
  function renderHistory() {
    const box = sheet.querySelector('[data-x=flights]');
    if (!box) return;
    const from = sheet.querySelector('#histFrom').value, to = sheet.querySelector('#histTo').value;
    const list = favState.flights.filter(x => (!from || x.date >= from) && (!to || x.date <= to));
    const html = list.length ? `<ul class="favlist">${list.map(x => `<li class="fav">
        <button type="button" class="main" data-flight="${esc(x.id)}"><span class="t1">${esc(x.label)} <small>${day(x.date)}${x.note ? ` · ${esc(x.note)}` : ''}</small></span><span class="t2">${x.over ? '' : '<span class="air">● läuft</span> · '}${flightLine(x)}</span></button>
        <button class="icon-btn sm" data-delflight="${esc(x.id)}" title="Löschen" aria-label="Aufzeichnung ${esc(x.label)} vom ${day(x.date)} löschen">✕</button></li>`).join('')}</ul>`
      : `<p class="muted small">${favState.flights.length ? 'Keine Flüge in diesem Zeitraum.' : 'Noch keine Aufzeichnungen. Sie entstehen, sobald ein gemerkter Flug in der Luft ist.'}</p>`;
    if (box.dataset.html !== html) { box.dataset.html = html; box.innerHTML = html; } // Fokus behalten, solange sich nichts ändert
  }

  /** aufgezeichneten Flug auf der Karte zeigen, bis das Fenster geschlossen wird */
  async function showFlight(id) {
    let x;
    try { x = await api(`/api/flights/${encodeURIComponent(id)}`); } catch (e) { app.toast(e.message || 'Aufzeichnung nicht ladbar'); return; }
    let prev = null;
    const line = x.pts.map(p => {
      const lon = prev === null ? p[1] : p[1] + Math.round((prev - p[1]) / 360) * 360; // über die Datumsgrenze hinweg
      prev = lon;
      return [p[0], lon];
    });
    app.select(null);
    if (window.innerWidth <= 720) toggle(false);
    map.closePopup();
    const track = L.polyline(line, { color: '#ffb547', weight: 3 }).addTo(map);
    map.fitBounds(track.getBounds().pad(0.2), { maxZoom: 10, animate: false }); // sonst verschiebt das Fenster die Karte mitten in der Bewegung
    L.popup({ autoClose: false, closeOnClick: false }).setLatLng(track.getBounds().getCenter())
      .setContent(`<div class="apop"><h3>${esc(x.label)}${x.note ? ` · ${esc(x.note)}` : ''}</h3>${day(x.date)} · ${flightLine(x)}<br>
        <span class="muted">${[x.reg, x.type, `max. ${app.fmt.alt(x.maxAltFt)}`, `${Math.round(x.km).toLocaleString('de-DE')} km aufgezeichnet`].filter(Boolean).map(esc).join(' · ')}</span></div>`)
      .on('remove', () => track.remove()).openOn(map);
  }

  function add(q, note = '', date = '') {
    q = q.trim().toUpperCase().replace(/\s+/g, ' ');
    if (norm(q).length < 2) return false;
    if (settings.favorites.some(f => norm(f.q) === norm(q) && (f.date || '') === date)) return false;
    settings.favorites.push({ q, note: note.trim(), date }); // auf den Server bringt ihn der nächste Abgleich
    save();
    refresh();
    onChange();
    return true;
  }
  async function remove(f) {
    if (server && f.synced) {
      try { take(await api(`/api/favorites?q=${encodeURIComponent(f.q)}&date=${f.date || ''}`, 'DELETE')); }
      catch { app.toast('Entfernen hat nicht geklappt. Bitte noch einmal versuchen.'); return false; }
    } else settings.favorites = settings.favorites.filter(x => x !== f);
    if (!settings.favorites.length && settings.filter.onlyFav) settings.filter.onlyFav = false;
    save();
    favState.ids = new Set(); // füllt der nächste Abgleich neu
    refresh();
    onChange();
    return true;
  }

  sheet.addEventListener('submit', e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    if (add(String(fd.get('q')), String(fd.get('note') || ''), String(fd.get('date') || ''))) { e.target.reset(); render(); e.target.elements.q.focus(); }
    else {
      e.target.elements.q.select();
      app.toast(norm(fd.get('q')).length < 2 ? 'Bitte mindestens zwei Buchstaben oder Ziffern eingeben' : 'Der Flug steht schon in den Favoriten');
    }
  });
  sheet.addEventListener('click', async e => {
    const show = e.target.closest('[data-flight]');
    if (show) { showFlight(show.dataset.flight); return; }
    const df = e.target.closest('[data-delflight]');
    if (df) {
      if (!confirm('Diese Aufzeichnung endgültig löschen?')) return;
      try { take(await api(`/api/flights/${encodeURIComponent(df.dataset.delflight)}`, 'DELETE')); render(); } catch (err) { app.toast(err.message || 'Löschen hat nicht geklappt'); }
      return;
    }
    const del = e.target.closest('[data-del]');
    if (del) {
      const f = settings.favorites[Number(del.dataset.del)];
      if (f.note && !confirm(`${f.q} (${f.note}) aus den Favoriten entfernen?`)) return;
      if (!await remove(f)) return;
      render();
      sheet.querySelector('[name=q]').focus();
      return;
    }
    const sh = e.target.closest('[data-share]');
    if (sh) { const f = settings.favorites[Number(sh.dataset.share)]; app.share(f.q, f.note ? `Flug ${f.q} (${f.note})` : `Flug ${f.q}`, sh); return; }
    const li = e.target.closest('li.fav');
    if (li?.dataset.i) {
      const f = settings.favorites[Number(li.dataset.i)];
      const { ac } = current(f);
      if (ac) { app.selectFromSearch(ac); if (window.innerWidth <= 720) toggle(false); }
      else if (flightOf(f)) showFlight(flightOf(f).id);
      else app.toast(`${f.q} ist gerade nicht in der Luft`);
    }
  });
  sheet.addEventListener('change', e => {
    if (e.target.id === 'onlyFav') { settings.filter.onlyFav = e.target.checked; save(); onChange(); }
    if (e.target.id === 'histFrom' || e.target.id === 'histTo') renderHistory();
  });

  const toggle = open => {
    sheet.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    if (open) { app.closeSheets?.('favs'); render(); sheet.focus(); }
  };
  btn.addEventListener('click', () => toggle(sheet.hidden));
  setInterval(() => { if (!sheet.hidden) render(); }, 5000);

  refresh();
  return {
    add, remove,
    /** gespeicherter Eintrag zu einem Flugzeug oder null */
    findFor(ac) {
      if (!ac) return null;
      const keys = [ac.callsign, ac.reg, ac.hex, ac.cn, app.details(ac)?.route?.callsignIata].filter(Boolean).map(norm);
      return settings.favorites.find(x => isDue(x) && (keys.includes(norm(x.q)) || (status.get(norm(x.q))?.ac?.id === ac.id))) || null;
    },
    /** liefert, ob das Menü offen war */
    close(focus) { const was = !sheet.hidden; toggle(false); if (was && focus) btn.focus(); return was; },
    refresh,
  };
}
