'use strict';
// Books: PDFs you read inside the app. Select text on a page and save it as a
// fact or a material; the book, author and page fill in by themselves.
// The PDF file is kept on this device (IndexedDB) and in the private repo
// (books/<id>.pdf); the book's details travel in data.json like any record.

const PDFJS_ROOT = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/';
const PDFJS_BUILD = PDFJS_ROOT + 'legacy/build/'; // the legacy build also runs on older phones
const bookPosKey = () => scopePrefix(scopeUid) + 'bookpos';   // per account, like the notes
let pdfjsLib = null;

async function loadPdfjs() {
  if (!pdfjsLib) {
    const lib = await import(PDFJS_BUILD + 'pdf.min.mjs');
    lib.GlobalWorkerOptions.workerSrc = PDFJS_BUILD + 'pdf.worker.min.mjs';
    pdfjsLib = lib;
  }
  return pdfjsLib;
}

// Free a document's memory and its worker.
const closePdf = pdf => pdf?.loadingTask?.destroy().catch(() => {});

async function openPdf(blob) {
  const lib = await loadPdfjs();
  return lib.getDocument({
    data: new Uint8Array(await blob.arrayBuffer()),
    cMapUrl: PDFJS_ROOT + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: PDFJS_ROOT + 'standard_fonts/',
    wasmUrl: PDFJS_ROOT + 'wasm/',
  }).promise;
}

const books = () => live().filter(i => i.type === 'book').sort((a, b) => (b.opened || b.created) - (a.opened || a.created));
const bookLabel = b => [b.author, b.title].filter(Boolean).join(' — ');

// Last page read, per book, on this device (saved to the record when the reader closes).
const bookPos = () => { try { return JSON.parse(localStorage.getItem(bookPosKey()) || '{}'); } catch { return {}; } };
function saveBookPos(id, page) {
  const pos = bookPos();
  pos[id] = page;
  lsSet(bookPosKey(), JSON.stringify(pos));
}

async function getBookBlob(book, onStatus) {
  const rec = await getImageRec(book.file).catch(() => null);
  if (rec) return rec.blob;
  if (!syncCfg) throw new Error('nofile');
  onStatus?.('Kitab GitHub-dan yüklənir…');
  const blob = await downloadImage(book.file);
  await putImageRec({ path: book.file, blob, pending: false, sent: [repoKey(blob.repo)] });
  return blob;
}

// ---------- Library ----------
function renderLibrary() {
  const box = $('#library');
  const list = books();
  const pos = bookPos();
  box.replaceChildren(
    el('div', { className: 'lib-head' },
      el('p', { className: 'muted', textContent: 'PDF kitab əlavə edin, oxuyarkən mətni seçib fakt və ya material kimi saxlayın.' }),
      el('label', { className: 'filebtn primary-file' }, '+ PDF əlavə et',
        el('input', { type: 'file', accept: 'application/pdf,.pdf', hidden: true, onchange: onPdfPicked })),
    ),
    list.length
      ? el('ul', { className: 'list' }, ...list.map(b => {
          const page = pos[b.id] || b.page || 1;
          const pct = b.pages ? Math.round((page / b.pages) * 100) : 0;
          const notes = live().filter(i => i.bookId === b.id).length;
          return el('li', { className: 'item book', tabIndex: 0, onclick: () => openReader(b) },
            el('button', { type: 'button', className: 'star', textContent: '✎', title: 'Düzəliş et',
              onclick: e => { e.stopPropagation(); openBookDialog(b); } }),
            el('div', { className: 'book-title', textContent: b.title || 'Adsız kitab' }),
            el('div', { className: 'meta', textContent: [b.author, b.pages ? `səh. ${page} / ${b.pages}` : '', notes ? `${notes} qeyd` : ''].filter(Boolean).join(' · ') }),
            el('div', { className: 'progress' }, el('div', { style: `width:${pct}%` })),
          );
        }))
      : el('p', { className: 'empty', textContent: 'Hələ kitab yoxdur.' }),
  );
}

// ---------- Add / edit a book ----------
const bookDialog = $('#book-dialog');
const bookForm = $('#book-form');
let bookDraft = null; // { book } when editing, { file, pages } when adding

