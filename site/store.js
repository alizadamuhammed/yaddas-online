'use strict';
// Where the notes live on this device: IndexedDB ('yaddas-online-data'), one entry per account.
// localStorage (about 5 MB, shared with the original app on the same domain) keeps only
// small settings; the notes outgrew it (5000 notes did not fit twice).
// Loaded before app.js. Everything that reads `items` waits for `dataReady`.

// Each online account keeps its own copy on this device ('yaddas-online.u.<uid>.…'),
// apart from the notes made while signed out ('yaddas-online.v1'), so accounts never mix.
// The account this device was last signed in to. Kept in IndexedDB (localStorage may be full:
// the original app on the same domain can fill it), with a copy in localStorage for older versions.
const UID_KEY = 'yaddas-online.uid';
const scopePrefix = uid => (uid ? `yaddas-online.u.${uid}.` : 'yaddas-online.');
const onlineKeySet = typeof SUPABASE_ANON_KEY === 'string' && !!SUPABASE_ANON_KEY;
let scopeUid = onlineKeySet ? localStorage.getItem(UID_KEY) : null;
let STORE_KEY = scopePrefix(scopeUid) + 'v1';

// ---------- Key-value store ----------
const DATA_DB = 'yaddas-online-data';
let dataDbPromise = null;
function dataDb() {
  dataDbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DATA_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('IndexedDB blocked'));
  });
  return dataDbPromise;
}
// Started right away: the account library (account.js) may need it before the notes load.
let kvLocal = false;   // no IndexedDB (some private modes): localStorage, as before
const dbProbe = (typeof indexedDB === 'undefined' ? Promise.reject(new Error('no IndexedDB')) : dataDb())
  .then(() => true, () => { kvLocal = true; return false; });
async function kvTx(mode, fn) {
  const db = await dataDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', mode);
    const req = fn(tx.objectStore('kv'));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('aborted'));
  });
}
const lsGet = key => { const v = localStorage.getItem(key); return v == null ? undefined : JSON.parse(v); };
async function kvGet(key) {
  await dbProbe;
  if (kvLocal) return lsGet(key);
  return kvTx('readonly', s => s.get(key));
}
async function kvPut(key, value) {
  await dbProbe;
  if (kvLocal) return localStorage.setItem(key, JSON.stringify(value));
  return kvTx('readwrite', s => s.put(value, key));
}
async function kvDel(key) {
  await dbProbe;
  if (kvLocal) return localStorage.removeItem(key);
  return kvTx('readwrite', s => s.delete(key));
}

// Small settings in localStorage: a full storage must not break the app.
// A failed setting stays shown until that same key is written again successfully
// (a later successful write of the notes must not hide it).
const lsFailed = new Set();
function lsSet(key, value) {
  try {
    localStorage.setItem(key, value);
    if (lsFailed.delete(key)) showStoreError();
    return true;
  } catch (err) {
    lsFailed.add(key);
    showStoreError();
    return false;
  }
}

// The Supabase session: IndexedDB first (async storage adapter of supabase-js), so a full
// localStorage does not sign the user out. A session from an older version is read from
// localStorage once and moved.
const authStorage = {
  async getItem(key) {
    const v = await kvGet(key).catch(() => undefined);
    if (v != null && !kvLocal) return v;
    return localStorage.getItem(key);
  },
  async setItem(key, value) {
    if (kvLocal) { localStorage.setItem(key, value); return; }
    await kvPut(key, value);
    localStorage.removeItem(key);
  },
  async removeItem(key) {
    if (!kvLocal) await kvDel(key).catch(() => {});
    localStorage.removeItem(key);
  },
};

// Which account's notes to show: IndexedDB decides; localStorage is a best-effort copy.
async function saveScopeUid(uid) {
  try { if (uid) localStorage.setItem(UID_KEY, uid); else localStorage.removeItem(UID_KEY); } catch { /* full: IndexedDB has it */ }
  if (!kvLocal) await kvPut(UID_KEY, uid || null).catch(err => setStoreError(err));
}

// ---------- Saving ----------
// Writes are queued per key; a newer value for the same key replaces one not yet written.
// A failed write is shown (banner + sync pill), never hidden behind "Sinxron ✓".
let storeError = null;   // what the banner shows: notes first, then settings
let kvError = null;      // a write to IndexedDB failed (the text shown)
// Failed writes per key: a later successful write of ANOTHER key must not hide them.
// '' holds an error from elsewhere (loading, switching); any successful write clears that one.
const kvFailed = new Map();
const saveQueue = new Map();
let saving = null;
// What each notes key last had on disk: id -> updated (to know what a closing page would lose).
const savedStamps = new Map();
const stampsOf = v => (Array.isArray(v?.items) ? new Map(v.items.map(i => [i.id, i.updated || 0])) : null);
function kvSave(key, value) {
  saveQueue.set(key, value);
  saving ??= (async () => {
    while (saveQueue.size) {
      const [k, v] = saveQueue.entries().next().value;
      saveQueue.delete(k);
      const stamps = stampsOf(v);   // taken now: records are changed in place later
      try {
        await kvPut(k, v);
        if (stamps) { savedStamps.set(k, stamps); localStorage.removeItem(k + '.recent'); }
        kvFailed.delete(k);
        kvFailed.delete('');
      } catch (err) { kvFailed.set(k, err); }
      showKvError();
    }
    saving = null;
  })();
  return saving;
}
const flushSaves = () => saving || Promise.resolve();

