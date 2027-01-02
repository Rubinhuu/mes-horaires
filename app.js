import { parseTimeCard, fmt } from './parser.js';
import { LINE_COLORS } from './colors.js';
import { RELEVES } from './releves.js';
import { initSync, signIn, signOut, markDirty, syncConfigured, syncUser, calToken, calTokenExp, dropToken } from './sync.js';
import { pushDay, removeDay } from './calendar.js';

// ---------- Données ----------
const KEY = 'mesHoraires.v1';
const BG_KEY = 'mesHoraires.bg';
// Valeurs reprises du calculateur Salaire et de l'app Pénibilité
const DEFAULT_SETTINGS = { trolleyLignes: '2,3,6,7,10,19',
  base: 6295.40, tNuit: 6.00, tRepas: 16.10, tSam: 62.70, tDim: 62.70,
  calOn: false,
  accSeuil: 23, accFixe: 387.25, accJour: 17.50, accDemi: 8.80, fidPct: '',
  avs: 5.3, ac: 1.1, mat: 0.032, laa: 0.563, lpp: 9.5, lppCoord: 51.2463,
  depots: [{ code: 'DE', debut: 14, fin: 12 }, { code: 'DJ', debut: '', fin: '' }, { code: 'DV', debut: '', fin: '' }],
  releves: { CVIN18: 'CL', JOCT08: 'JO' },
  soldeInit: 142, soldeDate: '2026-11-30'
};
let S = load();
let ui = { tab: 'jour', sel: null, month: null, open: {}, stops: {} };

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY)) || {};
    return { days: s.days || {}, real: s.real || {}, excl: s.excl || {}, acc: s.acc || {}, calPending: s.calPending || [], deleted: s.deleted || {}, calErr: s.calErr || '', calOk: s.calOk || '', bex: s.bex || {}, usages: s.usages || {}, upd: s.upd || {}, settings: { ...DEFAULT_SETTINGS, ...(s.settings || {}) } };
  } catch { return { days: {}, real: {}, excl: {}, acc: {}, calPending: [], bex: {}, usages: {}, upd: {}, settings: { ...DEFAULT_SETTINGS } }; }
}
function depotList() {
  const d = S.settings.depots;
  if (Array.isArray(d)) return d;
  // ancienne version : un seul champ texte + deux temps
  const list = String(d || '').split(/[\s,;]+/).filter(Boolean).map((code) => ({ code, debut: S.settings.exclDebut ?? '', fin: S.settings.exclFin ?? '' }));
  for (const code of ['DJ', 'DV']) if (!list.some((x) => x.code === code)) list.push({ code, debut: '', fin: '' });
  S.settings.depots = list;
  return S.settings.depots;
}
// Code Hastus du PDF (CVIN18) → abréviation du lieu de relève (CL)
const relMap = () => (S.settings.releves = S.settings.releves || { ...DEFAULT_SETTINGS.releves });
const rel = (code) => relMap()[code] || code;
const norm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Propose des abréviations de la liste officielle pour un arrêt du PDF
function suggest(nom, seg) {
  const n = norm(nom);
  if (!n) return [];
  let c = RELEVES.filter((r) => { const p = norm(r.p); return n.includes(p) || p.startsWith(n); });
  if (seg?.ligne) { const withLine = c.filter((r) => r.l.includes(seg.ligne)); if (withLine.length) c = withLine; }
  const route = norm([seg?.vers, ...(seg?.stops || []).map((x) => x.nom)].join(' '));
  return c.map((r) => ({ ...r, likely: r.dir.some((d) => route.includes(norm(d).split(' ')[0])) })).sort((a, b) => b.likely - a.likely);
}
const known = (code) => !!relMap()[code] || !!depotOf(code);
const depotOf = (code) => { const c = String(relMap()[code] || code || '').toUpperCase(); return depotList().find((d) => d.code.toUpperCase() === c) || null; };
// ---------- Agenda ----------
let calBusy = false, calBusySince = 0;
function queueCal(dates) {
  if (!S.settings.calOn) return;
  S.calPending = [...new Set([...(S.calPending || []), ...dates])].sort();
  save(); flushCal();
}
async function flushCal() {
  if (calBusy && Date.now() - calBusySince < 90000) return;
  if (!S.settings.calOn || !S.calPending.length) return;
  const token = calToken();
  if (!token) { render(); return; }
  calBusy = true; calBusySince = Date.now(); render();
  let n = 0, del = 0;
  try {
    while (S.calPending.length) {
      const date = S.calPending[0];
      if (S.days[date]) n += await pushDay(token, S.days[date], rel);
      else del += await removeDay(token, date);
      S.calPending.shift(); save();
    }
    if (n || del) toast([n ? `${n} événement(s) dans l\u2019agenda, sans rappel` : '', del ? `${del} retiré(s) de l\u2019agenda` : ''].filter(Boolean).join(' · '));
    S.calErr = ''; S.calOk = `${new Date().toLocaleString('fr-CH')} : ${n} événement(s) envoyé(s)`; save();
  } catch (e) {
    console.error(e);
    S.calErr = `${new Date().toLocaleString('fr-CH')} : ${e.code === 'token' ? 'accès agenda expiré' : e.message}`; save();
    if (e.code === 'token') { dropToken(); toast('Reconnecte-toi pour l\u2019agenda'); }
    else toast(e.message.includes('403') ? 'Agenda refusé : vérifie le réglage Google Cloud' : 'Agenda : ' + e.message);
  }
  calBusy = false; render();
}
function calBanner() {
  if (!S.settings.calOn || !S.calPending.length) return '';
  const busy = calBusy && Date.now() - calBusySince < 90000;
  return `<div class="card"><div class="help">${S.calPending.length} journée(s) en attente pour ton agenda.${busy ? ' Envoi en cours…' : calToken() ? '' : ' Google limite l\u2019accès à l\u2019agenda à environ 1 heure : le bouton le renouvelle puis envoie.'}</div>${busy ? '' : `<div class="acts" style="padding-top:0"><button class="btn accent" data-act="${calToken() ? 'calsend' : 'login'}">Envoyer à l\u2019agenda</button></div>`}${S.calErr ? `<div class="help" style="color:var(--accent)">Dernière erreur ${esc(S.calErr)}</div>` : ''}</div>`;
}
function touch(key) { S.upd[key] = Date.now(); markDirty(key, () => S); }
let syncState = '';
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); }
  catch { toast('Stockage plein : exporte une sauvegarde'); }
}