async function onPdfPicked(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  bookDraft = { file, pages: 0 };
  bookForm.title.value = file.name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ');
  bookForm.author.value = '';
  $('#book-info').textContent = `${(file.size / 1048576).toFixed(1)} MB · oxunur…`;
  $('#btn-book-delete').hidden = true;
  $('#book-dialog-title').textContent = 'Yeni kitab';
  bookDialog.showModal();
  try {
    const pdf = await openPdf(file);
    bookDraft.pages = pdf.numPages;
    const { info } = await pdf.getMetadata().catch(() => ({ info: {} }));
    if (info?.Title?.trim()) bookForm.title.value = info.Title.trim();
    if (info?.Author?.trim()) bookForm.author.value = info.Author.trim();
    $('#book-info').textContent = `${(file.size / 1048576).toFixed(1)} MB · ${pdf.numPages} səhifə`;
    closePdf(pdf);
  } catch {
    $('#book-info').textContent = 'Bu fayl PDF kimi oxunmadı.';
    bookDraft = null;
  }
}

function openBookDialog(book) {
  bookDraft = { book };
  bookForm.title.value = book.title || '';
  bookForm.author.value = book.author || '';
  $('#book-info').textContent = book.pages ? `${book.pages} səhifə` : '';
  $('#btn-book-delete').hidden = false;
  $('#book-dialog-title').textContent = 'Kitab';
  bookDialog.showModal();
}

bookForm.addEventListener('submit', async e => {
  e.preventDefault();
  if (!bookDraft) return;
  const title = bookForm.title.value.trim();
  const author = bookForm.author.value.trim();
  if (!title) { bookForm.title.focus(); return; }
  if (bookDraft.book) {
    touch(bookDraft.book, { title, author });
    bookDialog.close();
    changed();
    return;
  }
  const id = newId();
  const file = `books/${id}.pdf`;
  await putImageRec({ path: file, blob: bookDraft.file, pending: true, sent: [] });
  const book = { id, type: 'book', title, author, file, pages: bookDraft.pages, page: 1, size: bookDraft.file.size, created: Date.now(), updated: Date.now() };
  items.push(book);
  bookDialog.close();
  changed();
  openReader(book);
});
$('#btn-book-cancel').addEventListener('click', () => bookDialog.close());
$('#btn-book-delete').addEventListener('click', async () => {
  const b = bookDraft?.book;
  if (!b || !confirm(`“${b.title}” silinsin? Ondan yazdığınız fakt və materiallar qalacaq.`)) return;
  const file = b.file;
  // Keep only a tombstone so other devices learn about the deletion.
  for (const k of Object.keys(b)) if (!['id', 'type', 'created'].includes(k)) delete b[k];
  Object.assign(b, { deleted: true, text: '', updated: Date.now() });
  deleteImageRec(file).catch(() => {});
  deleteRemoteFile(file);
  bookDialog.close();
  changed();
});

// ---------- Reader ----------
const reader = $('#reader');
const rdScroll = $('#rd-scroll');
const rdBox = $('#rd-pages-box');
let rd = null; // { book, pdf, zoom, gen, pages: [{ div, state }], current, sel }

async function openReader(book, page) {
  closeReader(false);
  rd = { book, pdf: null, zoom: 1, gen: 0, pages: [], current: 1, sel: null };
  touch(book, { opened: Date.now() });
  saveLocal();
  $('#rd-title').textContent = book.title || '';
  $('#rd-total').textContent = book.pages ? `/ ${book.pages}` : '';
  rdBox.replaceChildren();
  setReaderMsg('Açılır…');
  $('#rd-attach').hidden = true;
  reader.hidden = false;
  document.body.classList.add('reading');
  history.pushState({ reader: true }, '');
  try {
    const blob = await getBookBlob(book, setReaderMsg);
    const pdf = await openPdf(blob);
    if (rd?.book !== book) { closePdf(pdf); return; }
    rd.pdf = pdf;
    if (book.pages !== pdf.numPages) { touch(book, { pages: pdf.numPages }); saveLocal(); }
    $('#rd-total').textContent = `/ ${pdf.numPages}`;
    const first = await pdf.getPage(1);
    const vp = first.getViewport({ scale: 1 });
    rd.ratio = vp.height / vp.width;
    setReaderMsg('');
    layoutPages();
    goToPage(page || bookPos()[book.id] || book.page || 1);
  } catch (err) {
    if (rd?.book !== book) return;
    if (err.message === 'nofile' || /tapılmadı|404/.test(err.message)) {
      setReaderMsg('Bu kitabın PDF faylı bu cihazda yoxdur. Faylı seçin:');
      $('#rd-attach').hidden = false;
    } else {
      setReaderMsg('Kitab açılmadı: ' + (err.message === 'Failed to fetch' ? 'internet yoxdur.' : err.message));
    }
  }
}

