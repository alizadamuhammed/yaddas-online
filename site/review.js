'use strict';
// Review: a fact with an answer is a card. The question shows, a tap shows
// the answer, then "Bilirdim" / "Bilmirdim". "Bilmirdim" puts the card in
// "Bilmədiklərim" until it is known. Before starting: topics (tags, AND / OR),
// number of questions, seconds per question. Every review goes to the archive.

const isCard = it => it.type === 'fact' && !it.deleted && !!it.answer?.trim();

// ---------- Hiding the answer in the text ----------
// Pack cards are written as stories and usually say the answer themselves ("Tomas Hardinin…" for
// "Tomas Hardi"). Before the answer is shown, its words are replaced by "___" in the text.
// - Alternatives: "A / B", "A; B", "A, B" (not "3,14"); a part in brackets counts too (often an alias or
//   the author: "Dictamnus albus ("yanar kol")", "Bir cüt mavi göz (Tomas Hardi)").
// - A word matches with Azerbaijani endings only ("Nilin", "Ayı", "Əlinin", "Bakıdakı", "Babəyin" for
//   "Babək", "Qazağın" for "Qazaq"), so "Roma" does not hide "Romantika" nor "Lenin" "Leninqrad".
//   Words of 6+ letters also match by stem (the answer itself is often inflected: "restavrasiyaları").
// - Hyphenated words are matched by their parts ("Sankt-Peterburqda" for "Peterburq"); the whole is hidden.
// - Short words (2-3 letters) and numbers on their own: a number, or a name (capital letter in the answer)
//   that is not a common word; otherwise only inside the whole answer phrase ("yanar kolun").
const MASK = '___';
const WORD_RE = /(?:\p{N}+(?:[.,]\p{N}+)*|[\p{L}\p{N}]+)(?:['’-][\p{L}\p{N}]+)*/gu;
// Endings after the (folded) word: plural, possessive, case, then -ki / -dır / -dək.
const ENDING_RE = /^['’]?(?:lar|ler)?(?:s?[iu])?(?:n?in|n?un|[ny]?[iu]|[ny]?[ae]|n?[dt][ae]n?|y?l[ae])?(?:ki|[dt][iu]r|dek)?$/;
const MASK_STOP = new Set(['ve', 'ya', 'da', 'de', 'ki', 'ile', 'bu', 'bir', 'son', 'ilk', 'the', 'of', 'and', 'an', 'in', 'on', 'to', 'at',
  'la', 'le', 'les', 'du', 'des', 'el', 'von', 'van', 'der', 'den', 'di', 'al', 'ibn', 'bin', 'mr', 'st']);
function answerParts(answer) {
  const a = String(answer || '').replace(/["«»“”„]/g, ' ');
  const inside = [...a.matchAll(/\(([^)]*)\)/g)].map(m => m[1]);
  const main = a.replace(/\([^)]*\)/g, ' ');
  const words = p => [...p.matchAll(WORD_RE)].flatMap(m => m[0].split('-')).filter(Boolean)
    .map(w => ({ f: fold(w), num: /^\p{N}/u.test(w), cap: /^\p{Lu}/u.test(w) }));
  return [main, ...inside].flatMap(p => p.split(/\s*[\/;]\s*|,(?!\p{N})\s*|\s+(?:və ya|or)\s+/u))
    .map(words).filter(ws => ws.length);
}
const endingOk = rest => ENDING_RE.test(rest);
function wordMatches(tok, w, inPhrase = false) {
  const f = w.f;
  if (tok === f) return true;
  if (w.num) return false;
  if (tok.startsWith(f) && endingOk(tok.slice(f.length))) return f.length >= 2;
  // Babək -> Babəyin, Qazaq -> Qazağın (folded: k -> y, q -> g)
  const soft = f.length >= 3 && { k: 'y', q: 'g' }[f.at(-1)];
  if (soft && tok.startsWith(f.slice(0, -1) + soft) && endingOk(tok.slice(f.length))) return true;
  // The answer's word is the inflected one: "Henri" for "Henrinin", "tavanı" for "tavanının".
  if (tok.length >= 4 && f.startsWith(tok) && endingOk(f.slice(tok.length))) return true;
  if (inPhrase && f.length === 3) return tok.startsWith(f);   // "yanar kolun" for "yanar kol"
  if (f.length < 6) return false;
  return tok.startsWith(f.slice(0, Math.max(5, f.length - 2)));
}
// May this word be hidden on its own (outside the whole answer phrase)?
const alone = (w, single) => w.f.length >= 4 ? !MASK_STOP.has(w.f) : w.num || (w.f.length >= 2 && (single || (w.cap && !MASK_STOP.has(w.f))));
function maskAnswer(text, answer) {
  text = String(text || '');
  const parts = answerParts(answer);
  if (!parts.length) return text;
  // Tokens are the parts of hyphenated words; `g` is the whole word they belong to.
  const toks = [];
  for (const m of text.matchAll(WORD_RE)) {
    const g = { i: m.index, end: m.index + m[0].length };
    for (const piece of m[0].split('-')) if (piece) toks.push({ f: fold(piece), g });
  }
  const hide = new Set();
  for (let t = 0; t < toks.length; t++) {
    for (const ws of parts) {
      if (t + ws.length <= toks.length && ws.every((w, k) => wordMatches(toks[t + k].f, w, ws.length > 1))) {
        for (let k = 0; k < ws.length; k++) hide.add(toks[t + k].g);
      }
      if (ws.some(w => alone(w, ws.length === 1) && wordMatches(toks[t].f, w))) hide.add(toks[t].g);
    }
  }
  if (!hide.size) return text;
  let out = '', pos = 0;
  for (const g of [...hide].sort((x, y) => x.i - y.i)) {
    const gap = text.slice(pos, g.i);
    // Neighbouring hidden words become one gap: the number of words would be a hint.
    if (out.endsWith(MASK) && /^\s*$/.test(gap)) { pos = g.end; continue; }
    out += gap + MASK;
    pos = g.end;
  }
  return out + text.slice(pos);
}

// ---------- Spaced repetition ----------
// A simple SM-2: after the answer, "Bilmədim" / "Çətin" / "Bilirdim". The card keeps its schedule in
// `srs` (inside the record, so it syncs with it):
//   { due: ms (start of the due day; 10 minutes after a miss), ivl: days, ease, reps, lapses,
//     since: first graded as a new card (counts the new cards of a day; 0 for an older "bilmirəm" card),
//     m: `misses` when last graded, ll: day of the last lapse, t: when graded }
// `srs.t` is the schedule's own stamp: a grade does not make the card's content "newer", and
// mergeItems (app.js) takes the content and the schedule from whichever side changed each last.
// Older records have no `srs`: a card marked "bilmirəm" (`learn`) is due now, the rest are new cards,
// let in a few a day (the daily limit), so a big base or a pack does not all come due at once.
// The `learn` flag and `misses` stay as before ("Bilmədiklərim", and the original app reads them);
// if the original app marks a miss later (misses grows past `m`), the card is due again.
const MIN = 60000;
const DAY_MS = 86400000;
const dayStart = (t = Date.now()) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const addDays = (t, n) => { const d = new Date(dayStart(t)); d.setDate(d.getDate() + n); return d.getTime(); };
function dueAt(it, now = Date.now()) {
  const s = it.srs;
  if (!s || !Number.isFinite(s.due)) return it.learn ? 0 : null;
  if ((it.misses || 0) > (s.m || 0)) return 0;
  // Graded on a device whose clock ran ahead: a due date further than the interval allows is now.
  if (s.due > now + ((s.ivl || 0) + 1) * DAY_MS) return now;
  return s.due;
}
const isNewCard = it => dueAt(it) === null;
// Due now: a due day has begun (due is its start), or the 10 minutes after a miss are over.
const isDueCard = (it, now = Date.now()) => { const d = dueAt(it, now); return d !== null && d <= now; };
// grade: 0 = Bilmədim, 1 = Çətin, 2 = Bilirdim
function nextSrs(it, grade, now = Date.now()) {
  const s = it.srs || {};
  let ease = s.ease || 2.5, ivl = s.ivl || 0, reps = s.reps || 0, lapses = s.lapses || 0, ll = s.ll || 0, due;
  const learning = reps === 0;   // new, or relearning after a miss: no ease changes
  if (grade === 0) {
    // Forgetting a learnt card lowers the ease, once a day at most.
    if (!learning && ll !== dayStart(now)) ease = Math.max(1.3, ease - 0.2);
    if (!learning) { lapses++; ll = dayStart(now); }
    reps = 0; ivl = 0;
    due = now + 10 * MIN;
  } else {
    const hard = learning ? 1 : Math.max(ivl + 1, Math.round(ivl * 1.2));
    if (grade === 1) { ivl = hard; if (!learning) ease = Math.max(1.3, ease - 0.15); }
    else { ivl = Math.max(hard + 1, learning ? 2 : reps === 1 ? 5 : Math.round(ivl * ease)); ease = Math.min(2.5, ease + 0.05); }
    ivl = Math.min(ivl, 3650);
    reps++;
    due = addDays(now, ivl);
  }
  const since = Number.isFinite(s.since) ? Math.min(s.since, now) : (isNewCard(it) ? now : 0);   // a stamp from the future: now
  const out = { due, ivl, ease: Math.round(ease * 100) / 100, reps, lapses, since, m: (it.misses || 0) + (grade === 0 ? 1 : 0), t: now };
  if (ll) out.ll = ll;
  return out;
}
function ivlLabel(srs, now = Date.now()) {
  const d = srs.ivl;
  if (!d) return `${Math.max(1, Math.round((srs.due - now) / MIN))} dəq`;
  if (d < 45) return `${d} gün`;
  if (d < 365) return `${Math.round(d / 30.4)} ay`;
  return `${String(Math.round(d / 36.5) / 10).replace('.', ',')} il`;
}
// New cards let in today: those graded for the first time today (a stamp from a clock running ahead does not count).
const newToday = (now = Date.now()) => live().filter(i => isCard(i) && i.srs?.since >= dayStart(now) && i.srs.since <= now + DAY_MS).length;
const newLeft = (o = rvOpts) => (o.newPerDay === 'all' ? Infinity : Math.max(0, (+o.newPerDay || 15) - newToday()));
// Today's review: the due cards (longest overdue first), then new ones up to the daily limit (oldest first).
function todayQueue(list, o = rvOpts) {
  const due = list.filter(i => isDueCard(i)).sort((a, b) => dueAt(a) - dueAt(b));
  const fresh = list.filter(isNewCard).sort((a, b) => (a.created || 0) - (b.created || 0)).slice(0, newLeft(o));
  return { due, fresh, all: [...due, ...fresh] };
}
// A grade, written into the card. touch() keeps the content stamp (cupdated) as it was.
function gradeCard(it, grade, now = Date.now()) {
  const patch = { srs: nextSrs(it, grade, now) };
  if (grade === 0) { patch.misses = (it.misses || 0) + 1; patch.learn = true; }
  else if (grade === 2 && it.learn) patch.learn = false;
  touch(it, patch);
}

const RV_OPTS_KEY = 'yaddas-online.rvopts';
const rvOpts = Object.assign(
  { tags: [], mode: 'and', only: 'due', star: false, count: 20, timer: 0, mask: true, newPerDay: 15 },
  JSON.parse(localStorage.getItem(RV_OPTS_KEY) || '{}'),
);
// Once, when spaced repetition arrives: start from "Vaxtı çatanlar" (the user can switch back).
if (!rvOpts.srsV) { rvOpts.only = 'due'; rvOpts.srsV = 1; lsSet(RV_OPTS_KEY, JSON.stringify(rvOpts)); }
const saveRvOpts = () => localStorage.setItem(RV_OPTS_KEY, JSON.stringify(rvOpts));

let rv = null;      // current session
let rvTimer = 0;    // per-question countdown

function cardPool(o = rvOpts) {
  return live().filter(isCard)
    .filter(it => !o.tags.length || (o.mode === 'or'
      ? o.tags.some(t => it.tags?.includes(t))
      : o.tags.every(t => it.tags?.includes(t))))
    .filter(it => o.only !== 'learn' || it.learn)
    .filter(it => !o.star || it.star);
}
// What "Başla" takes: in "due" mode today's queue, in its order.
const startPool = (o = rvOpts) => (o.only === 'due' ? todayQueue(cardPool(o), o).all : cardPool(o));

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function startReview(list, opts = rvOpts) {
  if (!list.length) return;
  const n = opts.count === 'all' ? list.length : Math.min(list.length, +opts.count || list.length);
  rv = {
    queue: (opts.only === 'due' ? list : shuffle(list)).slice(0, n).map(i => i.id),
    i: 0, revealed: false, timedOut: false,
    opts: { tags: [...opts.tags], mode: opts.mode, only: opts.only, star: opts.star, count: opts.count, timer: +opts.timer || 0, mask: opts.mask !== false, newPerDay: opts.newPerDay },
    started: Date.now(), shownAt: 0, results: [], saved: false,
  };
  render();
  window.scrollTo(0, 0);
}

function stopTimer() { clearTimeout(rvTimer); rvTimer = 0; }

function startTimer() {
  stopTimer();
  if (!rv?.opts.timer || rv.revealed) return;
  const id = rv.queue[rv.i];
  rvTimer = setTimeout(() => {
    if (!rv || rv.revealed || rv.queue[rv.i] !== id) return;
    // Time is up: counts as not known.
    rv.revealed = true;
    rv.timedOut = true;
    record(0, true);
    render();
  }, rv.opts.timer * 1000);
}

function revealCard() {
  if (!rv || rv.revealed || rv.i >= rv.queue.length) return;
  stopTimer();
  rv.revealed = true;
  rv.revealMs = Date.now() - rv.shownAt;
  rv.flip = true;   // play the turn-over once
  render();
}

// A tap on the card shows the answer. Done on pointerup, so a finger that moves a little
// (which cancels a "click" on phones) still counts; "click" stays as a fallback for keyboards.
function addTapReveal(card) {
  let start = null;
  card.addEventListener('pointerdown', e => { start = { x: e.clientX, y: e.clientY, t: Date.now() }; });
  card.addEventListener('pointerup', e => {
    if (!start) return;
    const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y);
    const long = Date.now() - start.t > 1200;
    start = null;
    if (moved < 24 && !long && !e.target.closest('button, a')) revealCard();
  });
  card.addEventListener('pointercancel', () => { start = null; });
}

// After the answer shows: swipe right = "Bilirdim", left = "Bilmirdim".
function addSwipe(card) {
  let x0 = null, dx = 0, pid = null;
  card.addEventListener('pointerdown', e => {
    if (e.target.closest('button, a, img')) return;
    x0 = e.clientX; dx = 0; pid = e.pointerId;
    card.classList.add('dragging');
  });
  card.addEventListener('pointermove', e => {
    if (x0 === null || e.pointerId !== pid) return;
    dx = e.clientX - x0;
    if (Math.abs(dx) > 8) card.setPointerCapture?.(pid);
    card.style.transform = `translateX(${dx}px) rotate(${dx / 28}deg)`;
    card.dataset.swipe = dx > 50 ? 'yes' : dx < -50 ? 'no' : '';
  });
  const end = () => {
    if (x0 === null) return;
    x0 = null;
    card.classList.remove('dragging');
    if (Math.abs(dx) > 90) {
      const knew = dx > 0;
      card.style.transform = `translateX(${knew ? 120 : -120}vw) rotate(${knew ? 18 : -18}deg)`;
      card.style.opacity = '0';
      setTimeout(() => answerCard(knew ? 2 : 0), 170);
    } else {
      card.style.transform = '';
      card.dataset.swipe = '';
    }
  };
  card.addEventListener('pointerup', end);
  card.addEventListener('pointercancel', end);
}

// A result is [id, knew 0/1, ms, timed out 0/1, grade 0/1/2]; "Çətin" counts as known.
function record(grade, timeout = false) {
  const it = byId(rv.queue[rv.i]);
  const ms = timeout ? rv.opts.timer * 1000 : (rv.revealMs ?? Date.now() - rv.shownAt);
  rv.results.push([rv.queue[rv.i], grade ? 1 : 0, ms, timeout ? 1 : 0, grade]);
  if (it && !it.deleted) gradeCard(it, grade);
}

function answerCard(grade) {
  if (!rv?.revealed || rv.timedOut) return;
  record(grade);
  nextCard();
}

function nextCard() {
  rv.i++;
  rv.revealed = false;
  rv.timedOut = false;
  rv.revealMs = null;
  if (rv.i >= rv.queue.length) saveSession();
  changed();
}

// Keep the review in the archive (only if at least one card was answered).
function saveSession() {
  stopTimer();
  if (!rv || rv.saved || !rv.results.length) return;
  rv.saved = true;
  items.push({
    id: newId(), type: 'session', created: rv.started, updated: Date.now(),
    started: rv.started, ended: Date.now(), opts: rv.opts, total: rv.queue.length, results: rv.results,
  });
}

function finishEarly() {
  if (!rv) return;
  // A stray tap on the small "Bitir" must not end a review that has just begun.
  if (rv.i < rv.queue.length && !confirm(rv.results.length ? 'Təkrar dayandırılsın? Cavablananlar arxivə yazılacaq.' : 'Təkrar dayandırılsın?')) return;
  saveSession();
  rv.i = rv.queue.length; // go to the summary
  changed();
}

function endReview() {
  stopTimer();
  rv = null;
  render();
}

function reviewKey(e) {
  if (!rv) return;
  if (rv.i >= rv.queue.length) { if (e.key === 'Escape') endReview(); return; }
  if (e.key === 'Escape') { finishEarly(); return; }
  if (rv.timedOut) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); nextCard(); } return; }
  if (!rv.revealed && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); revealCard(); return; }
  if (!rv.revealed) return;
  const grade = { 1: 0, ArrowLeft: 0, 2: 1, ArrowDown: 1, 3: 2, ArrowRight: 2 }[e.key];
  if (grade === undefined) return;
  e.preventDefault();   // the arrows must not scroll the page too
  answerCard(grade);
}

