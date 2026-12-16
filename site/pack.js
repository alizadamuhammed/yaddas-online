'use strict';
// Card packs: a prepared JSON file of candidate cards (with pictures inside it).
// Each card is marked "keep" or "drop"; only the kept ones are added to the notes.
// Decisions are remembered per pack on this device, so the choosing can be done in several sittings.

const pickDialog = $('#pick-dialog');
let pack = null;          // the opened file
let pickMarks = {};       // card id -> 'keep' | 'drop'
let pickOnlyOpen = false;
let pickWhy = {};          // card id -> why it was dropped (optional)

const pickKey = () => `yaddas-online.pick.${pack.id}`;
const savePickMarks = () => {
  localStorage.setItem(pickKey(), JSON.stringify(pickMarks));
  localStorage.setItem(pickKey() + '.why', JSON.stringify(pickWhy));
};
const inNotes = id => !!byId(id) && !byId(id).deleted;

function packStats() {
  const ids = pack.items.map(c => c.id);
  const keep = ids.filter(id => pickMarks[id] === 'keep' && !inNotes(id)).length;
  const drop = ids.filter(id => pickMarks[id] === 'drop').length;
  const added = ids.filter(inNotes).length;
  const open = ids.length - ids.filter(id => pickMarks[id] || inNotes(id)).length;
  return { total: ids.length, keep, drop, added, open };
}

function renderPickStats() {
  const s = packStats();
  $('#pick-stat').textContent = `${s.total} kart · ✓ ${s.keep} · ✕ ${s.drop}` + (s.added ? ` · əlavə olunub: ${s.added}` : '');
  $('#pick-save').textContent = s.keep ? `Əlavə et (${s.keep})` : 'Əlavə et';
  $('#pick-save').disabled = !s.keep;
  $('#pick-foot-note').textContent = s.open ? `${s.open} kart hələ seçilməyib` : 'Hamısı seçilib';
  $('#pick-only-open').classList.toggle('on', pickOnlyOpen);
  $('#pick-send-drop').textContent = `📤 Rədd edilənləri göndər (${s.drop})`;
  $('#pick-send-drop').hidden = !s.drop;
  const upd = packUpdates();
  $('#pick-refresh').hidden = !upd.length;
  $('#pick-refresh').textContent = `↻ Mövcud kartları yenilə (${upd.length})`;
}

// Cards of this pack added earlier (by an older version, or by the original app) may lack the pack's
// warning in their note, where they came from, and the review question. What adding them now would give,
// for the cards already in the notes; nothing else of them changes.
function packUpdates() {
  const out = [];
  for (const c of pack.items) {
    const it = inNotes(c.id) && byId(c.id);
    if (!it) continue;
    const fresh = packRecord(c, pack, [], 0);
    const patch = {};
    const check = String(c.check || '').trim();
    if (check && !String(it.note || '').includes(check)) patch.note = [String(it.note || '').trim(), '⚠ ' + check].filter(Boolean).join('\n');
    if (!it.fromPack) patch.fromPack = fresh.fromPack;
    if (fresh.prompt && !it.prompt) patch.prompt = fresh.prompt;
    if (Object.keys(patch).length) out.push([it, patch]);
  }
  return out;
}

// One card at a time, like the review mode: swipe right = keep, left = drop.
// After a drop a small panel asks why (optional: a ready reason, own words, or skip), then the next card comes.
let pickI = 0;            // position in the deck
let pickEnter = '';       // animation for the card that comes next

const pickDeck = () => pack.items.filter(c => !pickOnlyOpen || !(pickMarks[c.id] || inNotes(c.id)) || c.id === pickStay);
let pickStay = null;      // the card just marked stays in the "only open" deck until we move on

function setMark(c, val) {
  if (val) pickMarks[c.id] = val; else delete pickMarks[c.id];
  savePickMarks();
}

function pickNext(step = 1) {
  const cur = pickDeck()[pickI];
  pickStay = null;
  const deck = pickDeck();
  // If the card just left the deck ("only open" mode), the next one has slid into its place.
  const i = cur && deck.includes(cur) ? deck.indexOf(cur) + step : (step > 0 ? pickI : pickI - 1);
  pickI = Math.max(0, Math.min(deck.length, i));
  pickEnter = step > 0 ? 'enter' : 'enter-back';
  renderPick();
}

function chooseKeep(c) { setMark(c, 'keep'); pickStay = c.id; pickNext(1); }
function chooseDrop(c) { setMark(c, 'drop'); pickStay = c.id; renderPickStats(); openWhy(c, true); }

// The usual reasons (from the pack rules), one tap each.
const WHY_CHIPS = ['Çox məşhurdur', 'Mənasız fakt', 'Bir mövzuya çox kart', 'Bir kartda çox fakt'];