// ---------- Dates ----------
const JOURS = ['DIM', 'LUN', 'MAR', 'MER', 'JEU', 'VEN', 'SAM'];
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const MOIS_C = ['JANV.', 'FÉVR.', 'MARS', 'AVR.', 'MAI', 'JUIN', 'JUIL.', 'AOÛT', 'SEPT.', 'OCT.', 'NOV.', 'DÉC.'];
const d2s = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// Tranche ouverte par défaut seulement pendant qu'on y est (de la prise à 30 min après la fin)
const onNow = (day, pi) => { const p = day.pieces[pi], m = (Date.now() - s2d(day.date).getTime()) / 60000; return m >= p.priseDebut && m <= p.priseFin + 30; };
const s2d = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = s2d(s); d.setDate(d.getDate() + n); return d2s(d); };
const dur = (m) => `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;

function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(y, month - 1, day);
}
const holCache = {};
function holidays(y) {
  if (holCache[y]) return holCache[y];
  const e = easter(y), rel = (n) => { const d = new Date(e); d.setDate(d.getDate() + n); return d2s(d); };
  const sept = new Date(y, 8, 1); while (sept.getDay() !== 0) sept.setDate(sept.getDate() + 1); sept.setDate(sept.getDate() + 4);
  return (holCache[y] = {
    [`${y}-01-01`]: 'Nouvel An', [`${y}-05-01`]: 'Fête du Travail', [rel(-2)]: 'Vendredi saint', [rel(1)]: 'Lundi de Pâques', [rel(39)]: 'Ascension',
    [rel(50)]: 'Lundi de Pentecôte', [`${y}-08-01`]: 'Fête nationale', [d2s(sept)]: 'Jeûne genevois',
    [`${y}-12-25`]: 'Noël', [`${y}-12-31`]: 'Restauration genevoise'
  });
}
const holiday = (s) => holidays(Number(s.slice(0, 4)))[s] || null;
// Fériés payés comme dimanche : le 31 décembre n'est pas férié aux TPG
const payHoliday = (s) => { const h = holiday(s); return h && h !== 'Restauration genevoise' ? h : null; };
const num = (k) => Number(S.settings[k]) || 0;
const r05 = (v) => Math.round(v * 20) / 20;

// ---------- Calculs ----------
const sortedDates = () => Object.keys(S.days).sort();
const startOf = (day) => s2d(day.date).getTime() + day.priseDebut * 60000;
const endOf = (day) => s2d(day.date).getTime() + day.priseFin * 60000;
// Battements regroupés : un HLP court entre deux battements fait un seul battement (avant + après)
function battGroups(day, pi) {
  const p = day.pieces[pi], gs = [];
  p.battements.forEach((b, bi) => {
    const prev = gs[gs.length - 1], hlp = p.segments[b.apres];
    const join = b.apresHlp && prev && hlp && (hlp.fin - hlp.debut) <= 10 && p.battements[prev.bis[prev.bis.length - 1]].apres === b.apres - 1;
    if (join) { prev.bis.push(bi); prev.apres = b.apres; prev.lieu = b.lieu; prev.parts.push(b.pdf); }
    else gs.push({ bis: [bi], apres: b.apres, lieu: b.lieu, parts: [b.pdf], apresHlp: b.apresHlp });
  });
  for (const g of gs) {
    g.pdf = g.parts.reduce((a, x) => a + x, 0);
    g.key = g.bis.length > 1 ? `${pi}-g${g.bis[0]}` : `${pi}-${g.bis[0]}`;
    const v = S.real[day.date]?.[g.key];
    g.real = v === undefined || v === '' ? null : Number(v);
    g.val = g.real ?? g.bis.reduce((a, bi) => a + (realOf(day.date, pi, bi) ?? p.battements[bi].pdf), 0);
  }
  return gs;
}
const realOf = (date, pi, bi) => { const v = S.real[date]?.[`${pi}-${bi}`]; return v === undefined || v === '' ? null : Number(v); };

function overlap(a, b, c, d) { return Math.max(0, Math.min(b, d) - Math.max(a, c)); }

// Paie d'une journée (règles du calculateur Salaire)
function payOf(day) {
  // Règles de regles_tpg.py (calculateur Salaire), validées sur 1935 codes
  const ps = day.pieces;
  // NUIT : 20h-24h et 24h-30h ; le 00h-06h d'un service qui démarre le matin ne compte pas.
  // Somme des pièces (pause exclue), arrondi à l'heure supérieure.
  let nuit = 0;
  for (const p of ps) nuit += overlap(p.debut, p.fin, 1200, 1800);
  const nuitH = Math.ceil(nuit / 60);
  // REPAS : la journée complète doit couvrir le créneau (11h14-14h01 ou 18h29-21h16)
  // et la pause ne doit pas être prise dans ce créneau (moins de 30 min dedans).
  const deb = ps[0].debut, fin = Math.max(...ps.map((p) => p.fin));
  let repas = 0;
  for (const [a, b] of [[674, 841], [1109, 1276]]) {
    if (deb > a || fin < b) continue;
    let pause = 0;
    for (let i = 1; i < ps.length; i++) pause += overlap(ps[i - 1].fin, ps[i].debut, a, b);
    if (pause < 30) repas = 1;
  }
  // SAMEDI / DIMANCHE : préfixe du code de journée (6 = samedi, 7 = dimanche) ; férié = dimanche
  const code = String(day.id || ''), wd = s2d(day.date).getDay(), fer = payHoliday(day.date);
  const byCode = /^\d/.test(code);
  const dim = fer || (byCode ? code[0] === '7' : wd === 0) ? 1 : 0;
  const sam = !dim && (byCode ? code[0] === '6' : wd === 6) ? 1 : 0;
  let travail = 0;
  for (const p of ps) travail += p.priseFin - p.priseDebut;
  return { travail, nuit, nuitH, repas, sam, dim };
}

// Lignes roulées dans une pièce
const linesOf = (p) => [...new Set(p.segments.map((sg) => sg.ligne).filter(Boolean))];
// Ligne principale d'une pièce (FAQ BEX) : choix manuel, sinon la ligne roulée le plus longtemps (voyages, sans HLP)
function mainLine(p, date, pi) {
  const fix = date !== undefined ? S.excl[date]?.['l' + pi] : undefined;
  if (fix) return fix === '-' ? null : fix;
  const t = {};
  for (const sg of p.segments) if (sg.ligne && !sg.hlp) t[sg.ligne] = (t[sg.ligne] || 0) + (sg.fin - sg.debut);
  return Object.keys(t).sort((a, b) => t[b] - t[a])[0] || null;
}

function exclOf(day, pi) {
  const v = S.excl[day.date]?.[pi];
  if (v !== undefined && v !== '') return Number(v);
  const p = day.pieces[pi];
  let x = 0;
  const a = depotOf(p.lieuDebut), b = depotOf(p.lieuFin);
  if (a) x += Number(a.debut) || 0; // sortie du dépôt
  if (b) x += Number(b.fin) || 0;   // rentrée au dépôt (rien si la tranche finit en ligne)
  return x;
}

// Pénibilité d'une journée (règles de l'app Pénibilité, roulement fixe)
function penOf(day) {
  // Valeurs de l'avenant du 25.06.2026, applicables dès le 01.01.2027
  const V = day.date >= '2027-01-01' ? { cb2: 10, bat: 7, lig: 3 } : { cb2: 8, bat: 6, lig: 5 };
  const items = [], ps = day.pieces;
  const pieces = ps.map((p, pi) => {
    const excl = exclOf(day, pi);
    const cb = p.fin - p.debut - excl;
    const min = cb > 255 ? V.cb2 : cb > 240 ? 4 : 0;
    if (min) items.push({ id: 'cb' + pi, k: 'cb', label: `Tranche ${pi + 1} : conduite + battement ${dur(cb)}`, min });
    const battPdf = p.battements.reduce((a, b) => a + b.pdf, 0);
    const battReal = battGroups(day, pi).reduce((a, g) => a + g.val, 0);
    return { cb, excl, battPdf, battReal, ligne: mainLine(p, day.date, pi), auto: mainLine(p) };
  });
  const fin = Math.max(...ps.map((p) => p.fin));
  if (fin > 1620) items.push({ id: 'noc', k: 'noc', label: `Fin après 27h00 (${fmt(fin)})`, min: 10 });
  const prev = S.days[addDays(day.date, -1)];
  let repos = null;
  if (prev) {
    repos = 1440 + ps[0].debut - Math.max(...prev.pieces.map((p) => p.fin));
    if (repos < 720) items.push({ id: 'rep', k: 'rep', label: `Repos ${dur(repos)} depuis la veille (< 12h)`, min: 10 });
  }
  let petits = 0;
  ps.forEach((p, pi) => battGroups(day, pi).forEach((g) => { if (g.val < 5) petits++; }));
  if (petits > 2) items.push({ id: 'bat', k: 'bat', label: `${petits} battements sous 5 min`, min: V.bat });
  const cnt = {};
  pieces.forEach((x) => { if (x.ligne) cnt[x.ligne] = (cnt[x.ligne] || 0) + 1; });
  const dup = Object.keys(cnt).filter((l) => cnt[l] > 1);
  if (dup.length) items.push({ id: 'lig', k: 'lig', label: `Deux tranches sur la ligne ${dup.join(', ')}`, min: V.lig });
  const off = S.excl[day.date]?.off || [];
  const all = items.map((x) => ({ ...x, off: off.includes(x.id) }));
  const kept = all.filter((x) => !x.off);
  return { pieces, items: kept, all, total: kept.reduce((a, x) => a + x.min, 0), petits, repos };
}

function nextDay() {
  const now = Date.now();
  return sortedDates().find((d) => endOf(S.days[d]) > now) || sortedDates().slice(-1)[0] || null;
}

// ---------- Affichage ----------
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function chip(ligne) {
  if (!ligne) return '<span class="chip" style="background:#3A4350;color:#E8ECF1">HLP</span>';
  const c = LINE_COLORS[ligne] || ['#E9510E', '#FFFFFF'];
  return `<span class="chip" style="background:${c[0]};color:${c[1]}">${esc(ligne)}</span>`;
}
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 2600); }

function render() {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === ui.tab));
  const v = $('#view');
  if (ui.tab === 'jour') v.innerHTML = viewJour();
  if (ui.tab === 'mois') v.innerHTML = viewMois();
  if (ui.tab === 'paie') v.innerHTML = viewPaie();
  if (ui.tab === 'pen') v.innerHTML = viewPen();
  if (ui.tab === 'reglages') v.innerHTML = viewReglages();
  if (ui.tab === 'stats') v.innerHTML = viewStats();
}

function emptyView(text) {
  return `<div class="empty">${text}<br><button class="btn accent" data-act="import">Importer un PDF</button></div>`;
}

function countdown(day) {
  const now = Date.now(), s = startOf(day), e = endOf(day);
  if (now >= e) return 'terminée';
  if (now >= s) return `en service · fin dans ${dur(Math.round((e - now) / 60000))}`;
  const m = Math.round((s - now) / 60000), j = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  return j ? `dans ${j} j ${h} h` : `dans ${dur(m)}`;
}

function viewJour() {
  if (!ui.sel || !S.days[ui.sel]) ui.sel = nextDay();
  if (!ui.sel) return emptyView('Aucune journée pour l\u2019instant.<br>Importe le PDF de ta carte d\u2019agent.');
  const day = S.days[ui.sel], dt = s2d(day.date), hol = holiday(day.date);
  const bg = localStorage.getItem(BG_KEY);
  const span = day.priseFin - day.priseDebut, pct = (m) => (m / span) * 100;

  // Frise
  let bar = '', cur = day.priseDebut;
  for (const p of day.pieces) {
    if (p.priseDebut > cur) bar += `<div style="width:${pct(p.priseDebut - cur)}%;background:#2E7D5B"></div>`;
    if (p.debut > p.priseDebut) bar += `<div style="width:${pct(p.debut - p.priseDebut)}%;background:#3A4350"></div>`;
    for (let i = 0; i < p.segments.length; i++) {
      const sg = p.segments[i], prev = i ? p.segments[i - 1].fin : p.debut;
      if (sg.debut > prev) bar += `<div style="width:${pct(sg.debut - prev)}%;background:#1C222B"></div>`;
      const c = sg.ligne ? (LINE_COLORS[sg.ligne]?.[0] || '#E9510E') : '#3A4350';
      bar += `<div style="width:${pct(sg.fin - sg.debut)}%;background:${c}"></div>`;
    }
    const lastEnd = p.segments.length ? p.segments[p.segments.length - 1].fin : p.debut;
    if (p.priseFin > lastEnd) bar += `<div style="width:${pct(p.priseFin - lastEnd)}%;background:#3A4350"></div>`;
    cur = p.priseFin;
  }

  const pen = penOf(day);
  const dates = sortedDates(), idx = dates.indexOf(day.date);
  let html = calBanner() + `<section class="hero">${bg ? `<div class="bgimg" style="background-image:url('${bg}')"></div><div class="shade"></div>` : ''}<div class="in">
    <div class="top"><span>${JOURS[dt.getDay()]} ${dt.getDate()} ${MOIS_C[dt.getMonth()]} · ${esc(day.type)}${hol ? ' · FÉRIÉ' : ''}</span><span class="count">${countdown(day)}</span></div>
    <div class="big"><div class="t">${fmt(day.priseDebut)}</div><div class="sub">prise à ${esc(rel(day.pieces[0].lieuDebut))}<br>fin ${fmt(day.priseFin)} · ${dur(day.travail)} de travail</div></div>
    <div><div class="bar" aria-hidden="true">${bar}</div><div class="barlbl"><span>${fmt(day.priseDebut)}</span>${day.coupure ? `<span>coupure ${fmt(day.coupure.debut)}–${fmt(day.coupure.fin)}</span>` : ''}<span>${fmt(day.priseFin)}</span></div></div>
  </div></section>
  <div class="daynav"><button class="btn ghost" data-act="prev" ${idx <= 0 ? 'disabled' : ''}>‹ Jour</button><button class="btn accent" data-act="import">+ Importer PDF</button>${day.pdf ? `<button class="btn ghost pdfbtn" data-act="pdfview" data-date="${day.date}" aria-label="Voir le PDF d'origine">PDF</button>` : ''}<button class="btn ghost" data-act="next" ${idx >= dates.length - 1 ? 'disabled' : ''}>Jour ›</button></div>`;

  const unknown = [];
  day.pieces.forEach((p) => {
    if (!known(p.lieuDebut)) unknown.push([p.lieuDebut, p.segments[0]?.de || '', p.segments[0]]);
    if (!known(p.lieuFin)) { const last = p.segments[p.segments.length - 1]; unknown.push([p.lieuFin, last?.vers || '', null]); }
  });
  const seen = new Set();
  for (const [code, nom, seg] of unknown) {
    if (seen.has(code)) continue; seen.add(code);
    const sug = suggest(nom, seg);
    html += `<div class="card">${sug.length ? `<div class="help">${esc(code)} = ${esc(nom)}${seg?.ligne ? `, ligne ${esc(seg.ligne)} vers ${esc(seg.vers)}` : ''}. Choisis :</div><div class="acts" style="padding-top:0">${sug.map((r) => `<button class="btn ${r.likely ? 'accent' : 'ghost'}" data-act="relpick" data-code="${esc(code)}" data-v="${esc(r.c)}" style="text-align:left;line-height:1.2;padding:8px 12px"><b>${esc(r.c)}</b> <small style="font-weight:500">${esc(r.d.replace(/^[^(]*\(/, '(').replace(/\)$/, ')'))}</small></button>`).join('')}</div>` : ''}<div class="field"><label for="r-${esc(code)}">Lieu inconnu <b>${esc(code)}</b>${nom ? ` · ${esc(nom)}` : ''}<br><small style="color:var(--muted)">Ou tape l\u2019abréviation</small></label><input id="r-${esc(code)}" data-act="rel" data-code="${esc(code)}" autocapitalize="characters" style="width:80px;text-align:center"></div></div>`;
  }

  day.pieces.forEach((p, pi) => {
    const key = `${day.date}-${pi}`;
    const open = ui.open[key] ?? onNow(day, pi);
    const pp = pen.pieces[pi];
    const battTxt = pp && pp.battReal !== pp.battPdf ? `battements ${pp.battReal} min (PDF ${pp.battPdf})` : `battements ${pp ? pp.battPdf : 0} min`;
    html += `<div class="card"><button class="tr-head" data-act="toggle" data-k="${key}" aria-expanded="${open}">
      <div class="row" style="width:100%"><span class="lbl">TRANCHE ${pi + 1} · prise ${fmt(p.priseDebut)} ${esc(rel(p.lieuDebut))}</span><span class="voit">${esc(p.voiture)}</span></div>
      <div class="hours">${fmt(p.debut)} → ${fmt(p.priseFin)}</div>
      <div class="route">${esc(p.segments[0]?.de || '')} → ${esc(p.segments[p.segments.length - 1]?.vers || p.lieuFin)}</div>
      <div class="row" style="width:100%"><div class="chips">${p.lignes.map(chip).join('')}</div><span class="battsum">${battTxt} · ${open ? 'masquer' : 'détail'}</span></div>
    </button>`;
    const accOn = !!S.acc[day.date]?.[pi];
    html += `<div class="acts" style="padding:0 14px 12px;flex-wrap:nowrap;align-items:center;gap:8px"><button class="btn ${accOn ? 'accent' : 'ghost'}" data-act="acc" data-date="${day.date}" data-k="${pi}" aria-pressed="${accOn}">${accOn ? '✓ ' : ''}Accompagnement</button><span style="flex:1"></span><label for="veh-${key}" style="color:var(--muted);font-size:14px;align-self:center">Véhicule</label><input id="veh-${key}" inputmode="numeric" placeholder="n°" value="${esc(S.excl[day.date]?.['v' + pi] ?? '')}" data-act="veh" data-date="${day.date}" data-k="${pi}" style="width:72px;flex:none;height:44px;border-radius:10px;border:1px solid #2A323D;background:var(--bg);color:var(--text);font:700 17px system-ui;text-align:center"></div>`;
    if (open) {
      html += '<div class="detail">';
      const notes = new Set();
      const groups = battGroups(day, pi);
      p.segments.forEach((sg, si) => {
        const sk = `${key}-${si}`;
        sg.stops.forEach((st) => st.note && [...st.note].forEach((n) => notes.add(n)));
        html += `<button class="seg" data-act="stops" data-k="${sk}" aria-expanded="${!!ui.stops[sk]}">${chip(sg.ligne)}<span class="pl">${sg.hlp ? 'Sans voyageurs · ' : ''}${esc(sg.de)} → ${esc(sg.vers)}</span><span class="tm">${fmt(sg.debut)}–${fmt(sg.fin)}</span></button>`;
        if (ui.stops[sk]) {
          html += `<div class="stops">${sg.stops.map((st) => `<div><span>${esc(st.nom)}${st.note ? ` <span class="n">(${esc(st.note)})</span>` : ''}</span><span>${fmt(st.heure)}</span></div>`).join('')}<div><span>Course ${esc(sg.course)}</span><span></span></div></div>`;
        }
        groups.forEach((g) => {
          if (g.apres !== si) return;
          const many = g.bis.length > 1, r = many ? g.real : realOf(day.date, pi, g.bis[0]), id = `b-${day.date}-${g.key}`, ph = many ? g.val : g.pdf;
          html += `<div class="batt"><div class="txt">Battement · ${esc(g.lieu)}${many ? ' (avec HLP)' : g.apresHlp ? ' (après HLP)' : ''}<br><b>PDF ${many ? g.parts.join(' + ') + ' = ' : ''}${g.pdf} min</b></div>
            <label for="${id}">réel</label><input id="${id}" type="number" inputmode="numeric" min="0" placeholder="${ph}" value="${r ?? ''}" class="${r !== null && r !== g.pdf ? 'chg' : ''}" data-act="real" data-date="${day.date}" data-k="${g.key}"></div>`;
        });
      });
      html += `<div class="batt"><div class="txt">Conduite + battement · ${dur(pen.pieces[pi].cb)}<br><b>${fmt(p.debut)}–${fmt(p.fin)}, moins les minutes à exclure</b></div><label for="x-${key}">exclure</label><input id="x-${key}" type="number" inputmode="numeric" min="0" placeholder="${pen.pieces[pi].excl}" value="${esc(S.excl[day.date]?.[pi] ?? '')}" data-act="excl" data-date="${day.date}" data-k="${pi}"></div>`;
      if (p.rentreeDepot && depotOf(p.lieuFin)) html += `<div class="seg" style="cursor:default">${'<span class="chip" style="background:#3A4350;color:#E8ECF1">DÉP</span>'}<span class="pl">Rentrée dépôt ${esc(rel(p.lieuFin))}</span><span class="tm">${fmt(p.rentreeDepot.debut)}–${fmt(p.rentreeDepot.fin)}</span></div>`;
      const nt = [...notes].filter((n) => day.notes[n]).map((n) => `<b>${esc(n)}</b> ${esc(day.notes[n])}`);
      if (nt.length) html += `<div class="note">${nt.join('<br>')}</div>`;
      html += '</div>';
    }
    html += '</div>';
    if (day.coupure && day.coupure.debut >= p.priseFin && day.pieces[pi + 1] && day.coupure.fin <= day.pieces[pi + 1].priseDebut) {
      html += `<div class="pause"><span>Coupure ${esc(day.coupure.label)}</span><b>${fmt(day.coupure.debut)} – ${fmt(day.coupure.fin)} · ${dur(day.coupure.fin - day.coupure.debut)}</b></div>`;
    }
  });

  html += `<div class="card"><div class="pen"><div><div class="lbl">PÉNIBILITÉ DU JOUR</div><div class="route">${pen.petits} battement(s) sous 5 min${pen.repos !== null ? ` · repos ${dur(pen.repos)}` : ''}</div></div><div class="v">${pen.total} min</div></div>
    <div class="lines">${pen.all.map((x) => `<div class="l"${x.off ? ' style="opacity:.55"' : ''}><span${x.off ? ' style="text-decoration:line-through"' : ''}>${esc(x.label)}</span><span style="display:flex;gap:10px;align-items:center"><span>+${x.off ? 0 : x.min}</span><button class="btn ghost" style="height:32px;padding:0 10px;font-size:13px" data-act="penoff" data-date="${day.date}" data-id="${x.id}">${x.off ? 'Compter' : 'Ignorer'}</button></span></div>`).join('') || '<div class="help">Aucun facteur ce jour-là.</div>'}</div>
    ${day.pieces.length > 1 ? `<div class="lines">${day.pieces.map((p, pi) => { const ls = linesOf(p), cur = S.excl[day.date]?.['l' + pi] || ''; return `<div class="l"><label for="pl-${pi}">Ligne principale tranche ${pi + 1}</label><select id="pl-${pi}" data-act="penline" data-date="${day.date}" data-k="${pi}" style="height:36px;border-radius:8px;border:1px solid #2A323D;background:var(--bg);color:var(--text);font:600 14px system-ui;padding:0 6px"><option value="">Auto (${esc(pen.pieces[pi].auto || '—')})</option>${ls.map((l) => `<option value="${esc(l)}"${cur === l ? ' selected' : ''}>${esc(l)}</option>`).join('')}<option value="-"${cur === '-' ? ' selected' : ''}>Aucune</option></select></div>`; }).join('')}</div>` : ''}</div>`;
  html += `<div class="acts" style="justify-content:center;padding:18px 0 4px"><button class="btn ghost" data-act="delday" data-date="${day.date}">Supprimer cette journée</button></div><div class="help" style="text-align:center;padding-top:0">Par exemple après un échange avec un collègue.</div>`;
  return html;
}

function monthDays(ym) { return sortedDates().filter((d) => d.startsWith(ym)).map((d) => S.days[d]); }
function curMonth() {
  if (ui.month) return ui.month;
  const n = nextDay();
  return (ui.month = n ? n.slice(0, 7) : d2s(new Date()).slice(0, 7));
}
function shiftMonth(ym, n) { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return d2s(d).slice(0, 7); }
function monthTitle(ym) { const [y, m] = ym.split('-').map(Number); return `${MOIS[m - 1][0].toUpperCase() + MOIS[m - 1].slice(1)} ${y}`; }

function done(d) { return endOf(d) <= Date.now(); }

function viewMois() {
  const ym = curMonth(), days = monthDays(ym), [y, m] = ym.split('-').map(Number);
  const pay = days.reduce((a, d) => { const p = payOf(d); a.travail += p.travail; a.nuit += p.nuit; return a; }, { travail: 0, nuit: 0 });
  const first = new Date(y, m - 1, 1), n = new Date(y, m, 0).getDate(), today = d2s(new Date());
  let cal = ['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((x) => `<div class="h">${x}</div>`).join('');
  cal += '<div></div>'.repeat((first.getDay() + 6) % 7);
  for (let i = 1; i <= n; i++) {
    const ds = `${ym}-${String(i).padStart(2, '0')}`, d = S.days[ds];
    const rep = !d && (S.settings.repos || []).includes(ds);
    const cls = [d ? (done(d) ? 'w ok' : 'w') : rep ? 'rp' : '', holiday(ds) ? 'f' : '', ds === today ? 'today' : ''].join(' ');
    cal += `<button class="${cls}" ${d ? `data-act="open" data-date="${ds}"` : `data-act="repos" data-date="${ds}"`} aria-label="${i}${d ? ' : ' + fmt(d.priseDebut) + (done(d) ? ', effectuée' : '') : rep ? ', repos' : ', vide, toucher pour mettre en repos'}${holiday(ds) ? ', férié' : ''}">${i}${d ? `<small>${fmt(d.priseDebut)}</small>` : rep ? '<small>repos</small>' : ''}</button>`;
  }
  let html = `<div class="row" style="padding:20px 0 12px"><div class="h1">${monthTitle(ym)}</div><div style="display:flex;gap:8px"><button class="btn" data-act="mprev" aria-label="Mois précédent">‹</button><button class="btn" data-act="mnext" aria-label="Mois suivant">›</button></div></div>
  <div class="grid3"><div class="stat"><div class="k">JOURNÉES</div><div class="v">${days.length}</div></div><div class="stat"><div class="k">TRAVAIL</div><div class="v">${dur(pay.travail)}</div></div><div class="stat"><div class="k">20H–6H</div><div class="v">${dur(pay.nuit)}</div></div></div>
  <div class="card"><div class="cal">${cal}</div><div class="help" style="padding:0 14px 12px"><span style="color:#4ADE80">■</span> effectuée · <span style="color:var(--accent)">■</span> à venir · <span style="color:#60A5FA">■</span> repos. Touche un jour vide pour le mettre en repos, touche-le à nouveau pour l'enlever.</div></div>`;
  html += `<div class="sec">JOURNÉES</div><div class="card list">`;
  html += days.length ? days.map((d) => {
    const dt = s2d(d.date), hol = holiday(d.date);
    return `<button class="it" data-act="open" data-date="${d.date}"><div class="d"><small>${JOURS[dt.getDay()]}</small><b>${dt.getDate()}</b></div><div class="m">${fmt(d.priseDebut)} → ${fmt(d.priseFin)} · ${esc(d.type)}<small>${dur(d.travail)}${hol ? ' · ' + hol : ''}${done(d) ? '' : ' · à venir'}</small></div><div class="chips" style="justify-content:flex-end">${[...new Set(d.pieces.flatMap((p) => p.lignes))].map(chip).join('')}</div></button>`;
  }).join('') : `<div class="help">Aucune journée importée pour ce mois.</div>`;
  return html + '</div>';
}

