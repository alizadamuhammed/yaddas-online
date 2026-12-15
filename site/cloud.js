'use strict';
// Online sync (Supabase): the signed-in account's records in the `items` table,
// pictures and book PDFs in the private Storage bucket `images` under '<uid>/<path>'.
// Same rule as GitHub sync: the newer `updated` wins (the server enforces it too).
// Works offline: what has not reached the server is simply sent on the next run.

const CLOUD_PAGE = 500;      // rows per pull request
const CLOUD_BATCH = 200;     // rows per upsert
const CLOUD_OVERLAP = 60e3;  // re-read the last minute: a slow write may commit after a newer one
const OFFERED_KEY = 'yaddas-online.guest-offered';   // newest `updated` of the signed-out notes already offered

// Per-account sync state on this device:
//   ts    server_updated of the newest row pulled
//   sent  id -> the `updated` the server has (what is not equal is still to send)
//   imgs  path -> 1 for files known to be in Storage; fails: path -> failed uploads
const cloudKey = uid => scopePrefix(uid) + 'cloud';
const freshCloud = () => ({ ts: null, last: 0, sent: {}, imgs: {}, fails: {} });
let cloud = freshCloud();
// Kept in IndexedDB next to the notes (`sent` alone is ~50 bytes a note).
scopeLoaders.push(async uid => {
  cloud = freshCloud();
  if (uid) cloud = { ...cloud, ...((await kvGet(cloudKey(uid)).catch(() => null)) || {}) };
});
const saveCloud = () => { if (scopeUid && itemsLoaded) kvSave(cloudKey(scopeUid), cloud); };

let cloudTimer = null, cloudRunning = false, cloudAgain = false;
const cloudOn = () => !!(sb && account.user && scopeUid === account.user.id && itemsLoaded);
const pendingOf = (list, c) => list.filter(i => (i.updated || 0) !== c.sent[i.id]);
const pendingItems = () => pendingOf(items, cloud);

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
    const files = filter => cloudUploadFiles(filter, stale, uid).catch(err => { if (!err.setup) throw err; fileErr = err; });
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
    // visibility goes along (the server derives it from data.visibility anyway: 005_sharing.sql).
    const rows = batch.map(b => ({ owner: uid, id: b.data.id, type: b.data.type, data: b.data, updated: b.updated, deleted: !!b.data.deleted,
      visibility: b.data.deleted ? 'private' : visOf(b.data) }));
    const { error } = await sb.from('items').upsert(rows, { onConflict: 'owner,id' });
    if (error) throw error;
    if (stale()) return;
    for (const b of batch) cloud.sent[b.data.id] = b.updated;
    saveCloud();
  }
}

// ---------- Storage ----------
const cloudPath = (path, uid = scopeUid) => `${uid}/${path}`.split('/').map(encodeURIComponent).join('/');
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf' };
const mimeOf = path => MIME[(path.match(/\.(\w+)$/)?.[1] || '').toLowerCase()] || 'image/jpeg';