// The page is closing (or going to the background) with a write still queued: one put of
// 5000 notes takes ~20 ms, too long for a closing tab. Keep just the changed records in a
// small localStorage entry (synchronous); the next start merges it (readItems).
function keepRecent() {
  if (!itemsLoaded || (!saving && !saveQueue.size)) return;
  const had = savedStamps.get(STORE_KEY);
  const dirty = had ? items.filter(i => had.get(i.id) !== (i.updated || 0)) : items;
  if (!dirty.length || dirty.length > 500) return;   // too many to fit: the queued write is the only hope
  try { localStorage.setItem(STORE_KEY + '.recent', JSON.stringify(dirty)); } catch { /* full */ }
}
addEventListener('pagehide', keepRecent);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') keepRecent(); });

function setStoreError(err) {
  if (err) kvFailed.set('', err); else kvFailed.clear();
  showKvError();
}
function showKvError() {
  const err = [...kvFailed.values()].at(-1);
  kvError = err ? (/quota/i.test(err.name + err.message)
    ? 'Cihazın yaddaşı dolub: qeydlər bu cihazda saxlanılmadı.'
    : 'Qeydlər bu cihazda saxlanılmadı: ' + (err.message || err.name)) : null;
  showStoreError();
}
function showStoreError() {
  const text = kvError || (lsFailed.size ? 'Cihazın yaddaşı dolub: bəzi ayarlar bu cihazda saxlanılmadı.' : null);
  if (text === storeError) return;
  storeError = text;
  const bar = document.getElementById('store-warn');
  if (bar) {
    bar.hidden = !text;
    bar.querySelector('span').textContent = text ? text + ' Səhifəni bağlamayın: yedək çıxarın (☰ → Ayarlar → Yedəklə) və ya yer boşaldın.' : '';
  }
  if (typeof renderSyncPill === 'function') renderSyncPill();
}

// ---------- Loading ----------
let itemsLoaded = false;   // nothing is saved before the notes are read (it would overwrite them)

const itemsOf = v => (Array.isArray(v?.items) ? v.items : []);

// One-time move of what earlier versions kept in localStorage (notes, cloud sync state).
async function migrateFromLocalStorage() {
  if (kvLocal) return;   // nowhere else to move them
  const re = /^yaddas-online\.(u\.[^.]+\.)?(v1|cloud)$/;
  for (const key of Object.keys(localStorage).filter(k => re.test(k))) {
    let old;
    try { old = JSON.parse(localStorage.getItem(key)); } catch { old = null; }
    if (old) {
      const cur = await kvGet(key);
      let value = old;
      if (key.endsWith('.v1')) value = { version: 1, items: cur ? mergeItems(itemsOf(cur), itemsOf(old)) : itemsOf(old) };
      else if (cur) value = cur;   // sync state already moved: the newer one is in IndexedDB
      await kvPut(key, value);
    }
    localStorage.removeItem(key);
  }
}

// Also whatever is still in localStorage: a migration that failed half way (e.g. a full disk)
// and the records a closing page could not write in time (keepRecent).
async function readItems(key, disk) {
  let list = disk ?? itemsOf(await kvGet(key));
  for (const k of [key, key + '.recent']) {
    try {
      const old = JSON.parse(localStorage.getItem(k));
      if (old) list = mergeItems(list, Array.isArray(old) ? old : itemsOf(old));
    } catch { /* unreadable */ }
  }
  return list;
}

// Signed-out notes moved to an account while the signed-out side keeps its GitHub repo.
// That side neither shows them again nor deletes them from the repo (see runSync):
// moving must never write a deletion to GitHub (the original app may share the repo).
const MOVED_KEY = 'yaddas-online.moved';
let movedOut = new Set();

// Other modules add what belongs to an account (sync state, friends, …): fn(uid), may be async.
const scopeLoaders = [];
// Records written while the notes were loading (start-up, account switch) belong to the
// account now shown: they are merged in, never dropped. Returns true if there were any.
async function loadScope(uid) {
  // A write still queued (e.g. the signed-out notes just moved) must reach the disk first.
  await flushSaves();
  const key = scopePrefix(uid) + 'v1';
  const disk = itemsOf(await kvGet(key));
  const stored = await readItems(key, disk);
  movedOut = new Set(uid ? [] : ((await kvGet(MOVED_KEY).catch(() => null)) || []));
  const during = items;   // the list shown while loading: only what was written meanwhile
  items = mergeItems(stored, during);
  savedStamps.set(key, stampsOf({ items: disk }));
  for (const fn of scopeLoaders) await fn(uid);
  return items.length !== disk.length || stored !== disk || during.length > 0;
}

// main.js starts the loading, once every script has registered its loaders.
let startData;
const dataReady = new Promise(r => { startData = r; }).then(async () => {
  await dbProbe;
  if (onlineKeySet && !kvLocal) {
    // IndexedDB knows the account even when localStorage could not keep it.
    const uid = await kvGet(UID_KEY).catch(() => undefined);
    if (uid !== undefined && uid !== scopeUid) { scopeUid = uid; STORE_KEY = scopePrefix(uid) + 'v1'; }
    else if (uid === undefined && scopeUid) await saveScopeUid(scopeUid);
  }
  try { await migrateFromLocalStorage(); } catch (err) { setStoreError(err); }
  // Unreadable: keep itemsLoaded false, so an empty list never overwrites the stored notes.
  try {
    const more = await loadScope(scopeUid);
    itemsLoaded = true;
    if (more) saveLocal();
  } catch (err) { setStoreError(err); }
  document.body.dataset.ready = '1';
});