// ---------- Pénibilité : mois, BEX et compteur ----------
const FACT = { cb: 'Conduite + battement', noc: 'Fin après 27h', rep: 'Repos < 12h', bat: 'Battements < 5 min', lig: 'Deux tranches même ligne' };
const penMonth = (ym) => monthDays(ym).filter((d) => done(d) && d.date > S.settings.soldeDate).reduce((a, d) => a + penOf(d).total, 0);
function compteur() {
  const since = S.settings.soldeDate;
  const months = [...new Set(sortedDates().filter((d) => d > since && done(S.days[d])).map((d) => d.slice(0, 7)).concat(Object.keys(S.bex).filter((m) => m > since.slice(0, 7))))];
  const used = Object.values(S.usages).filter((u) => u.date > since).reduce((a, u) => a + (Number(u.min) || 0), 0);
  const init = num('soldeInit');
  const mine = init + months.reduce((a, m) => a + penMonth(m), 0) - used;
  const bex = init + months.reduce((a, m) => a + (S.bex[m] !== undefined && S.bex[m] !== '' ? Number(S.bex[m]) : penMonth(m)), 0) - used;
  return { mine, bex, used };
}
// Statistiques : tranches déjà faites sur la période
const listOf = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
// Type de journée : numéro de journée (4 derniers chiffres, sans préfixe 5, 6M, 7N…) 1000–1999 trolley, 2000–3999 bus ;
// sinon (réserve 1R8xx, autre numéro) : la majorité de la conduite sur les lignes trolleybus
function dayKind(day, dT, dA) {
  const m = /(\d{4})$/.exec(String(day.id || '').trim()), n = m ? Number(m[1]) : 0;
  if (n >= 1000 && n <= 1999) return 'T';
  if (n >= 2000 && n <= 3999) return 'B';
  return dT * 2 > dA ? 'T' : 'B';
}
function viewStats() {
  const per = ui.statP || 'mois', now = new Date(), ym = ui.statM || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`, y = String(now.getFullYear());
  const lig = {}, veh = {};
  let n = 0, tro = 0, tot = 0, nj = 0, jt = 0, parLigne = 0, hlpTot = 0, batTot = 0, batN = 0; let batMax = null; const TL = listOf(S.settings.trolleyLignes);
  for (const date of sortedDates()) {
    if (per === 'mois' && date.slice(0, 7) !== ym) continue;
    if (per === 'annee' && date.slice(0, 4) !== y) continue;
    const day = S.days[date], t0 = s2d(date).getTime();
    let dT = 0, dA = 0, dH = 0, done = false;
    day.pieces.forEach((p, pi) => {
      if (t0 + p.priseFin * 60000 > Date.now()) return;
      n++; done = true;
      for (const sg of p.segments) { if (sg.hlp) { dH += sg.fin - sg.debut; hlpTot += sg.fin - sg.debut; } else if (sg.ligne) { dA += sg.fin - sg.debut; if (TL.includes(sg.ligne)) dT += sg.fin - sg.debut; } }
      for (const sg of p.segments) if (sg.ligne && !sg.hlp) { const o = lig[sg.ligne] = lig[sg.ligne] || { min: 0, c: 0 }; o.min += sg.fin - sg.debut; o.c++; }
      const v = S.excl[date]?.['v' + pi]; if (v) veh[v] = (veh[v] || 0) + 1;
      for (const g of battGroups(day, pi)) {
        batTot += g.val; batN++;
        if (!batMax || g.val > batMax.val) {
          let k = p.battements[g.bis[0]].apres; while (k > 0 && p.segments[k].hlp) k--;
          batMax = { val: g.val, lieu: g.lieu, ligne: p.segments[k]?.hlp ? null : p.segments[k]?.ligne, date };
        }
      }
    });
    if (done) { const k = dayKind(day, dT, dA); nj++; tot += dA + dH; if (k === 'T') { jt++; tro += dA + dH; } if (!/(\d{4})$/.test(String(day.id || '').trim()) || !/^[123]/.test(String(day.id).trim().slice(-4))) parLigne++; }
  }
  const chipsP = [['mois', 'Mois'], ['annee', 'Cette année'], ['tout', 'Tout']].map(([k, t]) => `<button class="btn ${per === k ? 'accent' : 'ghost'}" data-act="statp" data-k="${k}">${t}</button>`).join('');
  let html = `<div class="sec">STATISTIQUES</div><div class="acts" style="padding:0 0 4px">${chipsP}</div>${per === 'mois' ? `<div class="row" style="padding:4px 0 8px"><button class="btn" data-act="statm" data-k="-1" aria-label="Mois précédent">‹</button><div class="h1" style="font-size:20px">${monthTitle(ym)}</div><button class="btn" data-act="statm" data-k="1" aria-label="Mois suivant">›</button></div>` : ''}`;
  if (!n) return html + '<div class="card"><div class="help" style="padding:14px">Aucune tranche terminée sur cette période.</div></div>';
  const pct = nj ? Math.round((jt / nj) * 100) : 0, pctH = tot ? Math.round((tro / tot) * 100) : 0;
  html += `<div class="card"><div class="pen"><div><div class="lbl">BUS / TROLLEYBUS</div><div class="route">journées · ${nj} journée${nj > 1 ? 's' : ''}${parLigne ? ` · ${parLigne} classée${parLigne > 1 ? 's' : ''} par les lignes` : ''}</div></div><div class="v">${pct}%</div></div>
    <div style="margin:4px 14px 14px;height:14px;border-radius:7px;background:#3A4350;overflow:hidden;display:flex"><div style="width:${pct}%;background:var(--accent)"></div></div>
    <div class="lines"><div class="l"><span>Journées trolleybus</span><span>${jt} · ${pct}%</span></div><div class="l"><span>Journées bus</span><span>${nj - jt} · ${100 - pct}%</span></div></div>
    <div class="lbl" style="padding:14px 14px 4px">HEURES DE CONDUITE · HLP COMPRIS</div>
    <div class="lines"><div class="l"><span>Trolleybus</span><span>${dur(tro)} · ${pctH}%</span></div><div class="l"><span>Bus</span><span>${dur(tot - tro)} · ${100 - pctH}%</span></div></div></div>`;
  const L = Object.entries(lig).sort((a, b) => b[1].min - a[1].min), max = L[0]?.[1].min || 1;
  html += `<div class="sec">LIGNES RÉALISÉES</div><div class="card">${L.map(([l, o], i) => `<div class="l" style="display:flex;align-items:center;gap:10px;padding:8px 14px;border-bottom:1px solid var(--line)"><span style="width:22px;color:var(--muted);font-weight:700">${i + 1}</span>${chip(l)}<div style="flex:1;height:8px;border-radius:4px;background:#2A323D;overflow:hidden"><div style="width:${Math.round((o.min / max) * 100)}%;height:100%;background:var(--soft)"></div></div><span style="width:108px;text-align:right;font-size:14px"><b>${dur(o.min)}</b> · ${o.c} c.</span></div>`).join('')}${hlpTot ? `<div class="l" style="display:flex;align-items:center;gap:10px;padding:8px 14px"><span style="width:22px"></span>${chip(null)}<span style="flex:1;color:var(--muted);font-size:14px">sans voyageurs</span><span style="width:108px;text-align:right;font-size:14px"><b>${dur(hlpTot)}</b></span></div>` : ''}</div>`;
  if (batN) {
    const dm = batMax ? s2d(batMax.date) : null;
    html += `<div class="sec">BATTEMENTS</div><div class="card lines"><div class="l"><span>Temps cumulé</span><span><b>${dur(batTot)}</b></span></div><div class="l"><span>Nombre · moyenne</span><span>${batN} · ${Math.round(batTot / batN)} min</span></div>${batMax ? `<div class="l" style="align-items:center"><span>Le plus long<br><small style="color:var(--muted)">${esc(batMax.lieu)} · ${JOURS[dm.getDay()]} ${dm.getDate()}.${dm.getMonth() + 1}</small></span><span style="display:flex;gap:8px;align-items:center">${batMax.ligne ? chip(batMax.ligne) : ''}<b>${batMax.val} min</b></span></div>` : ''}</div>`;
  }
  const V = Object.entries(veh).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  html += `<div class="sec">VÉHICULES UTILISÉS · ${V.length}</div><div class="card lines">${V.map(([v, c], i) => `<div class="l"><span>${i + 1}. n° ${esc(v)}</span><span>${c} tranche${c > 1 ? 's' : ''}</span></div>`).join('') || '<div class="help" style="padding:12px 14px">Aucun numéro de véhicule noté. Ajoute-le dans chaque tranche de la Journée.</div>'}</div>`;
  return html;
}

function viewPen() {
  const ym = curMonth(), [y, m] = ym.split('-').map(Number);
  const days = monthDays(ym).filter(done);
  const tot = penMonth(ym);
  const fact = {};
  for (const d of days) if (d.date > S.settings.soldeDate) for (const it of penOf(d).items) { const k = FACT[it.k]; fact[k] = (fact[k] || 0) + it.min; }
  const bex = S.bex[ym];
  let ecart = '<div class="help">Saisis le chiffre du mail du BEX pour comparer.</div>';
  if (bex !== undefined && bex !== '') {
    const d = tot - Number(bex), tol = Math.round(tot * 0.05);
    ecart = `<div class="help">${d === 0 ? 'Identique au BEX.' : `Écart ${d > 0 ? '+' : ''}${d} min (${d > 0 ? 'il te manque' : 'tu as en plus'} ${Math.abs(d)}). ${Math.abs(d) > tol ? `<b style="color:var(--accent)">Hors tolérance de 5 % (${tol} min) : à réclamer au BEX.</b>` : `Dans la tolérance de 5 % (${tol} min).`}`}</div>`;
  }
  const c = compteur();
  const peut = [['Congé (dès 4h01 cumulées)', 241], ['Jour de congé de compensation', 482], ['Prime financière (min. 200)', 200]]
    .map(([t, n]) => `<div class="l"><span>${t}</span><span style="color:${c.bex >= n ? 'var(--pauseText)' : 'var(--muted)'}">${c.bex >= n ? 'oui' : 'encore ' + (n - c.bex)}</span></div>`).join('')
    + `<div class="l"><span>Valeur en prime si tout converti</span><span>${c.bex >= 200 ? 'CHF ' + c.bex + '.–' : '—'}</span></div>`;
  const us = Object.entries(S.usages).sort((a, b) => b[1].date.localeCompare(a[1].date));
  return `<div class="row" style="padding:20px 0 12px"><div class="h1">Pénibilité</div></div>
  <div class="grid2"><div class="stat"><div class="k">SOLDE SELON LE BEX</div><div class="v acc">${c.bex} min</div><div class="s">chiffre BEX quand saisi, sinon mon calcul</div></div><div class="stat"><div class="k">SOLDE SELON MON CALCUL</div><div class="v">${c.mine} min</div><div class="s">depuis le ${s2d(S.settings.soldeDate).toLocaleDateString('fr-CH')} (${S.settings.soldeInit} min)</div></div></div>
  <div class="sec">CE QUE TU PEUX DEMANDER</div><div class="card lines">${peut}</div>
  <div class="sec">MINUTES UTILISÉES</div>
  <div class="card"><div class="field"><label for="u-date">Date</label><input id="u-date" type="date" value="${d2s(new Date())}" style="width:160px"></div>
  <div class="field"><label for="u-min">Minutes</label><input id="u-min" inputmode="numeric" placeholder="min"></div>
  <div class="field"><label for="u-type">Type</label><select id="u-type" style="height:40px;border-radius:8px;border:1px solid #2A323D;background:var(--bg);color:var(--text);font:600 15px system-ui;padding:0 8px"><option>Congé</option><option>Jour de congé</option><option>Prime</option><option>Autre</option></select></div>
  <div class="acts"><button class="btn accent" data-act="uadd">Enregistrer</button></div>
  <div class="lines">${us.map(([id, u]) => `<div class="l"><span>${s2d(u.date).toLocaleDateString('fr-CH')} · ${esc(u.type)}</span><span>−${esc(u.min)} <button class="btn ghost" data-act="udel" data-id="${esc(id)}" aria-label="Supprimer" style="min-height:32px;padding:0 10px;margin-left:6px">✕</button></span></div>`).join('')}</div></div>
  <div class="row" style="padding:18px 0 8px"><div class="h1" style="font-size:22px">${monthTitle(ym)}</div><div style="display:flex;gap:8px"><button class="btn" data-act="mprev" aria-label="Mois précédent">‹</button><button class="btn" data-act="mnext" aria-label="Mois suivant">›</button></div></div>
  <div class="grid2"><div class="stat"><div class="k">MON CALCUL</div><div class="v acc">${tot} min</div><div class="s">${days.length} journée(s) terminée(s)</div></div><div class="stat"><div class="k">PAR FACTEUR</div><div class="s" style="padding-top:4px;line-height:1.5">${Object.entries(fact).map(([k, v]) => `${esc(k)} : ${v}`).join('<br>') || '—'}</div></div></div>
  <div class="card"><div class="field"><label for="bex">Minutes BEX pour ${MOIS[m - 1]} (mail du 15)</label><input id="bex" type="number" inputmode="numeric" value="${esc(bex ?? '')}" data-act="bex" data-ym="${ym}" placeholder="min"></div>${ecart}</div>
  <div class="card list">${days.map((d) => { const pm = penOf(d), dt = s2d(d.date); return `<button class="it" data-act="open" data-date="${d.date}"><div class="d"><small>${JOURS[dt.getDay()]}</small><b>${dt.getDate()}</b></div><div class="m">${pm.items.map((x) => esc(x.label)).join(' · ') || 'aucun facteur'}</div><b style="color:var(--accent)">${pm.total ? '+' + pm.total : '0'}</b></button>`; }).join('') || '<div class="help">Aucune journée terminée ce mois.</div>'}</div>`;
}

// Salaire de base selon le mois de paie : dernier changement dont le mois est ≤ au mois payé, sinon le salaire de départ
function baseAt(payYm) {
  const h = (S.settings.baseHist || []).filter((x) => x.from && x.v !== '' && x.from <= payYm).sort((a, b) => a.from.localeCompare(b.from));
  return h.length ? Number(String(h[h.length - 1].v).replace(',', '.')) || 0 : num('base');
}
function money(v) { return v.toLocaleString('fr-CH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function viewPaie() {
  // Les heures du mois M sont payées sur le salaire du mois M+1
  const ym = curMonth(), [y, m] = ym.split('-').map(Number), payYm = shiftMonth(ym, 1);
  const days = monthDays(ym), fini = days.filter(done);
  const t = { nuitH: 0, repas: 0, sam: 0, dim: 0, travail: 0 };
  // Paie : toutes les journées importées du mois, faites ou à venir
  for (const d of days) { const p = payOf(d); for (const k in t) t[k] += p[k]; }
  const base = baseAt(payYm);
  const primes = [
    ['Heures de nuit', `${t.nuitH} h`, num('tNuit'), t.nuitH],
    ['Indemnité repas', `${t.repas}`, num('tRepas'), t.repas],
    ['Prime samedi', `${t.sam} j`, num('tSam'), t.sam],
    ['Prime dimanche / férié', `${t.dim} j`, num('tDim'), t.dim]
  ].map(([l, q, taux, n]) => ({ l, q, taux, v: r05(n * taux) }));
  // Accompagnement : une demi-journée par tranche cochée ; prime fixe dès le seuil de jours
  let demi = 0, jours = 0;
  for (const d of days) { const n = Object.values(S.acc[d.date] || {}).filter(Boolean).length; if (n) { jours++; demi += n; } }
  if (demi) {
    if (jours >= num('accSeuil')) primes.push({ l: 'Accompagnement (prime fixe)', q: `${jours} j`, taux: num('accFixe'), v: r05(num('accFixe')) });
    else {
      const full = days.filter((d) => Object.values(S.acc[d.date] || {}).filter(Boolean).length >= 2).length, half = demi - full * 2;
      if (full) primes.push({ l: 'Accompagnement journée', q: `${full} j`, taux: num('accJour'), v: r05(full * num('accJour')) });
      if (half) primes.push({ l: 'Accompagnement demi-journée', q: `${half}`, taux: num('accDemi'), v: r05(half * num('accDemi')) });
    }
  }
  // Prime fidélité : sur la paie de juin, en % du salaire de base
  if (payYm.endsWith('-06') && num('fidPct')) primes.push({ l: 'Prime fidélité', q: `${S.settings.fidPct} %`, taux: base, v: r05(base * num('fidPct') / 100), pct: true });
  const totP = primes.reduce((a, x) => a + x.v, 0), brut = r05(base + totP);
  const coord = r05(base * num('lppCoord') / 100);
  const ded = [
    ['AVS', num('avs'), brut], ['AC', num('ac'), brut], ['Maternité', num('mat'), brut], ['Accident (LAA)', num('laa'), brut], ['LPP', num('lpp'), coord]
  ].map(([l, pc, sur]) => ({ l, pc, v: r05(sur * pc / 100) }));
  const totD = ded.reduce((a, x) => a + x.v, 0);
  const aVenir = days.length - fini.length;
  return `<div class="row" style="padding:20px 0 12px"><div><div class="h1">Paie de ${MOIS[Number(payYm.slice(5)) - 1]}</div><div class="route">heures de ${monthTitle(ym).toLowerCase()}</div></div><div style="display:flex;gap:8px"><button class="btn" data-act="mprev" aria-label="Mois précédent">‹</button><button class="btn" data-act="mnext" aria-label="Mois suivant">›</button></div></div>
  <div class="grid2"><div class="stat"><div class="k">NET ESTIMÉ</div><div class="v acc">${money(r05(brut - totD))}</div><div class="s">CHF</div></div><div class="stat"><div class="k">BRUT</div><div class="v">${money(brut)}</div><div class="s">dont ${money(totP)} de primes</div></div></div>
  <div class="sec">PRIMES</div>
  <div class="card lines">${primes.map((x) => `<div class="l"><span>${x.l} · ${x.pct ? `${x.q} de ${money(x.taux)}` : `${x.q} × ${money(x.taux)}`}</span><span>${money(x.v)}</span></div>`).join('')}<div class="l tot"><span>Total primes</span><span>${money(totP)}</span></div></div>
  <div class="sec">DÉDUCTIONS</div>
  <div class="card lines">${ded.map((x) => `<div class="l"><span>${x.l} · ${x.pc} %</span><span>−${money(x.v)}</span></div>`).join('')}<div class="l tot"><span>Total déductions</span><span>−${money(totD)}</span></div></div>
  <div class="help">Salaire de base ${money(base)} · LPP sur le salaire coordonné de ${money(coord)}. ${days.length} journée(s) comptée(s)${aVenir ? `, dont ${aVenir} à venir` : ''}. La pénibilité n\u2019est pas dans la paie : elle va dans ton compteur. Montants arrondis à 5 centimes.</div>`;
}

function foldSections(html) {
  const parts = html.split('<div class="sec">'), head = parts.shift();
  return head + parts.map((p) => {
    const i = p.indexOf('</div>'), t = p.slice(0, i), body = p.slice(i + 6), open = (ui.rgOpen || []).includes(t);
    return `<details class="rg" data-sec="${t}"${open ? ' open' : ''}><summary class="sec">${t}</summary>${body}</details>`;
  }).join('');
}
function viewReglages() { return foldSections(viewReglages0()); }
function viewReglages0() {
  const st = S.settings, n = Object.keys(S.days).length;
  const f = (k, label, ph = '', mode = 'decimal') => `<div class="field"><label for="s-${k}">${label}</label><input id="s-${k}" inputmode="${mode}" value="${esc(st[k])}" placeholder="${ph}" data-act="set" data-k="${k}"></div>`;
  return `<div class="h1" style="padding:20px 0 12px">Réglages</div>
  <div class="sec">MES JOURNÉES</div>
  <div class="card"><div class="help">${n} journée(s) enregistrée(s) sur ce téléphone.</div><div class="acts"><button class="btn accent" data-act="import">Importer des PDF</button><button class="btn" data-act="export">Sauvegarder</button><button class="btn" data-act="restore">Restaurer</button></div>
  <div class="help">Sauvegarder crée un fichier avec tes journées, battements et réglages. Envoie-le de la tablette au téléphone, puis Restaurer.</div></div>
  <div class="sec">SAUVEGARDE EN LIGNE</div>
  <div class="card">${!syncConfigured() ? '<div class="help">Pas encore configurée.</div>' : syncUser() ? `<div class="help">Connecté avec ${esc(syncUser().email)}. ${syncState === 'error' ? '<b style="color:var(--accent)">Dernier envoi en échec, réessai à la prochaine modification.</b>' : 'Tes journées, battements et réglages sont copiés automatiquement.'}</div><div class="acts"><button class="btn ghost" data-act="logout">Se déconnecter</button></div>` : '<div class="help">Connecte-toi avec Google : tes données seront copiées en ligne et retrouvées sur n\u2019importe quel appareil, même après avoir effacé les données du navigateur.</div><div class="acts"><button class="btn accent" data-act="login">Se connecter avec Google</button></div>'}</div>
  <div class="sec">AGENDA GOOGLE</div>
  <div class="card"><div class="field"><label>Créer les événements à l\u2019import du PDF</label><button class="btn ${st.calOn ? 'accent' : 'ghost'}" data-act="calon" aria-pressed="${!!st.calOn}">${st.calOn ? 'Activé' : 'Désactivé'}</button></div>
  <div class="help">Dans l\u2019agenda principal du compte connecté${syncUser() ? ` (<b>${esc(syncUser().email)}</b>)` : ''}. Une tranche = un événement « 19 - 35 », lieu « CL / DJ », sans aucun rappel. Une journée réimportée met ses événements à jour.</div>
  ${st.calOn ? `<div class="acts"><button class="btn" data-act="calall">Envoyer les journées à venir</button>${calToken() ? '' : '<button class="btn ghost" data-act="login">Autoriser l\u2019agenda</button>'}</div>` : ''}${st.calOn ? `<div class="help">Accès agenda : ${calToken() ? `actif jusqu\u2019à ${new Date(calTokenExp()).toLocaleTimeString('fr-CH', { hour: '2-digit', minute: '2-digit' })}` : calTokenExp() ? 'expiré' : 'jamais obtenu'} · ${S.calPending.length} journée(s) en attente</div>` : ''}${calBanner()}${st.calOn && (S.calOk || S.calErr) ? `<div class="help">${S.calOk ? `Dernier envoi ${esc(S.calOk)}.` : ''} ${S.calErr && !S.calPending.length ? `Dernière erreur ${esc(S.calErr)}` : ''}</div>` : ''}</div>
  <div class="sec">FOND DE L\u2019ÉCRAN JOURNÉE</div>
  <div class="card"><div class="acts"><button class="btn" data-act="bg">Choisir une image</button>${localStorage.getItem(BG_KEY) ? '<button class="btn ghost" data-act="bgdel">Retirer</button>' : ''}</div><div class="help">Par exemple le plan du réseau, affiché atténué derrière l\u2019heure.</div></div>
  <div class="sec">PÉNIBILITÉ</div>
  <div class="card">${f('soldeInit', 'Solde BEX de départ (min)', 'min', 'numeric')}<div class="field"><label for="s-soldeDate">Arrêté au</label><input id="s-soldeDate" type="date" value="${esc(st.soldeDate)}" data-act="set" data-k="soldeDate" style="width:150px"></div></div><div class="sec">STATISTIQUES · TROLLEYBUS</div><div class="card"><div class="field"><label for="s-trolleyLignes">Lignes trolleybus<br><small style="color:var(--muted)">seulement si le n° de journée n'est pas entre 1000 et 3999 (réserve…)</small></label><input id="s-trolleyLignes" value="${esc(st.trolleyLignes)}" data-act="set" data-k="trolleyLignes" style="width:140px"></div></div><div class="sec">DÉPÔTS · MINUTES À EXCLURE</div><div class="card"><div class="field" style="padding-top:12px;padding-bottom:4px;border:0"><span style="flex:1"></span><span class="lbl" style="width:70px;text-align:center">DÉPÔT</span><span class="lbl" style="width:72px;text-align:center">DÉBUT</span><span class="lbl" style="width:72px;text-align:center">FIN</span><span style="width:44px"></span></div>${depotList().map((d, i) => `<div class="field"><span style="flex:1"></span><input aria-label="Code du dépôt" value="${esc(d.code)}" data-act="dep" data-i="${i}" data-f="code" style="width:70px;text-align:center"><input aria-label="Minutes à exclure en début de tranche" inputmode="numeric" value="${esc(d.debut)}" placeholder="début" data-act="dep" data-i="${i}" data-f="debut" style="width:72px"><input aria-label="Minutes à exclure en fin de tranche" inputmode="numeric" value="${esc(d.fin)}" placeholder="fin" data-act="dep" data-i="${i}" data-f="fin" style="width:72px"><button class="btn ghost" data-act="depdel" data-i="${i}" aria-label="Retirer ${esc(d.code)}">✕</button></div>`).join('')}<div class="acts"><button class="btn" data-act="depadd">+ Ajouter un dépôt</button></div>
  <div class="help">Début : minutes retirées quand une tranche part de ce dépôt. Fin : quand elle rentre à ce dépôt. Une tranche qui finit en ligne (Cornavin, Bel-Air…) n'a pas de minutes de fin. La rentrée dépôt n'apparaît que pour les tranches qui finissent à un de ces dépôts.</div></div><div class="card">
  <div class="help">Règles du roulement fixe dès le 01.01.2027 : conduite + battement par tranche (plus de 4h : 4 min, plus de 4h15 : 10 min, sans additionner), fin après 27h : 10, repos sous 12h : 10, plus de 2 battements sous 5 min : 7, deux tranches sur la même ligne principale : 3. Jusqu'au 31.12.2026 : 8, 6 et 5 à la place de 10, 7 et 3.</div></div>
  <div class="sec">LIEUX DE RELÈVE</div>
  <div class="card">${Object.entries(relMap()).sort().map(([c, v]) => `<div class="field"><label for="rl-${esc(c)}">${esc(c)}</label><input id="rl-${esc(c)}" data-act="rel" data-code="${esc(c)}" value="${esc(v)}" autocapitalize="characters" style="width:80px;text-align:center"></div>`).join('')}
  <div class="help">Le PDF donne le code Hastus de l'arrêt (CVIN18). L'app affiche ton abréviation à la place. Un code inconnu t'est demandé sur l'écran Journée. Vide une case pour retirer la correspondance.</div></div>
  <div class="sec">PAIE</div>
  <div class="card">${f('base', 'Salaire de base de départ (CHF)')}<div class="help" style="padding-bottom:4px">Changements de salaire (par ex. chaque mars) : le nouveau montant vaut pour la paie de ce mois et des suivants. Les mois d'avant gardent l'ancien.</div>${(st.baseHist || []).map((x, i) => `<div class="field"><input id="bh-${i}" aria-label="Dès le mois" type="month" value="${esc(x.from)}" data-act="bh" data-i="${i}" data-f="from" style="flex:1;min-width:0"><input aria-label="Nouveau salaire de base" inputmode="decimal" value="${esc(x.v)}" placeholder="CHF" data-act="bh" data-i="${i}" data-f="v" style="width:84px"><button class="btn ghost" data-act="bhdel" data-i="${i}" aria-label="Retirer ce changement">✕</button></div>`).join('')}<div class="acts"><button class="btn" data-act="bhadd">+ Ajouter un changement de salaire</button></div>${f('tNuit', 'Prime nuit (CHF/h)')}${f('tRepas', 'Indemnité repas (CHF)')}${f('tSam', 'Prime samedi (CHF/jour)')}${f('tDim', 'Prime dimanche/férié (CHF/jour)')}${f('avs', 'AVS (%)')}${f('ac', 'AC (%)')}${f('mat', 'Maternité (%)')}${f('laa', 'Accident LAA (%)')}${f('lpp', 'LPP (%)')}${f('lppCoord', 'Salaire coordonné LPP (% du base)')}</div>
  <div class="sec">ACCOMPAGNEMENT</div>
  <div class="card">${f('accSeuil', 'Seuil prime fixe (jours/mois)', 'j', 'numeric')}${f('accFixe', 'Prime fixe (CHF)')}${f('accJour', 'Prime par journée (CHF)')}${f('accDemi', 'Prime par demi-journée (CHF)')}<div class="help">Coche « Accompagnement » sous chaque tranche concernée sur l\u2019écran Journée. Une tranche = une demi-journée, les deux = une journée.</div></div>
  <div class="sec">PRIME FIDÉLITÉ (JUIN)</div>
  <div class="card">${f('fidPct', 'Prime fidélité (% du salaire de base)', '%')}<div class="help">Ajoutée sur la paie de juin.</div></div>
  <div class="sec">DONNÉES</div>
  <div class="card"><div class="acts"><button class="btn ghost" data-act="wipe">Tout effacer</button></div><div class="help">« Tout effacer » vide ce téléphone seulement. Ce qui est sauvegardé en ligne revient à la prochaine connexion.</div></div>`;
}

// ---------- Import ----------
let pdfjs = null;
// PDF d'origine gardé sur ce téléphone (IndexedDB), pour l'aperçu
const idb = () => new Promise((ok, ko) => { const r = indexedDB.open('mesHorairesPdf', 1); r.onupgradeneeded = () => r.result.createObjectStore('pdf'); r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); });
async function pdfPut(id, buf) { const db = await idb(); await new Promise((ok, ko) => { const t = db.transaction('pdf', 'readwrite'); t.objectStore('pdf').put(buf, id); t.oncomplete = ok; t.onerror = () => ko(t.error); }); }
async function pdfGet(id) { const db = await idb(); return new Promise((ok, ko) => { const r = db.transaction('pdf').objectStore('pdf').get(id); r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); }); }
async function loadPdfjs() {
  if (!pdfjs) {
    pdfjs = await import('./vendor/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;
  }
  return pdfjs;
}
async function showPdf(date) {
  const ref = S.days[date]?.pdf;
  const buf = ref && await pdfGet(ref.id).catch(() => null);
  if (!buf) { toast('PDF d\u2019origine pas disponible sur ce téléphone'); return; }
  const ov = document.createElement('div');
  ov.id = 'pdfov';
  ov.innerHTML = `<div class="pdfbar"><b>PDF d'origine · page ${ref.page}</b><button class="btn" data-act="pdfclose" aria-label="Fermer">✕</button></div><div class="pdfbody"><div class="help" style="padding:20px">Chargement…</div></div>`;
  document.body.append(ov);
  const lib = await loadPdfjs(), doc = await lib.getDocument({ data: new Uint8Array(buf.slice(0)) }).promise;
  const body = ov.querySelector('.pdfbody'); body.innerHTML = '';
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i), w = Math.min(window.innerWidth, 900), v1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: (w / v1.width) * (window.devicePixelRatio || 1) * 1.5 });
    const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height; c.style.width = '100%'; c.dataset.page = i;
    body.append(c);
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    if (i === ref.page) c.scrollIntoView();
  }
}

