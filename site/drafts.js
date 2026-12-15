'use strict';
// Drafts: jot something down fast, turn it into a fact, material or question later.
// A draft remembers what it became ("✓ Fakta çevrildi").

let draftFilter = 'open'; // 'open' | 'done' | 'all'
let editingDraft = null;

const draftDone = d => !!d.done || !!d.converted?.length;

const CONVERT_LABEL = {
  fact: 'Fakta çevrildi', quote: 'Materiala çevrildi',
  nhn: 'NHN sualına çevrildi', xemse: 'Xəmsə mövzusuna çevrildi',
};

function markDraftConverted(draftId, rec) {
  const d = byId(draftId);
  if (!d || d.deleted) return;
  touch(d, { converted: [...(d.converted || []), { type: rec.type, qtype: rec.qtype, id: rec.id }] });
}

function addDraft() {
  const input = $('#draft-input');
  const text = input.value.trim();
  if (!text) { input.focus(); return; }
  items.push({ id: newId(), type: 'draft', text, created: Date.now(), updated: Date.now() });
  input.value = '';
  draftFilter = draftFilter === 'done' ? 'open' : draftFilter;
  changed();
  input.focus();
}
$('#btn-draft-add').addEventListener('click', addDraft);
$('#draft-input').addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) addDraft(); });

function convertDraft(d, kind) {
  if (kind === 'fact' || kind === 'quote') return openEditor(null, { type: kind, text: d.text, fromDraft: d.id });
  if (kind === 'nhn') return openQEditor(null, { qtype: 'nhn', text: d.text, fromDraft: d.id });
  // A short draft is probably the theme's name; a long one goes to the comment.
  const short = d.text.length <= 70 && !d.text.includes('\n');
  openQEditor(null, { qtype: 'xemse', theme: short ? d.text : '', comment: short ? '' : d.text, fromDraft: d.id });
}

const fmtTime = t => `${azDate(t)}, ${hhmm(t)}`;

function renderDrafts() {
  const all = live().filter(i => i.type === 'draft').sort((a, b) => b.created - a.created);
  const open = all.filter(d => !draftDone(d));
  const done = all.filter(draftDone);
  const shown = draftFilter === 'open' ? open : draftFilter === 'done' ? done : all;

  $('#draft-filters').replaceChildren(...[['open', `Gözləyən (${open.length})`], ['done', `İşlənmiş (${done.length})`], ['all', `Hamısı (${all.length})`]]
    .map(([k, label]) => el('button', { type: 'button', className: 'chip' + (draftFilter === k ? ' on' : ''), textContent: label,
      onclick: () => { draftFilter = k; renderDrafts(); } })));

  $('#draft-list').replaceChildren(...shown.map(renderDraft));
  $('#draft-empty').hidden = shown.length > 0;
  $('#draft-empty').textContent = all.length ? 'Burada heç nə yoxdur.' : 'Ağlınıza gələni yuxarıda yazın: sonra onu fakta, materiala və ya suala çevirərsiniz.';
}

function renderDraft(d) {
  const li = el('li', { className: 'item draft' + (draftDone(d) ? ' done' : '') });
  if (editingDraft === d.id) {
    const ta = el('textarea', { value: d.text, rows: Math.min(10, d.text.split('\n').length + 2) });
    li.append(ta, el('div', { className: 'draft-actions' },
      el('button', { type: 'button', className: 'small primary', textContent: 'Yadda saxla', onclick: () => {
        const text = ta.value.trim();
        editingDraft = null;
        if (text && text !== d.text) { touch(d, { text }); changed(); } else renderDrafts();
      } }),
      el('button', { type: 'button', className: 'small', textContent: 'Ləğv et', onclick: () => { editingDraft = null; renderDrafts(); } }),
    ));
    setTimeout(() => ta.focus());
    return li;
  }

  li.append(el('p', { className: 'text' }, d.text));
  const meta = el('div', { className: 'meta' }, fmtTime(d.created));
  for (const c of d.converted || []) {
    const target = byId(c.id);
    const label = '✓ ' + CONVERT_LABEL[c.type === 'question' ? c.qtype : c.type];
    meta.append(' · ', target && !target.deleted
      ? el('button', { type: 'button', className: 'link conv', textContent: label, title: 'Aç', onclick: () => openAny(target) })
      : el('span', { className: 'conv', textContent: label }));
  }
  if (d.done) meta.append(' · ', el('span', { className: 'conv', textContent: '✓ İşləndi' }));
  li.append(meta);

  li.append(el('div', { className: 'draft-actions' },
    el('span', { className: 'muted', textContent: 'Çevir:' }),
    el('button', { type: 'button', className: 'small', textContent: 'Fakt', onclick: () => convertDraft(d, 'fact') }),
    el('button', { type: 'button', className: 'small', textContent: 'Material', onclick: () => convertDraft(d, 'quote') }),
    el('button', { type: 'button', className: 'small', textContent: 'NHN', onclick: () => convertDraft(d, 'nhn') }),
    el('button', { type: 'button', className: 'small', textContent: 'Xəmsə', onclick: () => convertDraft(d, 'xemse') }),
    el('span', { className: 'spacer' }),
    el('button', { type: 'button', className: 'small', textContent: d.done ? '↺ Geri' : '✓ İşləndi', title: d.done ? 'Gözləyənlərə qaytar' : 'Çevirmədən işlənmiş kimi qeyd et',
      onclick: () => { touch(d, { done: !d.done }); changed(); } }),
    el('button', { type: 'button', className: 'small', textContent: '✎', title: 'Düzəliş et', onclick: () => { editingDraft = d.id; renderDrafts(); } }),
    el('button', { type: 'button', className: 'small danger', textContent: '🗑', title: 'Sil', onclick: () => {
      if (!confirm('Bu qaralama silinsin?')) return;
      for (const k of Object.keys(d)) if (!['id', 'type', 'created'].includes(k)) delete d[k];
      Object.assign(d, { deleted: true, text: '', updated: Date.now() });
      changed();
    } }),
  ));
  return li;
}
