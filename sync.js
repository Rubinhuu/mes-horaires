// Sauvegarde en ligne dans Firestore, liée au compte Google.
// Structure : users/{uid}/days/{date} = { day, real, excl, upd }  et  users/{uid}/meta/main = { settings, bex, upd }
import { FIREBASE_CONFIG } from './firebase-config.js';

const V = '10.12.2';
const CDN = `https://www.gstatic.com/firebasejs/${V}`;
let fb = null, user = null, onChange = () => {};
const dirty = new Set();
let timer = null;

export const syncConfigured = () => !!FIREBASE_CONFIG.apiKey;
export const syncUser = () => user;

export async function initSync(getState, applyRemote, notify) {
  if (!syncConfigured()) return;
  onChange = notify;
  const [{ initializeApp }, auth, fs] = await Promise.all([
    import(`${CDN}/firebase-app.js`), import(`${CDN}/firebase-auth.js`), import(`${CDN}/firebase-firestore.js`)
  ]);
  const app = initializeApp(FIREBASE_CONFIG);
  fb = { auth, fs, a: auth.getAuth(app), db: fs.getFirestore(app) };
  await auth.setPersistence(fb.a, auth.browserLocalPersistence);
  auth.getRedirectResult(fb.a).then(keepToken).catch(() => {});
  auth.onAuthStateChanged(fb.a, async (u) => {
    user = u;
    onChange('auth');
    if (u) {
      try { await pullAndMerge(getState, applyRemote); onChange('synced'); }
      catch (e) { console.error(e); onChange('error'); }
    }
  });
}

// Jeton Google Agenda : donné par Google à la connexion, valable environ 1 heure
const TOKEN_KEY = 'mesHoraires.calToken';
function keepToken(result) {
  const cred = result && fb.auth.GoogleAuthProvider.credentialFromResult(result);
  if (cred?.accessToken) {
    try { localStorage.setItem(TOKEN_KEY, JSON.stringify({ t: cred.accessToken, exp: Date.now() + 55 * 60000 })); } catch {}
    onChange('token');
  }
}
export function calToken() {
  try { const v = JSON.parse(localStorage.getItem(TOKEN_KEY)); return v && v.exp > Date.now() ? v.t : null; } catch { return null; }
}
export function calTokenExp() { try { const v = JSON.parse(localStorage.getItem(TOKEN_KEY)); return v ? v.exp : 0; } catch { return 0; } }
export function dropToken() { try { localStorage.removeItem(TOKEN_KEY); } catch {} }

export async function signIn() {
  if (!fb) return;
  const p = new fb.auth.GoogleAuthProvider();
  p.addScope('https://www.googleapis.com/auth/calendar.events');
  if (user?.email) p.setCustomParameters({ login_hint: user.email });
  try { keepToken(await fb.auth.signInWithPopup(fb.a, p)); }
  catch (e) {
    if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'].includes(e.code)) await fb.auth.signInWithRedirect(fb.a, p);
    else throw e;
  }
}
export async function signOut() { dropToken(); if (fb) await fb.auth.signOut(fb.a); }

const dayRef = (date) => fb.fs.doc(fb.db, 'users', user.uid, 'days', date);
const metaRef = () => fb.fs.doc(fb.db, 'users', user.uid, 'meta', 'main');

async function pullAndMerge(getState, applyRemote) {
  const { getDocs, getDoc, collection } = fb.fs;
  const S = getState();
  const [snap, meta] = await Promise.all([getDocs(collection(fb.db, 'users', user.uid, 'days')), getDoc(metaRef())]);
  const remoteDates = new Set();
  const incoming = { days: {}, meta: null };
  snap.forEach((d) => {
    const r = d.data(); remoteDates.add(d.id);
    if ((S.deleted?.[d.id] || 0) >= (r.upd || 0)) { dirty.add(d.id); return; } // supprimée sur ce téléphone
    if (!S.days[d.id] || (r.upd || 0) > (S.upd[d.id] || 0)) incoming.days[d.id] = r;
    else if ((S.upd[d.id] || 0) > (r.upd || 0)) dirty.add(d.id);
  });
  for (const date of Object.keys(S.days)) if (!remoteDates.has(date)) dirty.add(date);
  if (meta.exists()) {
    const m = meta.data();
    if ((m.upd || 0) > (S.upd._meta || 0)) incoming.meta = m; else if ((S.upd._meta || 0) > (m.upd || 0)) dirty.add('_meta');
  } else dirty.add('_meta');
  applyRemote(incoming);
  await flush(getState);
}

export function markDirty(key, getState) {
  if (!user) return;
  dirty.add(key);
  clearTimeout(timer);
  timer = setTimeout(() => flush(getState).catch((e) => { console.error(e); onChange('error'); }), 1200);
}

const clean = (o) => JSON.parse(JSON.stringify(o ?? {}));

async function flush(getState) {
  if (!user || !dirty.size) return;
  const S = getState(), batch = fb.fs.writeBatch(fb.db);
  let n = 0;
  for (const key of [...dirty]) {
    if (key === '_meta') batch.set(metaRef(), { settings: clean(S.settings), bex: clean(S.bex), usages: clean(S.usages), upd: S.upd._meta || Date.now() });
    else if (S.days[key]) batch.set(dayRef(key), { day: clean(S.days[key]), real: clean(S.real[key]), excl: clean(S.excl[key]), acc: clean(S.acc[key]), upd: S.upd[key] || Date.now() });
    else batch.delete(dayRef(key));
    dirty.delete(key);
    if (++n >= 400) break;
  }
  await batch.commit();
  if (dirty.size) return flush(getState);
  onChange('saved');
}
