'use strict';
// Stage 5: sharing. Each record of an online account has a `visibility` (data.visibility):
// private (default), friends, public. The server derives its column from it and decides who
// may read what (supabase/005_sharing.sql). "🌐 Lent": what friends and everyone shared,
// newest first, with "Yeni" marks, filters, the author's card and "➕ Mənə əlavə et".
// Since 006_hardening.sql others' records come only through the feed_page RPC: a whitelist copy
// of their data (no note, reviews...), friends checked on the server, paged by (shared_at, owner, id).

const FEED_PAGE = 30;
const FEED_TYPES = ['fact', 'quote', 'question'];
const feedDialog = $('#feed-dialog');
// rows: loaded records { owner, id, type, visibility, data, shared_at }; more: another page may exist
// newSince: per section, what counted as seen when the window was opened ("Yeni" marks)
let feed = { uid: null, rows: [], more: false, scope: 'friends', type: 'all', q: '', loading: false, newSince: {} };
let feedSeq = 0;   // the newest reload; an older answer that comes late is dropped
// "Seen" is kept per section: looking at "Hamı" must not hide friends' new records.
const feedSeenKey = (uid, scope) => scopePrefix(uid) + 'feed-seen.' + scope;
const feedSeen = (uid, scope) => localStorage.getItem(feedSeenKey(uid, scope))
  || (scope === 'friends' ? localStorage.getItem(scopePrefix(uid) + 'feed-seen') : null) || null;   // before 006: one key

function feedErrorText(err) {
  const msg = String(err?.message || err || '');
  if (!navigator.onLine || /failed to fetch|networkerror|load failed/i.test(msg)) return 'İnternet bağlantısı yoxdur.';
  if (err?.code === '42703' && /shared_at/.test(msg)) return 'Bazada paylaşma hissəsi yoxdur (supabase/005_sharing.sql işlədilməyib).';
  if (err?.code === 'PGRST202' || err?.code === '42883' || /feed_page|shared_items/.test(msg)) return 'Bazada lent hissəsi yoxdur (supabase/006_hardening.sql işlədilməyib).';
  if (err?.status === 401 || /jwt/i.test(msg)) return 'Sessiyanın vaxtı bitib: yenidən daxil ol.';
  return 'Xəta: ' + (msg || 'naməlum');
}
const feedMsg = text => { $('#feed-msg').textContent = text; };

// Friends' ids from the friends window's data (social.js), loaded if needed.
async function friendIds() {
  if (!social.loaded || social.uid !== account.user?.id) await loadSocial();
  return social.rows.filter(r => r.status === 'accepted').map(otherOf);
}

