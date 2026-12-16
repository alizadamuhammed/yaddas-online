'use strict';
// Core: records, rendering, editor, tags, sources, random fact, backup.
// Loaded first; images.js, sync.js, ocr.js, review.js add to it; main.js starts the app.

// ---------- Local storage ----------
// The notes are kept in IndexedDB (store.js); saving is queued there.
function saveLocal() {
  if (!itemsLoaded) return Promise.resolve();
  return kvSave(STORE_KEY, { version: 1, items });
}

navigator.storage?.persist?.();

// All records, including deleted ones (kept as tombstones so a deletion
// on one device also reaches the others).
let items = [];   // filled by store.js (dataReady)
const live = () => items.filter(i => !i.deleted);
const byId = id => items.find(i => i.id === id);

// Any local change: save, redraw, and schedule a sync.
function changed() {
  saveLocal();
  render();
  scheduleSync();
  if (typeof scheduleCloud === 'function') scheduleCloud();
}

// Change one record and stamp it.
// A card (a record with `srs`) has two parts that change apart: its content and its review schedule.
// `cupdated` stamps the content, `srs.t` the schedule; `updated` stays the record's version for the
// sync (servers and GitHub keep the newer one), always the newest of the two.
// A grade (a patch with `srs`) leaves the content stamp as it was.
function touch(it, patch) {
  const now = patch.srs?.t ?? Date.now();
  if (patch.srs) it.cupdated = contentStamp(it);   // (an earlier write by another app becomes the content stamp)
  else if (it.srs) it.cupdated = now;
  Object.assign(it, patch, { updated: now });
}
// When the content last changed. A newer `updated` than both stamps means a write by an app that does not
// know them (the original app: whole-record writes): that write counts as content.
function contentStamp(it) {
  const u = it.updated || 0;
  if (it.cupdated == null || u > Math.max(it.cupdated, it.srs?.t || 0, it.mv || 0)) return u;
  return it.cupdated;
}
const scheduleStamp = it => it.srs?.t || 0;

// Stage 5: who may see a record (data.visibility; only with an online account, see feed.js
// and supabase/005_sharing.sql). Missing means private.
const VIS_LABEL = { private: '🔒 Yalnız mən', friends: '👥 Dostlar', public: '🌍 Hamı' };
const SHAREABLE = ['fact', 'quote', 'question'];
const visOf = it => (SHAREABLE.includes(it?.type) && ['friends', 'public'].includes(it?.visibility) ? it.visibility : 'private');
const sharingOn = () => typeof account !== 'undefined' && !!account.user && scopeUid === account.user.id;
// The "Kim görə bilər" field of a form: shown only with an account, filled from the record.
function fillVisField(root, it, type) {
  const box = root.querySelector('[data-vis]');
  if (!box) return;
  box.hidden = !(sharingOn() && SHAREABLE.includes(type));
  const sel = box.tagName === 'SELECT' ? box : box.querySelector('select');
  sel.value = visOf(it ? { ...it, type } : null);
}
// What the form adds to the record: nothing when the field is hidden (the record keeps its value).
function readVisField(root) {
  const box = root.querySelector('[data-vis]');
  if (!box || box.hidden) return {};
  return { visibility: (box.tagName === 'SELECT' ? box : box.querySelector('select')).value };
}

// Record kinds: fact, quote (material), question (NHN or Xəmsə), draft, book, session (a review in the archive).
const TYPES = ['fact', 'quote', 'question', 'draft', 'book', 'session'];

// Merge two lists by id; the newer `updated` wins. For cards the content and the review schedule
// are chosen apart (each from the side that changed it last), so a grade on one device does not undo an
// edit made on another, nor an edit a grade.
function mergeItems(local, remote) {
  const map = new Map(local.map(i => [i.id, i]));
  for (const it of remote) {
    if (!it?.id || !TYPES.includes(it.type)) continue;
    const cur = map.get(it.id);
    map.set(it.id, cur ? mergeRecord(cur, it) : it);
  }
  return [...map.values()];
}
const REVIEW_KEYS = ['srs', 'learn', 'misses'];
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function mergeRecord(a, b) {
  const W = (b.updated || 0) > (a.updated || 0) ? b : a;   // the plain rule
  if (!a.srs && !b.srs) return W;
  const L = W === a ? b : a;
  const ca = contentStamp(W), cl = contentStamp(L);
  const C = cl > ca ? L : W;
  const R = scheduleStamp(L) > scheduleStamp(W) ? L : W;
  if (C.deleted) return C === W ? W : { ...C, updated: (W.updated || 0) + 1 };
  const misses = Math.max(a.misses || 0, b.misses || 0);
  const out = { ...C };
  for (const k of REVIEW_KEYS) { if (R[k] === undefined) delete out[k]; else out[k] = R[k]; }
  if (misses) out.misses = misses;
  if (misses > (R.misses || 0)) out.learn = true;   // the other side marked a miss later (the original app)
  if (C === W && REVIEW_KEYS.every(k => sameJson(out[k], W[k]))) return W;
  // Something of both: a new version, newer than both, so it reaches every copy (servers keep the newer).
  // The stamps stay honest: `cupdated` and `srs.t` as they were; `mv` marks this version as a merge,
  // so it is not taken for a write by another app (see contentStamp).
  out.cupdated = contentStamp(C);
  out.updated = (W.updated || 0) + 1;
  out.mv = out.updated;
  return out;
}

// ---------- Text helpers ----------
// Fold Azerbaijani letters so "seher" finds "şəhər". One char in, one char out,
// so positions stay aligned for highlighting.
const FOLD = {
  'ə': 'e', 'Ə': 'e', 'ı': 'i', 'I': 'i', 'İ': 'i', 'ö': 'o', 'Ö': 'o',
  'ü': 'u', 'Ü': 'u', 'ş': 's', 'Ş': 's', 'ç': 'c', 'Ç': 'c', 'ğ': 'g', 'Ğ': 'g',
};
function fold(s) {
  let out = '';
  for (const ch of String(s ?? '')) {
    if (FOLD[ch]) { out += FOLD[ch]; continue; }
    const low = ch.toLowerCase();
    out += low.length === ch.length ? low : ch;
  }
  return out;
}

