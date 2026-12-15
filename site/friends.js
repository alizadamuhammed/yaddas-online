'use strict';
// Friends: each friend uses the same app with their own private data repo.
// A friend gives you their repo name and a READ-ONLY token for it; here you can
// read their facts, materials and questions, and copy any of them to your own notes.
// Friends' tokens stay on this device (localStorage) and go only to api.github.com.

// Per account, like the notes (friends' tokens must not stay visible to the next account).
let FRIENDS_KEY = scopePrefix(scopeUid) + 'friends';
const readFriends = () => { try { return JSON.parse(localStorage.getItem(FRIENDS_KEY) || '[]'); } catch { return []; } };
let friends = readFriends(); // [{ name, repo, token, seen }]
const friendData = new Map();   // repo -> { items, at } (this session only)
scopeLoaders.push(uid => {
  FRIENDS_KEY = scopePrefix(uid) + 'friends';
  friends = readFriends();
  friendData.clear();
});
let fview = { who: 'all', type: 'fact', q: '', onlyNew: false };

const saveFriends = () => lsSet(FRIENDS_KEY, JSON.stringify(friends));

// ---------- Someone else's record: only known fields, of the right type ----------
// Used for friends' GitHub records here and for the feed (feed.js). Whatever another person
// wrote is never trusted: a string where a list should be must not break my list or my notes.
// Personal fields (note, comment, reviews, srs, star, learn, bookPage, copiedFrom...) never come along;
// note only when its author chose to share it (the server sends it then: 006_hardening.sql).
const SHARED_TEXT = ['text', 'answer', 'source', 'sources', 'author', 'page', 'theme', 'accept', 'reject', 'note'];
const SHARED_MAX = 50000;
const sharedImagePath = p => typeof p === 'string' && /^images\/[^/.][^/]*$/.test(p);
function sharedRecord(raw, { note = true } = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const k of SHARED_TEXT) {
    const v = src[k];
    if (typeof v === 'string' || (k === 'page' && typeof v === 'number')) { const t = String(v).slice(0, SHARED_MAX); if (t) out[k] = t; }
  }
  if (!note) delete out.note;
  if (typeof src.link === 'string' && /^https?:\/\//i.test(src.link)) out.link = src.link.slice(0, 2000);
  if (src.qtype === 'nhn' || src.qtype === 'xemse') out.qtype = src.qtype;
  out.tags = Array.isArray(src.tags) ? [...new Set(src.tags.filter(t => typeof t === 'string' && t).map(t => t.slice(0, 100)))].slice(0, 100) : [];
  out.images = Array.isArray(src.images) ? src.images.filter(sharedImagePath).slice(0, 50) : [];
  if (Array.isArray(src.rows)) {
    const str = v => (typeof v === 'string' ? v.slice(0, SHARED_MAX) : '');
    out.rows = src.rows.filter(r => r && typeof r === 'object' && !Array.isArray(r)).slice(0, 50)
      .map(r => ({ p: typeof r.p === 'number' || typeof r.p === 'string' ? r.p : '', q: str(r.q), a: str(r.a) }));
  }
  return out;
}
const friendsDialog = $('#friends-dialog');

async function friendGet(f, path, accept = 'application/vnd.github.object+json') {
  return fetch(`https://api.github.com/repos/${f.repo}${path}`, {
    cache: 'no-store',
    headers: { Accept: accept, Authorization: `Bearer ${f.token}`, 'X-GitHub-Api-Version': '2022-11-28' },
  });
}

async function loadFriend(f) {
  const res = await friendGet(f, `/contents/${DATA_PATH}`);
  if (res.status === 404) return [];
  if (!res.ok) throw httpError(res);
  const meta = await res.json();
  let b64 = meta.encoding === 'base64' ? meta.content : '';
  if (!b64) {
    const blob = await friendGet(f, `/git/blobs/${meta.sha}`);
    if (!blob.ok) throw httpError(blob);
    b64 = (await blob.json()).content;
  }
  const list = JSON.parse(b64decode(b64)).items;
  return (Array.isArray(list) ? list : [])
    .filter(i => i && typeof i === 'object' && !i.deleted && ['fact', 'quote', 'question'].includes(i.type) && typeof i.id === 'string')
    .map(i => ({ ...sharedRecord(i, { note: false }), id: i.id, type: i.type, created: Number.isFinite(i.created) ? i.created : 0 }));
}

const friendImgUrls = new Map();
function friendImage(f, path) {
  const key = f.repo + '|' + path;
  if (!friendImgUrls.has(key)) {
    const p = friendGet(f, `/contents/${path}`, 'application/vnd.github.raw+json')
      .then(r => { if (!r.ok) throw httpError(r); return r.blob(); });
    friendImgUrls.set(key, p);
    p.catch(() => friendImgUrls.delete(key));
  }
  return friendImgUrls.get(key);
}

