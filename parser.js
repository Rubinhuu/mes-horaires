// Lecture des cartes d'agent HASTUS (DriverTimeCard) TPG.
// Entrée : pour chaque page, la liste des morceaux de texte de pdf.js { x, y, str }.
// Sortie : une liste de journées.

export function toMin(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function fmt(min) {
  if (min == null) return '';
  const h = Math.floor(min / 60), m = min % 60;
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}

// Regroupe les morceaux d'une page en lignes (même hauteur), de haut en bas.
function rowsOf(items) {
  const rows = new Map();
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const y = Math.round(it.y);
    let key = y;
    for (const k of rows.keys()) if (Math.abs(k - y) <= 2) { key = k; break; }
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key).push({ x: it.x, str: it.str });
  }
  return [...rows.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([y, its]) => ({ y, items: its.sort((a, b) => a.x - b.x) }));
}

const HEADER_ROW = /(\d{1,2}\s*-\s*\d{1,3})\s+(\d{1,2}:\d{2})\s+(\S+)\s+(\d{1,2}:\d{2})\s+(\d{1,2}:\d{2})\s+(\S+)\s+(\d{1,2}:\d{2})/;
const TRIP = /^(\S+)\s*\/\s*(\d+)\s*([a-zA-Z])?$/;
const STOP = /^(?:([a-zA-Z])\s+)?(.+?)\.{2,}\s*(\d{1,2}:\d{2})([a-zA-Z]?)$/;

export function parseTimeCard(pages) {
  const days = [];
  let day = null;
  let notesMode = false;

  for (const [pageIdx, pageItems] of pages.entries()) {
    const rows = rowsOf(pageItems);
    // Le corps est en deux colonnes : on lit la gauche puis la droite.
    const left = [], right = [];
    let inBody = false;
    notesMode = false;

    for (const row of rows) {
      const text = row.items.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();

      const dateM = /^(\S+)\s+(\d{2})\/(\d{2})\/(\d{4})/.exec(text);
      if (dateM) {
        day = {
          id: dateM[1], date: `${dateM[4]}-${dateM[3]}-${dateM[2]}`,
          agent: '', matricule: '', type: '', pieces: [], notes: {}, messages: [], page: pageIdx + 1
        };
        days.push(day);
        inBody = false;
        continue;
      }
      if (!day) continue;

      if (/^Notes:/.test(text)) { notesMode = 'notes'; inBody = false; }
      if (/^Messages:/.test(text)) { notesMode = 'messages'; inBody = false; continue; }
      if (/^HASTUS/.test(text)) { notesMode = false; continue; }

      if (notesMode === 'notes') {
        for (const it of row.items) {
          const n = /^([a-zA-Z])\s+(.+)$/.exec(it.str.trim());
          if (n) day.notes[n[1]] = n[2].replace(/\s+,/g, ',').replace(/\s+\./g, '.').replace(/l' /g, "l'");
        }
        continue;
      }
      if (notesMode === 'messages') { day.messages.push(text); continue; }

      if (!inBody) {
        const h = HEADER_ROW.exec(text);
        if (h) {
          const before = text.slice(0, h.index).trim();
          const typeM = /(\S+)$/.exec(before);
          if (typeM && day.pieces.length === 0) {
            day.type = typeM[1];
            day.agent = before.slice(0, typeM.index).trim();
          }
          day.pieces.push({
            voiture: h[1].replace(/\s+/g, ' '),
            priseDebut: toMin(h[2]), lieuDebut: h[3], debut: toMin(h[4]),
            fin: toMin(h[5]), lieuFin: h[6], priseFin: toMin(h[7]), segments: []
          });
          continue;
        }
        const mat = /^\((\d+)\)$/.exec(text);
        if (mat) { day.matricule = mat[1]; inBody = true; continue; }
        if (/^Voiture\b/.test(text) && day.pieces.length) inBody = true;
        else continue;
      }

      // Corps : séparation des colonnes au milieu de la page.
      const l = row.items.filter((i) => i.x < 300);
      const r = row.items.filter((i) => i.x >= 300);
      if (l.length) left.push(l);
      if (r.length) right.push(r);
    }

    if (day) readBody([...left, ...right], day);
  }

  for (const d of days) finishDay(d);
  return days.filter((d) => d.pieces.length);
}

function readBody(lines, day) {
  let pieceIdx = day._pieceIdx ?? -1;
  let seg = day._seg ?? null;

  for (const items of lines) {
    const text = items.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();

    const v = /^Voiture\s+(\d{1,2}\s*-\s*\d{1,3})/.exec(text);
    if (v) {
      const name = v[1].replace(/\s+/g, ' ');
      const found = day.pieces.findIndex((p, i) => i > pieceIdx && p.voiture === name);
      pieceIdx = found >= 0 ? found : pieceIdx + 1;
      seg = null;
      continue;
    }
    const c = /^Coupure\s+(.+?)\s+(\d{1,2}:\d{2})\s+(\d{1,2}:\d{2})/.exec(text);
    if (c) { day.coupure = { label: c[1], debut: toMin(c[2]), fin: toMin(c[3]) }; seg = null; continue; }

    const piece = day.pieces[pieceIdx];
    if (!piece) continue;

    for (const it of items) {
      const s = it.str.trim();
      if (s === '-') continue;
      const t = TRIP.exec(s);
      if (t) {
        seg = { ligne: t[1] === '-' ? null : t[1], course: t[2], hlp: t[1] === '-', stops: [] };
        piece.segments.push(seg);
        continue;
      }
      const st = STOP.exec(s);
      if (st && seg) {
        seg.stops.push({
          nom: st[2].trim(), heure: toMin(st[3]),
          note: [st[1], st[4]].filter(Boolean).join('') || null
        });
      }
    }
  }
  day._pieceIdx = pieceIdx;
  day._seg = seg;
}

function finishDay(d) {
  delete d._pieceIdx; delete d._seg;
  for (const p of d.pieces) {
    p.segments = p.segments.filter((s) => s.stops.length);
    for (const s of p.segments) {
      s.debut = s.stops[0].heure;
      s.fin = s.stops[s.stops.length - 1].heure;
      s.de = s.stops[0].nom;
      s.vers = s.stops[s.stops.length - 1].nom;
    }
    // Battements : temps d'attente entre deux segments qui se suivent.
    p.battements = [];
    for (let i = 1; i < p.segments.length; i++) {
      const gap = p.segments[i].debut - p.segments[i - 1].fin;
      if (gap > 0) p.battements.push({ apres: i - 1, lieu: p.segments[i].de, pdf: gap, apresHlp: p.segments[i - 1].hlp });
    }
    const last = p.segments[p.segments.length - 1];
    p.rentreeDepot = last && p.priseFin > last.fin ? { debut: last.fin, fin: p.priseFin } : null;
    p.lignes = [...new Set(p.segments.filter((s) => s.ligne).map((s) => s.ligne))];
  }
  d.priseDebut = d.pieces[0]?.priseDebut ?? null;
  d.priseFin = d.pieces[d.pieces.length - 1]?.priseFin ?? null;
  d.travail = d.pieces.reduce((a, p) => a + (p.priseFin - p.priseDebut), 0);
}
