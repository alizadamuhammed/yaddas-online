'use strict';
// Stage 5: sharing. Each record of an online account has a `visibility` (data.visibility):
// private (default), friends, public. The server derives its column from it and decides who
// may read what (supabase/005_sharing.sql). "🌐 Lent": what friends and everyone shared,
// newest first, with "Yeni" marks, filters, the author's card and "➕ Mənə əlavə et".

const FEED_PAGE = 30;
const FEED_TYPES = ['fact', 'quote', 'question'];
const feedDialog = $('#feed-dialog');
// rows: loaded records { owner, id, type, data, shared_at }; more: another page may exist
let feed = { uid: null, rows: [], more: false, scope: 'friends', type: 'all', q: '', loading: false, seen: null, newSince: null };
const feedSeenKey = uid => scopePrefix(uid) + 'feed-seen';
const feedSeen = uid => localStorage.getItem(feedSeenKey(uid)) || null;

function feedErrorText(err) {
  const msg = String(err?.message || err || '');
  if (!navigator.onLine || /failed to fetch|networkerror|load failed/i.test(msg)) return 'İnternet bağlantısı yoxdur.';
  if (err?.code === '42703' && /shared_at/.test(msg)) return 'Bazada paylaşma hissəsi yoxdur (supabase/005_sharing.sql işlədilməyib).';
  if (err?.status === 401 || /jwt/i.test(msg)) return 'Sessiyanın vaxtı bitib: yenidən daxil olun.';
  return 'Xəta: ' + (msg || 'naməlum');
}
const feedMsg = text => { $('#feed-msg').textContent = text; };

// Friends' ids from the friends window's data (social.js), loaded if needed.
async function friendIds() {
  if (!social.loaded || social.uid !== account.user?.id) await loadSocial();
  return social.rows.filter(r => r.status === 'accepted').map(otherOf);
}

function feedQuery(uid) {
  let q = sb.from('items').select('owner,id,type,data,shared_at')
    .neq('owner', uid).eq('deleted', false);   // others' records that RLS lets through are all shared
  if (feed.type !== 'all') q = q.eq('type', feed.type);
  else q = q.in('type', FEED_TYPES);
  return q;
}

// One page (older than the last one shown). RLS decides what comes back.
async function loadFeed({ reset = false } = {}) {
  const uid = account.user?.id;
  if (!sb || !uid || feed.loading) return;
  feed.loading = true;
  const scope = feed.scope, type = feed.type;
  try {
    let q = feedQuery(uid);
    if (scope === 'friends') {
      const ids = await friendIds();
      if (!ids.length) {
        feed = { ...feed, rows: [], more: false };
        feedMsg('Hələ dostunuz yoxdur: “👥 Dostlar” pəncərəsində istifadəçi adı ilə tapıb sorğu göndərin. “Hamı” bölməsində hamıya açıq qeydlər var.');
        return;
      }
      q = q.in('owner', ids);
    } else q = q.eq('visibility', 'public');
    const last = reset ? null : feed.rows.at(-1);
    if (last) q = q.lt('shared_at', last.shared_at);
    const { data, error } = await q.order('shared_at', { ascending: false }).limit(FEED_PAGE);
    if (error) throw error;
    if (account.user?.id !== uid || feed.scope !== scope || feed.type !== type) return;   // changed meanwhile
    const good = data.filter(r => r.data && typeof r.data === 'object' && FEED_TYPES.includes(r.type));
    await loadAuthors(good.map(r => r.owner));
    if (account.user?.id !== uid) return;
    feed.rows = reset ? good : [...feed.rows, ...good];
    feed.more = data.length === FEED_PAGE;
    feedMsg(feed.rows.length ? '' : (scope === 'friends' ? 'Dostlarınız hələ heç nə paylaşmayıb.' : 'Hələ heç kim hamıya açıq qeyd paylaşmayıb.'));
  } finally {
    feed.loading = false;
  }
}

async function loadAuthors(ids) {
  const need = [...new Set(ids)].filter(id => !social.people.has(id));
  if (!need.length) return;
  const { data, error } = await sb.from('profiles').select('id, ' + PROFILE_COLS).in('id', need);
  if (error) throw error;
  for (const p of data) social.people.set(p.id, p);
}

// ---------- Drawing ----------
const isFeedNew = r => !feed.newSince || r.shared_at > feed.newSince;
const copiedAlready = r => items.some(m => !m.deleted && m.copiedFrom?.owner === r.owner && m.copiedFrom?.id === r.id);