// Every tag gets its own colour (a hue); common topics have fixed ones, the rest come from the name.
const TAG_HUES = {
  'şəxs': 212, 'yer': 140, 'coğrafiya': 172, 'ifadə': 272, 'ədəbiyyat': 28, 'tarix': 4, 'hadisə': 348,
  'idman': 96, 'mifologiya': 300, 'rəssamlıq': 322, 'incəsənət': 322, 'musiqi': 250, 'kino': 190, 'elm': 200,
  'yemək': 42, 'əşya': 58, 'din': 36, 'siyasət': 0, 'texnika': 225, 'biologiya': 120, 'dil': 285,
};
function tagHue(t) {
  if (t in TAG_HUES) return TAG_HUES[t];
  let h = 0;
  for (const ch of t) h = (h * 31 + ch.codePointAt(0)) % 360;
  return h;
}
const tagStyle = t => `--h:${tagHue(t)}`;

const normTag = t => String(t).trim().replace(/^#/, '').toLocaleLowerCase('az');
function parseTags(s) {
  const seen = new Set();
  return String(s || '')
    .split(/[,;\n]/)
    .map(normTag)
    .filter(t => t && !seen.has(t) && seen.add(t));
}

function newId() {
  return crypto.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2);
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node[k] = v;
  }
  for (const c of children) if (c != null && c !== false) node.append(c);
  return node;
}

// A short message at the bottom instead of alert(): it does not block, and can carry a button or two.
// Inside an open modal dialog it goes into the dialog (the page under a modal is inert).
function toast(text, actions = [], ms = 4000) {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const host = [...document.querySelectorAll('dialog[open]')].pop() || document.body;
  const box = el('div', { className: 'toast', role: 'status' }, el('span', { textContent: text }),
    ...actions.map(([label, fn]) => el('button', { type: 'button', textContent: label, onclick: () => { box.remove(); fn(); } })));
  host.append(box);
  setTimeout(() => box.remove(), ms);
  return box;
}