async function readPdf(file) {
  await loadPdfjs();
  const buf = await file.arrayBuffer(), id = `${file.name}-${file.size}-${file.lastModified}`;
  await pdfPut(id, buf.slice(0)).catch(() => {});
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    pages.push(tc.items.map((it) => ({ x: it.transform[4], y: it.transform[5], str: it.str })));
  }
  return parseTimeCard(pages).map((d) => ({ ...d, pdf: { id, page: d.page || 1 } }));
}

async function importPdfs(files) {
  let added = 0, failed = 0, last = null; const imported = [];
  for (const f of files) {
    try {
      const days = await readPdf(f);
      if (!days.length) failed++;
      for (const d of days) { S.days[d.date] = d; delete S.deleted[d.date]; touch(d.date); added++; last = d.date; imported.push(d.date); }
    } catch (e) { console.error(e); failed++; }
  }
  save();
  if (last) { ui.sel = last; ui.month = last.slice(0, 7); ui.tab = 'jour'; }
  const calNote = !added ? '' : !S.settings.calOn ? ' · agenda désactivé (Réglages)' : !calToken() ? ' · touche « Envoyer à l\u2019agenda »' : '';
  toast(added ? `${added} journée(s) importée(s)${failed ? `, ${failed} fichier(s) non lu(s)` : ''}${calNote}` : 'Aucune journée trouvée dans ce PDF');
  render();
  queueCal(imported);
}