// ---------- Views ----------
function renderReview() {
  const box = $('#review');
  if (rv) {
    // Background redraws (a sync finishing, for example) must not swap the card under a finger:
    // redraw only when the card or its state changes.
    const key = `${rv.started}|${rv.i}|${rv.revealed}|${rv.timedOut}|${rv.queue.length}|${rv.i < rv.queue.length}`;
    if (box.dataset.key === key && box.firstChild) return;
    box.dataset.key = key;
    if (rv.i < rv.queue.length) { box.replaceChildren(...reviewCardView().filter(Boolean)); keepCardInView(); }
    else { box.replaceChildren(...reviewSummaryView().filter(Boolean)); keepCardInView(); }
    return;
  }
  stopTimer();
  delete box.dataset.key;
  box.replaceChildren(...reviewHomeView().filter(Boolean));
}

// A new card starts at its top; an opened answer is scrolled into view above the (sticky) grade buttons.
function keepCardInView() {
  requestAnimationFrame(() => {
    const card = $('#review .card');
    if (!card || $('#review').hidden) return;
    const top = (document.querySelector('.top')?.getBoundingClientRect().bottom || 0) + 8;
    const a = rv?.revealed ? $('#review .card-a') : null;
    const btns = $('#review .answer-btns');
    if (!a) { if (card.getBoundingClientRect().top < top) window.scrollBy({ top: card.getBoundingClientRect().top - top }); return; }
    const limit = btns ? btns.getBoundingClientRect().top - 8 : innerHeight - 80;
    const r = a.getBoundingClientRect();
    if (r.bottom > limit) window.scrollBy({ top: Math.min(r.bottom - limit, r.top - top), behavior: 'smooth' });
  });
}

