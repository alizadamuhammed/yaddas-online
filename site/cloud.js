'use strict';
// Online sync (Supabase): the signed-in account's records in the `items` table,
// pictures and book PDFs in the private Storage bucket `images` under '<uid>/<path>'.
// Same rule as GitHub sync: the newer `updated` wins (the server enforces it too).
// Works offline: what has not reached the server is simply sent on the next run.

const CLOUD_PAGE = 500;      // rows per pull request
const CLOUD_BATCH = 200;     // rows per upsert
const CLOUD_OVERLAP = 60e3;  // re-read the last minute: a slow write may commit after a newer one
const MOVED_KEY = 'yaddas-online.moved-to';   // the account this device's signed-out notes were given to

// Per-account sync state on this device:
//   ts    server_updated of the newest row pulled
//   sent  id -> the `updated` the server has (what is not equal is still to send)
//   imgs  path -> 1 for files known to be in Storage; fails: path -> failed uploads
const cloudKey = () => scopePrefix(scopeUid) + 'cloud';
const freshCloud = () => ({ ts: null, last: 0, sent: {}, imgs: {}, fails: {} });
function loadCloud() {
  if (!scopeUid) return freshCloud();
  try { return { ...freshCloud(), ...JSON.parse(localStorage.getItem(cloudKey()) || '{}') }; } catch { return freshCloud(); }
}
let cloud = loadCloud();
const saveCloud = () => { if (scopeUid) localStorage.setItem(cloudKey(), JSON.stringify(cloud)); };

let cloudTimer = null, cloudRunning = false, cloudAgain = false;
const cloudOn = () => !!(sb && account.user && scopeUid === account.user.id);
const pendingItems = () => items.filter(i => (i.updated || 0) !== cloud.sent[i.id]);

function setCloudStatus(kind, detail = '') {
  cloudState = cloudOn() ? { kind, detail, last: cloud.last } : null;
  renderSyncPill();
}

function scheduleCloud(delay = 1500) {
  if (!cloudOn()) return;
  clearTimeout(cloudTimer);
  cloudTimer = setTimeout(runCloud, delay);
}

function cloudErrorText(err) {
  const msg = String(err?.message || err || '');
  if (!navigator.onLine || /failed to fetch|networkerror|load failed/i.test(msg)) return 'İnternet bağlantısı yoxdur';
  if (err?.status === 401 || /jwt/i.test(msg)) return 'Sessiyanın vaxtı bitib: hesabdan çıxıb yenidən daxil olun';
  if (err?.code === '42P01' || err?.code === 'PGRST205') return 'Bazada cədvəl yoxdur (supabase/001_schema.sql işlədilməyib)';
  return msg || 'Naməlum xəta';
}

async function runCloud() {
  if (!cloudOn()) return;
  if (cloudRunning) { cloudAgain = true; return; }
  if (!navigator.onLine) { setCloudStatus('offline'); return; }
  cloudRunning = true;
  setCloudStatus('busy');
  const uid = scopeUid;
  const stale = () => scopeUid !== uid || account.user?.id !== uid;   // signed out or switched meanwhile
  try {
    // Pictures first, so another device rarely gets a record whose picture is missing; books last.
    // A Storage setup problem must not stop the notes themselves from syncing.
    let fileErr = null;
    const files = filter => cloudUploadFiles(filter, stale).catch(err => { if (!err.setup) throw err; fileErr = err; });
    await files(p => !p.startsWith('books/'));
    if (stale()) return;
    await cloudPull(uid, stale);
    if (stale()) return;
    await cloudPush(uid, stale);
    if (stale()) return;
    if (!fileErr) await files(p => p.startsWith('books/'));
    if (stale()) return;
    if (fileErr) throw fileErr;
    cloud.last = Date.now();
    saveCloud();
    setCloudStatus('ok');
  } catch (err) {
    if (!stale()) setCloudStatus('error', cloudErrorText(err));
  } finally {
    cloudRunning = false;
    if (cloudAgain) { cloudAgain = false; scheduleCloud(0); }
  }
}