async function refreshFriends() {
  $('#friends-msg').textContent = friends.length ? 'Yüklənir…' : '';
  const errs = [];
  await Promise.all(friends.map(async f => {
    try { friendData.set(f.repo, { items: await loadFriend(f), at: Date.now() }); }
    catch (err) { errs.push(`${f.name}: ${err.message === 'Failed to fetch' ? 'internet yoxdur' : err.message}`); }
  }));
  $('#friends-msg').textContent = errs.join(' · ');
  renderFriends();
  updateFriendsBadge();
}

const isNewFor = (f, it) => (it.created || 0) > (f.seen || 0);

function updateFriendsBadge() {
  let n = 0;
  for (const f of friends) n += (friendData.get(f.repo)?.items || []).filter(it => isNewFor(f, it)).length;
  $('#count-friends').textContent = n ? `${n} yeni` : '';
}

// Copy a friend's record into my notes (with its pictures).
async function copyFromFriend(f, it, btn) {
  btn.disabled = true;
  btn.textContent = 'Əlavə olunur…';
  try {
    const paths = [];
    for (const p of it.images || []) {
      const blob = await friendImage(f, p);
      const path = `images/${newId()}${(p.match(/\.\w+$/) || ['.jpg'])[0]}`;
      await putImageRec({ path, blob, pending: true, sent: [] });
      paths.push(path);
    }
    const now = Date.now();
    // Known fields only; mine from now on: private, my own dates and pictures.
    const copy = {
      ...sharedRecord(it, { note: false }), id: newId(), type: it.type, images: paths, created: now, updated: now,
      star: false, learn: false, misses: 0, visibility: 'private', copiedFrom: { name: f.name, id: it.id },
    };
    if (!copy.source) copy.source = `Dost: ${f.name}`;
    items = mergeItems(items, [copy]);
    changed();
    btn.textContent = '✓ Əlavə olundu';
  } catch (err) {
    btn.disabled = false;
    btn.textContent = '➕ Mənə əlavə et';
    alert('Əlavə olunmadı: ' + err.message);
  }
}

const alreadyCopied = (f, it) => items.some(m => !m.deleted && m.copiedFrom?.id === it.id && m.copiedFrom?.name === f.name);

function friendCard(f, it) {
  const card = el('article', { className: 'friend-card' + (isNewFor(f, it) ? ' new' : '') });
  card.append(el('div', { className: 'friend-meta' },
    el('span', { className: 'friend-who' }, f.name),
    isNewFor(f, it) ? el('span', { className: 'friend-new' }, 'Yeni') : null,
    el('span', { className: 'muted' }, it.created ? new Date(it.created).toLocaleDateString('az') : '')));
  if (it.answer) card.append(el('h3', { className: 'pick-answer' }, it.answer));
  if (it.text) card.append(el('p', { className: 'pick-text' }, it.text));
  if (it.images?.length) {
    const box = el('div', { className: 'pick-pics' });
    for (const p of it.images) {
      const img = el('img', { alt: '', className: 'loading' });
      friendImage(f, p).then(b => { img.src = URL.createObjectURL(b); img.classList.remove('loading'); }, () => img.remove());
      img.onclick = () => { $('#lightbox-img').src = img.src; $('#lightbox').showModal(); };
      box.append(img);
    }
    card.append(box);
  }
  const meta = [it.source, ...(it.tags || []).map(t => '#' + t)].filter(Boolean).join(' · ');
  if (meta) card.append(el('p', { className: 'meta' }, meta));
  const btn = el('button', { type: 'button', className: 'small' }, '➕ Mənə əlavə et');
  if (alreadyCopied(f, it)) { btn.disabled = true; btn.textContent = '✓ Məndə var'; }
  btn.onclick = () => copyFromFriend(f, it, btn);
  card.append(el('div', { className: 'friend-actions' }, btn));
  return card;
}