// A row of choices; one is active.
function segmented(options, value, onPick) {
  return el('div', { className: 'seg' }, ...options.map(([v, label]) => el('button', {
    type: 'button', className: String(v) === String(value) ? 'on' : '', textContent: label,
    onclick: () => onPick(v),
  })));
}

const set = patch => { Object.assign(rvOpts, patch); saveRvOpts(); render(); };

function topicLabel(o) {
  const t = o.tags.length ? o.tags.map(x => '#' + x).join(o.mode === 'or' ? ' VƏ YA ' : ' VƏ ') : 'Bütün mövzular';
  return t + (o.only === 'learn' ? ' · bilmədiklərim' : o.only === 'due' ? ' · vaxtı çatanlar' : '') + (o.star ? ' · ★' : '');
}

function reviewHomeView() {
  const all = live().filter(isCard);
  const learnAll = all.filter(i => i.learn);
  const today = todayQueue(all);
  const out = [];
  out.push(el('div', { className: 'review-head' },
    el('div', { className: 'stat due' }, el('b', { textContent: today.due.length }), el('span', { textContent: 'bu gün vaxtı çatıb' })),
    el('div', { className: 'stat' }, el('b', { textContent: today.fresh.length }), el('span', { textContent: 'yeni (bu gün)' })),
    el('div', { className: 'stat learn' }, el('b', { textContent: learnAll.length }), el('span', { textContent: 'bilmədiklərim' })),
    el('div', { className: 'stat' }, el('b', { textContent: all.length }), el('span', { textContent: 'kart' })),
  ));

  if (!all.length) {
    out.push(el('div', { className: 'help' },
      el('p', {}, el('b', { textContent: 'Hələ kart yoxdur.' })),
      el('p', {}, 'Faktı əlavə edəndə ', el('b', { textContent: 'Cavab' }), ' sahəsini doldur, fakt karta çevriləcək. Məsələn: “22 noyabr 1963-cü ildə Kennedini öldürən şəxs” → cavab “Li Harvi Osvald”.'),
    ));
    out.push(...archiveView());
    return out;
  }

  // Only tags that cards actually have; drop chosen tags that no longer exist.
  const tagN = new Map();
  for (const it of all) for (const t of it.tags || []) tagN.set(t, (tagN.get(t) || 0) + 1);
  rvOpts.tags = rvOpts.tags.filter(t => tagN.has(t));
  const pool = startPool();
  const n = rvOpts.count === 'all' ? pool.length : Math.min(pool.length, +rvOpts.count);

  const setup = el('div', { className: 'setup' },
    el('h3', { textContent: 'Yeni təkrar' }),
    el('div', { className: 'setup-row' }, el('span', { className: 'setup-label', textContent: 'Kartlar' }),
      segmented([['due', `Vaxtı çatanlar (${todayQueue(cardPool({ ...rvOpts, only: 'all' })).all.length})`], ['all', 'Hamısı'], ['learn', `Bilmədiklərim (${learnAll.length})`]], rvOpts.only, v => set({ only: v }))),
    rvOpts.only === 'due' ? el('div', { className: 'setup-row' }, el('span', { className: 'setup-label', textContent: 'Gündə yeni kart' }),
      segmented([[5, '5'], [10, '10'], [15, '15'], [20, '20'], [30, '30'], ['all', 'Limitsiz']], rvOpts.newPerDay ?? 15, v => set({ newPerDay: v }))) : null,
    rvOpts.only === 'due' ? el('p', { className: 'hint', textContent: `Əvvəl vaxtı çatanlar, sonra yenilər (bu gün daha ${Number.isFinite(newLeft()) ? newLeft() : 'limitsiz'}). Yeni kart: hələ heç vaxt qiymətləndirilməyib, məsələn paketdən gələn.` }) : null,
    el('div', { className: 'setup-row col' },
      el('span', { className: 'setup-label', textContent: 'Mövzular (teqlər)' }),
      el('div', { className: 'tag-pick' }, ...[...tagN].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'az')).map(([t, c]) => el('button', {
        type: 'button', className: 'tag' + (rvOpts.tags.includes(t) ? ' on' : ''), style: tagStyle(t),
        onclick: () => set({ tags: rvOpts.tags.includes(t) ? rvOpts.tags.filter(x => x !== t) : [...rvOpts.tags, t] }),
      }, '#' + t, el('small', { textContent: c })))),
      rvOpts.tags.length >= 2 ? el('div', { className: 'mode-row' },
        segmented([['and', 'VƏ: hamısı olsun'], ['or', 'VƏ YA: biri olsun']], rvOpts.mode, v => set({ mode: v })),
        el('span', { className: 'hint', textContent: rvOpts.mode === 'and'
          ? 'Yalnız seçilən teqlərin hamısı olan kartlar.'
          : 'Seçilən teqlərdən ən azı biri olan kartlar.' }),
      ) : el('span', { className: 'hint', textContent: rvOpts.tags.length ? 'Bir neçə teq seçsən, VƏ / VƏ YA seçimi çıxacaq.' : 'Heç biri seçilməsə, bütün kartlar.' }),
    ),
    el('div', { className: 'setup-row' }, el('span', { className: 'setup-label', textContent: 'Kart sayı' }),
      segmented([[10, '10'], [20, '20'], [30, '30'], [50, '50'], ['all', 'Hamısı']], rvOpts.count, v => set({ count: v }))),
    el('div', { className: 'setup-row' }, el('span', { className: 'setup-label', textContent: 'Hər karta vaxt' }),
      segmented([[0, 'Yox'], [5, '5 san'], [7, '7'], [10, '10'], [15, '15'], [30, '30']], rvOpts.timer, v => set({ timer: v }))),
    el('label', { className: 'check' }, el('input', { type: 'checkbox', checked: rvOpts.star, onchange: e => set({ star: e.target.checked }) }), ' Yalnız ulduzlular'),
    el('label', { className: 'check' }, el('input', { type: 'checkbox', checked: rvOpts.mask !== false, onchange: e => set({ mask: e.target.checked }) }), ' Mətndə cavabı gizlət (___)'),
    el('button', {
      type: 'button', className: 'primary big start', disabled: !n,
      textContent: n ? `▶ Başla: ${n} kart` + (rvOpts.timer ? ` · ${rvOpts.timer} san` : '') : rvOpts.only === 'due' ? '✅ Bu gün üçün təkrar qalmayıb' : 'Bu seçimə uyğun kart yoxdur',
      onclick: () => startReview(pool),
    }),
    el('p', { className: 'hint center', textContent: `Uyğun kart: ${pool.length}` }),
  );
  out.push(setup);

  if (learnAll.length) {
    out.push(el('details', { className: 'learn-box' },
      el('summary', { textContent: `Bilmədiklərim (${learnAll.length})` }),
      el('ul', { className: 'list' }, ...learnAll.sort((a, b) => (b.misses || 0) - (a.misses || 0)).map(it => renderItem(it))),
    ));
  }
  out.push(...archiveView());
  return out;
}