async function cloudPull(uid, stale) {
  const since = cloud.ts ? new Date(Date.parse(cloud.ts) - CLOUD_OVERLAP).toISOString() : null;
  let after = 0, newest = cloud.ts, gotNew = false;
  for (;;) {
    let q = sb.from('items').select('id,data,updated,server_updated,server_seq')
      .eq('owner', uid).gt('server_seq', after).order('server_seq', { ascending: true }).limit(CLOUD_PAGE);
    if (since) q = q.gte('server_updated', since);
    const { data: rows, error } = await q;
    if (error) throw error;
    if (stale()) return;
    const good = rows.filter(r => r.data && typeof r.data === 'object' && r.data.id === r.id);
    const had = new Map(items.map(i => [i.id, i.updated || 0]));
    items = mergeItems(items, good.map(r => r.data));
    for (const r of good) {
      const cur = byId(r.id);
      if (cur && (cur.updated || 0) === r.updated) cloud.sent[r.id] = r.updated;
      if (!had.has(r.id) || r.updated > had.get(r.id)) gotNew = true;
    }
    for (const r of rows) if (!newest || Date.parse(r.server_updated) > Date.parse(newest)) newest = r.server_updated;
    if (rows.length) after = rows[rows.length - 1].server_seq;
    if (rows.length < CLOUD_PAGE) break;
  }
  cloud.ts = newest;
  saveCloud();
  if (gotNew) {
    saveLocal();
    render();
    scheduleSync();   // GitHub, if it is on, gets them too
  }
}

async function cloudPush(uid, stale) {
  const todo = pendingItems();
  for (let i = 0; i < todo.length; i += CLOUD_BATCH) {
    const batch = todo.slice(i, i + CLOUD_BATCH).map(it => ({ it, updated: it.updated || 0, data: JSON.parse(JSON.stringify(it)) }));
    const rows = batch.map(b => ({ owner: uid, id: b.data.id, type: b.data.type, data: b.data, updated: b.updated, deleted: !!b.data.deleted }));
    const { error } = await sb.from('items').upsert(rows, { onConflict: 'owner,id' });
    if (error) throw error;
    if (stale()) return;
    for (const b of batch) cloud.sent[b.data.id] = b.updated;
    saveCloud();
  }
}

// ---------- Storage ----------
const cloudPath = path => `${scopeUid}/${path}`.split('/').map(encodeURIComponent).join('/');
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf' };
const mimeOf = path => MIME[(path.match(/\.(\w+)$/)?.[1] || '').toLowerCase()] || 'image/jpeg';

async function storageFetch(method, url, body) {
  const token = (await sb.auth.getSession()).data.session?.access_token;
  if (!token) throw Object.assign(new Error('JWT missing'), { status: 401 });
  return fetch(`${SUPABASE_URL}/storage/v1/object/${url}`, {
    method,
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': mimeOf(url), 'x-upsert': 'true' } : {}) },
    body,
  });
}

// Every file a live record points at.
function filePaths() {
  const out = new Set();
  for (const it of live()) {
    for (const p of it.images || []) out.add(p);
    if (it.type === 'book' && it.file) out.add(it.file);
  }
  return [...out];
}

// Upload files that are on this device but not yet in Storage. A file that keeps
// failing (e.g. a PDF over 50 MB) is given up after 3 tries, so it never blocks the notes.
async function cloudUploadFiles(filter, stale) {
  for (const path of filePaths().filter(p => filter(p) && !cloud.imgs[p] && (cloud.fails[p] || 0) < 3)) {
    const rec = await getImageRec(path).catch(() => null);
    if (stale()) return;
    if (!rec) continue;   // not on this device: the device that has it uploads it
    const res = await storageFetch('POST', 'images/' + cloudPath(path), rec.blob);   // offline: throws, tried again later
    if (stale()) return;
    if (res.status === 401 || res.status === 403) throw Object.assign(new Error('Storage icazəsi yoxdur'), { status: res.status });
    if (res.ok) cloud.imgs[path] = 1;
    else {
      // A missing bucket is a setup problem, not this file's fault: do not count it as a try.
      const text = await res.text().catch(() => '');
      if (/bucket not found/i.test(text)) throw Object.assign(new Error('Storage-də "images" bucket-i yoxdur (supabase/002_storage.sql işlədilməyib)'), { setup: true });
      cloud.fails[path] = (cloud.fails[path] || 0) + 1;
    }
    saveCloud();
  }
}