// Dates in Azerbaijani (browsers often lack the month names).
const AZ_MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avqust', 'sentyabr', 'oktyabr', 'noyabr', 'dekabr'];
const AZ_DAYS = ['bazar', 'bazar ertəsi', 'çərşənbə axşamı', 'çərşənbə', 'cümə axşamı', 'cümə', 'şənbə'];
const pad2 = n => String(n).padStart(2, '0');
const hhmm = t => { const d = new Date(t); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
function azDate(t, { year = false, weekday = false } = {}) {
  const d = new Date(t);
  let s = `${d.getDate()} ${AZ_MONTHS[d.getMonth()]}`;
  if (year || d.getFullYear() !== new Date().getFullYear()) s += ` ${d.getFullYear()}`;
  if (weekday) s += `, ${AZ_DAYS[d.getDay()]}`;
  return s;
}

const searchWords = () => fold(state.query).split(/\s+/).filter(Boolean);

// Text with search words wrapped in <mark>, built safely from DOM nodes.
function highlighted(text, words) {
  text = String(text ?? '');
  const frag = document.createDocumentFragment();
  if (!words.length) { frag.append(text); return frag; }
  const folded = fold(text);
  const ranges = [];
  for (const w of words) {
    let i = folded.indexOf(w);
    while (i !== -1) { ranges.push([i, i + w.length]); i = folded.indexOf(w, i + w.length); }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  let pos = 0;
  for (const [s, e] of ranges) {
    if (s < pos) continue;
    frag.append(text.slice(pos, s), el('mark', { textContent: text.slice(s, e) }));
    pos = e;
  }
  frag.append(text.slice(pos));
  return frag;
}

// Only http(s) links are shown as links.
function safeUrl(u) {
  try {
    const url = new URL(String(u || '').trim());
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch { return null; }
}
function linkEl(u) {
  const href = safeUrl(u);
  if (!href) return null;
  return el('a', { href, target: '_blank', rel: 'noopener noreferrer', className: 'ext-link', textContent: '🔗 ' + new URL(href).hostname.replace(/^www\./, ''),
    onclick: e => e.stopPropagation() });
}

// ---------- State ----------
const state = {
  type: 'home',          // 'home' | 'fact' | 'quote' | 'question' | 'draft' | 'review' | 'books'
  query: '',
  tags: new Set(),       // active tag filters (AND)
  source: null,          // active source/book filter (folded name)
  star: false,           // only starred
  used: 'all',           // quote filter
  view: 'list',          // 'list' | 'sources'
  qtype: 'all',          // questions: 'all' | 'nhn' | 'xemse'
  qstatus: 'all',        // questions: status filter
  sort: 'new',           // 'new' | 'old' | 'edited' | 'az' | 'shuffle' (not saved: every start is newest first)
  showAnswers: false,    // facts: answers hidden until tapped (not saved)
};
const revealed = new Set();   // facts whose answer was tapped open
let shuffleRank = new Map();  // id -> random rank for the 'shuffle' order

const sortTitle = it => it.answer || it.theme || it.text || '';
function sortRows(rows) {
  switch (state.sort) {
    case 'old': return rows.sort((a, b) => a.created - b.created);
    case 'edited': return rows.sort((a, b) => (b.updated || b.created) - (a.updated || a.created));
    case 'az': return rows.sort((a, b) => sortTitle(a).localeCompare(sortTitle(b), 'az', { sensitivity: 'base' }));
    case 'shuffle': {
      const rank = it => shuffleRank.get(it.id) ?? (shuffleRank.set(it.id, Math.random()), shuffleRank.get(it.id));
      return rows.sort((a, b) => rank(a) - rank(b));
    }
    default: return rows.sort((a, b) => b.created - a.created);
  }
}
// Answer shown? Always while searching, since the match may be in the answer.
const answerShown = it => state.showAnswers || revealed.has(it.id) || searchWords().length > 0;

const $ = sel => document.querySelector(sel);

// ---------- Filtering ----------
function haystack(it) {
  const parts = [it.text, it.answer, it.prompt, it.source, it.author, it.page, it.note, it.link, (it.tags || []).join(' ')];
  if (it.type === 'question') parts.push(it.accept, it.reject, it.comment, it.sources, it.theme, it.venue,
    ...(it.rows || []).flatMap(r => [r.q, r.a]));
  return fold(parts.join(' \n '));
}

// Sources are grouped ignoring case and Azerbaijani letters.
const sourceKey = it => fold((it.source || '').trim());

function filtered() {
  const words = searchWords();
  const rows = live()
    .filter(it => it.type === state.type)
    .filter(it => [...state.tags].every(t => it.tags?.includes(t)))
    .filter(it => !state.source || sourceKey(it) === state.source)
    .filter(it => !state.star || it.star)
    .filter(it => state.type !== 'quote' || state.used === 'all' || (state.used === 'used') === !!it.used)
    .filter(it => state.type !== 'question' || state.qtype === 'all' || it.qtype === state.qtype)
    .filter(it => state.type !== 'question' || state.qstatus === 'all' || (it.status || 'idea') === state.qstatus)
    .filter(it => { const h = haystack(it); return words.every(w => h.includes(w)); });
  return sortRows(rows);
}

function tagCounts(type) {
  const counts = new Map();
  for (const it of live()) {
    if (type && it.type !== type) continue;
    for (const t of it.tags || []) counts.set(t, (counts.get(t) || 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'az'));
}

// ---------- Rendering ----------
function tagChip(t, { count, on } = {}) {
  const chip = el('button', { type: 'button', className: 'tag' + (on ? ' on' : ''), textContent: '#' + t, style: tagStyle(t) });
  if (count != null) chip.append(el('small', { textContent: count }));
  if (on) chip.title = 'Filtri götür';
  chip.addEventListener('click', e => { e.stopPropagation(); toggleTag(t); });
  return chip;
}

function toggleTag(t) {
  if (state.type === 'review') return;
  if (!['fact', 'quote', 'question'].includes(state.type)) { state.type = 'fact'; window.scrollTo(0, 0); }
  state.tags.has(t) ? state.tags.delete(t) : state.tags.add(t);
  state.view = 'list';
  $('#random-dialog').open && $('#random-dialog').close();
  viewDialog.open && viewDialog.close();
  render();
}

function render() {
  const all = live();
  const isReview = state.type === 'review';
  const isBooks = state.type === 'books';
  const isDrafts = state.type === 'draft';
  const isHome = state.type === 'home';
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.type === state.type));
  $('#page-title').textContent = PAGE_TITLE[state.type];
  document.title = isHome ? 'Yaddaş dəftəri (online)' : `${PAGE_TITLE[state.type]} · Yaddaş+`;
  $('#count-review').textContent = all.filter(i => isCard(i) && isDueCard(i)).length || '';   // due today (spaced repetition)
  $('#count-books').textContent = all.filter(i => i.type === 'book').length || '';
  const openDrafts = all.filter(i => i.type === 'draft' && !draftDone(i)).length;
  $('#count-draft').textContent = openDrafts || '';
  $('#menu-dot').hidden = !openDrafts;

  $('#browse').hidden = isReview || isBooks || isDrafts || isHome;
  $('#home').hidden = !isHome;
  $('#review').hidden = !isReview;
  $('#library').hidden = !isBooks;
  $('#drafts').hidden = !isDrafts;
  document.body.dataset.page = state.type;
  if (isHome) { renderHome(); return; }
  if (isReview) { renderReview(); return; }
  if (isBooks) { renderLibrary(); return; }
  if (isDrafts) { renderDrafts(); return; }

  $('#filter-used').hidden = state.type !== 'quote';
  $('#filter-qtype').hidden = $('#filter-qstatus').hidden = state.type !== 'question';
  $('#btn-sources').hidden = state.type === 'question';
  if (state.type === 'question' && state.view === 'sources') state.view = 'list';
  $('#btn-star').classList.toggle('on', state.star);
  $('#btn-answers').hidden = state.type !== 'fact' || state.view === 'sources';
  $('#btn-answers').textContent = state.showAnswers ? '🙈' : '👁';
  $('#btn-answers').title = state.showAnswers ? 'Cavabları gizlət' : 'Cavabları göstər';
  $('#btn-answers').classList.toggle('on', state.showAnswers);
  $('#sort').value = state.sort;
  $('#sort').hidden = $('#btn-shuffle').hidden = state.view === 'sources';
  $('#btn-shuffle').classList.toggle('on', state.sort === 'shuffle');
  $('#btn-sources').classList.toggle('on', state.view === 'sources');

  // Active filters line
  const active = [...state.tags].map(t => tagChip(t, { on: true }));
  if (state.source) {
    const name = all.find(i => sourceKey(i) === state.source)?.source || state.source;
    active.unshift(el('button', { type: 'button', className: 'tag on', textContent: '📖 ' + name, title: 'Filtri götür',
      onclick: () => { state.source = null; render(); } }));
  }
  if (state.star) active.unshift(el('button', { type: 'button', className: 'tag on', textContent: '★ ulduzlu', title: 'Filtri götür',
    onclick: () => { state.star = false; render(); } }));
  $('#active-tags').replaceChildren(...active);

  const counts = tagCounts(state.type);
  $('#tag-cloud').replaceChildren(...(counts.length
    ? counts.map(([t, n]) => tagChip(t, { count: n, on: state.tags.has(t) }))
    : [el('span', { className: 'muted', textContent: 'Hələ teq yoxdur.' })]));

  const empty = $('#empty');
  if (state.view === 'sources') {
    $('#result-info').textContent = '';
    const n = renderSources();
    empty.hidden = n > 0;
    empty.textContent = 'Hələ mənbə yazılmış qeyd yoxdur.';
    return;
  }

  const words = searchWords();
  const rows = filtered();
  $('#list').replaceChildren(...rows.map(it => renderItem(it, words)));

  const total = all.filter(i => i.type === state.type).length;
  const filtering = words.length || state.tags.size || state.source || state.star || (state.type === 'quote' && state.used !== 'all')
    || (state.type === 'question' && (state.qtype !== 'all' || state.qstatus !== 'all'));
  $('#result-info').textContent = filtering ? `${rows.length} nəticə · cəmi ${total}` : `${total} ${COUNT_WORD[state.type]}`;
  const nFilters = state.tags.size + (state.source ? 1 : 0) + (state.star ? 1 : 0)
    + (state.type === 'quote' && state.used !== 'all') + (state.type === 'question' && state.qtype !== 'all') + (state.type === 'question' && state.qstatus !== 'all');
  $('#filter-count').textContent = nFilters;
  $('#filter-count').hidden = !nFilters;
  $('#btn-filter').classList.toggle('on', nFilters > 0 || state.sort !== 'new');
  $('#btn-filter-show').textContent = `${rows.length} nəticəni göstər`;
  empty.hidden = rows.length > 0;
  empty.textContent = total === 0
    ? ({ fact: 'Hələ fakt yoxdur. “+” ilə ilkini əlavə et.', quote: 'Hələ material yoxdur. Kitabdan bir parça əlavə et.',
         question: 'Hələ sual yoxdur. “+” ilə NHN sualı və ya Xəmsə mövzusu yaz.' })[state.type]
    : 'Heç nə tapılmadı.';
}

// Where a pack card came from: the pack, its question group and, if the pack had it, the question itself.
function fromPackView(fp) {
  const box = el('div', { className: 'from-pack' },
    el('p', { className: 'muted', textContent: '📦 ' + [fp.title || fp.id, fp.groupTitle].filter(Boolean).join(' · ') }));
  if (fp.question) box.append(el('details', {},
    el('summary', { textContent: 'Orijinal sual' }),
    el('p', { textContent: fp.question }),
    fp.answer ? el('p', {}, el('b', { textContent: 'Cavab: ' }), fp.answer) : null,
    fp.comment ? el('p', { className: 'muted' }, el('b', { textContent: 'Şərh: ' }), fp.comment) : null));
  return box;
}

function renderItem(it, words = [], { inDialog = false, mode = 'list' } = {}) {
  if (it.type === 'question' && mode !== 'related') return renderQuestion(it, words, { inDialog });
  const li = el('li', { className: 'item ' + it.type, tabIndex: 0 });
  li.dataset.id = it.id;
  if (it.tags?.length) { li.classList.add('tinted'); li.style = tagStyle(it.tags[0]); }
  const inView = mode === 'view' || mode === 'related';

  if (!inView) li.append(el('button', {
    type: 'button', className: 'star' + (it.star ? ' on' : ''), textContent: it.star ? '★' : '☆',
    title: it.star ? 'Ulduzu götür' : 'Ulduzla (vacib)',
    onclick: e => { e.stopPropagation(); touch(it, { star: !it.star }); changed(); if (inDialog) showRandom(it); },
  }));
  if (mode === 'related') li.append(el('span', { className: 'related-kind', textContent: TYPE_LABEL[it.type] }));
  // A fact with an answer reads like a card: the answer is the title, the fact under it.
  const hidden = !inView && it.type === 'fact' && it.answer && !answerShown(it);
  const title = it.type === 'question' ? (it.qtype === 'xemse' ? `Xəmsə: ${it.theme || ''}` : it.answer) : (it.type === 'fact' && it.answer);
  if (title) {
    li.classList.add('has-title');
    li.append(hidden
      ? el('p', { className: 'title hidden-answer', textContent: '• • •', title: 'Cavabı görmək üçün toxun' })
      : el('p', { className: 'title' }, highlighted(title, words)));
  }
  if (it.text) li.append(el('p', { className: 'text' }, highlighted(it.text, words)));

  const meta = [];
  if (it.source) meta.push(it.source);
  if (it.author) meta.push(it.author);
  if (it.page) meta.push('s. ' + it.page);
  const metaEl = el('div', { className: 'meta' });
  if (meta.length) metaEl.append(highlighted(meta.join(' · '), words));
  const badges = [];
  const book = it.bookId && byId(it.bookId);
  if (book && !book.deleted) badges.push(el('button', {
    type: 'button', className: 'link book-link', textContent: `📖 səh. ${it.bookPage || it.page || 1}`, title: 'Kitabda bu səhifəni aç',
    onclick: e => { e.stopPropagation(); if (inDialog) $('#random-dialog').close(); openReader(book, +(it.bookPage || it.page) || 1); },
  }));
  const link = linkEl(it.link);
  if (link) badges.push(link);
  if (it.type === 'quote' && it.used) badges.push(el('span', { className: 'badge-used', textContent: '✓ sualda istifadə olunub' }));
  if (it.learn && isCard(it)) badges.push(el('span', { className: 'badge-learn', textContent: '↻ təkrarlanmalı' }));
  if (sharingOn() && visOf(it) !== 'private') badges.push(el('span', { className: 'badge-vis', textContent: VIS_LABEL[visOf(it)] }));
  for (const b of badges) metaEl.append(metaEl.childNodes.length ? ' · ' : '', b);
  if (metaEl.childNodes.length) li.append(metaEl);

  if (it.note) li.append(el('p', { className: 'note' }, highlighted(it.note, words)));
  if (mode === 'view' && it.type === 'fact' && it.prompt) li.append(el('p', { className: 'prompt-view' }, el('b', { textContent: 'Təkrar sualı: ' }), it.prompt));
  if (mode === 'view' && it.fromPack) li.append(fromPackView(it.fromPack));
  if (it.images?.length) li.append(el('div', { className: 'thumbs' },
    ...it.images.map(p => thumb(p, { onclick: e => { e.stopPropagation(); openLightbox(p); } }))));
  if (it.tags?.length) li.append(el('div', { className: 'tags' }, ...it.tags.map(t => tagChip(t, { on: state.tags.has(t) }))));

  // While the answer is hidden, the first tap only reveals it; the next one opens the card.
  const open = () => {
    if (mode === 'view') return;
    if (mode === 'related') { goToItem(it); return; }
    if (hidden) { revealed.add(it.id); inDialog ? showRandom(it) : li.replaceWith(renderItem(it, words)); return; }
    if (inDialog) $('#random-dialog').close();
    openView(it);
  };
  li.addEventListener('click', open);
  li.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === li) open(); });
  return li;
}

