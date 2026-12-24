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

async function call(token, method, url, body) {
  const r = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401) { const e = new Error('token'); e.code = 'token'; throw e; }
  if (r.status === 404 || r.status === 410) return null;
  if (!r.ok) { const e = new Error(`Agenda ${r.status} : ${(await r.text()).slice(0, 200)}`); e.code = 'api'; throw e; }
  return r.status === 204 ? {} : r.json();
}

const NO_REMINDERS = { useDefault: false, overrides: [] };
const noReminder = (ev) => ev && ev.reminders && ev.reminders.useDefault === false && !(ev.reminders.overrides || []).length;

// Envoie une journée ; renvoie le nombre d'événements écrits
export async function pushDay(token, day, rel) {
  let n = 0;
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
    let ev = await call(token, 'PUT', `${API}/${id}`, body);
    if (!ev) ev = await call(token, 'POST', API, { id, ...body });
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