// Called by imageUrl() in images.js when a file is not on this device.
async function cloudDownloadImage(path) {
  if (!cloudOn()) return null;
  const res = await storageFetch('GET', 'authenticated/images/' + cloudPath(path));
  if (!res.ok) return null;
  const rec = { path, blob: await res.blob(), pending: !!syncCfg };   // GitHub, if on, gets a copy too
  await putImageRec(rec);
  cloud.imgs[path] = 1;
  saveCloud();
  return rec;
}

// ---------- Switching accounts ----------
// Each account has its own notes, GitHub settings and sync state on this device.
function switchScope(uid) {
  saveLocal();
  clearTimeout(syncTimer);
  clearTimeout(cloudTimer);
  scopeUid = uid;
  if (uid) localStorage.setItem(UID_KEY, uid); else localStorage.removeItem(UID_KEY);
  STORE_KEY = scopePrefix(uid) + 'v1';
  SYNC_KEY = scopePrefix(uid) + 'sync';
  items = loadLocal();
  syncCfg = JSON.parse(localStorage.getItem(SYNC_KEY) || 'null');
  cloud = loadCloud();
  rv = null;   // a review of the other account's cards
  document.querySelectorAll('dialog[open]').forEach(d => { if (d.id !== 'account-dialog') d.close(); });
  render();
  setSyncStatus(syncCfg ? 'busy' : 'off');
  if (syncCfg) runSync();
}

// First sign-in on this device: offer the notes made while signed out. Asked once per account.
function offerDeviceNotes(uid) {
  const askedKey = scopePrefix(uid) + 'asked';
  if (localStorage.getItem(askedKey)) return;
  localStorage.setItem(askedKey, '1');
  let guest = [];
  try { guest = JSON.parse(localStorage.getItem(scopePrefix(null) + 'v1') || 'null')?.items || []; } catch { /* none */ }
  const n = guest.filter(i => !i.deleted && i.type !== 'session').length;
  const movedTo = localStorage.getItem(MOVED_KEY);
  if (!n || (movedTo && movedTo !== uid)) return;   // already given to another account
  if (!confirm(`Bu cihazdakı ${n} qeyd hesabınıza yüklənsin?\n\n“Cancel” seçsəniz, onlar bu cihazda qalacaq və hesabdan çıxanda görünəcək.`)) return;
  items = mergeItems(items, guest);
  saveLocal();
  render();
  localStorage.setItem(MOVED_KEY, uid);
  const guestSync = JSON.parse(localStorage.getItem(scopePrefix(null) + 'sync') || 'null');
  if (guestSync && !syncCfg && confirm(`GitHub sinxronu (${guestSync.repo}) bu hesabda da davam etsin?`)) {
    syncCfg = guestSync;
    localStorage.setItem(SYNC_KEY, JSON.stringify(syncCfg));
    setSyncStatus('busy');
    runSync();
  }
}

// Explicit "Çıxış": warn about unsent changes. Returns false to stay signed in.
let dropOnSignOut = null;
function cloudBeforeSignOut() {
  if (!scopeUid) return true;
  const n = pendingItems().length;
  if (n && !confirm(`${n} dəyişiklik hələ hesaba göndərilməyib. Çıxsanız, onlar bu cihazda qalacaq və yenidən daxil olanda göndəriləcək. Çıxılsın?`)) return false;
  // Nothing unsent: the account's copy on this device is not needed (it is all on the server).
  dropOnSignOut = n ? null : scopeUid;
  return true;
}

accountListeners.push(({ user }) => {
  const uid = user?.id || null;
  if (uid !== scopeUid) switchScope(uid);
  if (!uid) {
    if (dropOnSignOut) {
      for (const k of ['v1', 'cloud']) localStorage.removeItem(scopePrefix(dropOnSignOut) + k);
      dropOnSignOut = null;
    }
    cloudState = null;
    setSyncStatus(syncCfg ? ghState.kind : 'off', ghState.detail);
    return;
  }
  offerDeviceNotes(uid);
  setCloudStatus('busy');
  runCloud();
});

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleCloud(200); });
window.addEventListener('online', () => scheduleCloud(200));
window.addEventListener('offline', () => { if (cloudOn()) setCloudStatus('offline'); });
// Changes from other devices also arrive while the app stays open.
setInterval(() => { if (document.visibilityState === 'visible') scheduleCloud(0); }, 60e3);