// ---------- Événements ----------
document.addEventListener('click', (e) => {
  const tab = e.target.closest('.tabs button');
  if (tab) { ui.tab = tab.dataset.tab; render(); window.scrollTo(0, 0); return; }
  const el = e.target.closest('[data-act]');
  if (!el || el.tagName === 'INPUT') return;
  const a = el.dataset.act, dates = sortedDates();
  if (a === 'import') $('#pdfInput').click();
  if (a === 'pdfview') { showPdf(el.dataset.date).catch((err) => toast('Aperçu impossible : ' + err.message)); return; }
  if (a === 'pdfclose') { $('#pdfov')?.remove(); return; }
  if (a === 'restore') $('#jsonInput').click();
  if (a === 'bg') $('#bgInput').click();
  if (a === 'bhadd') { (S.settings.baseHist = S.settings.baseHist || []).push({ from: '', v: '' }); touch('_meta'); save(); render(); return; }
  if (a === 'bhdel') { S.settings.baseHist.splice(Number(el.dataset.i), 1); touch('_meta'); save(); render(); return; }
  if (a === 'depadd') { depotList().push({ code: '', debut: '', fin: '' }); touch('_meta'); save(); render(); }
  if (a === 'depdel') { depotList().splice(Number(el.dataset.i), 1); touch('_meta'); save(); render(); }
  if (a === 'relpick') { relMap()[el.dataset.code] = el.dataset.v; touch('_meta'); save(); render(); toast(`${el.dataset.code} = ${el.dataset.v}`); }
  if (a === 'calon') { S.settings.calOn = !S.settings.calOn; touch('_meta'); save(); render(); }
  if (a === 'calsend') flushCal();
  if (a === 'delday') {
    const d = el.dataset.date, label = s2d(d).toLocaleDateString('fr-CH', { weekday: 'long', day: 'numeric', month: 'long' });
    if (!confirm(`Supprimer la journée du ${label} ?${S.settings.calOn ? '\nSes événements seront aussi retirés de l\u2019agenda.' : ''}`)) return;
    delete S.days[d]; delete S.real[d]; delete S.excl[d]; delete S.acc[d];
    S.deleted[d] = Date.now(); touch(d); save();
    const rest = sortedDates(); ui.sel = rest.find((x) => x > d) || rest[rest.length - 1] || null;
    toast('Journée supprimée'); render(); window.scrollTo(0, 0);
    queueCal([d]);
  }
  if (a === 'calall') queueCal(sortedDates().filter((d) => !done(S.days[d])));
  if (a === 'acc') {
    const date = el.dataset.date; S.acc[date] = S.acc[date] || {};
    S.acc[date][el.dataset.k] = !S.acc[date][el.dataset.k];
    touch(date); save(); render();
  }
  if (a === 'uadd') {
    const min = Number($('#u-min').value);
    if (!min) { toast('Indique les minutes'); return; }
    S.usages[String(Date.now())] = { date: $('#u-date').value || d2s(new Date()), min, type: $('#u-type').value };
    touch('_meta'); save(); render(); toast('Enregistré');
  }
  if (a === 'udel') { delete S.usages[el.dataset.id]; touch('_meta'); save(); render(); }
  if (a === 'login') signIn().catch((err) => toast('Connexion impossible : ' + (err.code || err.message)));
  if (a === 'logout') signOut().then(render);
  if (a === 'bgdel') { localStorage.removeItem(BG_KEY); render(); }
  if (a === 'prev' || a === 'next') { const i = dates.indexOf(ui.sel) + (a === 'next' ? 1 : -1); if (dates[i]) ui.sel = dates[i]; render(); }
  if (a === 'repos') {
    const ds = el.dataset.date, r = new Set(S.settings.repos || []);
    if (r.has(ds)) { r.delete(ds); toast('Repos retiré'); } else { r.add(ds); toast('Jour mis en repos'); }
    S.settings.repos = [...r].sort(); touch('_meta'); save(); render(); return;
  }
  if (a === 'statm') {
    const n = new Date(), [yy, mm] = (ui.statM || `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}`).split('-').map(Number), d = new Date(yy, mm - 1 + Number(el.dataset.k), 1);
    ui.statM = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; render(); return;
  }
  if (a === 'statp') { ui.statP = el.dataset.k; render(); return; }
  if (a === 'penoff') {
    const date = el.dataset.date, id = el.dataset.id; S.excl[date] = S.excl[date] || {};
    const off = new Set(S.excl[date].off || []); off.has(id) ? off.delete(id) : off.add(id);
    if (off.size) S.excl[date].off = [...off]; else delete S.excl[date].off;
    touch(date); save(); render(); return;
  }
  if (a === 'toggle') { const k = el.dataset.k; const pi = Number(k.split('-').pop()); const dd = S.days[k.slice(0, 10)]; ui.open[k] = !(ui.open[k] ?? (dd ? onNow(dd, pi) : false)); render(); }
  if (a === 'stops') { ui.stops[el.dataset.k] = !ui.stops[el.dataset.k]; render(); }
  if (a === 'open') { ui.sel = el.dataset.date; ui.tab = 'jour'; render(); window.scrollTo(0, 0); }
  if (a === 'mprev' || a === 'mnext') { ui.month = shiftMonth(curMonth(), a === 'mnext' ? 1 : -1); render(); }
  if (a === 'export') {
    const blob = new Blob([JSON.stringify(S)], { type: 'application/json' });
    const link = document.createElement('a'); link.href = URL.createObjectURL(blob);
    link.download = `mes-horaires-${d2s(new Date())}.json`; link.click(); URL.revokeObjectURL(link.href);
  }
  if (a === 'wipe' && confirm('Effacer toutes les journées, battements et réglages de ce téléphone ?')) {
    localStorage.removeItem(KEY); localStorage.removeItem(BG_KEY); S = load(); ui = { tab: 'jour', sel: null, month: null, open: {}, stops: {} }; render();
  }
});

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.dataset.act === 'real') {
    const date = el.dataset.date; S.real[date] = S.real[date] || {};
    if (el.value === '') delete S.real[date][el.dataset.k]; else S.real[date][el.dataset.k] = Number(el.value);
    touch(date); save(); render();
  }
  if (el.dataset.act === 'rel') {
    const v = el.value.trim().toUpperCase();
    if (v) relMap()[el.dataset.code] = v; else delete relMap()[el.dataset.code];
    touch('_meta'); save(); render();
  }
  if (el.dataset.act === 'dep') {
    const d = depotList()[Number(el.dataset.i)], f = el.dataset.f;
    d[f] = f === 'code' ? el.value.trim().toUpperCase() : (el.value === '' ? '' : Number(el.value));
    touch('_meta'); save();
  }
  if (el.dataset.act === 'bh') {
    const x = S.settings.baseHist[Number(el.dataset.i)]; x[el.dataset.f] = el.value.trim(); touch('_meta'); save();
  }
  if (el.dataset.act === 'veh') {
    const date = el.dataset.date, v = el.value.trim(); S.excl[date] = S.excl[date] || {};
    if (v) S.excl[date]['v' + el.dataset.k] = v; else delete S.excl[date]['v' + el.dataset.k];
    touch(date); save(); render();
  }
  if (el.dataset.act === 'penline') {
    const date = el.dataset.date; S.excl[date] = S.excl[date] || {};
    if (el.value === '') delete S.excl[date]['l' + el.dataset.k]; else S.excl[date]['l' + el.dataset.k] = el.value;
    touch(date); save(); render();
  }
  if (el.dataset.act === 'excl') {
    const date = el.dataset.date; S.excl[date] = S.excl[date] || {};
    if (el.value === '') delete S.excl[date][el.dataset.k]; else S.excl[date][el.dataset.k] = Number(el.value);
    touch(date); save(); render();
  }
  if (el.dataset.act === 'set') { S.settings[el.dataset.k] = el.dataset.k.startsWith('trolley') ? el.value.trim() : el.value.trim().replace(',', '.'); touch('_meta'); save(); }
  if (el.dataset.act === 'bex') { if (el.value === '') delete S.bex[el.dataset.ym]; else S.bex[el.dataset.ym] = Number(el.value); touch('_meta'); save(); render(); }
});