// ---------- Sources / books view ----------
const latestFromSource = key => live()
  .filter(i => i.type === state.type && sourceKey(i) === key)
  .sort((a, b) => b.created - a.created)[0];

function renderSources() {
  const groups = new Map();
  for (const it of live()) {
    if (it.type !== state.type || !it.source?.trim()) continue;
    const k = sourceKey(it);
    const g = groups.get(k) || { key: k, name: it.source.trim(), authors: new Set(), n: 0, last: 0 };
    if (it.author?.trim()) g.authors.add(it.author.trim());
    g.n++;
    g.last = Math.max(g.last, it.created || 0);
    groups.set(k, g);
  }
  const words = searchWords();
  const rows = [...groups.values()]
    .filter(g => words.every(w => fold(g.name + ' ' + [...g.authors].join(' ')).includes(w)))
    .sort((a, b) => b.last - a.last);
  $('#list').replaceChildren(...rows.map(g => el('li', {
    className: 'item source-row', tabIndex: 0,
    onclick: () => { state.source = g.key; state.view = 'list'; render(); },
  },
    el('div', { className: 'source-name' }, '📖 ', highlighted(g.name, words)),
    el('div', { className: 'meta' }, [...g.authors].join(', ') + (g.authors.size ? ' · ' : '') + `${g.n} qeyd`),
    state.type === 'quote' ? el('button', {
      type: 'button', className: 'small add-from', textContent: '+ Bu kitabdan',
      onclick: e => { e.stopPropagation(); const l = latestFromSource(g.key); openEditor(null, { source: l.source, author: l.author }); },
    }) : null,
  )));
  return rows.length;
}

