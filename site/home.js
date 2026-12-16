'use strict';
// "Bu gün": the start screen. What to review, a fact of the day, drafts waiting,
// this week's numbers, quick add, and the latest notes.

const DAY = 86400000;
const startOfDay = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
let dayFactId = null;      // "another one" replaces the fact of the day until the page reloads
let dayFactOpen = false;

// The same fact all day, a different one tomorrow.
function factOfDay(cards) {
  if (dayFactId) { const f = byId(dayFactId); if (f && isCard(f)) return f; }
  if (!cards.length) return null;
  const sorted = [...cards].sort((a, b) => (a.id < b.id ? -1 : 1));
  const n = Math.floor(startOfDay(Date.now()) / DAY);
  return sorted[(n * 7919) % sorted.length];
}

// Days in a row (up to today, or up to yesterday if nothing yet today) with something added or reviewed.
function streak(all) {
  const days = new Set();
  for (const it of all) {
    if (['fact', 'quote', 'question', 'session'].includes(it.type)) days.add(startOfDay(it.type === 'session' ? it.started : it.created));
  }
  let d = startOfDay(Date.now());
  if (!days.has(d)) d -= DAY;
  let n = 0;
  while (days.has(d)) { n++; d -= DAY; }
  return n;
}

function homeCard(title, ...children) {
  return el('section', { className: 'h-card' }, title ? el('h3', { className: 'h-title', textContent: title }) : null, ...children);
}