function reviewCardView() {
  const it = byId(rv.queue[rv.i]);
  if (!it || it.deleted || !isCard(it)) { rv.i++; return rv.i < rv.queue.length ? reviewCardView() : (saveSession(), reviewSummaryView()); }
  if (!rv.revealed && rv.shownFor !== rv.i) { rv.shownFor = rv.i; rv.shownAt = Date.now(); setTimeout(startTimer); }

  let cls = 'card' + (rv.revealed ? ' revealed' : '');
  if (rv.flip) { cls += ' flip'; rv.flip = false; }
  else if (!rv.revealed && rv.enterFor !== rv.i) { cls += ' enter'; rv.enterFor = rv.i; }
  const card = el('div', { className: cls, tabIndex: 0, onclick: revealCard });
  if (!rv.revealed) addTapReveal(card);
  if (it.tags?.length) { card.classList.add('tinted'); card.style = tagStyle(it.tags[0]); }
  if (rv.revealed && !rv.timedOut) addSwipe(card);
  // The question: the card's own review question if it has one (the text then comes with the answer),
  // else the text with the answer's words hidden until the answer is shown.
  const prompt = String(it.prompt || '').trim();
  if (prompt) card.append(el('p', { className: 'card-q', textContent: prompt }));
  else card.append(el('p', { className: 'card-q', textContent: rv.revealed || rv.opts.mask === false ? it.text : maskAnswer(it.text, it.answer) }));
  if (rv.revealed) {
    card.append(el('p', { className: 'card-a', textContent: it.answer }));
    if (prompt) card.append(el('p', { className: 'card-text', textContent: it.text }));
    if (rv.timedOut) card.append(el('p', { className: 'timeout', textContent: '⏱ Vaxt bitdi: “bilmədim” sayıldı' }));
    const meta = [it.source, ...(it.tags || []).map(t => '#' + t)].filter(Boolean).join(' · ');
    if (meta) card.append(el('p', { className: 'meta', textContent: meta }));
    if (it.note) card.append(el('p', { className: 'note' + (it.note.includes('⚠') ? ' warn' : ''), textContent: it.note }));
    if (it.images?.length) card.append(el('div', { className: 'thumbs' },
      ...it.images.map(p => thumb(p, { onclick: e => { e.stopPropagation(); openLightbox(p); } }))));
  } else {
    card.append(el('p', { className: 'tap-hint', textContent: 'Cavabı görmək üçün toxun' }));
  }

  const timerBar = rv.opts.timer && !rv.revealed
    ? el('div', { className: 'timer' }, el('div', { style: `animation-duration:${rv.opts.timer}s;animation-delay:-${(Date.now() - rv.shownAt) / 1000}s` }))
    : null;

  return [
    el('div', { className: 'review-bar' },
      el('span', { className: 'muted', textContent: `${rv.i + 1} / ${rv.queue.length}` }),
      el('div', { className: 'progress' }, el('div', { style: `width:${(rv.i / rv.queue.length) * 100}%` })),
      el('button', { type: 'button', className: 'small', textContent: 'Bitir', onclick: finishEarly }),
    ),
    el('p', { className: 'hint center', textContent: topicLabel(rv.opts) }),
    timerBar,
    card,
    rv.revealed && !rv.timedOut ? el('p', { className: 'swipe-hint', textContent: '← sola: bilmədim · sağa: bilirdim →' }) : null,
    rv.timedOut
      ? el('div', { className: 'answer-btns' },
          el('button', { type: 'button', className: 'big primary', textContent: 'Növbəti →', onclick: nextCard }))
      : rv.revealed
        ? el('div', { className: 'answer-btns three' },
            ...[[0, 'no', '✗ Bilmədim'], [1, 'hard', '~ Çətin'], [2, 'yes', '✓ Bilirdim']].map(([g, cls, label]) => el('button', {
              type: 'button', className: 'big ' + cls, onclick: () => answerCard(g) },
              label, el('small', { textContent: ivlLabel(nextSrs(it, g)) }))))
        : null,
  ];
}

