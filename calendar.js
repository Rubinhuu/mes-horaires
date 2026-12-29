// Création des événements de service dans Google Agenda (agenda principal du compte connecté).
// Une tranche = un événement : titre « 19 - 35 », lieu « CL / DJ », AUCUN rappel.
const API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const TZ = 'Europe/Zurich';

// Identifiant fixe par tranche : une journée réimportée met à jour ses événements au lieu d'en créer d'autres
const eventId = (date, pi) => `mh${date.replace(/-/g, '')}p${pi}`;

function localIso(date, min) {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(y, m - 1, d, 0, min);
  const p = (n) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}T${p(t.getHours())}:${p(t.getMinutes())}:00`;
}

// Une nouvelle tentative après une coupure réseau passagère
async function call(token, method, url, body) {
  try { return await call1(token, method, url, body); }
  catch (e) { if (e.code !== 'network') throw e; await new Promise((r) => setTimeout(r, 1500)); return call1(token, method, url, body); }
}
async function call1(token, method, url, body) {
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 20000);
  let r;
  try {
    const headers = { Authorization: `Bearer ${token}` };
    if (body) headers['Content-Type'] = 'application/json';
    r = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: ctrl.signal, cache: 'no-store' });
  } catch (err) {
    const e = new Error(`${method} ${url.split('/events')[1] || 'événement'} : ${err.name === 'AbortError' ? 'pas de réponse de Google' : err.message}`); e.code = 'network'; throw e;
  } finally { clearTimeout(timer); }
  if (r.status === 401) { const e = new Error('token'); e.code = 'token'; throw e; }
  if (r.status === 404 || r.status === 410) return null;
  if (!r.ok) { const e = new Error(`Agenda ${r.status} : ${(await r.text()).slice(0, 200)}`); e.code = 'api'; throw e; }
  return r.status === 204 ? {} : r.json();
}

const NO_REMINDERS = { useDefault: false, overrides: [] };
const noReminder = (ev) => ev && ev.reminders && ev.reminders.useDefault === false && !(ev.reminders.overrides || []).length;

// Titre d'une tranche, comme « 19 - 35 » ou « A - 7 »
const TRANCHE = /^\s*[A-Za-z0-9]{1,3}\s*-\s*\d{1,3}\s*$/;
const OURS = /^mh\d{8}p\d$/;

// Supprime les anciens événements de tranche de ce jour qui ne viennent pas de l'app (ex. créés depuis des captures)
async function removeOld(token, date) {
  const [y, m, d] = date.split('-').map(Number);
  const from = new Date(y, m - 1, d).toISOString(), to = new Date(y, m - 1, d + 1).toISOString();
  const list = await call(token, 'GET', `${API}?singleEvents=true&maxResults=50&timeMin=${encodeURIComponent(from)}&timeMax=${encodeURIComponent(to)}`);
  let removed = 0;
  for (const ev of list?.items || []) {
    const start = ev.start?.dateTime ? new Date(ev.start.dateTime) : null;
    if (!start || start < new Date(from) || start >= new Date(to)) continue; // seulement ceux qui commencent ce jour-là
    if (OURS.test(ev.id) || !TRANCHE.test(ev.summary || '')) continue;
    await call(token, 'DELETE', `${API}/${ev.id}`);
    removed++;
  }
  return removed;
}

// Retire de l'agenda les événements d'une journée supprimée dans l'app
export async function removeDay(token, date) {
  let n = 0;
  for (let pi = 0; pi < 4; pi++) {
    const ev = await call(token, 'GET', `${API}/${eventId(date, pi)}`);
    if (ev && ev.status !== 'cancelled') { await call(token, 'DELETE', `${API}/${eventId(date, pi)}`); n++; }
  }
  return n;
}

// Envoie une journée ; renvoie le nombre d'événements écrits
export async function pushDay(token, day, rel) {
  let n = 0;
  await removeOld(token, day.date);
  for (let pi = 0; pi < day.pieces.length; pi++) {
    const p = day.pieces[pi], id = eventId(day.date, pi);
    const body = {
      summary: p.voiture,
      location: `${rel(p.lieuDebut)} / ${rel(p.lieuFin)}`,
      start: { dateTime: localIso(day.date, p.debut), timeZone: TZ },
      end: { dateTime: localIso(day.date, p.fin), timeZone: TZ },
      reminders: NO_REMINDERS,
      status: 'confirmed'
    };
    // Mise à jour si l'événement existe déjà, sinon création (GET / PATCH / POST uniquement)
    const existing = await call(token, 'GET', `${API}/${id}`);
    if (existing) await call(token, 'PATCH', `${API}/${id}`, body);
    else await call(token, 'POST', API, { id, ...body });
    // Vérification : relecture de l'événement, et correction si un rappel y figure
    const check = await call(token, 'GET', `${API}/${id}`);
    if (!noReminder(check)) await call(token, 'PATCH', `${API}/${id}`, { reminders: NO_REMINDERS });
    n++;
  }
  // Tranches en trop d'une ancienne version de la journée
  for (let pi = day.pieces.length; pi < 4; pi++) {
    const old = await call(token, 'GET', `${API}/${eventId(day.date, pi)}`);
    if (old && old.status !== 'cancelled') await call(token, 'DELETE', `${API}/${eventId(day.date, pi)}`);
  }
  return n;
}
