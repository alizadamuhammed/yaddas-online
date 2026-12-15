'use strict';
// My questions: NHN ("Nə? Harada? Nə zaman?") questions and Xəmsə themes (5 questions, 10–50 points).

const Q_STATUS = { idea: 'İdeya', work: 'İşlənir', ready: 'Hazır', played: 'Oynanılıb' };
const XEMSE_POINTS = [10, 20, 30, 40, 50];

const qDialog = $('#q-dialog');
const qForm = $('#q-form');
let qEditingId = null;
let qFrom = null; // { fromDraft, fromQuote } for a new question

function setQType(qtype) {
  qForm.dataset.qtype = qtype;
  qForm.qtype.value = qtype;
  qForm.querySelectorAll('[data-q]').forEach(n => { n.hidden = n.dataset.q !== qtype; });
  qForm.text.required = qtype === 'nhn';
  qForm.theme.required = qtype === 'xemse';
}

function openQEditor(it = null, prefill = null) {
  qEditingId = it?.id ?? null;
  qFrom = it ? null : { fromDraft: prefill?.fromDraft, fromQuote: prefill?.fromQuote };
  const v = it ?? prefill ?? {};
  setQType(v.qtype || 'nhn');
  $('#q-title').textContent = it ? 'Sual' : 'Yeni sual';
  for (const k of ['text', 'answer', 'accept', 'reject', 'comment', 'sources', 'link', 'theme', 'venue']) qForm[k].value = v[k] ?? '';
  XEMSE_POINTS.forEach((_, i) => { qForm['q' + i].value = v.rows?.[i]?.q ?? ''; qForm['a' + i].value = v.rows?.[i]?.a ?? ''; });
  qForm.tags.value = (v.tags ?? []).join(', ');
  refreshTagPick(qForm.tags);
  qForm.status.value = v.status || 'idea';
  qForm.star.checked = !!v.star;
  fillVisField(qForm, it, 'question');
  $('#btn-q-delete').hidden = !it;
  $('#q-copy-msg').textContent = '';
  $('#q-from').hidden = !(qFrom?.fromQuote || qFrom?.fromDraft);
  $('#q-from').textContent = qFrom?.fromQuote ? '✍ Materialdan yazılır: mənbə köçürüldü.' : '✍ Qaralamadan yazılır.';
  renderQRelated();
  qDialog.showModal();
  qDialog.scrollTop = 0;
}

function readQForm() {
  const qtype = qForm.qtype.value;
  const data = {
    qtype,
    comment: qForm.comment.value.trim(),
    sources: qForm.sources.value.trim(),
    link: qForm.link.value.trim(),
    tags: parseTags(qForm.tags.value),
    status: qForm.status.value,
    venue: qForm.venue.value.trim(),
    star: qForm.star.checked,
    ...readVisField(qForm),
  };
  if (qtype === 'nhn') {
    Object.assign(data, {
      text: qForm.text.value.trim(),
      answer: qForm.answer.value.trim(),
      accept: qForm.accept.value.trim(),
      reject: qForm.reject.value.trim(),
    });
  } else {
    Object.assign(data, {
      theme: qForm.theme.value.trim(),
      rows: XEMSE_POINTS.map((p, i) => ({ p, q: qForm['q' + i].value.trim(), a: qForm['a' + i].value.trim() })),
    });
  }
  return data;
}

qForm.addEventListener('submit', e => {
  e.preventDefault();
  const data = readQForm();
  if (data.qtype === 'nhn' && !data.text) { qForm.text.focus(); return; }
  if (data.qtype === 'xemse' && !data.theme) { qForm.theme.focus(); return; }
  const cur = qEditingId && byId(qEditingId);
  if (cur) touch(cur, data);
  else {
    const rec = { id: newId(), type: 'question', created: Date.now(), updated: Date.now(), ...data };
    if (qFrom?.fromQuote) {
      rec.fromQuote = qFrom.fromQuote;
      const quote = byId(qFrom.fromQuote);
      if (quote && !quote.deleted) touch(quote, { used: true });
    }
    items.push(rec);
    if (qFrom?.fromDraft) markDraftConverted(qFrom.fromDraft, rec);
  }
  qDialog.close();
  changed();
});
qForm.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) qForm.requestSubmit(); });
qForm.querySelectorAll('input[name=qtype]').forEach(r => r.addEventListener('change', () => setQType(qForm.qtype.value)));
$('#btn-q-cancel').addEventListener('click', () => qDialog.close());
$('#btn-q-delete').addEventListener('click', () => {
  const cur = byId(qEditingId);
  if (!cur || !confirm('Bu sual silinsin?')) return;
  for (const k of Object.keys(cur)) if (!['id', 'type', 'created'].includes(k)) delete cur[k];
  Object.assign(cur, { deleted: true, text: '', tags: [], updated: Date.now() });
  qDialog.close();
  changed();
});

