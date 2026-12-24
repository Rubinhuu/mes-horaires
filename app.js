import { parseTimeCard, fmt } from './parser.js';
import { LINE_COLORS } from './colors.js';
import { RELEVES } from './releves.js';
import { initSync, signIn, signOut, markDirty, syncConfigured, syncUser } from './sync.js';

// ---------- Données ----------
const KEY = 'mesHoraires.v1';
const BG_KEY = 'mesHoraires.bg';
// Valeurs reprises du calculateur Salaire et de l'app Pénibilité
const DEFAULT_SETTINGS = {
  base: 6295.40, tNuit: 6.00, tRepas: 16.10, tSam: 62.70, tDim: 62.70,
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
    return { days: s.days || {}, real: s.real || {}, excl: s.excl || {}, bex: s.bex || {}, upd: s.upd || {}, settings: { ...DEFAULT_SETTINGS, ...(s.settings || {}) } };
  } catch { return { days: {}, real: {}, excl: {}, bex: {}, upd: {}, settings: { ...DEFAULT_SETTINGS } }; }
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
// Fériés payés comme dimanche : la liste validée du calculateur Salaire (sans le 31 décembre)
const payHoliday = (s) => { const h = holiday(s); return h && h !== 'Restauration genevoise' ? h : null; };
const num = (k) => Number(S.settings[k]) || 0;
const r05 = (v) => Math.round(v * 20) / 20;

// ---------- Calculs ----------
const sortedDates = () => Object.keys(S.days).sort();
const startOf = (day) => s2d(day.date).getTime() + day.priseDebut * 60000;
const endOf = (day) => s2d(day.date).getTime() + day.priseFin * 60000;
const realOf = (date, pi, bi) => { const v = S.real[date]?.[`${pi}-${bi}`]; return v === undefined || v === '' ? null : Number(v); };

function overlap(a, b, c, d) { return Math.max(0, Math.min(b, d) - Math.max(a, c)); }

// Paie d'une journée (règles du calculateur Salaire)
function payOf(day) {
  const ps = day.pieces;
  let nuit = 0;
  for (const p of ps) for (let k = -1; k <= 1; k++) nuit += overlap(p.debut, p.fin, k * 1440 + 1200, k * 1440 + 1800);
  const nuitH = Math.ceil(nuit / 60);
  const deb = ps[0].debut, fin = Math.max(...ps.map((p) => p.fin));
  let repas = 0;
  for (const [a, b] of [[674, 842], [1109, 1276]]) {
    if (deb > a || fin < b) continue;
    let pause = 0;
    for (let i = 1; i < ps.length; i++) pause += overlap(ps[i - 1].fin, ps[i].debut, a, b);
    if (pause < 30) repas++;
  }
  const wd = s2d(day.date).getDay(), fer = payHoliday(day.date);
  const dim = wd === 0 || fer ? 1 : 0, sam = wd === 6 && !fer ? 1 : 0;
  let travail = 0;
  for (const p of ps) travail += p.priseFin - p.priseDebut;
  return { travail, nuit, nuitH, repas, sam, dim };
}

// Ligne principale d'une pièce : celle où l'on roule le plus longtemps
function mainLine(p) {
  const t = {};
  for (const sg of p.segments) if (sg.ligne) t[sg.ligne] = (t[sg.ligne] || 0) + (sg.fin - sg.debut);
  return Object.keys(t).sort((a, b) => t[b] - t[a])[0] || null;
}

function exclOf(day, pi) {
  const v = S.excl[day.date]?.[pi];
  if (v !== undefined && v !== '') return Number(v);
  const p = day.pieces[pi];
  let x = 0;
  const a = depotOf(p.lieuDebut), b = depotOf(p.lieuFin);
  if (a) x += Number(a.debut) || 0;
  if (b) x += Number(b.fin) || 0;
  return x;
}