function openWhy(c, advance) {
  const sheet = $('#pick-why-sheet');
  const ta = $('#pick-why-text');
  $('#pick-why-title').textContent = c.answer || '';
  ta.value = pickWhy[c.id] || '';
  sheet.hidden = false;
  // No focus on the text box: the keyboard would cover half the card on every drop.
  const done = (save, reason) => {
    if (reason != null) ta.value = reason;
    if (save) { const v = ta.value.trim(); if (v) pickWhy[c.id] = v; else delete pickWhy[c.id]; savePickMarks(); }
    sheet.hidden = true;
    $('#pick-why-save').onclick = $('#pick-why-skip').onclick = $('#pick-why-undo').onclick = null;
    if (advance) pickNext(1); else renderPick();
  };
  $('#pick-why-chips').replaceChildren(...WHY_CHIPS.map(r => el('button', { type: 'button', className: 'chip why-chip' + (ta.value === r ? ' on' : ''), onclick: () => done(true, r) }, r)));
  $('#pick-why-save').onclick = () => done(true);
  $('#pick-why-skip').onclick = () => done(false);
  $('#pick-why-undo').hidden = !advance;
  $('#pick-why-undo').onclick = () => {   // a mistaken tap or swipe: the card is open again and stays
    setMark(c, null); delete pickWhy[c.id]; savePickMarks();
    pickStay = null; advance = false; done(false);
  };
}

function addPickSwipe(card, c) {
  let x0 = null, y0 = 0, dx = 0, pid = null, horiz = null;
  card.addEventListener('pointerdown', e => {
    if (e.target.closest('button, a, img, input, textarea')) return;
    x0 = e.clientX; y0 = e.clientY; dx = 0; pid = e.pointerId; horiz = null;
  });
  card.addEventListener('pointermove', e => {
    if (x0 === null || e.pointerId !== pid) return;
    dx = e.clientX - x0;
    if (horiz === null && Math.hypot(dx, e.clientY - y0) > 10) horiz = Math.abs(dx) > Math.abs(e.clientY - y0);
    if (!horiz) return;
    card.classList.add('dragging');
    card.setPointerCapture?.(pid);
    card.style.transform = `translateX(${dx}px) rotate(${dx / 28}deg)`;
    card.dataset.swipe = dx > 50 ? 'yes' : dx < -50 ? 'no' : '';
  });
  const end = () => {
    if (x0 === null) return;
    x0 = null;
    card.classList.remove('dragging');
    if (horiz && Math.abs(dx) > 90) {
      const keep = dx > 0;
      card.style.transform = `translateX(${keep ? 120 : -120}vw) rotate(${keep ? 18 : -18}deg)`;
      card.style.opacity = '0';
      setTimeout(() => keep ? chooseKeep(c) : chooseDrop(c), 170);
    } else {
      card.style.transform = '';
      card.dataset.swipe = '';
    }
  };
  card.addEventListener('pointerup', end);
  card.addEventListener('pointercancel', end);
}

function pickCard(c) {
  const mark = inNotes(c.id) ? 'added' : (pickMarks[c.id] || '');
  const card = el('article', { className: `card revealed pick-card ${mark} ${pickEnter}` });
  pickEnter = '';
  card.dataset.id = c.id;
  if (c.tags?.length) { card.classList.add('tinted'); card.style = tagStyle(c.tags[0]); }
  if (mark === 'keep') card.append(el('span', { className: 'pick-badge keep' }, '✓ Qalsın'));
  if (mark === 'drop') card.append(el('span', { className: 'pick-badge drop' }, '✕ Qalmasın'));
  if (mark === 'added') card.append(el('span', { className: 'pick-badge added' }, '✓ Artıq qeydlərindədir'));
  // The warning is why a card is chosen or not: at the top, never below the fold.
  if (c.check) card.append(el('p', { className: 'pick-check' }, '⚠ ' + c.check));
  const pics = (c.images || []).map(p => pack.images?.[p]).filter(Boolean);
  if (pics.length) card.append(el('div', { className: 'pick-pics' }, ...pics.map(src =>
    el('img', { src, alt: '', onclick: e => { e.stopPropagation(); $('#lightbox-img').src = src; $('#lightbox').showModal(); } }))));
  card.append(el('h3', { className: 'pick-answer' }, c.answer || ''));
  card.append(el('p', { className: 'pick-text' }, c.text || ''));
  if (c.tags?.length) card.append(el('div', { className: 'pick-tags' },
    ...c.tags.map(t => { const s = el('span', { className: 'tag' }, '#' + t); s.style.cssText = tagStyle(t); return s; })));
  if (c.note) card.append(el('p', { className: 'pick-text muted' }, c.note));
  if (mark === 'drop') card.append(el('button', { type: 'button', className: 'pick-why-show', onclick: () => openWhy(c, false) },
    pickWhy[c.id] ? 'Niyə: ' + pickWhy[c.id] + '  ✎' : '✎ Səbəb yaz'));
  if (mark !== 'added') addPickSwipe(card, c);
  // A card longer than its box fades at the bottom until it is scrolled to the end.
  const fade = () => card.classList.toggle('more', card.scrollHeight - card.scrollTop - card.clientHeight > 4);
  card.addEventListener('scroll', fade, { passive: true });
  requestAnimationFrame(fade);
  card.querySelectorAll('img').forEach(img => img.addEventListener('load', fade, { once: true }));
  return card;
}

