'use strict';
// Pictures: kept on this device in IndexedDB (too big for localStorage),
// uploaded to the private repo by sync.js, downloaded from there when missing.

const IMG_DB = 'yaddas-online-images';
let imgDbPromise = null;

function imgDb() {
  imgDbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(IMG_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('images', { keyPath: 'path' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return imgDbPromise;
}

async function idb(mode, fn) {
  const db = await imgDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('images', mode);
    const req = fn(tx.objectStore('images'));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
}

const getImageRec = path => idb('readonly', s => s.get(path));
const putImageRec = rec => idb('readwrite', s => s.put(rec));
const deleteImageRec = path => idb('readwrite', s => s.delete(path));
// Which GitHub repos a file is in: `sent` (lower-case 'owner/name'). Records from before
// this field have only `pending` (true: not uploaded anywhere yet). A file goes to a repo
// only if that repo's notes point at it (uploadPendingFiles in sync.js), never by "who is
// connected now"; `fails` counts failed uploads per repo (given up after 3).
const repoKey = repo => String(repo || '').toLowerCase();
const needsUpload = (r, repo) => !r.failed?.[repo] && (Array.isArray(r.sent) ? !r.sent.includes(repo) : !!r.pending);
const pendingImages = async repo => (await idb('readonly', s => s.getAll()))
  .filter(r => (repo ? needsUpload(r, repo) : (Array.isArray(r.sent) ? false : r.pending)));
async function markImageUploaded(path, repo) {
  const rec = await getImageRec(path);
  if (!rec) return;
  const sent = Array.isArray(rec.sent) ? rec.sent : [];
  if (!sent.includes(repo)) sent.push(repo);
  await putImageRec({ ...rec, sent, pending: false });
}
async function markImageFailed(path, repo) {
  const rec = await getImageRec(path);
  if (!rec) return;
  const fails = { ...(rec.fails || {}) };
  fails[repo] = (fails[repo] || 0) + 1;
  const failed = { ...(rec.failed || {}) };
  if (fails[repo] >= 3) failed[repo] = true;
  // A record from before `sent` keeps `pending` until it reached some repo.
  await putImageRec({ ...rec, fails, failed, sent: Array.isArray(rec.sent) ? rec.sent : [] });
}

// Shrink phone photos (often 4–10 MB) to at most 1600 px JPEG, usually 150–400 KB.
async function compressImage(file, max = 1600) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82));
}

// Store a new picture; returns its path for the record's `images` list.
async function addImage(file) {
  const blob = await compressImage(file);
  const path = `images/${newId()}.jpg`;
  await putImageRec({ path, blob, pending: true, sent: [] });
  scheduleSync();
  return path;
}

const imgUrls = new Map(); // path -> object URL (or a promise of one)

function imageUrl(path) {
  if (!imgUrls.has(path)) {
    const p = (async () => {
      let rec = await getImageRec(path).catch(() => null);
      if (!rec && typeof cloudDownloadImage === 'function') rec = await cloudDownloadImage(path).catch(() => null);
      if (!rec && syncCfg) {
        const blob = await downloadImage(path);
        rec = { path, blob, pending: false, sent: [repoKey(blob.repo)] };
        await putImageRec(rec);
      }
      if (!rec) throw new Error('missing');
      return URL.createObjectURL(rec.blob);
    })();
    imgUrls.set(path, p);
    p.catch(() => imgUrls.delete(path)); // try again next time
  }
  return imgUrls.get(path);
}

// A thumbnail that fills in once the picture is at hand.
function thumb(path, { onclick } = {}) {
  const img = el('img', { className: 'thumb loading', alt: '', loading: 'lazy' });
  const box = el('button', { type: 'button', className: 'thumb-btn', title: 'Böyüt', onclick }, img);
  imageUrl(path).then(
    url => { img.src = url; img.classList.remove('loading'); },
    () => { img.classList.remove('loading'); box.classList.add('missing'); box.title = 'Şəkil yüklənmədi'; },
  );
  return box;
}

const lightbox = $('#lightbox');
async function openLightbox(path) {
  const img = $('#lightbox-img');
  img.removeAttribute('src');
  lightbox.showModal();
  try { img.src = await imageUrl(path); } catch { lightbox.close(); alert('Şəkil yüklənmədi.'); }
}
lightbox.addEventListener('click', () => lightbox.close());
