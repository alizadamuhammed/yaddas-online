'use strict';
// Where the notes live on this device: IndexedDB ('yaddas-online-data'), one entry per account.
// localStorage (about 5 MB, shared with the original app on the same domain) keeps only
// small settings; the notes outgrew it (5000 notes did not fit twice).
// Loaded before app.js. Everything that reads `items` waits for `dataReady`.

// Each online account keeps its own copy on this device ('yaddas-online.u.<uid>.…'),
// apart from the notes made while signed out ('yaddas-online.v1'), so accounts never mix.
const UID_KEY = 'yaddas-online.uid';   // the account this device was last signed in to
const scopePrefix = uid => (uid ? `yaddas-online.u.${uid}.` : 'yaddas-online.');
let scopeUid = (typeof SUPABASE_ANON_KEY === 'string' && SUPABASE_ANON_KEY) ? localStorage.getItem(UID_KEY) : null;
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
// No IndexedDB (some private modes): fall back to localStorage, as before.
let kvLocal = false;
const lsGet = key => { const v = localStorage.getItem(key); return v == null ? undefined : JSON.parse(v); };
async function kvGet(key) {
  if (kvLocal) return lsGet(key);
  return kvTx('readonly', s => s.get(key));
}
async function kvPut(key, value) {
  if (kvLocal) return localStorage.setItem(key, JSON.stringify(value));
  return kvTx('readwrite', s => s.put(value, key));
}
async function kvDel(key) {
  if (kvLocal) return localStorage.removeItem(key);
  return kvTx('readwrite', s => s.delete(key));
}

// Small settings in localStorage: a full storage must not break the app.
function lsSet(key, value) {
  try { localStorage.setItem(key, value); return true; } catch (err) { setStoreError(err); return false; }
}

// ---------- Saving ----------
// Writes are queued per key; a newer value for the same key replaces one not yet written.
// A failed write is shown (banner + sync pill), never hidden behind "Sinxron ✓".
let storeError = null;
const saveQueue = new Map();
let saving = null;
function kvSave(key, value) {
  saveQueue.set(key, value);
  saving ??= (async () => {
    while (saveQueue.size) {
      const [k, v] = saveQueue.entries().next().value;
      saveQueue.delete(k);
      try { await kvPut(k, v); if (!saveQueue.size) setStoreError(null); } catch (err) { setStoreError(err); }
    }
    saving = null;
  })();
  return saving;
}
const flushSaves = () => saving || Promise.resolve();

function setStoreError(err) {
  const text = err ? (/quota/i.test(err.name + err.message)
    ? 'Cihazın yaddaşı dolub: qeydlər bu cihazda saxlanılmadı.'
    : 'Qeydlər bu cihazda saxlanılmadı: ' + (err.message || err.name)) : null;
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

// Also whatever is still in localStorage (a migration that failed half way, e.g. a full disk).
async function readItems(key) {
  let list = itemsOf(await kvGet(key));
  try { const old = localStorage.getItem(key); if (old) list = mergeItems(list, itemsOf(JSON.parse(old))); } catch { /* unreadable */ }
  return list;
}

// Other modules add what belongs to an account (sync state, friends, …): fn(uid), may be async.
const scopeLoaders = [];
async function loadScope(uid) {
  items = await readItems(scopePrefix(uid) + 'v1');
  for (const fn of scopeLoaders) await fn(uid);
}

// main.js starts the loading, once every script has registered its loaders.
let startData;
const dataReady = new Promise(r => { startData = r; }).then(async () => {
  try { await dataDb(); } catch { kvLocal = true; }
  try { await migrateFromLocalStorage(); } catch (err) { setStoreError(err); }
  // Unreadable: keep itemsLoaded false, so an empty list never overwrites the stored notes.
  try { await loadScope(scopeUid); itemsLoaded = true; } catch (err) { setStoreError(err); items = []; }
  document.body.dataset.ready = '1';
});