function sessionStats(results) {
  const known = results.filter(r => r[1]).length;
  const avg = results.length ? Math.round(results.reduce((s, r) => s + r[2], 0) / results.length / 100) / 10 : 0;
  return { known, missed: results.length - known, hard: results.filter(r => r[4] === 1).length, avg, pct: results.length ? Math.round((known / results.length) * 100) : 0 };
}

function reviewSummaryView() {
  const st = sessionStats(rv.results);
  const missedIds = rv.results.filter(r => !r[1]).map(r => r[0]);
  const missed = missedIds.map(byId).filter(i => i && !i.deleted && isCard(i));
  const cheer = !rv.results.length ? 'Heç bir kart cavablanmadı' : st.pct >= 80 ? 'Əla! 🎉' : st.pct >= 50 ? 'Yaxşı nəticə 👍' : 'Davam et, alınacaq 💪';
  return [el('div', { className: 'card summary' },
    el('h2', { textContent: rv.results.length < rv.queue.length ? 'Dayandırıldı' : 'Bitdi!' }),
    el('p', { className: 'hint', textContent: topicLabel(rv.opts) }),
    el('div', { className: 'ring', style: `--p:${st.pct}` }, el('b', { textContent: `${st.pct}%` }), el('span', { textContent: 'bildin' })),
    el('p', { className: 'cheer', textContent: cheer }),
    el('div', { className: 'pills' },
      el('span', { className: 'pill yes', textContent: `✓ Bildin: ${st.known}` }),
      el('span', { className: 'pill no', textContent: `✗ Bilmədin: ${st.missed}` }),
      st.hard ? el('span', { className: 'pill hard', textContent: `~ Çətin: ${st.hard}` }) : null),
    el('p', { className: 'muted', textContent: `Orta vaxt ${st.avg} san` + (rv.saved ? ' · arxivə yazıldı' : '') }),
    el('div', { className: 'review-start' },
      missed.length ? el('button', { type: 'button', className: 'primary big', textContent: `↻ Bilmədiklərimi yenidən (${missed.length})`,
        onclick: () => startReview(missed, { ...rv.opts, count: 'all' }) }) : null,
      el('button', { type: 'button', className: 'big', textContent: 'Bağla', onclick: endReview }),
    ),
  )];
}