// ---------- Editor ----------
const dialog = $('#editor');
const form = $('#form');
let editingId = null;
let draftImages = [];
let draftBook = null; // { bookId, bookPage } when the record comes from a book being read
let fromDraftId = null; // the draft this record is being made from

function openEditor(it = null, prefill = null) {
  editingId = it?.id ?? null;
  fromDraftId = prefill?.fromDraft ?? null;
  const type = it?.type ?? prefill?.type ?? (state.type === 'quote' ? 'quote' : 'fact');
  if (prefill && Object.keys(prefill).length === 1 && prefill.type) prefill = null;   // only the type: behave like “+”
  form.dataset.type = type;
  draftBook = it?.bookId ? { bookId: it.bookId, bookPage: it.bookPage } : prefill?.bookId ? { bookId: prefill.bookId, bookPage: prefill.bookPage } : null;
  $('#form-title').textContent = (it ? 'Redaktə: ' : 'Yeni ') + (type === 'fact' ? 'fakt' : 'material');
  form.querySelectorAll('[data-only]').forEach(n => { n.hidden = n.dataset.only !== type; });

  // A new record starts from the book being viewed, or for quotes from the last book used.
  let pre = prefill;
  let lastPage = '';
  if (!it && !pre && state.source) {
    const l = latestFromSource(state.source);
    if (l) pre = { source: l.source, author: l.author, auto: true };
  }
  if (!it && !pre && type === 'quote') {
    const last = live().filter(i => i.type === 'quote').sort((a, b) => b.created - a.created)[0];
    if (last?.source) { pre = { source: last.source, author: last.author, auto: true }; lastPage = last.page || ''; }
  }

  form.text.value = it?.text ?? pre?.text ?? '';
  form.answer.value = it?.answer ?? '';
  form.prompt.value = it?.prompt ?? '';
  form.link.value = it?.link ?? '';
  form.source.value = it?.source ?? pre?.source ?? '';
  form.author.value = it?.author ?? pre?.author ?? '';
  form.page.value = it?.page ?? pre?.page ?? '';
  form.page.placeholder = lastPage ? `əvvəlki: ${lastPage}` : '';
  form.tags.value = (it?.tags ?? [...state.tags]).join(', ');
  refreshTagPick(form.tags);
  form.note.value = it?.note ?? '';
  form.used.checked = !!it?.used;
  form.star.checked = it ? !!it.star : state.star;
  fillVisField(form, it, type);
  $('#prefill-note').hidden = !(!it && pre?.auto && pre.source);
  $('#from-book').hidden = !(!it && pre?.bookId);
  if (!it && pre?.bookId) $('#from-book').textContent = `📖 Kitabdan: ${pre.source}${type === 'quote' ? ', səh. ' + pre.page : ''}`;
  $('#btn-delete').hidden = !it;
  $('#btn-to-question').hidden = !(it && type === 'quote');
  draftImages = [...(it?.images ?? [])];
  renderDraftImages();
  $('#similar').hidden = true;

  const sources = new Map();
  for (const i of live()) if (i.type === type && i.source?.trim()) sources.set(sourceKey(i), i.source.trim());
  $('#source-suggestions').replaceChildren(...[...sources.values()].map(s => el('option', { value: s })));

  renderRelated();
  dialog.showModal();
  dialog.scrollTop = 0;
  if (!it) form.text.focus();
  if (pre?.text) checkSimilar();
}

$('#btn-clear-prefill').addEventListener('click', () => {
  form.source.value = form.author.value = '';
  form.page.placeholder = '';
  $('#prefill-note').hidden = true;
  form.source.focus();
});

function renderDraftImages() {
  $('#draft-images').replaceChildren(...draftImages.map(p => el('div', { className: 'draft-img' },
    thumb(p, { onclick: () => openLightbox(p) }),
    el('button', { type: 'button', className: 'remove', textContent: '×', title: 'Şəkli götür',
      onclick: () => { draftImages = draftImages.filter(x => x !== p); renderDraftImages(); } }),
  )));
}

$('#image-input').addEventListener('change', async e => {
  const files = [...e.target.files];
  e.target.value = '';
  const label = $('#image-label');
  label.textContent = 'Hazırlanır…';
  try {
    for (const f of files) draftImages.push(await addImage(f));
  } catch {
    alert('Şəkil oxunmadı.');
  }
  label.textContent = '🖼 Şəkil əlavə et';
  renderDraftImages();
});

function submitEditor() {
  const text = form.text.value.trim();
  if (!text) { form.text.focus(); return; }
  const type = form.dataset.type;
  const data = {
    text,
    source: form.source.value.trim(),
    tags: parseTags(form.tags.value),
    note: form.note.value.trim(),
    star: form.star.checked,
    images: draftImages,
    link: form.link.value.trim(),
    ...readVisField(form),
  };
  if (draftBook) Object.assign(data, draftBook);
  if (type === 'fact') {
    data.answer = form.answer.value.trim();
    // The review question: optional; not written at all while it was never used.
    const prompt = form.prompt.value.trim();
    if (prompt || byId(editingId)?.prompt) data.prompt = prompt;
  }
  if (type === 'quote') Object.assign(data, {
    author: form.author.value.trim(),
    page: form.page.value.trim(),
    used: form.used.checked,
  });
  // Look the record up by id: a sync may have replaced the object meanwhile.
  const cur = editingId && byId(editingId);
  if (cur) touch(cur, data);
  else {
    const rec = { id: newId(), type, created: Date.now(), updated: Date.now(), ...data };
    items.push(rec);
    if (fromDraftId) markDraftConverted(fromDraftId, rec);
  }
  dialog.close();
  changed();
}