$('#pdfInput').addEventListener('change', (e) => { if (e.target.files.length) importPdfs([...e.target.files]); e.target.value = ''; });
$('#jsonInput').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (!data.days) throw new Error('format');
    S.days = { ...S.days, ...data.days };
    for (const [d, r] of Object.entries(data.real || {})) S.real[d] = { ...(S.real[d] || {}), ...r };
    S.bex = { ...S.bex, ...(data.bex || {}) };
    S.usages = { ...S.usages, ...(data.usages || {}) };
    for (const [d, r] of Object.entries(data.excl || {})) S.excl[d] = { ...(S.excl[d] || {}), ...r };
    for (const [d, r] of Object.entries(data.acc || {})) S.acc[d] = { ...(S.acc[d] || {}), ...r };
    if (data.settings) S.settings = { ...S.settings, ...data.settings };
    Object.keys(data.days).forEach(touch); touch('_meta');
    save(); toast(`${Object.keys(data.days).length} journée(s) restaurée(s)`); render();
  } catch { toast('Ce fichier n\u2019est pas une sauvegarde valide'); }
});
$('#bgInput').addEventListener('change', (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, 1200 / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = img.width * scale; c.height = img.height * scale;
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    try { localStorage.setItem(BG_KEY, c.toDataURL('image/jpeg', 0.75)); toast('Fond enregistré'); }
    catch { toast('Image trop lourde'); }
    URL.revokeObjectURL(img.src); render();
  };
  img.src = URL.createObjectURL(f);
});