// Plain text in the usual tournament layout, ready to paste into a package.
function questionAsText(q) {
  const lines = [];
  const add = (label, v) => { if (v) lines.push(`${label}: ${v}`); };
  if (q.qtype === 'xemse') {
    lines.push(`Mövzu: ${q.theme}`);
    for (const r of q.rows || []) {
      if (!r.q && !r.a) continue;
      lines.push(`${r.p}. ${r.q}`);
      add('Cavab', r.a);
    }
  } else {
    add('Sual', q.text);
    add('Cavab', q.answer);
    add('Qəbul olunur', q.accept);
    add('Qəbul olunmur', q.reject);
  }
  add('Şərh', q.comment);
  add('Mənbə', [q.sources, q.link].filter(Boolean).join('\n'));
  return lines.join('\n');
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const t = el('textarea', { value: text });
    document.body.append(t);
    t.select();
    document.execCommand('copy');
    t.remove();
  }
}

$('#btn-q-copy').addEventListener('click', async () => {
  await copyText(questionAsText(readQForm()));
  $('#q-copy-msg').textContent = '✓ Kopyalandı';
});

function renderQRelated() {
  const d = readQForm();
  const ref = { id: qEditingId, text: d.text || '', answer: d.answer || (d.rows || []).map(r => r.a).join(' '), theme: d.theme, tags: d.tags, source: '' };
  const list = relatedTo(ref);
  $('#q-related').hidden = !list.length;
  $('#q-related-list').replaceChildren(...relatedList(list, it => { qDialog.close(); openAny(it); }));
}
let qRelTimer = 0;
qForm.addEventListener('input', e => {
  if (['text', 'theme', 'tags', 'answer'].includes(e.target.name)) { clearTimeout(qRelTimer); qRelTimer = setTimeout(renderQRelated, 400); }
});

// ---------- List card ----------
function renderQuestion(it, words = [], { inDialog = false } = {}) {
  const li = el('li', { className: 'item question', tabIndex: 0 });
  li.dataset.id = it.id;
  if (it.tags?.length) { li.classList.add('tinted'); li.style = tagStyle(it.tags[0]); }
  li.append(el('button', {
    type: 'button', className: 'star' + (it.star ? ' on' : ''), textContent: it.star ? '★' : '☆',
    title: it.star ? 'Ulduzu götür' : 'Ulduzla (vacib)',
    onclick: e => { e.stopPropagation(); touch(it, { star: !it.star }); changed(); if (inDialog) showRandom(it); },
  }));
  const status = it.status || 'idea';
  li.append(el('div', { className: 'q-head' },
    el('span', { className: 'q-kind ' + it.qtype, textContent: it.qtype === 'xemse' ? 'Xəmsə' : 'NHN' }),
    el('span', { className: 'q-status ' + status, textContent: Q_STATUS[status] }),
    it.venue ? el('span', { className: 'muted', textContent: '· ' + it.venue }) : null,
  ));

  if (it.qtype === 'xemse') {
    li.append(el('p', { className: 'q-theme' }, highlighted(it.theme || '', words)));
    li.append(el('ol', { className: 'xemse-rows' }, ...(it.rows || []).filter(r => r.q || r.a).map(r =>
      el('li', {}, el('b', { textContent: r.p + ' ' }), highlighted(r.q, words),
        r.a ? el('span', { className: 'muted' }, ' → ', highlighted(r.a, words)) : null))));
  } else {
    li.append(el('p', { className: 'text' }, highlighted(it.text || '', words)));
    if (it.answer) li.append(el('p', { className: 'answer' }, el('span', { className: 'muted', textContent: 'Cavab: ' }), highlighted(it.answer, words)));
    if (it.accept) li.append(el('p', { className: 'meta' }, 'Qəbul olunur: ', highlighted(it.accept, words)));
  }
  if (it.comment) li.append(el('p', { className: 'note' }, highlighted(it.comment.length > 220 ? it.comment.slice(0, 220) + '…' : it.comment, words)));
  const metaEl = el('div', { className: 'meta' });
  if (it.sources) metaEl.append(highlighted(it.sources.split('\n')[0].slice(0, 90), words));
  const link = linkEl(it.link);
  if (link) metaEl.append(metaEl.childNodes.length ? ' · ' : '', link);
  if (metaEl.childNodes.length) li.append(metaEl);
  if (it.tags?.length) li.append(el('div', { className: 'tags' }, ...it.tags.map(t => tagChip(t, { on: state.tags.has(t) }))));

  const open = () => { if (inDialog) $('#random-dialog').close(); openQEditor(it); };
  li.addEventListener('click', open);
  li.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === li) open(); });
  return li;
}