// "Write a question from this material": source details travel to the question.
$('#btn-to-question').addEventListener('click', () => {
  const q = byId(editingId);
  if (!q) return;
  dialog.close();
  const src = [q.author, q.source].filter(Boolean).join(' — ') + (q.page ? `, səh. ${q.page}` : '');
  openQEditor(null, { qtype: 'nhn', sources: src, link: q.link, fromQuote: q.id, comment: '' });
});

form.addEventListener('submit', e => { e.preventDefault(); submitEditor(); });
form.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submitEditor(); });
$('#btn-cancel').addEventListener('click', () => dialog.close());
$('#btn-delete').addEventListener('click', () => {
  const cur = byId(editingId);
  if (!cur || !confirm('Bu qeyd silinsin?')) return;
  // Keep only a tombstone so other devices learn about the deletion.
  for (const k of Object.keys(cur)) if (!['id', 'type', 'created'].includes(k)) delete cur[k];
  Object.assign(cur, { deleted: true, text: '', tags: [], updated: Date.now() });
  dialog.close();
  changed();
});

// ---------- Duplicate warning ----------
const words3 = s => new Set(fold(s).split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 3));

function findSimilar(text, type, exceptId) {
  const a = words3(text);
  if (a.size < 3) return [];
  const out = [];
  for (const it of live()) {
    if (it.type !== type || it.id === exceptId) continue;
    const b = words3(it.text);
    if (b.size < 3) continue;
    let common = 0;
    for (const w of a) if (b.has(w)) common++;
    const score = common / Math.min(a.size, b.size);
    if (score >= 0.75) out.push([score, it]);
  }
  return out.sort((x, y) => y[0] - x[0]).slice(0, 2).map(x => x[1]);
}

let similarTimer = null;
function checkSimilar() {
  clearTimeout(similarTimer);
  similarTimer = setTimeout(() => {
    const box = $('#similar');
    const found = findSimilar(form.text.value, form.dataset.type, editingId);
    box.hidden = !found.length;
    box.replaceChildren(
      el('b', { textContent: '⚠ Oxşar qeyd artıq var:' }),
      ...found.map(it => {
        const t = String(it.text || '');
        return el('div', { className: 'similar-item', textContent: '«' + t.slice(0, 140) + (t.length > 140 ? '…' : '') + '»' });
      }),
    );
  }, 250);
}
form.text.addEventListener('input', () => { checkSimilar(); scheduleRelated(); });
form.tags.addEventListener('change', scheduleRelated);

// ---------- Related records ----------
// Shared tags count most, then shared words, then the same source.
const STOP = new Set(['olan', 'olub', 'oldu', 'ilə', 'ile', 'üçün', 'ucun', 'onun', 'bunu', 'kimi', 'daha', 'ancaq', 'amma', 'həm', 'hem', 'deyil', 'sonra', 'əvvəl', 'evvel', 'ildə', 'ilde', 'the', 'and']);
function relatedTo(ref, limit = 5) {
  const tags = new Set(ref.tags || []);
  const words = [...words3([ref.text, ref.answer, ref.theme].filter(Boolean).join(' '))].filter(w => w.length >= 4 && !STOP.has(w));
  const src = ref.source ? fold(ref.source.trim()) : '';
  const out = [];
  for (const it of live()) {
    if (it.id === ref.id || !['fact', 'quote', 'question'].includes(it.type)) continue;
    let score = 0;
    for (const t of it.tags || []) if (tags.has(t)) score += 3;
    if (words.length) {
      const h = haystack(it);
      for (const w of words) if (h.includes(w)) score += 1;
    }
    if (src && sourceKey(it) === src) score += 1;
    if (score >= 3) out.push([score, it]);
  }
  return out.sort((a, b) => b[0] - a[0] || b[1].created - a[1].created).slice(0, limit).map(x => x[1]);
}

const TYPE_LABEL = { fact: 'Fakt', quote: 'Material', question: 'Sual' };
function relatedList(list, onOpen) {
  return list.map(it => el('button', { type: 'button', className: 'related-item', onclick: () => onOpen(it) },
    el('span', { className: 'related-kind', textContent: TYPE_LABEL[it.type] }),
    el('span', { textContent: questionTitle(it).slice(0, 110) }),
  ));
}
const questionTitle = it => it.type === 'question' && it.qtype === 'xemse' ? `Xəmsə: ${it.theme || ''}` : String(it.text || '');

let relatedTimer = 0;
function scheduleRelated() { clearTimeout(relatedTimer); relatedTimer = setTimeout(renderRelated, 400); }
function renderRelated() {
  const ref = { id: editingId, text: form.text.value, answer: form.answer.value, tags: parseTags(form.tags.value), source: form.source.value };
  const list = relatedTo(ref);
  $('#related').hidden = !list.length;
  $('#related-list').replaceChildren(...relatedList(list, it => { dialog.close(); openAny(it); }));
}

// ---------- Viewing a record ----------
const viewDialog = $('#view-dialog');
let viewingId = null;
function openView(it) {
  viewingId = it.id;
  revealed.add(it.id);
  renderView();
  if (!viewDialog.open) viewDialog.showModal();
  $('.view-main').scrollTop = 0;
}
function renderView() {
  const it = viewingId && byId(viewingId);
  if (!it || it.deleted) { viewDialog.open && viewDialog.close(); return; }
  $('#view-kind').textContent = TYPE_LABEL[it.type];
  $('#view-body').replaceChildren(renderItem(it, [], { mode: 'view' }));
  $('#view-star').textContent = it.star ? '★ Vacibdir' : '☆ Vacib et';
  $('#view-star').classList.toggle('on', !!it.star);
  fillVisField($('.view-actions'), it, it.type);
  const rel = relatedTo(it, 3);
  $('#view-related').hidden = !rel.length;
  $('#view-related-list').replaceChildren(...rel.map(r => renderItem(r, [], { mode: 'related' })));
}
$('#view-close').addEventListener('click', () => viewDialog.close());
viewDialog.addEventListener('click', e => { if (e.target === viewDialog) viewDialog.close(); });  // tap outside
$('#view-edit').addEventListener('click', () => { const it = byId(viewingId); viewDialog.close(); if (it) openEditor(it); });
$('#view-star').addEventListener('click', () => { const it = byId(viewingId); if (!it) return; touch(it, { star: !it.star }); changed(); renderView(); });
$('#view-vis').addEventListener('change', e => {
  const it = byId(viewingId);
  if (!it) return;
  touch(it, { visibility: e.target.value });
  changed();
  renderView();
});
$('#view-img').addEventListener('change', async e => {
  const files = [...e.target.files];
  e.target.value = '';
  const it = byId(viewingId);
  if (!it || !files.length) return;
  const label = $('#view-img-label');
  label.firstChild.textContent = 'Hazırlanır… ';
  try {
    const added = [];
    for (const f of files) added.push(await addImage(f));
    touch(it, { images: [...(it.images || []), ...added] });
    changed();
  } catch {
    alert('Şəkil oxunmadı.');
  }
  label.firstChild.textContent = '🖼 Şəkil əlavə et';
  renderView();
});