// Compte à rebours à jour chaque minute
setInterval(() => { if (ui.tab === 'jour' && !document.activeElement?.matches('input')) render(); }, 60000);

initSync(() => S, (inc) => {
  for (const [d, r] of Object.entries(inc.days)) { S.days[d] = r.day; S.real[d] = r.real || {}; S.excl[d] = r.excl || {}; S.acc[d] = r.acc || {}; S.upd[d] = r.upd || 0; }
  if (inc.meta) { S.settings = { ...DEFAULT_SETTINGS, ...(inc.meta.settings || {}) }; S.bex = inc.meta.bex || {}; S.usages = inc.meta.usages || {}; S.upd._meta = inc.meta.upd || 0; }
  save(); render();
}, (st) => {
  if (st === 'synced' && syncState !== 'synced') toast('Sauvegarde en ligne à jour');
  if (st === 'error') toast('Sauvegarde en ligne impossible pour le moment');
  if (st === 'token') flushCal();
  syncState = st;
  if (ui.tab === 'reglages') render();
}).catch((e) => console.error(e));

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  // Recharge une fois quand une nouvelle version prend la main
  const had = !!navigator.serviceWorker.controller;
  let done = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !done) { done = true; location.reload(); } });
  navigator.serviceWorker.register('sw.js').then((r) => r.update()).catch(() => {});
}
render();

document.addEventListener('toggle', (e) => {
  const d = e.target; if (!d.classList || !d.classList.contains('rg')) return;
  const set = new Set(ui.rgOpen || []); d.open ? set.add(d.dataset.sec) : set.delete(d.dataset.sec); ui.rgOpen = [...set];
}, true);
