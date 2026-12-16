'use strict';
// GitHub sync: records live in data.json, pictures in images/, both in the
// user's own private repository. The token stays on this device
// (localStorage) and is sent only to api.github.com.

// Per account like the notes (see scopePrefix in app.js); signed out: 'yaddas-online.sync'.
let SYNC_KEY = scopePrefix(scopeUid) + 'sync';
const DATA_PATH = 'data.json';
let syncCfg = JSON.parse(localStorage.getItem(SYNC_KEY) || 'null'); // { repo: 'owner/name', token }
let syncTimer = null, syncRunning = false, syncAgain = false;
scopeLoaders.push(uid => {
  SYNC_KEY = scopePrefix(uid) + 'sync';
  syncCfg = JSON.parse(localStorage.getItem(SYNC_KEY) || 'null');
});

function bytesToB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const b64encode = str => bytesToB64(new TextEncoder().encode(str));
function b64decode(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}

async function gh(path, { method = 'GET', body, cfg = syncCfg, accept = 'application/vnd.github+json' } = {}) {
  return fetch(`https://api.github.com/repos/${cfg.repo}${path}`, {
    method,
    cache: 'no-store',
    headers: {
      Accept: accept,
      Authorization: `Bearer ${cfg.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

function httpError(res) {
  const msg = {
    401: 'Token yanlışdır və ya vaxtı bitib',
    403: 'Tokenin bu repoya yazmaq icazəsi yoxdur',
    404: 'Repo tapılmadı (adı və ya token icazəsi yanlışdır)',
  }[res.status] || `GitHub xətası ${res.status}`;
  return Object.assign(new Error(msg), { status: res.status });
}

async function fetchRemote(cfg = syncCfg) {
  const res = await gh(`/contents/${DATA_PATH}`, { cfg, accept: 'application/vnd.github.object+json' });
  if (res.status === 404) return { items: [], sha: null };
  if (!res.ok) throw httpError(res);
  const meta = await res.json();
  let b64 = meta.encoding === 'base64' ? meta.content : '';
  if (!b64) { // files over 1 MB come without content here
    const blob = await gh(`/git/blobs/${meta.sha}`, { cfg });
    if (!blob.ok) throw httpError(blob);
    b64 = (await blob.json()).content;
  }
  return { items: JSON.parse(b64decode(b64)).items || [], sha: meta.sha };
}

// Returns the new sha, or null if someone else wrote first (sha mismatch).
async function pushRemote(list, sha, cfg = syncCfg) {
  const res = await gh(`/contents/${DATA_PATH}`, {
    cfg,
    method: 'PUT',
    body: {
      message: `Yeniləmə: ${list.filter(i => !i.deleted).length} qeyd`,
      content: b64encode(JSON.stringify({ version: 1, items: list }, null, 1)),
      ...(sha ? { sha } : {}),
    },
  });
  if (res.status === 409 || res.status === 422) return null;
  if (!res.ok) throw httpError(res);
  return (await res.json()).content.sha;
}

// Pictures: upload those added on this device, download those added elsewhere.
async function uploadImage(path, blob, cfg = syncCfg) {
  const res = await gh(`/contents/${path}`, {
    cfg,
    method: 'PUT',
    body: { message: `Şəkil: ${path}`, content: bytesToB64(new Uint8Array(await blob.arrayBuffer())) },
  });
  // 422: the file is already there (an earlier upload went through).
  if (!res.ok && res.status !== 422) throw httpError(res);
}

async function downloadImage(path, cfg = syncCfg) {
  const res = await gh(`/contents/${path}`, { cfg, accept: 'application/vnd.github.raw+json' });
  if (!res.ok) throw httpError(res);
  const blob = await res.blob();
  return Object.assign(blob, { repo: cfg.repo });
}

// Files referenced by a list of records (pictures and book PDFs).
function filesOf(list) {
  const out = new Set();
  for (const it of list) {
    if (it.deleted) continue;
    for (const p of it.images || []) out.add(p);
    if (it.type === 'book' && it.file) out.add(it.file);
  }
  return out;
}

// Upload files added on this device to ONE repo: the repo of the side being synced (cfg, taken
// when the sync started). A file goes only to a repo whose data.json points at it (`wanted`),
// so a picture of an account's note never lands in the signed-out repo or another account's
// repo, whatever the order of syncs and sign-ins. Each file remembers the repos it is in
// (`sent`); older records without it use their `pending` flag (see needsUpload in images.js).
// A file that keeps failing (e.g. a PDF too big for GitHub) is given up after 3 tries for
// that repo, so it never blocks the notes. `stale()` stops it when the side changed meanwhile.
async function uploadPendingFiles(filter, cfg, wanted, stale) {
  const repo = repoKey(cfg.repo);
  for (const rec of await pendingImages(repo)) {
    if (!filter(rec.path) || !wanted.has(rec.path)) continue;
    if (stale()) return;
    try {
      await uploadImage(rec.path, rec.blob, cfg);
      await markImageUploaded(rec.path, repo);
    } catch (err) {
      if ([401, 403].includes(err.status) || err.message === 'Failed to fetch') throw err;
      await markImageFailed(rec.path, repo);
    }
  }
}

async function deleteRemoteFile(path) {
  if (!syncCfg || !navigator.onLine) return;
  try {
    const res = await gh(`/contents/${path}`, { accept: 'application/vnd.github.object+json' });
    if (!res.ok) return;
    const { sha } = await res.json();
    await gh(`/contents/${path}`, { method: 'DELETE', body: { message: `Silindi: ${path}`, sha } });
  } catch { /* best effort */ }
}

const canon = list => JSON.stringify([...list].sort((a, b) => (a.id < b.id ? -1 : 1)));

async function runSync() {
  if (!syncCfg || !itemsLoaded) return;
  if (syncRunning) { syncAgain = true; return; }
  if (!navigator.onLine) { setSyncStatus('offline'); return; }
  syncRunning = true;
  setSyncStatus('busy');
  // The side (account or signed out) and its repo are fixed for the whole run: the account
  // may change while we wait for GitHub, and nothing of one side may reach the other's repo.
  const scope = scopeUid, cfg = syncCfg;
  const stale = () => scopeUid !== scope || syncCfg !== cfg;
  try {
    // Pictures first, so another device never sees a record whose picture is missing;
    // books (big PDFs) last, so they never hold up the notes.
    await uploadPendingFiles(p => !p.startsWith('books/'), cfg, filesOf(items), stale);
    let merged;
    for (let attempt = 0; ; attempt++) {
      if (stale()) return;
      const remote = await fetchRemote(cfg);
      if (stale()) return;
      const before = canon(items);
      // What goes back to GitHub is always everything the repo had plus our changes:
      // notes moved to an account (movedOut) stay in the repo exactly as they are there,
      // they are only not shown on the signed-out side any more.
      merged = mergeItems(items, remote.items);
      items = movedOut.size ? merged.filter(i => !movedOut.has(i.id)) : merged;
      saveLocal();
      render();
      if (typeof scheduleCloud === 'function' && canon(items) !== before) scheduleCloud();
      if (canon(merged) === canon(remote.items)) break;      // nothing new to send
      if (await pushRemote(merged, remote.sha, cfg)) break;
      if (attempt >= 3) throw new Error('Başqa cihazla toqquşma, sonra yenidən cəhd ediləcək');
    }
    if (stale()) return;
    // Everything the repo's data.json now points at (moved-out notes included).
    await uploadPendingFiles(() => true, cfg, filesOf(merged), stale);
    if (stale()) return;
    lsSet(SYNC_KEY + '.last', Date.now());
    setSyncStatus('ok');
  } catch (err) {
    if (!stale()) setSyncStatus('error', err.message === 'Failed to fetch' ? 'İnternet bağlantısı yoxdur' : err.message);
  } finally {
    syncRunning = false;
    if (syncAgain) { syncAgain = false; runSync(); }
  }
}

function scheduleSync(delay = 1500) {
  if (!syncCfg || !itemsLoaded) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(runSync, delay);
}

// The header pill shows GitHub and the online account together; cloud.js fills cloudState.
let ghState = { kind: 'off', detail: '' };
let cloudState = null;   // { kind, detail, last } while signed in
const SYNC_TEXT = { off: 'Bu cihazda', busy: 'Sinxronlaşır…', offline: 'Offline', error: 'Sinxron xətası' };
const SYNC_ORDER = ['error', 'busy', 'offline', 'ok', 'off'];

function renderSyncPill() {
  const btn = $('#btn-sync');
  const parts = [];
  // Notes that could not be saved on this device outrank everything: never "Sinxron ✓" then.
  if (storeError) parts.push({ name: 'Bu cihaz', kind: 'error', detail: storeError });
  if (cloudState) parts.push({ name: 'Hesab', ...cloudState });
  if (syncCfg) parts.push({ name: 'GitHub', ...ghState, last: +localStorage.getItem(SYNC_KEY + '.last') || 0 });
  const kind = parts.map(p => p.kind).sort((a, b) => SYNC_ORDER.indexOf(a) - SYNC_ORDER.indexOf(b))[0] || 'off';
  const last = parts.find(p => p.kind === 'ok')?.last;
  btn.textContent = kind === 'ok' ? `Sinxron ✓ ${last ? hhmm(last) : ''}`.trim() : SYNC_TEXT[kind];
  btn.dataset.state = kind;
  const line = p => `${p.name}: ${p.kind === 'ok' ? '✓ ' + (p.last ? hhmm(p.last) : '') : (p.detail || SYNC_TEXT[p.kind])}`;
  btn.title = parts.length ? parts.map(line).join('\n') + (kind === 'error' ? '\nYenidən cəhd üçün basın' : '') : 'Qeydlər yalnız bu cihazdadır. Sinxronizasiyanı qurmaq üçün toxun.';
}

function setSyncStatus(kind, detail = '') {
  ghState = { kind, detail };
  renderSyncPill();
  const last = +localStorage.getItem(SYNC_KEY + '.last') || 0;
  const time = last ? hhmm(last) : '';
  const msg = $('#sync-msg');
  msg.textContent = kind === 'error' ? detail : (kind === 'ok' ? `Qoşulub. Son sinxronizasiya: ${time}` : '');
  msg.classList.toggle('ok', kind === 'ok');
  $('#storage-note').textContent = syncCfg
    ? `Qeydlər GitHub-da (${syncCfg.repo}) saxlanılır və cihazlar arasında sinxronlaşır.`
    : (cloudState ? 'Qeydlər online hesabınızda saxlanılır. GitHub sinxronu əlavə yedək kimi qoşula bilər.'
      : 'Qeydlər yalnız bu brauzerdə saxlanılır. Sinxronizasiyanı qoşun və ya vaxtaşırı yedəkləyin.');
}

// One repo belongs to one side on this device: an account or the signed-out notes.
// Two sides on one repo would pour each other's notes into one another.
function repoUsedElsewhere(repo) {
  const re = /^yaddas-online\.(u\.[^.]+\.)?sync$/;
  for (const k of Object.keys(localStorage)) {
    if (k === SYNC_KEY || !re.test(k)) continue;
    let cfg = null;
    try { cfg = JSON.parse(localStorage.getItem(k)); } catch { /* ignore */ }
    if (cfg?.repo?.toLowerCase() !== repo.toLowerCase()) continue;
    return k === 'yaddas-online.sync'
      ? 'Bu repo bu cihazda hesabsız qeydlər üçün qoşulub. Eyni repo iki yerə qoşula bilməz: hesabdan çıxıb orada söndürün və ya başqa repo seçin.'
      : 'Bu repo bu cihazda başqa hesab üçün qoşulub. Eyni repo iki yerə qoşula bilməz: başqa repo seçin.';
  }
  return null;
}

// Settings dialog
const syncDialog = $('#sync-dialog');
const syncForm = $('#sync-form');
function openSettings() {
  syncForm.repo.value = syncCfg?.repo ?? '';
  syncForm.token.value = syncCfg?.token ?? '';
  $('#btn-sync-off').hidden = !syncCfg;
  $('#btn-sync-save').textContent = syncCfg ? 'Yadda saxla' : 'Qoş';
  syncDialog.showModal();
}
// The status pill only syncs; setup lives under ⚙.
$('#btn-sync').addEventListener('click', () => {
  if (!syncCfg && !cloudState) { openSettings(); return; }
  if (cloudState) runCloud();
  if (!syncCfg) return;
  if (ghState.kind === 'error' && !navigator.onLine) { setSyncStatus('offline'); return; }
  runSync();
});
$('#btn-settings').addEventListener('click', openSettings);
$('#btn-sync-close').addEventListener('click', () => syncDialog.close());
$('#btn-sync-off').addEventListener('click', () => {
  if (!confirm('Bu cihazda sinxronizasiya söndürülsün? Qeydlər bu cihazda qalacaq.')) return;
  syncCfg = null;
  localStorage.removeItem(SYNC_KEY);
  setSyncStatus('off');
  syncDialog.close();
});
syncForm.addEventListener('submit', async e => {
  e.preventDefault();
  const repo = syncForm.repo.value.trim()
    .replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, '');
  const token = syncForm.token.value.trim();
  const msg = $('#sync-msg');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { msg.textContent = 'Repo “istifadəçi/ad” formatında olmalıdır.'; return; }
  msg.classList.remove('ok');
  msg.textContent = 'Yoxlanılır…';
  try {
    const res = await gh('', { cfg: { repo, token } });
    if (!res.ok) throw httpError(res);
    const info = await res.json();
    if (!info.private) throw new Error('Bu repo public-dir: qeydləriniz hamıya görünər. Private repo seçin.');
    if (info.permissions && !info.permissions.push) throw new Error('Tokenin bu repoya yazmaq icazəsi yoxdur (Contents: Read and write).');
    const other = repoUsedElsewhere(repo);
    if (other) throw new Error(other);
    syncCfg = { repo, token };
    if (!lsSet(SYNC_KEY, JSON.stringify(syncCfg))) throw new Error(storeError);
    $('#btn-sync-off').hidden = false;
    $('#btn-sync-save').textContent = 'Yadda saxla';
    await runSync();
  } catch (err) {
    msg.classList.remove('ok');
    msg.textContent = err.message === 'Failed to fetch' ? 'İnternet bağlantısı yoxdur.' : err.message;
  }
});

// Sync when the app comes back to the foreground or goes online.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleSync(200); });
window.addEventListener('online', () => scheduleSync(200));
window.addEventListener('offline', () => syncCfg && setSyncStatus('offline'));