// Show a record in its list: right tab, no filters hiding it, scrolled into view and highlighted.
function goToItem(it) {
  viewDialog.open && viewDialog.close();
  Object.assign(state, { type: it.type, source: null, star: false, view: 'list', query: '', used: 'all', qtype: 'all', qstatus: 'all' });
  state.tags.clear();
  $('#search').value = '';
  for (const id of ['filter-used', 'filter-qtype', 'filter-qstatus']) $('#' + id).value = 'all';
  revealed.add(it.id);
  render();
  const li = document.querySelector(`#list li[data-id="${CSS.escape(it.id)}"]`);
  if (!li) return;
  // Wait a moment: closing the dialog moves focus back to the old card and would undo the scroll.
  setTimeout(() => {
    li.focus({ preventScroll: true });
    const far = Math.abs(li.getBoundingClientRect().top) > innerHeight * 2;
    li.scrollIntoView({ behavior: far ? 'auto' : 'smooth', block: 'center' });
    li.classList.remove('flash');
    void li.offsetWidth;   // restart the animation
    li.classList.add('flash');
  }, 60);
}

// Open any record in its own editor.
function openAny(it) {
  if (it.type === 'question') openQEditor(it);
  else openEditor(it);
}

// ---------- Tag picker (replaces typing tags with commas) ----------
// The hidden input keeps the value as "a, b, c"; the picker shows chosen tags, all tags and a box for new ones.
function setupTagPick(input) {
  const chosen = el('div', { className: 'tp-chosen' });
  const search = el('input', { type: 'text', placeholder: 'Axtar və ya yeni teq yaz…', autocomplete: 'off', autocapitalize: 'off', enterKeyHint: 'done' });
  const create = el('button', { type: 'button', className: 'small primary', hidden: true });
  const all = el('div', { className: 'tp-all' });
  const box = el('div', { className: 'tagpick' }, chosen, el('div', { className: 'tp-new' }, search, create), all);
  input.after(box);

  const get = () => parseTags(input.value);
  const set = tags => {
    input.value = tags.join(', ');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    draw();
  };
  const toggle = t => { const cur = get(); set(cur.includes(t) ? cur.filter(x => x !== t) : [...cur, t]); };
  const addTyped = () => {
    const typed = parseTags(search.value);
    if (!typed.length) return;
    const cur = get();
    set([...cur, ...typed.filter(t => !cur.includes(t))]);
    search.value = '';
    draw();
    search.focus();
  };

  function draw() {
    const cur = get();
    chosen.replaceChildren(...(cur.length
      ? cur.map(t => el('button', { type: 'button', className: 'tag on', textContent: '#' + t + ' ✕', title: 'Götür', style: tagStyle(t), onclick: () => toggle(t) }))
      : [el('span', { className: 'muted', textContent: tagCounts().length ? 'Teq seçilməyib' : 'Teq yaz və Enter bas' })]));
    const q = fold(search.value.trim());
    const counts = tagCounts();
    const shown = counts.filter(([t]) => !q || fold(t).includes(q));
    all.replaceChildren(...(shown.length
      ? shown.map(([t, n]) => el('button', {
          type: 'button', className: 'tag' + (cur.includes(t) ? ' on' : ''), style: tagStyle(t), onclick: () => toggle(t),
        }, '#' + t, el('small', { textContent: n })))
      : counts.length ? [el('span', { className: 'muted', textContent: 'Belə teq yoxdur.' })] : []));
    const typed = normTag(search.value.split(/[,;]/)[0] || '');
    const exists = counts.some(([t]) => t === typed);
    create.hidden = !typed || exists;
    create.textContent = `+ “${typed}” yarat`;
  }
  search.addEventListener('input', draw);
  search.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();   // never submit the form from here
    const typed = normTag(search.value);
    const match = typed && tagCounts().map(([t]) => t).filter(t => fold(t).includes(fold(typed)));
    // Enter picks the only match, otherwise creates what was typed.
    if (match && match.length === 1 && !get().includes(match[0]) && match[0] !== typed) { toggle(match[0]); search.value = ''; draw(); }
    else addTyped();
  });
  create.addEventListener('click', addTyped);
  input._tagpick = { draw, clear: () => { search.value = ''; } };
  draw();
}
function refreshTagPick(input) { input._tagpick?.clear(); input._tagpick?.draw(); }
document.querySelectorAll('input[data-tagpick]').forEach(setupTagPick);

// ---------- Tag manager ----------
const tagDialog = $('#tag-dialog');
function renderTagManager() {
  const rows = tagCounts();
  $('#tag-rows').replaceChildren(...(rows.length ? rows.map(([t, n]) => {
    const input = el('input', { type: 'text', value: t, ariaLabel: 'Teqin adı' });
    input.addEventListener('change', () => {
      const to = normTag(input.value);
      if (!to || to === t) { input.value = t; return; }
      const merging = tagCounts().some(([x]) => x === to);
      if (merging && !confirm(`“${to}” teqi artıq var. “${t}” onunla birləşdirilsin?`)) { input.value = t; return; }
      renameTag(t, to);
    });
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
    return el('div', { className: 'tag-row' },
      el('span', { className: 'muted', textContent: '#' }), input,
      el('span', { className: 'muted', textContent: n }),
      el('button', { type: 'button', className: 'danger small', textContent: 'Sil',
        onclick: () => { if (confirm(`“${t}” teqi ${n} qeyddən götürülsün? Qeydlərin özü qalacaq.`)) renameTag(t, null); } }),
    );
  }) : [el('p', { className: 'muted', textContent: 'Hələ teq yoxdur.' })]));
}