async function storageFetch(method, url, body, uid) {
  const session = (await sb.auth.getSession()).data.session;
  const token = session?.access_token;
  if (!token) throw Object.assign(new Error('JWT missing'), { status: 401 });
  // A file of one account is never sent with another account's session (switched meanwhile).
  if (uid && session.user?.id !== uid) throw Object.assign(new Error('Hesab dəyişib'), { stale: true });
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
async function cloudUploadFiles(filter, stale, uid) {
  for (const path of filePaths().filter(p => filter(p) && !cloud.imgs[p] && (cloud.fails[p] || 0) < 3)) {
    const rec = await getImageRec(path).catch(() => null);
    if (stale()) return;
    if (!rec) continue;   // not on this device: the device that has it uploads it
    const res = await storageFetch('POST', 'images/' + cloudPath(path, uid), rec.blob, uid);   // offline: throws, tried again later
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
  const rec = { path, blob: await res.blob(), pending: true, sent: [] };   // a GitHub repo whose notes point at it gets a copy too
  await putImageRec(rec);
  cloud.imgs[path] = 1;
  saveCloud();
  return rec;
}

// ---------- Switching accounts ----------
// Each account has its own notes, GitHub settings, friends and sync state on this device.
// Switches run one after another; each resolves to what the old account had ({ uid, items, cloud }).
let scopeChain = Promise.resolve();
function switchScope(uid) {
  const next = scopeChain.then(() => doSwitchScope(uid));
  scopeChain = next.catch(err => { setStoreError(err); return null; });
  return scopeChain;
}

async function doSwitchScope(uid) {
  await dataReady;
  if (uid === scopeUid) return null;
  // What is open belongs to the old account: close it there (the book's page is saved there).
  if (typeof closeReader === 'function') closeReader(false);
  const lost = unsavedTexts();
  const old = { uid: scopeUid, items, cloud };
  saveLocal();
  saveCloud();
  clearTimeout(syncTimer);
  clearTimeout(cloudTimer);
  itemsLoaded = false;   // until the new account's notes are read, nothing is saved
  scopeUid = uid;
  STORE_KEY = scopePrefix(uid) + 'v1';
  SYNC_KEY = scopePrefix(uid) + 'sync';
  syncCfg = JSON.parse(localStorage.getItem(SYNC_KEY) || 'null');
  items = [];   // what is written while loading lands here and is merged in (loadScope)
  rv = null;   // a review of the other account's cards
  document.querySelectorAll('dialog[open]').forEach(d => { if (d.id !== 'account-dialog') d.close(); });
  render();
  await saveScopeUid(uid);
  const more = await loadScope(uid);
  itemsLoaded = true;
  if (more) { saveLocal(); scheduleCloud(); }
  render();
  setSyncStatus(syncCfg ? 'busy' : 'off');
  if (syncCfg) runSync();
  if (lost.length) alert('Hesab dəyişdi, açıq pəncərə bağlandı. Bu mətn saxlanmamışdı (lazımdırsa, köçürüb yenidən yazın):\n\n' + lost.join('\n\n———\n\n'));
  return old;
}

// Typed text that a switch would throw away: the editors and the quick draft box.
function unsavedTexts() {
  const out = [];
  const check = (open, text, id) => {
    const t = text.trim(), cur = id && byId(id);
    if (open && t && (!cur || cur.text !== t)) out.push(t);
  };
  check(dialog.open, form.text.value, editingId);
  if (typeof qDialog !== 'undefined') check(qDialog.open, qForm.text.value, qEditingId);
  const quick = document.getElementById('draft-input');
  if (quick?.value.trim()) { out.push(quick.value.trim()); quick.value = ''; }
  return out;
}

// ---------- Notes made while signed out ----------
// They are offered to the account once: those changed since the last offer (to any account).
// "Cancel" is remembered for the device, so another person's account is not offered them later;
// the button in the account window still moves them by hand.
// Moved notes leave the signed-out list (no copy stays behind to come back later).
const GUEST_KEY = scopePrefix(null) + 'v1';
const GUEST_SYNC_KEY = scopePrefix(null) + 'sync';
const guestLive = async () => (await readItems(GUEST_KEY)).filter(i => !i.deleted);
const countable = list => list.filter(i => i.type !== 'session').length;

// Versions before the offer rule kept 'moved-to' (whom the notes were given to) and
// '<account>.asked': the notes were offered already, so they count as offered now.
function migrateOfferKeys(guest) {
  const old = Object.keys(localStorage).filter(k => k === 'yaddas-online.moved-to' || /^yaddas-online\.u\.[^.]+\.asked$/.test(k));
  if (!old.length) return;
  if (localStorage.getItem(OFFERED_KEY) == null) lsSet(OFFERED_KEY, guest.reduce((m, i) => Math.max(m, i.updated || 0), 0));
  for (const k of old) localStorage.removeItem(k);
}

async function offerDeviceNotes(uid) {
  await flushSaves();
  const guest = await guestLive();
  migrateOfferKeys(guest);
  const seen = +localStorage.getItem(OFFERED_KEY) || 0;
  const fresh = guest.filter(i => (i.updated || 0) > seen);
  const n = countable(fresh);
  if (!n || scopeUid !== uid) return;
  lsSet(OFFERED_KEY, guest.reduce((m, i) => Math.max(m, i.updated || 0), seen));
  if (!confirm(`Bu cihazda hesabsız yazılmış ${n} qeyd var. Hesabınıza köçürülsün?\n\n` +
    'Köçürüləndən sonra onlar hesabınızda olacaq (hesabsız rejimdə yox). ' +
    '“Cancel” seçsəniz, bu cihazda hesabsız qalacaq və bir daha avtomatik soruşulmayacaq; sonra “Hesab” pəncərəsindəki düymə ilə köçürmək olar.')) return;
  await moveGuestNotes(uid, fresh);
}

// GitHub sync belongs to one side only: the account or the signed-out notes, never both
// (else the repo would carry notes from one side to the other).
// Moving NEVER writes to the GitHub repo: no deletion marks, nothing removed. The repo may be
// shared with another device or with the original app (same data.json), where a deletion
// mark would delete the user's real notes. Only a note deleted by hand is deleted in GitHub.
async function moveGuestNotes(uid, list) {
  if (scopeUid !== uid || !list.length) return 0;
  await flushSaves();
  const all = await readItems(GUEST_KEY);
  const ids = new Set(list.map(i => i.id));
  const rest = all.filter(i => !ids.has(i.id));
  const guestSync = JSON.parse(localStorage.getItem(GUEST_SYNC_KEY) || 'null');
  let takeGh = false;
  if (guestSync && !rest.some(i => !i.deleted)) {
    if (syncCfg?.repo === guestSync.repo) takeGh = true;
    else if (!syncCfg) takeGh = confirm(`Hesabsız rejimdə GitHub sinxronu (${guestSync.repo}) qoşulub. O da hesaba keçsin?\n\n` +
      `“OK”: ${guestSync.repo} bundan sonra bu hesabla sinxronlaşacaq.\n` +
      '“Cancel”: GitHub hesabsız rejimdə qalır. Köçürülən qeydlər GitHub-da olduğu kimi qalır (heç nə silinmir), ' +
      'sadəcə bu cihazda hesabsız rejimdə bir daha göstərilmir.');
  }
  // With GitHub the hand-made deletions go along too, so the repo cannot bring those notes back.
  items = mergeItems(items, takeGh ? all.filter(i => ids.has(i.id) || i.deleted) : list);
  await saveLocal();
  if (storeError) { alert('Köçürülmədi: ' + storeError); return 0; }
  if (takeGh) {
    if (!syncCfg) { syncCfg = guestSync; lsSet(SYNC_KEY, JSON.stringify(syncCfg)); }
    localStorage.removeItem(GUEST_SYNC_KEY);
    localStorage.removeItem(GUEST_SYNC_KEY + '.last');
    await kvSave(GUEST_KEY, { version: 1, items: [] });
  } else {
    // The signed-out side keeps its repo (if any): remember the moved ids, so its sync
    // neither shows them again nor deletes them (runSync in sync.js).
    if (guestSync) {
      const moved = new Set((await kvGet(MOVED_KEY).catch(() => null)) || []);
      for (const id of ids) moved.add(id);
      await kvSave(MOVED_KEY, [...moved]);
    }
    await kvSave(GUEST_KEY, { version: 1, items: rest });
  }
  render();
  scheduleCloud(0);
  if (takeGh) { setSyncStatus('busy'); runSync(); } else scheduleSync();
  updateMoveButton();
  return countable(list);
}

// "Hesab" window: move the signed-out notes by hand.
async function updateMoveButton() {
  const btn = $('#acc-move');
  if (!btn) return;
  const n = scopeUid && account.user?.id === scopeUid ? countable(await guestLive().catch(() => [])) : 0;
  btn.hidden = !n;
  btn.textContent = `Bu cihazdakı hesabsız qeydləri hesaba köçür (${n})`;
}
$('#acc-move')?.addEventListener('click', async () => {
  const uid = scopeUid;
  const list = await guestLive();
  if (!uid || !countable(list)) return;
  if (!confirm(`Bu cihazda hesabsız yazılmış ${countable(list)} qeyd “${accountName()}” hesabına köçürülsün?`)) return;
  const n = await moveGuestNotes(uid, list);
  if (n) accMsg(`${n} qeyd hesaba köçürüldü.`, true);
});

// Explicit "Çıxış": warn about unsent changes and files. Returns false to stay signed in.
let dropOnSignOut = null;
async function cloudBeforeSignOut() {
  if (!scopeUid) return true;
  const n = pendingItems().length;
  let f = 0;
  for (const p of filePaths()) {
    if (!cloud.imgs[p] && (cloud.fails[p] || 0) < 3 && await getImageRec(p).catch(() => null)) f++;
  }
  const what = [n && `${n} dəyişiklik`, f && `${f} şəkil/fayl`].filter(Boolean).join(' və ');
  if (what && !confirm(`${what} hələ hesaba göndərilməyib. Çıxsanız, onlar bu cihazda qalacaq və yenidən daxil olanda göndəriləcək. Çıxılsın?`)) return false;
  // Nothing unsent: the account's copy on this device is not needed (it is all on the server).
  dropOnSignOut = what ? null : scopeUid;
  return true;
}

accountListeners.push(async ({ user }) => {
  const uid = user?.id || null;
  const old = await switchScope(uid);
  if ((account.user?.id || null) !== uid) return;   // changed again meanwhile: the next call handles it
  if (!uid) {
    // Dropped only if nothing new appeared meanwhile (e.g. the open book's last page).
    if (old?.uid && dropOnSignOut === old.uid && !pendingOf(old.items, old.cloud).length) {
      await flushSaves();
      for (const k of ['v1', 'cloud']) await kvDel(scopePrefix(old.uid) + k).catch(() => {});
      localStorage.removeItem(scopePrefix(old.uid) + 'bookpos');
    }
    dropOnSignOut = null;
    cloudState = null;
    setSyncStatus(syncCfg ? ghState.kind : 'off', ghState.detail);
    return;
  }
  setCloudStatus('busy');
  await offerDeviceNotes(uid);
  runCloud();
});

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleCloud(200); });
window.addEventListener('online', () => scheduleCloud(200));
window.addEventListener('offline', () => { if (cloudOn()) setCloudStatus('offline'); });
// Changes from other devices also arrive while the app stays open.
setInterval(() => { if (document.visibilityState === 'visible') scheduleCloud(0); }, 60e3);