const feedImgUrls = new Map();   // '<owner>/<path>' -> promise of an object URL
function feedImage(owner, path) {
  const key = owner + '/' + path;
  if (!feedImgUrls.has(key)) {
    const p = feedImageBlob(owner, path).then(b => URL.createObjectURL(b));
    feedImgUrls.set(key, p);
    p.catch(() => feedImgUrls.delete(key));
  }
  return feedImgUrls.get(key);
}
async function feedImageBlob(owner, path) {
  const res = await storageFetch('GET', 'authenticated/images/' + cloudPath(path, owner));
  if (!res.ok) throw new Error('Şəkil yüklənmədi');
  return res.blob();
}

function feedCard(r) {
  const it = r.data;
  const author = social.people.get(r.owner) || { id: r.owner, username: '…' };
  const isNew = isFeedNew(r);
  const card = el('article', { className: 'friend-card feed-card' + (isNew ? ' new' : '') });
  card.dataset.id = r.id;
  card.append(el('div', { className: 'feed-author' },
    profileCard(author, { size: 36 }),
    el('div', { className: 'friend-meta' },
      isNew ? el('span', { className: 'friend-new' }, 'Yeni') : null,
      el('span', { className: 'muted' }, TYPE_LABEL[r.type] || ''),
      el('span', { className: 'muted', title: 'Paylaşılıb' }, r.shared_at ? new Date(r.shared_at).toLocaleDateString('az') : ''))));
  const title = r.type === 'question' ? (it.qtype === 'xemse' ? `Xəmsə: ${it.theme || ''}` : it.answer) : it.answer;
  if (title) card.append(el('h3', { className: 'pick-answer' }, title));
  if (it.text) card.append(el('p', { className: 'pick-text' }, it.text));
  if (r.type === 'question' && it.qtype === 'xemse') {
    for (const row of it.rows || []) if (row.q) card.append(el('p', { className: 'pick-text' }, `${row.p}. ${row.q}${row.a ? ' — ' + row.a : ''}`));
  }
  if (it.note) card.append(el('p', { className: 'note' }, it.note));
  if (it.comment) card.append(el('p', { className: 'note' }, it.comment));
  if (it.images?.length) {
    const box = el('div', { className: 'pick-pics' });
    for (const p of it.images) {
      const img = el('img', { alt: '', className: 'loading' });
      feedImage(r.owner, p).then(url => { img.src = url; img.classList.remove('loading'); }, () => img.remove());
      img.onclick = () => { $('#lightbox-img').src = img.src; $('#lightbox').showModal(); };
      box.append(img);
    }
    card.append(box);
  }
  const meta = [it.source || it.sources, it.author, ...(it.tags || []).map(t => '#' + t)].filter(Boolean).join(' · ');
  if (meta) card.append(el('p', { className: 'meta' }, meta));
  const btn = el('button', { type: 'button', className: 'small' }, '➕ Mənə əlavə et');
  if (copiedAlready(r)) { btn.disabled = true; btn.textContent = '✓ Məndə var'; }
  btn.onclick = () => copyFromFeed(r, btn);
  card.append(el('div', { className: 'friend-actions' }, btn));
  return card;
}

function renderFeed() {
  for (const b of document.querySelectorAll('#feed-dialog [data-fscope]')) b.classList.toggle('on', b.dataset.fscope === feed.scope);
  for (const b of document.querySelectorAll('#feed-dialog [data-ftype2]')) b.classList.toggle('on', b.dataset.ftype2 === feed.type);
  const words = fold(feed.q).split(/\s+/).filter(Boolean);
  const rows = feed.rows.filter(r => {
    if (!words.length) return true;
    const it = r.data, who = social.people.get(r.owner);
    const hay = fold([it.text, it.answer, it.theme, it.source, it.sources, it.author, it.note, it.comment, ...(it.tags || []),
      ...(it.rows || []).flatMap(x => [x.q, x.a]), who?.username, who?.display_name].join(' '));
    return words.every(w => hay.includes(w));
  });
  $('#feed-list').replaceChildren(...rows.map(feedCard));
  $('#feed-more').hidden = !feed.more;
  if (words.length && !rows.length && feed.rows.length) feedMsg('Yüklənmiş qeydlərdə tapılmadı' + (feed.more ? ': aşağıdan daha çoxunu yükləyin.' : '.'));
}

