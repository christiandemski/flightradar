const form = document.getElementById('login');
const msg = document.getElementById('msg');

// Ziel nach dem Anmelden: nur Adressen auf diesem Server
function target() {
  try {
    const u = new URL(new URLSearchParams(location.search).get('next') || '/admin', location.origin);
    if (u.origin === location.origin) { u.hash = location.hash; return u.href; } // href statt pathname: "//fremd.de" wäre sonst eine fremde Adresse
  } catch { /* ungültige Adresse */ }
  return '/admin';
}

form.addEventListener('submit', async e => {
  e.preventDefault();
  const btn = form.querySelector('button');
  btn.disabled = true;
  msg.textContent = '';
  try {
    const r = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: form.password.value }) });
    if (r.ok) return location.replace(target());
    msg.textContent = (await r.json()).error;
    form.password.select();
  } catch {
    msg.textContent = 'Keine Verbindung zum Server.';
  }
  btn.disabled = false;
});