// ---------- Archive ----------
const sessions = () => live().filter(i => i.type === 'session').sort((a, b) => b.started - a.started);
const dayKey = t => new Date(t).toDateString();
function dayLabel(t) {
  const d = new Date(t), today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Bu gün';
  if (d.toDateString() === y.toDateString()) return 'Dünən';
  return azDate(t, { year: true, weekday: true });
}
const mins = ms => (ms < 60000 ? `${Math.max(1, Math.round(ms / 1000))} san` : `${Math.round(ms / 60000)} dəq`);

function archiveView() {
  const list = sessions();
  const out = [el('h3', { textContent: 'Arxiv' })];
  if (!list.length) {
    out.push(el('p', { className: 'muted', textContent: 'Etdiyin hər təkrar burada tarix və saatı ilə saxlanılacaq.' }));
    return out;
  }
  let lastDay = '';
  const ul = el('ul', { className: 'archive' });
  for (const s of list) {
    if (dayKey(s.started) !== lastDay) {
      lastDay = dayKey(s.started);
      ul.append(el('li', { className: 'day', textContent: dayLabel(s.started) }));
    }
    const st = sessionStats(s.results || []);
    ul.append(el('li', { className: 'session', tabIndex: 0, onclick: () => openSession(s) },
      el('span', { className: 'time', textContent: hhmm(s.started) }),
      el('span', { className: 'what' },
        el('span', { textContent: topicLabel(s.opts) }),
        el('small', { className: 'muted', textContent: `${s.results.length}${s.results.length < s.total ? ' / ' + s.total : ''} sual` + (s.opts.timer ? ` · ⏱ ${s.opts.timer} san` : '') + ` · ${mins(s.ended - s.started)}` })),
      el('span', { className: 'score' },
        el('span', { className: 'yes-text', textContent: '✓' + st.known }), ' ',
        el('span', { className: 'no-text', textContent: '✗' + st.missed }),
        el('small', { className: 'muted', textContent: ` ${st.pct}%` })),
    ));
  }
  out.push(ul);
  return out;
}