// Pénibilité d'une journée (règles de l'app Pénibilité, roulement fixe)
function penOf(day) {
  const items = [], ps = day.pieces;
  const pieces = ps.map((p, pi) => {
    const excl = exclOf(day, pi);
    const cb = p.fin - p.debut - excl;
    const min = cb > 270 ? 8 : cb > 255 ? 8 : cb > 240 ? 4 : 0;
    if (min) items.push({ label: `Tranche ${pi + 1} : conduite + battement ${dur(cb)}`, min });
    const battPdf = p.battements.reduce((a, b) => a + b.pdf, 0);
    const battReal = p.battements.reduce((a, b, bi) => a + (realOf(day.date, pi, bi) ?? b.pdf), 0);
    return { cb, excl, battPdf, battReal, ligne: mainLine(p) };
  });
  const fin = Math.max(...ps.map((p) => p.fin));
  if (fin > 1620) items.push({ label: `Fin après 27h00 (${fmt(fin)})`, min: 10 });
  const prev = S.days[addDays(day.date, -1)];
  let repos = null;
  if (prev) {
    repos = 1440 + ps[0].debut - Math.max(...prev.pieces.map((p) => p.fin));
    if (repos < 720) items.push({ label: `Repos ${dur(repos)} depuis la veille (< 12h)`, min: 10 });
  }
  let petits = 0;
  ps.forEach((p, pi) => p.battements.forEach((b, bi) => { if ((realOf(day.date, pi, bi) ?? b.pdf) < 5) petits++; }));
  if (petits > 2) items.push({ label: `${petits} battements sous 5 min`, min: 6 });
  const cnt = {};
  pieces.forEach((x) => { if (x.ligne) cnt[x.ligne] = (cnt[x.ligne] || 0) + 1; });
  const dup = Object.keys(cnt).filter((l) => cnt[l] > 1);
  if (dup.length) items.push({ label: `Deux tranches sur la ligne ${dup.join(', ')}`, min: 5 });
  return { pieces, items, total: items.reduce((a, x) => a + x.min, 0), petits, repos };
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
  if (ui.tab === 'reglages') v.innerHTML = viewReglages();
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
  let html = `<section class="hero">${bg ? `<div class="bgimg" style="background-image:url('${bg}')"></div><div class="shade"></div>` : ''}<div class="in">
    <div class="top"><span>${JOURS[dt.getDay()]} ${dt.getDate()} ${MOIS_C[dt.getMonth()]} · ${esc(day.type)}${hol ? ' · FÉRIÉ' : ''}</span><span class="count">${countdown(day)}</span></div>
    <div class="big"><div class="t">${fmt(day.priseDebut)}</div><div class="sub">prise à ${esc(rel(day.pieces[0].lieuDebut))}<br>fin ${fmt(day.priseFin)} · ${dur(day.travail)} de travail</div></div>
    <div><div class="bar" aria-hidden="true">${bar}</div><div class="barlbl"><span>${fmt(day.priseDebut)}</span>${day.coupure ? `<span>coupure ${fmt(day.coupure.debut)}–${fmt(day.coupure.fin)}</span>` : ''}<span>${fmt(day.priseFin)}</span></div></div>
  </div></section>
  <div class="daynav"><button class="btn ghost" data-act="prev" ${idx <= 0 ? 'disabled' : ''}>‹ Jour</button><button class="btn accent" data-act="import">+ Importer PDF</button><button class="btn ghost" data-act="next" ${idx >= dates.length - 1 ? 'disabled' : ''}>Jour ›</button></div>`;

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
    const open = ui.open[key] ?? (pi === 0);
    const pp = pen.pieces[pi];
    const battTxt = pp && pp.battReal !== pp.battPdf ? `battements ${pp.battReal} min (PDF ${pp.battPdf})` : `battements ${pp ? pp.battPdf : 0} min`;
    html += `<div class="card"><button class="tr-head" data-act="toggle" data-k="${key}" aria-expanded="${open}">
      <div class="row" style="width:100%"><span class="lbl">TRANCHE ${pi + 1} · prise ${fmt(p.priseDebut)} ${esc(rel(p.lieuDebut))}</span><span class="voit">${esc(p.voiture)}</span></div>
      <div class="hours">${fmt(p.debut)} → ${fmt(p.priseFin)}</div>
      <div class="route">${esc(p.segments[0]?.de || '')} → ${esc(p.segments[p.segments.length - 1]?.vers || p.lieuFin)}</div>
      <div class="row" style="width:100%"><div class="chips">${p.lignes.map(chip).join('')}</div><span class="battsum">${battTxt} · ${open ? 'masquer' : 'détail'}</span></div>
    </button>`;
    if (open) {
      html += '<div class="detail">';
      const notes = new Set();
      p.segments.forEach((sg, si) => {
        const sk = `${key}-${si}`;
        sg.stops.forEach((st) => st.note && [...st.note].forEach((n) => notes.add(n)));
        html += `<button class="seg" data-act="stops" data-k="${sk}" aria-expanded="${!!ui.stops[sk]}">${chip(sg.ligne)}<span class="pl">${sg.hlp ? 'Sans voyageurs · ' : ''}${esc(sg.de)} → ${esc(sg.vers)}</span><span class="tm">${fmt(sg.debut)}–${fmt(sg.fin)}</span></button>`;
        if (ui.stops[sk]) {
          html += `<div class="stops">${sg.stops.map((st) => `<div><span>${esc(st.nom)}${st.note ? ` <span class="n">(${esc(st.note)})</span>` : ''}</span><span>${fmt(st.heure)}</span></div>`).join('')}<div><span>Course ${esc(sg.course)}</span><span></span></div></div>`;
        }
        p.battements.forEach((b, bi) => {
          if (b.apres !== si) return;
          const r = realOf(day.date, pi, bi), id = `b-${day.date}-${pi}-${bi}`;
          html += `<div class="batt"><div class="txt">Battement · ${esc(b.lieu)}${b.apresHlp ? ' (après HLP)' : ''}<br><b>PDF ${b.pdf} min</b></div>
            <label for="${id}">réel</label><input id="${id}" type="number" inputmode="numeric" min="0" placeholder="${b.pdf}" value="${r ?? ''}" class="${r !== null && r !== b.pdf ? 'chg' : ''}" data-act="real" data-date="${day.date}" data-k="${pi}-${bi}"></div>`;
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
    <div class="lines">${pen.items.map((x) => `<div class="l"><span>${esc(x.label)}</span><span>+${x.min}</span></div>`).join('') || '<div class="help">Aucun facteur ce jour-là.</div>'}</div></div>`;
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
  const fini = days.filter(done);
  const pen = fini.reduce((a, d) => a + penOf(d).total, 0);
  const travail = fini.reduce((a, d) => a + payOf(d).travail, 0);
  // Compteur : solde BEX de départ + mes minutes des journées terminées depuis
  const st = S.settings;
  const since = sortedDates().filter((d) => d > st.soldeDate && done(S.days[d]));
  const solde = num('soldeInit') + since.reduce((a, d) => a + penOf(S.days[d]).total, 0);
  const first = new Date(y, m - 1, 1), n = new Date(y, m, 0).getDate(), today = d2s(new Date());
  let cal = ['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((x) => `<div class="h">${x}</div>`).join('');
  cal += '<div></div>'.repeat((first.getDay() + 6) % 7);
  for (let i = 1; i <= n; i++) {
    const ds = `${ym}-${String(i).padStart(2, '0')}`, d = S.days[ds];
    const cls = [d ? 'w' : '', holiday(ds) ? 'f' : '', ds === today ? 'today' : ''].join(' ');
    cal += `<button class="${cls}" ${d ? `data-act="open" data-date="${ds}"` : 'disabled'} aria-label="${i}${d ? ' : ' + fmt(d.priseDebut) : ''}${holiday(ds) ? ', férié' : ''}">${i}${d ? `<small>${fmt(d.priseDebut)}</small>` : ''}</button>`;
  }
  const bex = S.bex[ym];
  let ecart = '';
  if (bex !== undefined && bex !== '') {
    const diff = pen - Number(bex), tol = Math.max(1, Math.round(Number(bex) * 0.05));
    ecart = `<div class="help">Écart : ${diff > 0 ? '+' : ''}${diff} min · ${Math.abs(diff) <= tol ? 'dans la tolérance de 5 %' : `<b style="color:var(--accent)">au-delà des 5 % (${tol} min)</b>`}</div>`;
  }
  const seuils = [solde >= 482 ? 'jour complet possible' : solde >= 241 ? 'congé possible (dès 241 min)' : `${241 - solde} min avant un congé`, solde >= 200 ? 'prime possible (1 CHF/min dès 200)' : ''].filter(Boolean).join(' · ');
  let html = `<div class="row" style="padding:20px 0 12px"><div class="h1">${monthTitle(ym)}</div><div style="display:flex;gap:8px"><button class="btn" data-act="mprev" aria-label="Mois précédent">‹</button><button class="btn" data-act="mnext" aria-label="Mois suivant">›</button></div></div>
  <div class="grid2"><div class="stat"><div class="k">PÉNIBILITÉ DU MOIS</div><div class="v acc">${pen} min</div><div class="s">${fini.length} journée(s) terminée(s)</div></div>
  <div class="stat"><div class="k">MON COMPTEUR</div><div class="v">${solde} min</div><div class="s">${seuils}</div></div></div>
  <div class="card"><div class="field"><label for="bex">Minutes BEX pour ${MOIS[m - 1]} (mail du 15)</label><input id="bex" type="number" inputmode="numeric" value="${esc(bex ?? '')}" data-act="bex" data-ym="${ym}" placeholder="min"></div>${ecart}
  <div class="help">Compteur : solde BEX de ${st.soldeInit} min au ${s2d(st.soldeDate).toLocaleDateString('fr-CH')}, plus tes journées terminées depuis. ${dur(travail)} de travail ce mois.</div></div>
  <div class="card"><div class="cal">${cal}</div></div>`;
  html += `<div class="sec">JOURNÉES</div><div class="card list">`;
  html += days.length ? days.map((d) => {
    const dt = s2d(d.date), hol = holiday(d.date), pm = penOf(d).total;
    return `<button class="it" data-act="open" data-date="${d.date}"><div class="d"><small>${JOURS[dt.getDay()]}</small><b>${dt.getDate()}</b></div><div class="m">${fmt(d.priseDebut)} → ${fmt(d.priseFin)} · ${esc(d.type)}<small>${dur(d.travail)}${hol ? ' · ' + hol : ''}${done(d) ? '' : ' · à venir'}</small></div><div style="text-align:right"><div class="chips" style="justify-content:flex-end">${[...new Set(d.pieces.flatMap((p) => p.lignes))].map(chip).join('')}</div><small style="color:var(--accent);font-weight:700">${pm ? '+' + pm + ' min' : ''}</small></div></button>`;
  }).join('') : `<div class="help">Aucune journée importée pour ce mois.</div>`;
  return html + '</div>';
}

function money(v) { return v.toLocaleString('fr-CH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function viewPaie() {
  // Les heures du mois M sont payées sur le salaire du mois M+1
  const ym = curMonth(), [y, m] = ym.split('-').map(Number), payYm = shiftMonth(ym, 1);
  const days = monthDays(ym), fini = days.filter(done);
  const t = { nuitH: 0, repas: 0, sam: 0, dim: 0, travail: 0 };
  // Paie : toutes les journées importées du mois, faites ou à venir
  for (const d of days) { const p = payOf(d); for (const k in t) t[k] += p[k]; }
  const base = num('base');
  const primes = [
    ['Heures de nuit', `${t.nuitH} h`, num('tNuit'), t.nuitH],
    ['Indemnité repas', `${t.repas}`, num('tRepas'), t.repas],
    ['Prime samedi', `${t.sam} j`, num('tSam'), t.sam],
    ['Prime dimanche / férié', `${t.dim} j`, num('tDim'), t.dim]
  ].map(([l, q, taux, n]) => ({ l, q, taux, v: r05(n * taux) }));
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
  <div class="card lines">${primes.map((x) => `<div class="l"><span>${x.l} · ${x.q} × ${money(x.taux)}</span><span>${money(x.v)}</span></div>`).join('')}<div class="l tot"><span>Total primes</span><span>${money(totP)}</span></div></div>
  <div class="sec">DÉDUCTIONS</div>
  <div class="card lines">${ded.map((x) => `<div class="l"><span>${x.l} · ${x.pc} %</span><span>−${money(x.v)}</span></div>`).join('')}<div class="l tot"><span>Total déductions</span><span>−${money(totD)}</span></div></div>
  <div class="help">Salaire de base ${money(base)} · LPP sur le salaire coordonné de ${money(coord)}. ${days.length} journée(s) comptée(s)${aVenir ? `, dont ${aVenir} à venir` : ''}. La pénibilité n\u2019est pas dans la paie : elle va dans ton compteur. Montants arrondis à 5 centimes.</div>`;
}

function viewReglages() {
  const st = S.settings, n = Object.keys(S.days).length;
  const f = (k, label, ph = '', mode = 'decimal') => `<div class="field"><label for="s-${k}">${label}</label><input id="s-${k}" inputmode="${mode}" value="${esc(st[k])}" placeholder="${ph}" data-act="set" data-k="${k}"></div>`;
  return `<div class="h1" style="padding:20px 0 12px">Réglages</div>
  <div class="sec">MES JOURNÉES</div>
  <div class="card"><div class="help">${n} journée(s) enregistrée(s) sur ce téléphone.</div><div class="acts"><button class="btn accent" data-act="import">Importer des PDF</button><button class="btn" data-act="export">Sauvegarder</button><button class="btn" data-act="restore">Restaurer</button></div>
  <div class="help">Sauvegarder crée un fichier avec tes journées, battements et réglages. Envoie-le de la tablette au téléphone, puis Restaurer.</div></div>
  <div class="sec">SAUVEGARDE EN LIGNE</div>
  <div class="card">${!syncConfigured() ? '<div class="help">Pas encore configurée.</div>' : syncUser() ? `<div class="help">Connecté avec ${esc(syncUser().email)}. ${syncState === 'error' ? '<b style="color:var(--accent)">Dernier envoi en échec, réessai à la prochaine modification.</b>' : 'Tes journées, battements et réglages sont copiés automatiquement.'}</div><div class="acts"><button class="btn ghost" data-act="logout">Se déconnecter</button></div>` : '<div class="help">Connecte-toi avec Google : tes données seront copiées en ligne et retrouvées sur n\u2019importe quel appareil, même après avoir effacé les données du navigateur.</div><div class="acts"><button class="btn accent" data-act="login">Se connecter avec Google</button></div>'}</div>
  <div class="sec">FOND DE L\u2019ÉCRAN JOURNÉE</div>
  <div class="card"><div class="acts"><button class="btn" data-act="bg">Choisir une image</button>${localStorage.getItem(BG_KEY) ? '<button class="btn ghost" data-act="bgdel">Retirer</button>' : ''}</div><div class="help">Par exemple le plan du réseau, affiché atténué derrière l\u2019heure.</div></div>
  <div class="sec">PÉNIBILITÉ</div>
  <div class="card">${f('soldeInit', 'Solde BEX de départ (min)', 'min', 'numeric')}<div class="field"><label for="s-soldeDate">Arrêté au</label><input id="s-soldeDate" type="date" value="${esc(st.soldeDate)}" data-act="set" data-k="soldeDate" style="width:150px"></div></div><div class="sec">DÉPÔTS · MINUTES À EXCLURE</div><div class="card"><div class="field" style="padding-top:12px;padding-bottom:4px;border:0"><span style="flex:1"></span><span class="lbl" style="width:70px;text-align:center">DÉPÔT</span><span class="lbl" style="width:72px;text-align:center">DÉBUT</span><span class="lbl" style="width:72px;text-align:center">FIN</span><span style="width:44px"></span></div>${depotList().map((d, i) => `<div class="field"><span style="flex:1"></span><input aria-label="Code du dépôt" value="${esc(d.code)}" data-act="dep" data-i="${i}" data-f="code" style="width:70px;text-align:center"><input aria-label="Minutes à exclure en début de tranche" inputmode="numeric" value="${esc(d.debut)}" placeholder="début" data-act="dep" data-i="${i}" data-f="debut" style="width:72px"><input aria-label="Minutes à exclure en fin de tranche" inputmode="numeric" value="${esc(d.fin)}" placeholder="fin" data-act="dep" data-i="${i}" data-f="fin" style="width:72px"><button class="btn ghost" data-act="depdel" data-i="${i}" aria-label="Retirer ${esc(d.code)}">✕</button></div>`).join('')}<div class="acts"><button class="btn" data-act="depadd">+ Ajouter un dépôt</button></div>
  <div class="help">Début : minutes retirées quand une tranche commence à ce dépôt (sortie du véhicule). Fin : quand elle finit à ce dépôt (rentrée). La rentrée dépôt n'apparaît que pour les tranches qui finissent à un de ces dépôts.</div></div><div class="card">
  <div class="help">Règles du roulement fixe : conduite + battement par tranche (plus de 4h : 4 min, plus de 4h15 ou 4h30 : 8 min, sans additionner), fin après 27h : 10, repos sous 12h : 10, plus de 2 battements sous 5 min : 6, deux tranches sur la même ligne principale : 5.</div></div>
  <div class="sec">LIEUX DE RELÈVE</div>
  <div class="card">${Object.entries(relMap()).sort().map(([c, v]) => `<div class="field"><label for="rl-${esc(c)}">${esc(c)}</label><input id="rl-${esc(c)}" data-act="rel" data-code="${esc(c)}" value="${esc(v)}" autocapitalize="characters" style="width:80px;text-align:center"></div>`).join('')}
  <div class="help">Le PDF donne le code Hastus de l'arrêt (CVIN18). L'app affiche ton abréviation à la place. Un code inconnu t'est demandé sur l'écran Journée. Vide une case pour retirer la correspondance.</div></div>
  <div class="sec">PAIE</div>
  <div class="card">${f('base', 'Salaire de base (CHF)')}${f('tNuit', 'Prime nuit (CHF/h)')}${f('tRepas', 'Indemnité repas (CHF)')}${f('tSam', 'Prime samedi (CHF/jour)')}${f('tDim', 'Prime dimanche/férié (CHF/jour)')}${f('avs', 'AVS (%)')}${f('ac', 'AC (%)')}${f('mat', 'Maternité (%)')}${f('laa', 'Accident LAA (%)')}${f('lpp', 'LPP (%)')}${f('lppCoord', 'Salaire coordonné LPP (% du base)')}</div>
  <div class="sec">DONNÉES</div>
  <div class="card"><div class="acts"><button class="btn ghost" data-act="wipe">Tout effacer</button></div><div class="help">« Tout effacer » vide ce téléphone seulement. Ce qui est sauvegardé en ligne revient à la prochaine connexion.</div></div>`;
}

// ---------- Import ----------
let pdfjs = null;
async function readPdf(file) {
  if (!pdfjs) {
    pdfjs = await import('./vendor/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;
  }
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    pages.push(tc.items.map((it) => ({ x: it.transform[4], y: it.transform[5], str: it.str })));
  }
  return parseTimeCard(pages);
}

async function importPdfs(files) {
  let added = 0, failed = 0, last = null;
  for (const f of files) {
    try {
      const days = await readPdf(f);
      if (!days.length) failed++;
      for (const d of days) { S.days[d.date] = d; touch(d.date); added++; last = d.date; }
    } catch (e) { console.error(e); failed++; }
  }
  save();
  if (last) { ui.sel = last; ui.month = last.slice(0, 7); ui.tab = 'jour'; }
  toast(added ? `${added} journée(s) importée(s)${failed ? `, ${failed} fichier(s) non lu(s)` : ''}` : 'Aucune journée trouvée dans ce PDF');
  render();
}

// ---------- Événements ----------
document.addEventListener('click', (e) => {
  const tab = e.target.closest('.tabs button');
  if (tab) { ui.tab = tab.dataset.tab; render(); window.scrollTo(0, 0); return; }
  const el = e.target.closest('[data-act]');
  if (!el || el.tagName === 'INPUT') return;
  const a = el.dataset.act, dates = sortedDates();
  if (a === 'import') $('#pdfInput').click();
  if (a === 'restore') $('#jsonInput').click();
  if (a === 'bg') $('#bgInput').click();
  if (a === 'depadd') { depotList().push({ code: '', debut: '', fin: '' }); touch('_meta'); save(); render(); }
  if (a === 'depdel') { depotList().splice(Number(el.dataset.i), 1); touch('_meta'); save(); render(); }
  if (a === 'relpick') { relMap()[el.dataset.code] = el.dataset.v; touch('_meta'); save(); render(); toast(`${el.dataset.code} = ${el.dataset.v}`); }
  if (a === 'login') signIn().catch((err) => toast('Connexion impossible : ' + (err.code || err.message)));
  if (a === 'logout') signOut().then(render);
  if (a === 'bgdel') { localStorage.removeItem(BG_KEY); render(); }
  if (a === 'prev' || a === 'next') { const i = dates.indexOf(ui.sel) + (a === 'next' ? 1 : -1); if (dates[i]) ui.sel = dates[i]; render(); }
  if (a === 'toggle') { const k = el.dataset.k; const pi = Number(k.split('-').pop()); ui.open[k] = !(ui.open[k] ?? pi === 0); render(); }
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
  if (el.dataset.act === 'excl') {
    const date = el.dataset.date; S.excl[date] = S.excl[date] || {};
    if (el.value === '') delete S.excl[date][el.dataset.k]; else S.excl[date][el.dataset.k] = Number(el.value);
    touch(date); save(); render();
  }
  if (el.dataset.act === 'set') { S.settings[el.dataset.k] = el.value.trim().replace(',', '.'); touch('_meta'); save(); }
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
    for (const [d, r] of Object.entries(data.excl || {})) S.excl[d] = { ...(S.excl[d] || {}), ...r };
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
  for (const [d, r] of Object.entries(inc.days)) { S.days[d] = r.day; S.real[d] = r.real || {}; S.excl[d] = r.excl || {}; S.upd[d] = r.upd || 0; }
  if (inc.meta) { S.settings = { ...DEFAULT_SETTINGS, ...(inc.meta.settings || {}) }; S.bex = inc.meta.bex || {}; S.upd._meta = inc.meta.upd || 0; }
  save(); render();
}, (st) => {
  if (st === 'synced' && syncState !== 'synced') toast('Sauvegarde en ligne à jour');
  if (st === 'error') toast('Sauvegarde en ligne impossible pour le moment');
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