function renderPick() {
  $('#pick-name').textContent = pack.title || 'Kart paketi';
  const deck = pickDeck();
  pickI = Math.max(0, Math.min(pickI, deck.length));
  const groupTitle = new Map((pack.groups || []).map(g => [String(g.key), g.title]));
  const out = [];
  out.push(el('div', { className: 'review-bar' },
    el('span', { className: 'muted' }, `${Math.min(pickI + 1, deck.length)} / ${deck.length}`),
    el('div', { className: 'progress' }, el('div', { style: `width:${deck.length ? (pickI / deck.length) * 100 : 100}%` }))));
  const c = deck[pickI];
  if (!c) {
    const s = packStats();
    out.push(el('div', { className: 'card pick-end' },
      el('h3', {}, deck.length ? 'Paketin sonu' : 'Seçilməmiş kart qalmayıb'),
      el('p', {}, `✓ Qalsın: ${s.keep} · ✕ Qalmasın: ${s.drop}` + (s.open ? ` · seçilməyib: ${s.open}` : '')),
      el('p', { className: 'muted' }, '"Əlavə et" qalsın dediyin kartları qeydlərinə yazır. "📤 Rədd edilənləri göndər" onların siyahısını səbəbləri ilə göndərir.'),
      s.keep ? el('button', { type: 'button', className: 'primary big', onclick: () => $('#pick-save').click() }, `Əlavə et (${s.keep})`) : null));
    if (deck.length) out.push(el('div', { className: 'answer-btns' },
      el('button', { type: 'button', className: 'big', onclick: () => pickNext(-1) }, '‹ Əvvəlki kart'),
      el('button', { type: 'button', className: 'big', onclick: () => { pickI = 0; pickEnter = 'enter'; renderPick(); } }, '↺ Əvvəldən')));
  } else {
    const g = groupTitle.get(String(c.group));
    if (g) out.push(el('p', { className: 'hint center pick-group' }, g));
    out.push(pickCard(c));
    const added = inNotes(c.id);
    out.push(el('p', { className: 'swipe-hint' }, added ? 'Bu kart artıq qeydlərdədir' : '← sola: qalmasın · sağa: qalsın →'));
    out.push(el('div', { className: 'answer-btns pick-nav' },
      el('button', { type: 'button', className: 'nav', disabled: pickI === 0, onclick: () => pickNext(-1), 'aria-label': 'Əvvəlki' }, '‹'),
      added ? el('span', { className: 'spacer' }) : el('button', { type: 'button', className: 'big no', onclick: () => chooseDrop(c) }, '✕ Qalmasın'),
      added ? el('span', { className: 'spacer' }) : el('button', { type: 'button', className: 'big yes', onclick: () => chooseKeep(c) }, '✓ Qalsın'),
      el('button', { type: 'button', className: 'nav', onclick: () => pickNext(1), 'aria-label': 'Sonrakı' }, '›')));
  }
  $('#pick-list').replaceChildren(...out);
  renderPickStats();
}

function openPack(data) {
  if (!Array.isArray(data?.items) || !data.id) throw new Error('format');
  pack = data;
  try { pickMarks = JSON.parse(localStorage.getItem(pickKey())) || {}; } catch { pickMarks = {}; }
  try { pickWhy = JSON.parse(localStorage.getItem(pickKey() + '.why')) || {}; } catch { pickWhy = {}; }
  pickOnlyOpen = false;
  pickStay = null;
  pickI = Math.max(0, pack.items.findIndex(c => !pickMarks[c.id] && !inNotes(c.id)));
  if (pack.items.every(c => pickMarks[c.id] || inNotes(c.id))) pickI = 0;
  renderPick();
  pickDialog.showModal();
  $('#pick-list').scrollTop = 0;
}