// One page: the first (reset) or the one after the last shown. The server decides what I may see.
// Resolves to false when a newer reload has replaced this one (its answer is dropped).
async function loadFeed({ reset = false } = {}) {
  const uid = account.user?.id;
  if (!sb || !uid) return false;
  if (!reset && feed.loading) return false;
  const seq = reset ? ++feedSeq : feedSeq;
  const scope = feed.scope, type = feed.type;
  const fresh = () => seq === feedSeq && account.user?.id === uid && feed.scope === scope && feed.type === type;
  feed.loading = true;
  try {
    const last = reset ? null : feed.rows.at(-1);
    const { data, error } = await sb.rpc('feed_page', {
      p_scope: scope, p_type: type === 'all' ? null : type,
      p_before_at: last?.shared_at ?? null, p_before_owner: last?.owner ?? null, p_before_id: last?.id ?? null,
      p_limit: FEED_PAGE,
    });
    if (error) throw error;
    if (!fresh()) return false;
    const list = Array.isArray(data) ? data : [];
    const good = list.filter(r => r && FEED_TYPES.includes(r.type) && typeof r.id === 'string' && typeof r.shared_at === 'string')
      .map(r => ({ ...r, data: sharedRecord(r.data) }));
    await loadAuthors(good.map(r => r.owner));
    if (!fresh()) return false;
    feed.rows = reset ? good : [...feed.rows, ...good];
    feed.more = list.length === FEED_PAGE;
    let msg = '';
    if (!feed.rows.length && scope === 'friends') {
      const ids = await friendIds().catch(() => null);
      if (!fresh()) return false;
      msg = ids && !ids.length
        ? 'Hələ dostun yoxdur: “🤝 Dostlar” pəncərəsində istifadəçi adı ilə tap və sorğu göndər. “Hamı” bölməsində hamıya açıq qeydlər var.'
        : 'Dostların hələ heç nə paylaşmayıb.';
    } else if (!feed.rows.length) msg = 'Hələ heç kim hamıya açıq qeyd paylaşmayıb.';
    feedMsg(msg);
    return true;
  } catch (err) {
    if (!fresh()) return false;
    throw err;
  } finally {
    if (seq === feedSeq) feed.loading = false;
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
const isFeedNew = r => !feed.newSince[feed.scope] || r.shared_at > feed.newSince[feed.scope];
// Copies made before 006 keep the author's id; newer ones only the username.
const copiedAlready = r => items.some(m => !m.deleted && m.copiedFrom?.id === r.id
  && (m.copiedFrom.owner === r.owner || (m.copiedFrom.username && m.copiedFrom.username === social.people.get(r.owner)?.username)));

const feedImgUrls = new Map();   // '<owner>/<path>' -> promise of an object URL
// Object URLs hold the pictures in memory: let them go when the window closes or the account changes.
function clearFeedImages() {
  for (const p of feedImgUrls.values()) p.then(url => URL.revokeObjectURL(url), () => {});
  feedImgUrls.clear();
}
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
  if (!sharedImagePath(path)) throw new Error('Şəkil yolu düzgün deyil');
  const res = await storageFetch('GET', 'authenticated/images/' + cloudPath(path, owner));
  if (!res.ok) throw new Error('Şəkil yüklənmədi');
  return res.blob();
}

// "bu gün", "dünən", otherwise "15 dekabr" (the year only when it is not this year).
function feedDate(iso) {
  const t = Date.parse(iso);
  if (!t) return '';
  const day = d => new Date(d).toDateString();
  if (day(t) === day(Date.now())) return 'bu gün';
  if (day(t) === day(Date.now() - 864e5)) return 'dünən';
  return azDate(t);
}

// Answers stay hidden until tapped, like in my own lists: a quiz player reads the question first.
const feedRevealed = new Set();   // 'owner|id'
function answerSpoiler(r, label, show) {
  const key = r.owner + '|' + r.id;
  if (feedRevealed.has(key)) return show();
  const btn = el('button', { type: 'button', className: 'hidden-answer feed-spoiler', title: 'Cavabı görmək üçün toxun' }, label);
  btn.style.letterSpacing = 'normal';   // the list's "• • •" style is spaced out for dots, not words
  btn.onclick = () => { feedRevealed.add(key); btn.replaceWith(...[].concat(show())); };
  return btn;
}

function feedCard(r) {
  const it = r.data;   // already cleaned by sharedRecord()
  const author = social.people.get(r.owner) || { id: r.owner, username: '…' };
  const isNew = isFeedNew(r);
  const card = el('article', { className: 'friend-card feed-card' + (isNew ? ' new' : '') });
  card.dataset.id = r.id;
  card.append(el('div', { className: 'feed-author' },
    profileCard(author, { size: 36 }),
    el('div', { className: 'friend-meta' },
      isNew ? el('span', { className: 'friend-new' }, 'Yeni') : null,
      el('span', { className: 'muted' }, TYPE_LABEL[r.type] || ''),
      el('span', { className: 'muted', title: r.shared_at ? 'Paylaşılıb: ' + new Date(r.shared_at).toLocaleString() : '' }, feedDate(r.shared_at)))));
  // The question (or fact) first; its answer under it, hidden.
  if (r.type === 'question' && it.qtype === 'xemse') {
    card.append(el('h3', { className: 'pick-answer' }, `Xəmsə: ${it.theme || ''}`));
    const rows = (it.rows || []).filter(row => row.q);
    for (const row of rows) card.append(el('p', { className: 'pick-text' }, `${row.p ? row.p + '. ' : ''}${row.q}`));
    if (rows.some(row => row.a)) card.append(answerSpoiler(r, 'Cavablar · toxun',
      () => el('div', { className: 'feed-answers' }, ...rows.filter(row => row.a).map(row => el('p', { className: 'pick-answer-line' }, `${row.p ? row.p + '. ' : ''}${row.a}`)))));
  } else {
    if (it.text) card.append(el('p', { className: 'pick-text' }, it.text));
    if (it.answer) card.append(answerSpoiler(r, 'Cavab · toxun', () => el('h3', { className: 'pick-answer' }, it.answer)));
  }
  if (it.note) card.append(el('p', { className: 'note' }, it.note));   // only when its author shared it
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
  const meta = [it.source || it.sources, it.author, ...it.tags.map(t => '#' + t)].filter(Boolean).join(' · ');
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
    const hay = fold([it.text, it.answer, it.theme, it.source, it.sources, it.author, it.note, ...it.tags,
      ...(it.rows || []).flatMap(x => [x.q, x.a]), who?.username, who?.display_name].join(' '));
    return words.every(w => hay.includes(w));
  });
  // One bad record must not empty the whole feed.
  $('#feed-list').replaceChildren(...rows.flatMap(r => { try { return [feedCard(r)]; } catch { return []; } }));
  $('#feed-more').hidden = !feed.more;
  if (words.length && !rows.length && feed.rows.length) feedMsg('Yüklənmiş qeydlərdə tapılmadı' + (feed.more ? ': aşağıdan daha çoxunu yükləyin.' : '.'));
}