function closeReader(fromHistory) {
  if (!rd) return;
  const { book, pdf, current } = rd;
  rd.observer?.disconnect();
  rd = null;
  closePdf(pdf);
  rdBox.replaceChildren();
  reader.hidden = true;
  $('#rd-sel').hidden = true;
  document.body.classList.remove('reading');
  if (current && current !== book.page && !book.deleted) touch(book, { page: current });
  changed();
  if (!fromHistory && history.state?.reader) history.back();
}

// The phone's back button / gesture closes the reader instead of leaving the app.
window.addEventListener('popstate', () => { if (rd) closeReader(true); });

function setReaderMsg(text) {
  const m = $('#rd-msg');
  m.textContent = text;
  m.hidden = !text;
}

const pageWidth = () => Math.min(rdScroll.clientWidth - 16, 900) * rd.zoom;

function layoutPages() {
  rd.gen++;
  rd.observer?.disconnect();
  const w = pageWidth();
  rd.pages = [];
  const frag = document.createDocumentFragment();
  for (let n = 1; n <= rd.pdf.numPages; n++) {
    const div = el('div', { className: 'pdf-page' }, el('span', { className: 'page-no', textContent: n }));
    div.dataset.n = n;
    div.style.width = w + 'px';
    div.style.height = Math.round(w * rd.ratio) + 'px';
    rd.pages.push({ div, state: 'empty' });
    frag.append(div);
  }
  rdBox.replaceChildren(frag);
  // Draw pages close to the screen, free the ones far away (keeps memory low on phones).
  rd.observer = new IntersectionObserver(entries => {
    for (const e of entries) {
      const n = +e.target.dataset.n;
      e.isIntersecting ? renderPage(n) : releasePage(n);
    }
  }, { root: rdScroll, rootMargin: '1500px 0px' });
  rd.pages.forEach(p => rd.observer.observe(p.div));
}

async function renderPage(n) {
  const p = rd?.pages[n - 1];
  if (!p || p.state !== 'empty') return;
  p.state = 'rendering';
  const gen = rd.gen;
  try {
    const page = await rd.pdf.getPage(n);
    if (!rd || gen !== rd.gen || p.state !== 'rendering') return;
    const w = pageWidth();
    const scale = w / page.getViewport({ scale: 1 }).width;
    const vp = page.getViewport({ scale });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = el('canvas', { width: Math.floor(vp.width * dpr), height: Math.floor(vp.height * dpr) });
    canvas.style.width = vp.width + 'px';
    canvas.style.height = vp.height + 'px';
    p.div.style.height = vp.height + 'px';
    const tl = el('div', { className: 'textLayer' });
    p.div.style.setProperty('--total-scale-factor', scale);
    p.div.append(canvas, tl);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null }).promise;
    if (!rd || gen !== rd.gen) return;
    await new pdfjsLib.TextLayer({ textContentSource: page.streamTextContent(), container: tl, viewport: vp }).render();
    p.noText = !tl.textContent.trim();
    p.state = 'done';
    if (n === rd.current) updatePageHint();
  } catch {
    if (rd && gen === rd.gen) p.state = 'empty';
  }
}

function releasePage(n) {
  const p = rd?.pages[n - 1];
  if (!p || p.state === 'empty') return;
  p.div.querySelectorAll('canvas, .textLayer').forEach(x => { if (x.tagName === 'CANVAS') x.width = x.height = 0; x.remove(); });
  p.state = 'empty';
}

function goToPage(n) {
  if (!rd?.pages.length) return;
  n = Math.max(1, Math.min(rd.pages.length, Math.round(n) || 1));
  rdScroll.scrollTop = rd.pages[n - 1].div.offsetTop - 8;
  setCurrent(n);
}