// A pack card as a record. The pack's warning (`check`) goes into the note, after the card's own note:
// it is exactly what must not be lost ("not proven"). Where the card came from (pack, question group,
// and the original question if the pack has it) is kept in `fromPack`.
function packRecord(c, pk, paths, stamp) {
  const g = (pk.groups || []).find(x => String(x.key) === String(c.group));
  const note = [String(c.note || '').trim(), c.check ? '⚠ ' + String(c.check).trim() : ''].filter(Boolean).join('\n');
  const fromPack = { id: pk.id, title: pk.title || '' };
  if (c.group != null && c.group !== '') fromPack.group = String(c.group);
  if (g?.title) fromPack.groupTitle = g.title;
  for (const k of ['question', 'answer', 'comment']) if (g?.[k]) fromPack[k] = String(g[k]);
  const rec = {
    id: c.id, type: c.type || 'fact', text: c.text || '', answer: c.answer || '', tags: c.tags || [],
    source: c.source || '', note, link: c.link || '', star: false, images: paths,
    fromPack, created: stamp, updated: stamp,
  };
  if (c.prompt) rec.prompt = String(c.prompt);
  return rec;
}

async function savePick() {
  const chosen = pack.items.filter(c => pickMarks[c.id] === 'keep' && !inNotes(c.id));
  if (!chosen.length) return;
  $('#pick-save').disabled = true;
  const now = Date.now();
  const add = [];
  for (const [i, c] of chosen.entries()) {
    const paths = [];
    for (const p of c.images || []) {
      const src = pack.images?.[p];
      if (!src) continue;
      const blob = await (await fetch(src)).blob();
      await putImageRec({ path: p, blob, pending: true, sent: [] });
      paths.push(p);
    }
    add.push(packRecord(c, pack, paths, now + i));   // now + i keeps the pack's order among "newest first"
  }
  items = mergeItems(items, add);
  changed();
  renderPick();
  toast(`${add.length} kart əlavə olundu.`, [['Faktlara bax →', () => { pickDialog.close(); go('fact'); }]], 6000);
}

$('#file-pack').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  $('#menu-sheet').close();
  if (!file) return;
  try { openPack(JSON.parse(await file.text())); }
  catch { alert('Bu fayl kart paketi deyil.'); }
});
$('#pick-close').addEventListener('click', () => pickDialog.close());
$('#pick-refresh').addEventListener('click', () => {
  const upd = packUpdates();
  if (!upd.length || !confirm(`${upd.length} mövcud karta paketin xəbərdarlığı (Qeyd), mənbə sualı və təkrar sualı əlavə olunsun? Mətn, cavab və təkrar tarixçəsi dəyişmir.`)) return;
  for (const [it, patch] of upd) touch(it, patch);
  changed();
  renderPick();
  toast(`${upd.length} kart yeniləndi.`);
});
$('#pick-save').addEventListener('click', () => savePick().catch(err => { alert('Əlavə olunmadı: ' + err.message); renderPickStats(); }));
$('#pick-all-keep').addEventListener('click', () => {
  for (const c of pack.items) if (!inNotes(c.id) && pickMarks[c.id] !== 'drop') pickMarks[c.id] = 'keep';
  savePickMarks(); renderPick();
});
$('#pick-all-clear').addEventListener('click', () => {
  if (!confirm('Bütün seçimlər silinsin?')) return;
  pickMarks = {}; savePickMarks(); pickI = 0; renderPick();
});
$('#pick-only-open').addEventListener('click', () => {
  const cur = pickDeck()[pickI];
  pickOnlyOpen = !pickOnlyOpen; pickStay = null;
  const deck = pickDeck();
  pickI = cur && deck.includes(cur) ? deck.indexOf(cur) : Math.max(0, deck.findIndex(c => !pickMarks[c.id] && !inNotes(c.id)));
  renderPick();
});

// The dropped cards as plain text, to send back to whoever prepared the pack.
function droppedText() {
  const dropped = pack.items.filter(c => pickMarks[c.id] === 'drop');
  const lines = [`${pack.title || pack.id} — qalmasın dediyim kartlar (${dropped.length}):`, ''];
  for (const c of dropped) {
    lines.push(`• ${c.id.replace(/^p\d+-/, '').replace(/-/g, '.')} — ${c.answer}`);
    if (pickWhy[c.id]?.trim()) lines.push(`  Niyə: ${pickWhy[c.id].trim()}`);
  }
  return lines.join('\n');
}
$('#pick-send-drop').addEventListener('click', async () => {
  const text = droppedText();
  if (navigator.share) {
    try { await navigator.share({ title: 'Qalmasın dediyim kartlar', text }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(text); toast('Siyahı kopyalandı. İstədiyin yerə yapışdır.'); return; } catch {}
  const blob = new Blob([text], { type: 'text/plain' });
  const a = el('a', { href: URL.createObjectURL(blob), download: `${pack.id}-qalmasin.txt` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