// ---------- "➕ Mənə əlavə et" ----------
// A private copy in my notes, with its pictures (copied into my own files, so they stay
// when the author deletes or stops sharing the record).
async function copyFromFeed(r, btn) {
  // A friends-only record goes into my notes, and from there to my GitHub repo if sync is on.
  if (r.visibility === 'friends' && typeof syncCfg !== 'undefined' && syncCfg
    && !confirm('Bu qeyd yalnız dostlar üçün paylaşılıb. Səndə GitHub sinxronu açıqdır: surət (şəkilləri ilə) GitHub repona da yazılacaq. Repo açıqdırsa, onu hamı görə bilər. Əlavə edilsin?')) return;
  btn.disabled = true;
  btn.textContent = 'Əlavə olunur…';
  try {
    const it = sharedRecord(r.data);   // known fields only, of the right type
    const paths = [];
    for (const p of it.images) {
      const blob = await feedImageBlob(r.owner, p);
      const path = `images/${newId()}${(p.match(/\.\w+$/) || ['.jpg'])[0]}`;
      await putImageRec({ path, blob, pending: true, sent: [] });
      paths.push(path);
    }
    const now = Date.now();
    const who = social.people.get(r.owner);
    // Mine from now on: private, my own dates and pictures. The author is kept by username only
    // (the copy may go to my GitHub repo; their account id does not).
    const copy = {
      ...it, id: newId(), type: r.type, images: paths, created: now, updated: now,
      star: false, learn: false, misses: 0, visibility: 'private',
      copiedFrom: { username: who?.username || '', id: r.id },
    };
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
// Counted on the server: friends' records shared after the friends section was last seen (at most 99).
// Everyone's public records do not count: on a busy site the badge would never go out.
let feedCountSeq = 0;
async function updateFeedBadge() {
  const uid = account.user?.id, seq = ++feedCountSeq;
  const badge = $('#count-feed');
  if (!sb || !uid) { badge.textContent = ''; return; }
  try {
    const { data, error } = await sb.rpc('feed_count', { p_scope: 'friends', p_since: feedSeen(uid, 'friends') });
    if (error) throw error;
    if (seq !== feedCountSeq || account.user?.id !== uid) return;
    const n = Number(data) || 0;
    badge.textContent = n ? `${n > 99 ? '99+' : n} yeni` : '';
  } catch { /* offline or 006 not run: no badge */ }
}

// ---------- Window, menu ----------
async function openFeed() {
  $('#menu-sheet').open && $('#menu-sheet').close();
  const uid = account.user?.id;
  if (!uid) return;
  // "Yeni" marks stay while the window is open (also after "Yenilə" or switching sections).
  feed.newSince = { friends: feedSeen(uid, 'friends'), public: feedSeen(uid, 'public') };
  feedMsg('Yüklənir…');
  renderFeed();
  feedDialog.open || feedDialog.showModal();
  await reloadFeed();
}
async function reloadFeed() {
  if (feedImgUrls.size > 150) clearFeedImages();
  try {
    if (await loadFeed({ reset: true }) === false) return;   // a newer reload draws
  } catch (err) { feedMsg(feedErrorText(err)); }
  renderFeed();
  markFeedSeen();
}
// Everything loaded in this section counts as seen from now on (the marks stay until the window is reopened).
function markFeedSeen() {
  const uid = account.user?.id, scope = feed.scope;
  const newest = feed.rows.reduce((m, r) => (r.shared_at > m ? r.shared_at : m), '');
  if (!uid || !newest || (feedSeen(uid, scope) || '') >= newest) return;
  lsSet(feedSeenKey(uid, scope), newest);
  if (scope === 'friends') updateFeedBadge();
}

$('#btn-feed').addEventListener('click', openFeed);
$('#feed-close').addEventListener('click', () => feedDialog.close());
feedDialog.addEventListener('close', clearFeedImages);
$('#feed-refresh').addEventListener('click', () => reloadFeed());
$('#feed-more').addEventListener('click', async () => {
  try {
    if (await loadFeed() === false) return;
  } catch (err) { feedMsg(feedErrorText(err)); }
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
    feedSeq++;   // an answer for the previous account is dropped
    feed = { ...feed, uid, rows: [], more: false, q: '', loading: false, newSince: {} };
    $('#feed-q').value = '';
    clearFeedImages();
    feedRevealed.clear();
    if (feedDialog.open) feedDialog.close();
  }
  updateFeedBadge();
  if (typeof render === 'function') render();   // the visibility marks on my records
});
setInterval(() => { if (document.visibilityState === 'visible' && account.user) updateFeedBadge(); }, 5 * 60e3);