function setCurrent(n) {
  if (!rd) return;
  rd.current = n;
  const input = $('#rd-page');
  if (document.activeElement !== input) input.value = n;
  saveBookPos(rd.book.id, n);
  updatePageHint();
}

function updatePageHint() {
  const p = rd?.pages[rd.current - 1];
  $('#rd-hint').hidden = !(p?.state === 'done' && p.noText);
}

let scrollRaf = 0;
rdScroll.addEventListener('scroll', () => {
  if (scrollRaf || !rd?.pages.length) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    if (!rd) return;
    const y = rdScroll.scrollTop + rdScroll.clientHeight / 3;
    let lo = 0, hi = rd.pages.length - 1;
    while (lo < hi) { // pages are in order: binary search the one under the reading line
      const mid = (lo + hi + 1) >> 1;
      if (rd.pages[mid].div.offsetTop <= y) lo = mid; else hi = mid - 1;
    }
    if (lo + 1 !== rd.current) setCurrent(lo + 1);
  });
});

$('#rd-page').addEventListener('change', e => goToPage(+e.target.value));
$('#rd-page').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
$('#rd-close').addEventListener('click', () => closeReader(false));
function zoomBy(f) {
  if (!rd?.pdf) return;
  const keep = rd.current;
  rd.zoom = Math.max(0.6, Math.min(3, rd.zoom * f));
  layoutPages();
  goToPage(keep);
}
$('#rd-zoom-in').addEventListener('click', () => zoomBy(1.25));
$('#rd-zoom-out').addEventListener('click', () => zoomBy(0.8));
$('#rd-attach-input').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file || !rd) return;
  await putImageRec({ path: rd.book.file, blob: file, pending: true, sent: [] });
  scheduleSync();
  openReader(rd.book);
});

// ---------- From the page to a record ----------
function readerSelection() {
  const sel = getSelection();
  const text = sel?.toString().trim();
  if (!text || !sel.rangeCount) return null;
  const node = sel.getRangeAt(0).startContainer;
  const pageEl = (node.nodeType === 1 ? node : node.parentElement)?.closest('.pdf-page');
  if (!pageEl || !rdBox.contains(pageEl)) return null;
  return { text: tidyOcr(text), page: +pageEl.dataset.n };
}

// Phones clear the selection when a button is tapped, so remember it a moment longer.
let selHideTimer = 0;
document.addEventListener('selectionchange', () => {
  if (!rd) return;
  const s = readerSelection();
  clearTimeout(selHideTimer);
  if (s) {
    rd.sel = s;
    $('#rd-sel-info').textContent = `səh. ${s.page} · ${s.text.length > 40 ? s.text.slice(0, 40) + '…' : s.text}`;
    $('#rd-sel').hidden = false;
  } else {
    selHideTimer = setTimeout(() => { if (rd) { rd.sel = null; $('#rd-sel').hidden = true; } }, 600);
  }
});
// Keep the selection when pressing these buttons on a computer.
$('#rd-sel').addEventListener('mousedown', e => e.preventDefault());

function addFromBook(type, text, page) {
  const b = rd.book;
  const prefill = { type, text, bookId: b.id, bookPage: page };
  if (type === 'quote') Object.assign(prefill, { source: b.title, author: b.author, page: String(page) });
  else prefill.source = `${bookLabel(b)}, səh. ${page}`;
  openEditor(null, prefill);
}
$('#rd-add-fact').addEventListener('click', () => { if (rd?.sel) addFromBook('fact', rd.sel.text, rd.sel.page); });
$('#rd-add-quote').addEventListener('click', () => { if (rd?.sel) addFromBook('quote', rd.sel.text, rd.sel.page); });

// Scanned pages have no text to select: read the picture of the page instead.
$('#rd-ocr').addEventListener('click', async () => {
  if (!rd?.pdf) return;
  const n = rd.current;
  const page = await rd.pdf.getPage(n);
  const base = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: Math.min(3, 2200 / base.width) });
  const canvas = el('canvas', { width: Math.floor(vp.width), height: Math.floor(vp.height) });
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
  openOcr('reader', n);
  runOcr(blob);
});