const sessionDialog = $('#session-dialog');
function openSession(s) {
  const st = sessionStats(s.results);
  $('#session-title').textContent = `${dayLabel(s.started)}, ${hhmm(s.started)}`;
  $('#session-info').replaceChildren(
    el('p', { textContent: topicLabel(s.opts) }),
    el('p', { className: 'muted', textContent: `${s.results.length} sual` + (s.opts.timer ? ` · hər suala ${s.opts.timer} san` : '') + ` · ${mins(s.ended - s.started)} · orta ${st.avg} san` }),
    el('p', {}, el('span', { className: 'yes-text', textContent: `✓ Bildin: ${st.known}` }), '   ', el('span', { className: 'no-text', textContent: `✗ Bilmədin: ${st.missed}` }), ` · ${st.pct}%`),
  );
  $('#session-results').replaceChildren(...s.results.map(([id, knew, ms, to, grade]) => {
    const it = byId(id);
    const ok = it && !it.deleted;
    return el('li', { className: knew ? 'ok' : 'bad' },
      el('span', { className: 'mark', textContent: grade === 1 ? '~' : knew ? '✓' : (to ? '⏱' : '✗') }),
      el('span', { className: 'q' }, ok ? it.text : '(silinib)', ok && it.answer ? el('b', { textContent: ' → ' + it.answer }) : null),
      el('small', { className: 'muted', textContent: `${Math.round(ms / 100) / 10} san` }),
    );
  }));
  const missed = s.results.filter(r => !r[1]).map(r => byId(r[0])).filter(i => i && !i.deleted && isCard(i));
  $('#btn-session-again').onclick = () => {
    sessionDialog.close();
    Object.assign(rvOpts, { tags: [...s.opts.tags], mode: s.opts.mode, only: s.opts.only, star: s.opts.star, count: s.opts.count, timer: s.opts.timer });
    saveRvOpts();
    startReview(cardPool());
  };
  $('#btn-session-missed').hidden = !missed.length;
  $('#btn-session-missed').textContent = `↻ Səhvləri təkrarla (${missed.length})`;
  $('#btn-session-missed').onclick = () => { sessionDialog.close(); startReview(missed, { ...s.opts, count: 'all' }); };
  $('#btn-session-delete').onclick = () => {
    if (!confirm('Bu təkrar arxivdən silinsin?')) return;
    for (const k of Object.keys(s)) if (!['id', 'type', 'created'].includes(k)) delete s[k];
    Object.assign(s, { deleted: true, updated: Date.now() });
    sessionDialog.close();
    changed();
  };
  sessionDialog.showModal();
}
$('#btn-session-close').addEventListener('click', () => sessionDialog.close());