function renderHome() {
  const all = live();
  const now = Date.now();
  const cards = all.filter(isCard);
  const sess = sessions();
  const out = [];

  const d = new Date();
  out.push(el('p', { className: 'h-date', textContent: `${cap(AZ_DAYS[d.getDay()])}, ${azDate(now)}` }));

  // First start (no notes yet): what this is, where to begin, where the notes are kept.
  const welcome = !all.some(i => ['fact', 'quote', 'question'].includes(i.type));
  if (welcome) {
    const signedIn = typeof account !== 'undefined' && account.user;
    out.push(el('section', { className: 'h-card h-welcome' },
      el('h2', { textContent: 'Yaddaş dəftərinə xoş gəldin' }),
      el('p', { textContent: 'Faktları, kitablardan parçaları və sualları bir yerdə saxla. Cavabı olan fakt karta çevrilir, sonra onu təkrar edə bilərsən.' }),
      el('div', { className: 'h-welcome-btns' },
        el('button', { type: 'button', className: 'primary big', textContent: '+ İlk faktı yaz', onclick: () => openEditor(null, { type: 'fact' }) }),
        el('button', { type: 'button', textContent: '📦 Kart paketi aç', onclick: () => $('#file-pack').click() }),
        typeof onlineEnabled !== 'undefined' && onlineEnabled && !signedIn
          ? el('button', { type: 'button', textContent: '👤 Hesaba gir', onclick: () => openAccount() }) : null),
      !signedIn && !syncCfg ? el('p', { className: 'hint', textContent: 'Qeydlər hələlik yalnız bu cihazda saxlanılır.' }) : null,
    ));
  }

  // Review
  const last = sess[0];
  const lastLine = last
    ? `Son təkrar: ${dayLabel(last.started).toLowerCase()}, ${hhmm(last.started)} · ${sessionStats(last.results || []).pct}%`
    : 'Hələ təkrar etməmisən.';
  // Today's review (spaced repetition): the due cards, then new ones up to the daily limit.
  const today = todayQueue(cards);
  const n = today.all.length;
  if (!welcome) out.push(el('section', { className: 'h-card h-review' + (n ? ' due' : '') },
    el('div', { className: 'h-review-top' },
      el('div', {},
        el('div', { className: 'h-big', textContent: n || cards.length }),
        el('div', { className: 'h-sub', textContent: n ? `bu gün təkrarlanmalı · ${today.due.length} vaxtı çatıb · ${today.fresh.length} yeni` : cards.length ? 'kart · bu gün üçün hamısı təkrarlanıb' : 'kart yoxdur' })),
      el('span', { className: 'h-emoji', textContent: n ? '🔁' : cards.length ? '✅' : '🗂' })),
    el('p', { className: 'h-note', textContent: cards.length ? lastLine : 'Fakta cavab yazanda o, təkrar kartına çevrilir.' }),
    cards.length ? el('button', {
      type: 'button', className: 'primary big', textContent: n ? `▶ Bu günün təkrarı (${n})` : `▶ Təsadüfi ${Math.min(10, cards.length)} kart`,
      onclick: () => {
        go('review');
        if (n) startReview(today.all, { ...rvOpts, tags: [], only: 'due', star: false, count: 'all' });
        else startReview(cards, { ...rvOpts, tags: [], only: 'all', star: false, count: 10 });
      },
    }) : null,
  ));

  // Fact of the day
  const f = factOfDay(cards);
  if (f) {
    out.push(homeCard('💡 Günün faktı',
      el('div', { className: 'h-fact', onclick: () => { if (!dayFactOpen) { dayFactOpen = true; renderHome(); } else openView(f); } },
        dayFactOpen
          ? el('p', { className: 'h-fact-a', textContent: f.answer })
          : el('p', { className: 'h-fact-a hidden-answer', textContent: '• • •', title: 'Cavabı görmək üçün toxun' }),
        el('p', { className: 'h-fact-q', textContent: dayFactOpen ? f.text : (f.prompt?.trim() || (rvOpts.mask === false ? f.text : maskAnswer(f.text, f.answer))) }),
        f.tags?.length ? el('div', { className: 'tags' }, ...f.tags.map(t => tagChip(t))) : null,
      ),
      el('button', { type: 'button', className: 'small', textContent: '🎲 Başqa', onclick: () => {
        const pool = cards.filter(c => c.id !== f.id);
        if (!pool.length) return;
        dayFactId = pool[Math.floor(Math.random() * pool.length)].id;
        dayFactOpen = false;
        renderHome();
      } }),
    ));
  }

  // Drafts
  const drafts = all.filter(i => i.type === 'draft' && !draftDone(i)).sort((a, b) => b.created - a.created);
  const input = el('textarea', { rows: 2, placeholder: 'Ağlına gələni tez yaz…', className: 'h-draft-input' });
  const add = () => {
    const text = input.value.trim();
    if (!text) { input.focus(); return; }
    items.push({ id: newId(), type: 'draft', text, created: Date.now(), updated: Date.now() });
    changed();
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) add(); });
  out.push(homeCard('📝 Qaralama',
    el('div', { className: 'h-draft-row' }, input, el('button', { type: 'button', className: 'primary', textContent: '+', title: 'Qaralamaya at', onclick: add })),
    drafts.length ? el('ul', { className: 'h-drafts' }, ...drafts.slice(0, 3).map(dr => el('li', { textContent: dr.text, onclick: () => go('draft') }))) : null,
    drafts.length ? el('button', { type: 'button', className: 'link', textContent: `Gözləyən qaralamalar: ${drafts.length} →`, onclick: () => go('draft') }) : null,
  ));

  // This week
  const weekAgo = now - 7 * DAY;
  const added = t => all.filter(i => i.type === t && i.created >= weekAgo).length;
  const weekSess = sess.filter(s => s.started >= weekAgo);
  const answered = weekSess.flatMap(s => s.results || []);
  const pct = answered.length ? Math.round(answered.filter(r => r[1]).length / answered.length * 100) : null;
  const st = streak(all);
  const tile = (n, label, onclick) => el('button', { type: 'button', className: 'h-tile', onclick }, el('b', { textContent: n }), el('span', { textContent: label }));
  out.push(homeCard('📊 Bu həftə',
    el('div', { className: 'h-tiles' },
      tile(added('fact'), 'yeni fakt', () => go('fact')),
      tile(added('quote'), 'yeni material', () => go('quote')),
      tile(added('question'), 'yeni sual', () => go('question')),
      tile(weekSess.length, 'təkrar' + (pct != null ? ` · ${pct}%` : ''), () => go('review')),
    ),
    el('p', { className: 'h-streak', textContent: st ? `🔥 ${st} gün ardıcıl işləmisən` : 'Bu gün bir fakt əlavə et və ya təkrar et, seriya başlasın.' }),
  ));

  // Quick add
  out.push(el('div', { className: 'h-quick' },
    el('button', { type: 'button', textContent: '💡 + Fakt', onclick: () => openEditor(null, { type: 'fact' }) }),
    el('button', { type: 'button', textContent: '📖 + Material', onclick: () => openEditor(null, { type: 'quote' }) }),
    el('button', { type: 'button', textContent: '❓ + Sual', onclick: () => openQEditor(null, { qtype: 'nhn' }) }),
  ));

  // Latest
  const latest = all.filter(i => ['fact', 'quote', 'question'].includes(i.type)).sort((a, b) => b.created - a.created).slice(0, 3);
  if (latest.length) out.push(homeCard('🕘 Son əlavə olunanlar', el('ul', { className: 'list' }, ...latest.map(it => renderItem(it)))));

  $('#home').replaceChildren(...out.filter(Boolean));
}