// Rename (merging into an existing tag), or remove when `to` is null.
function renameTag(from, to) {
  for (const it of live()) {
    if (!it.tags?.includes(from)) continue;
    const tags = it.tags.flatMap(x => (x === from ? (to ? [to] : []) : [x]));
    touch(it, { tags: [...new Set(tags)] });
  }
  if (state.tags.delete(from) && to) state.tags.add(to);
  changed();
  renderTagManager();
}

$('#btn-tags').addEventListener('click', () => { renderTagManager(); tagDialog.showModal(); });
$('#btn-tags-close').addEventListener('click', () => tagDialog.close());

// ---------- Random fact ----------
const randomDialog = $('#random-dialog');
let randomPool = [];
let randomLast = null;
function showRandom(keep) {
  let it = keep;
  if (!it) {
    const pool = randomPool.length > 1 ? randomPool.filter(i => i !== randomLast) : randomPool;
    it = pool[Math.floor(Math.random() * pool.length)];
  }
  randomLast = it;
  $('#random-body').replaceChildren(el('ul', { className: 'list' }, renderItem(it, [], { inDialog: true })));
}
$('#btn-random').addEventListener('click', () => {
  randomPool = filtered();
  if (!randomPool.length) { alert('Göstərmək üçün qeyd yoxdur.'); return; }
  showRandom();
  randomDialog.showModal();
});
$('#btn-random-next').addEventListener('click', () => showRandom());
$('#btn-random-close').addEventListener('click', () => randomDialog.close());

// ---------- Navigation ----------
const PAGE_TITLE = { home: 'Bu gün', fact: 'Faktlar', quote: 'Materiallar', question: 'Suallar', review: 'Təkrar', draft: 'Qaralama', books: 'Kitablar' };
const COUNT_WORD = { fact: 'fakt', quote: 'material', question: 'sual' };
function go(type) {
  if (state.type === type) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  state.type = type;
  state.tags.clear();
  state.source = null;
  state.view = 'list';
  render();
  window.scrollTo(0, 0);
}
document.querySelectorAll('.nav-btn').forEach(b => b.addEventListener('click', () => go(b.dataset.type)));

const menuSheet = $('#menu-sheet');
$('#btn-menu').addEventListener('click', () => menuSheet.showModal());
$('#btn-menu-close').addEventListener('click', () => menuSheet.close());
menuSheet.querySelectorAll('.menu-item[data-go]').forEach(b => b.addEventListener('click', () => {
  menuSheet.close();
  const to = b.dataset.go;
  if (to === 'tags') $('#btn-tags').click();
  else if (to !== 'settings') go(to);   // settings: sync.js opens it on the same click
}));

// ---------- Filter sheet ----------
const filterSheet = $('#filter-sheet');
$('#btn-filter').addEventListener('click', () => { render(); filterSheet.showModal(); });
$('#btn-filter-close').addEventListener('click', () => filterSheet.close());
$('#btn-filter-show').addEventListener('click', () => filterSheet.close());
$('#btn-filter-clear').addEventListener('click', () => {
  Object.assign(state, { source: null, star: false, used: 'all', qtype: 'all', qstatus: 'all', sort: 'new', view: 'list' });
  state.tags.clear();
  for (const id of ['filter-used', 'filter-qtype', 'filter-qstatus']) $('#' + id).value = 'all';
  render();
});
// These leave the sheet: they change what the page shows.
for (const id of ['btn-sources', 'btn-random', 'btn-tags']) $('#' + id).addEventListener('click', () => filterSheet.open && filterSheet.close(), true);

// ---------- Toolbar ----------
$('#search').addEventListener('input', e => { state.query = e.target.value; render(); });
$('#filter-used').addEventListener('change', e => { state.used = e.target.value; render(); });
$('#filter-qtype').addEventListener('change', e => { state.qtype = e.target.value; render(); });
$('#filter-qstatus').addEventListener('change', e => { state.qstatus = e.target.value; render(); });
$('#btn-star').addEventListener('click', () => { state.star = !state.star; render(); });
$('#sort').addEventListener('change', e => {
  state.sort = e.target.value;
  if (state.sort === 'shuffle') shuffleRank = new Map();
  render();
});
$('#btn-shuffle').addEventListener('click', () => {
  state.sort = 'shuffle';
  shuffleRank = new Map();   // a new order on every press
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
});
$('#btn-answers').addEventListener('click', () => {
  state.showAnswers = !state.showAnswers;
  revealed.clear();
  render();
});
$('#btn-sources').addEventListener('click', () => { state.view = state.view === 'sources' ? 'list' : 'sources'; render(); });
function addNew() {
  if (state.type === 'question') openQEditor(null, { qtype: state.qtype === 'xemse' ? 'xemse' : 'nhn' });
  else openEditor(null);
}
$('#btn-add').addEventListener('click', addNew);
document.addEventListener('keydown', e => {
  if (rd || document.querySelector('dialog[open]') || /input|textarea|select/i.test(document.activeElement?.tagName)) return;
  if (state.type === 'review') { reviewKey(e); return; }
  if (e.key === '/') { e.preventDefault(); $('#search').focus(); }
  if (e.key === 'n' && !$('#browse').hidden) { e.preventDefault(); addNew(); }
});

// ---------- Backup file ----------
$('#btn-export').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify({ version: 1, exported: new Date().toISOString(), items: live() }, null, 2)], { type: 'application/json' });
  const a = el('a', { href: URL.createObjectURL(blob), download: `yaddas-${new Date().toISOString().slice(0, 10)}.json` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$('#file-import').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const incoming = JSON.parse(await file.text()).items;
    if (!Array.isArray(incoming)) throw new Error('format');
    const before = live().length;
    items = mergeItems(items, incoming);
    changed();
    alert(`Bərpa olundu. Qeyd sayı: ${before} → ${live().length}.`);
  } catch {
    alert('Bu fayl oxunmadı. “Yedəyi endir” ilə alınmış JSON faylını seç.');
  }
});