// ---------- "➕ Mənə əlavə et" ----------
// A private copy in my notes, with its pictures (copied into my own files, so they stay
// when the author deletes or stops sharing the record).
async function copyFromFeed(r, btn) {
  btn.disabled = true;
  btn.textContent = 'Əlavə olunur…';
  try {
    const it = r.data;
    const paths = [];
    for (const p of it.images || []) {
      const blob = await feedImageBlob(r.owner, p);
      const path = `images/${newId()}${(p.match(/\.\w+$/) || ['.jpg'])[0]}`;
      await putImageRec({ path, blob, pending: true, sent: [] });
      paths.push(path);
    }
    const now = Date.now();
    const who = social.people.get(r.owner);
    const copy = {
      ...it, id: newId(), type: r.type, images: paths, created: now, updated: now,
      star: false, learn: false, misses: 0, copiedFrom: { owner: r.owner, username: who?.username || '', id: r.id },
    };
    for (const k of ['reviews', 'srs', 'visibility', 'deleted', 'bookId', 'bookPage', 'used', 'fromDraft', 'fromQuote']) delete copy[k];
    if (r.type !== 'question' && !copy.source) copy.source = `@${who?.username || 'dost'}`;
    items = mergeItems(items, [copy]);
    changed();
    btn.textContent = '✓ Əlavə olundu';
  } catch (err) {
    btn.disabled = false;
    btn.textContent = '➕ Mənə əlavə et';
    alert('Əlavə olunmadı: ' + (err.message === 'Failed to fetch' ? 'internet yoxdur' : err.message));
  }
}

// ---------- New ones: the menu badge ----------
// Counted on the server: shared after the last time the feed was opened (at most 99).
let feedCountSeq = 0;
async function updateFeedBadge() {
  const uid = account.user?.id, seq = ++feedCountSeq;
  const badge = $('#count-feed');
  if (!sb || !uid) { badge.textContent = ''; return; }
  try {
    let q = feedQuery(uid).select('id').limit(100);
    const seen = feedSeen(uid);
    if (seen) q = q.gt('shared_at', seen);
    const { data, error } = await q;
    if (error) throw error;
    if (seq !== feedCountSeq || account.user?.id !== uid) return;
    badge.textContent = data.length ? `${data.length > 99 ? '99+' : data.length} yeni` : '';
  } catch { /* offline or 005 not run: no badge */ }
}

// ---------- Window, menu ----------
async function openFeed() {
  $('#menu-sheet').open && $('#menu-sheet').close();
  const uid = account.user?.id;
  if (!uid) return;
  feed.newSince = feedSeen(uid);
  feedMsg('Yüklənir…');
  renderFeed();
  feedDialog.open || feedDialog.showModal();
  await reloadFeed();
}
async function reloadFeed() {
  try { await loadFeed({ reset: true }); } catch (err) { feedMsg(feedErrorText(err)); }
  renderFeed();
  markFeedSeen();
}
// Everything loaded counts as seen from now on (the marks stay until the window is reopened).
function markFeedSeen() {
  const uid = account.user?.id;
  const newest = feed.rows.reduce((m, r) => (r.shared_at > m ? r.shared_at : m), '');
  if (!uid || !newest || (feedSeen(uid) || '') >= newest) return;
  lsSet(feedSeenKey(uid), newest);
  updateFeedBadge();
}

$('#btn-feed').addEventListener('click', openFeed);
$('#feed-close').addEventListener('click', () => feedDialog.close());
$('#feed-refresh').addEventListener('click', () => { feed.newSince = feedSeen(account.user?.id); reloadFeed(); });
$('#feed-more').addEventListener('click', async () => {
  try { await loadFeed(); } catch (err) { feedMsg(feedErrorText(err)); }
  renderFeed();
  markFeedSeen();
});
for (const b of document.querySelectorAll('#feed-dialog [data-fscope]')) b.addEventListener('click', () => { feed.scope = b.dataset.fscope; feed.rows = []; reloadFeed(); });
for (const b of document.querySelectorAll('#feed-dialog [data-ftype2]')) b.addEventListener('click', () => { feed.type = b.dataset.ftype2; feed.rows = []; reloadFeed(); });
$('#feed-q').addEventListener('input', e => { feed.q = e.target.value; feedMsg(''); renderFeed(); });

accountListeners.push(({ user }) => {
  const uid = user?.id || null;
  $('#btn-feed').hidden = !uid;
  if (feed.uid !== uid) {
    feed = { ...feed, uid, rows: [], more: false, q: '', newSince: null };
    $('#feed-q').value = '';
    feedImgUrls.clear();
    if (feedDialog.open) feedDialog.close();
  }
  updateFeedBadge();
  if (typeof render === 'function') render();   // the visibility marks on my records
});
setInterval(() => { if (document.visibilityState === 'visible' && account.user) updateFeedBadge(); }, 5 * 60e3);
