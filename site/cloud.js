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
//   bad   id -> { updated, hint, at }: records the server refused (006: wrong type, too big, quota).
//         They wait until edited (or, for a full quota, a while) and never hold the others back.
const cloudKey = uid => scopePrefix(uid) + 'cloud';
const freshCloud = () => ({ ts: null, last: 0, sent: {}, imgs: {}, fails: {}, bad: {} });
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
  if (err?.status === 401 || /jwt/i.test(msg)) return 'Sessiyanın vaxtı bitib: hesabdan çıxıb yenidən daxil ol';
  if (err?.code === '42P01' || err?.code === 'PGRST205') return 'Bazada cədvəl yoxdur (supabase/001_schema.sql işlədilməyib)';
  if (BAD_TEXT[err?.hint]) return BAD_TEXT[err.hint];
  return msg || 'Naməlum xəta';
}

// ---------- Records the server refuses (006_hardening.sql) ----------
const BAD_TEXT = {
  item_invalid: 'qeydin sahələrindən biri düzgün deyil',
  item_too_large: 'qeyd çox böyükdür (mətni qısalt və ya iki qeydə böl)',
  user_limit_items: 'hesabda qeyd limiti dolub',
  user_limit_bytes: 'hesabda qeydlər üçün yer dolub',
};
const QUOTA_RETRY = 10 * 60e3;   // a full quota may free up: try again after a while
// A refusal of the record itself (not of the connection or the session).
const isRecordError = err => !!BAD_TEXT[err?.hint] || err?.code === '22023' || err?.code === '54000';
const badHint = err => (BAD_TEXT[err?.hint] ? err.hint : err?.code === '54000' ? 'item_too_large' : 'item_invalid');
const isBadNow = it => {
  const b = cloud.bad?.[it.id];
  if (!b || b.updated !== (it.updated || 0)) return false;   // edited since: try again
  return !/^user_limit/.test(b.hint) || Date.now() - (b.at || 0) < QUOTA_RETRY;
};
function badSummary() {
  const list = items.filter(i => !i.deleted && isBadNow(i));
  if (!list.length) return '';
  const first = list[0];
  const title = String(first.text || first.answer || first.theme || first.title || '').replace(/\s+/g, ' ').slice(0, 40);
  return `${list.length} qeyd hesaba göndərilmədi: ${BAD_TEXT[cloud.bad[first.id].hint]}`
    + (title ? ` («${title}${title.length === 40 ? '…' : ''}»)` : '');
}
let fileWarn = '';   // files Storage refused this run (403: full quota or no permission)

let lastWarn = '';
async function runCloud() {
  if (!cloudOn()) return;
  if (cloudRunning) { cloudAgain = true; return; }
  if (!navigator.onLine) { setCloudStatus('offline'); return; }
  cloudRunning = true;
  fileWarn = '';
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
    // The rest is synced; say plainly what was left behind and why.
    const warn = [badSummary(), fileWarn].filter(Boolean).join(' · ');
    setCloudStatus(warn ? 'error' : 'ok', warn);
    if (warn && warn !== lastWarn && typeof toast === 'function') toast(warn, [], 8000);
    lastWarn = warn;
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
  cloud.bad ||= {};
  const todo = pendingItems().filter(it => !isBadNow(it));
  const rowOf = data => ({ owner: uid, id: data.id, type: data.type, data, updated: data.updated || 0, deleted: !!data.deleted,
    visibility: data.deleted ? 'private' : visOf(data) });
  const send = list => sb.from('items').upsert(list.map(b => rowOf(b.data)), { onConflict: 'owner,id' });
  const done = list => { for (const b of list) { cloud.sent[b.data.id] = b.updated; delete cloud.bad[b.data.id]; } saveCloud(); };
  for (let i = 0; i < todo.length; i += CLOUD_BATCH) {
    // visibility goes along (the server derives it from data.visibility anyway: 005_sharing.sql).
    const batch = todo.slice(i, i + CLOUD_BATCH).map(it => ({ it, updated: it.updated || 0, data: JSON.parse(JSON.stringify(it)) }));
    const { error } = await send(batch);
    if (stale()) return;
    if (!error) { done(batch); continue; }
    if (!isRecordError(error)) throw error;
    // One record spoiled the batch: send them one by one, set the refused ones aside.
    for (const b of batch) {
      const { error: e } = await send([b]);
      if (stale()) return;
      if (!e) done([b]);
      else if (isRecordError(e)) { cloud.bad[b.data.id] = { updated: b.updated, hint: badHint(e), at: Date.now() }; saveCloud(); }
      else throw e;
    }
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
    if (res.status === 401) throw Object.assign(new Error('Storage icazəsi yoxdur'), { status: res.status });
    if (res.status === 403) {
      // Full file quota (006) or no permission for this file: the notes and other files go on.
      cloud.fails[path] = (cloud.fails[path] || 0) + 1;
      fileWarn = 'bəzi şəkillər/fayllar hesaba göndərilmədi (fayl yeri dolub və ya icazə yoxdur)';
      saveCloud();
      continue;
    }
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
  if (lost.length) alert('Hesab dəyişdi, açıq pəncərə bağlandı. Bu mətn saxlanmamışdı (lazımdırsa, köçürüb yenidən yaz):\n\n' + lost.join('\n\n———\n\n'));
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
  if (!confirm(`Bu cihazda hesabsız yazılmış ${n} qeyd var. Hesabına köçürülsün?\n\n` +
    'Köçürüləndən sonra onlar hesabınızda olacaq (hesabsız rejimdə yox). ' +
    '“Cancel” seçsən, bu cihazda hesabsız qalacaq və bir daha avtomatik soruşulmayacaq; sonra “Hesab” pəncərəsindəki düymə ilə köçürmək olar.')) return;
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
  if (what && !confirm(`${what} hələ hesaba göndərilməyib. Çıxsan, onlar bu cihazda qalacaq və yenidən daxil olanda göndəriləcək. Çıxılsın?`)) return false;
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