function renderFriends() {
  const sel = $('#friends-who');
  sel.replaceChildren(el('option', { value: 'all' }, 'Hamısı'), ...friends.map(f => el('option', { value: f.repo }, f.name)));
  sel.value = friends.some(f => f.repo === fview.who) ? fview.who : 'all';
  for (const b of document.querySelectorAll('#friends-dialog [data-ftype]')) b.classList.toggle('on', b.dataset.ftype === fview.type);
  $('#friends-only-new').classList.toggle('on', fview.onlyNew);

  const list = $('#friends-list');
  if (!friends.length) {
    list.replaceChildren(el('div', { className: 'friends-empty' },
      el('p', {}, 'Hələ dost əlavə etməmisiniz.'),
      el('p', { className: 'muted' }, 'Dostunuz da bu saytı açıb öz reposunu qoşmalıdır. Sonra sizə repo adını və yalnız oxumaq icazəli token göndərsin. Necə edəcəyi aşağıdakı "Dost əlavə et" bölməsində yazılıb.')));
    return;
  }
  const words = fold(fview.q).split(/\s+/).filter(Boolean);
  const rows = [];
  for (const f of friends) {
    if (fview.who !== 'all' && fview.who !== f.repo) continue;
    for (const it of friendData.get(f.repo)?.items || []) {
      if (it.type !== fview.type) continue;
      if (fview.onlyNew && !isNewFor(f, it)) continue;
      if (words.length) {
        const hay = fold([it.text, it.answer, it.source, ...it.tags].join(' '));
        if (!words.every(w => hay.includes(w))) continue;
      }
      rows.push([f, it]);
    }
  }
  rows.sort((a, b) => (b[1].created || 0) - (a[1].created || 0));
  $('#friends-stat').textContent = ` · ${rows.length} qeyd`;
  // One bad record must not empty the whole list.
  const shown = rows.slice(0, 200).flatMap(([f, it]) => { try { return [friendCard(f, it)]; } catch { return []; } });
  if (rows.length > 200) shown.push(el('p', { className: 'muted center' }, `İlk 200-ü göstərilir. Axtarışla daraldın.`));
  list.replaceChildren(...(shown.length ? shown : [el('p', { className: 'muted center' }, friendData.size ? 'Heç nə tapılmadı.' : '')]));
}

function renderFriendSettings() {
  $('#friends-manage').replaceChildren(...friends.map((f, i) => el('div', { className: 'friend-row' },
    el('span', {}, el('b', {}, f.name), ' ', el('span', { className: 'muted' }, f.repo)),
    el('button', {
      type: 'button', className: 'small danger', onclick: () => {
        if (!confirm(`${f.name} silinsin? (Onun qeydləri sizdə görünməyəcək.)`)) return;
        friends.splice(i, 1); saveFriends(); friendData.delete(f.repo);
        renderFriendSettings(); renderFriends(); updateFriendsBadge();
      },
    }, 'Sil'))));
}

function openFriends() {
  $('#menu-sheet').close();
  renderFriendSettings();
  renderFriends();
  friendsDialog.showModal();
  refreshFriends();
}

// When the dialog closes, everything seen so far stops counting as new.
friendsDialog.addEventListener('close', () => {
  const now = Date.now();
  for (const f of friends) if (friendData.has(f.repo)) f.seen = Math.max(f.seen || 0, friendData.get(f.repo).at || now);
  saveFriends();
  updateFriendsBadge();
});

$('#btn-friends').addEventListener('click', openFriends);
$('#friends-close').addEventListener('click', () => friendsDialog.close());
$('#friends-refresh').addEventListener('click', refreshFriends);
$('#friends-who').addEventListener('change', e => { fview.who = e.target.value; renderFriends(); });
$('#friends-q').addEventListener('input', e => { fview.q = e.target.value; renderFriends(); });
$('#friends-only-new').addEventListener('click', () => { fview.onlyNew = !fview.onlyNew; renderFriends(); });
for (const b of document.querySelectorAll('#friends-dialog [data-ftype]'))
  b.addEventListener('click', () => { fview.type = b.dataset.ftype; renderFriends(); });

$('#friend-form').addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target;
  const name = form.fname.value.trim();
  const repo = form.frepo.value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, '');
  const token = form.ftoken.value.trim();
  const msg = $('#friend-form-msg');
  if (!name) { msg.textContent = 'Dostun adını yazın.'; return; }
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { msg.textContent = 'Repo “istifadəçi/ad” formatında olmalıdır.'; return; }
  if (syncCfg && repo.toLowerCase() === syncCfg.repo.toLowerCase()) { msg.textContent = 'Bu sizin öz reponuzdur.'; return; }
  if (friends.some(f => f.repo.toLowerCase() === repo.toLowerCase())) { msg.textContent = 'Bu dost artıq var.'; return; }
  msg.textContent = 'Yoxlanılır…';
  try {
    const f = { name, repo, token, seen: Date.now() };   // only later additions count as new
    const res = await friendGet(f, '');
    if (!res.ok) throw httpError(res);
    const data = await loadFriend(f);
    friends.push(f);
    saveFriends();
    friendData.set(repo, { items: data, at: Date.now() });
    form.reset();
    msg.textContent = `${name} əlavə olundu: ${data.length} qeyd.`;
    renderFriendSettings();
    renderFriends();
    updateFriendsBadge();
  } catch (err) {
    msg.textContent = err.message === 'Failed to fetch' ? 'İnternet bağlantısı yoxdur.' : err.message;
  }
});

// Show the "new" count in the menu without opening the dialog.
if (friends.length && navigator.onLine) setTimeout(() => {
  Promise.all(friends.map(async f => {
    try { friendData.set(f.repo, { items: await loadFriend(f), at: Date.now() }); } catch {}
  })).then(updateFriendsBadge);
}, 3000);
