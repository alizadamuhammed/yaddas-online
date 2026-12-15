'use strict';
// Text from a photo of a book page. Runs on the device with tesseract.js;
// the library and the language data are downloaded on first use and then cached.

const TESS_SRC = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js';
const OCR_LANG_KEY = 'yaddas-online.ocrLang';
let tessWorker = null, tessLang = null, tessLoading = null;

const ocrDialog = $('#ocr-dialog');
const ocrText = $('#ocr-text');
const ocrStatus = $('#ocr-status');
const ocrLang = $('#ocr-lang');
ocrLang.value = localStorage.getItem(OCR_LANG_KEY) || 'aze';

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.Tesseract) return resolve();
    const s = el('script', { src, async: true });
    s.onload = resolve;
    s.onerror = () => reject(new Error('Mətn tanıma proqramı yüklənmədi. İnterneti yoxlayın.'));
    document.head.append(s);
  });
}

const OCR_STEPS = {
  'loading tesseract core': 'Proqram yüklənir',
  'initializing tesseract': 'Hazırlanır',
  'loading language traineddata': 'Dil faylı yüklənir (yalnız ilk dəfə)',
  'initializing api': 'Hazırlanır',
  'recognizing text': 'Mətn tanınır',
};
function ocrProgress(m) {
  const label = OCR_STEPS[m.status] || m.status;
  const pct = typeof m.progress === 'number' ? ` ${Math.round(m.progress * 100)}%` : '';
  ocrStatus.textContent = label + pct;
}

async function getOcrWorker(lang) {
  if (tessWorker && tessLang === lang) return tessWorker;
  await loadScript(TESS_SRC);
  if (tessWorker) { await tessWorker.terminate(); tessWorker = null; }
  tessWorker = await Tesseract.createWorker(lang.split('+'), 1, { logger: ocrProgress });
  tessLang = lang;
  return tessWorker;
}

// Book lines: re-join words split with a hyphen at line end, and lines of one paragraph.
function tidyOcr(text) {
  return text
    .replace(/(\p{L})[-­]\n(\p{Ll})/gu, '$1$2')
    .replace(/[ \t]+\n/g, '\n')
    .split(/\n{2,}/)
    .map(p => p.replace(/\n/g, ' ').replace(/\s{2,}/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n');
}

async function runOcr(file) {
  if ($('#ocr-preview').src) URL.revokeObjectURL($('#ocr-preview').src);
  $('#ocr-preview').src = URL.createObjectURL(file);
  $('#ocr-preview').hidden = false;
  ocrText.value = '';
  $('#ocr-result').hidden = true;
  ocrStatus.textContent = 'Başlanır…';
  try {
    if (tessLoading) await tessLoading;
    tessLoading = getOcrWorker(ocrLang.value);
    const worker = await tessLoading;
    tessLoading = null;
    // A smaller picture is recognised faster and just as well.
    const img = await compressImage(file, 2400);
    const { data } = await worker.recognize(img);
    const text = tidyOcr(data.text || '');
    ocrText.value = text;
    $('#ocr-result').hidden = false;
    ocrStatus.textContent = text
      ? (ocrMode === 'reader'
        ? 'Hazırdır. Lazım olan hissəni seçin (seçməsəniz, hamısı götürüləcək).'
        : 'Hazırdır. Lazım olan hissəni seçin (barmaqla basıb saxlayın) və ya mətni düzəldin.')
      : 'Mətn tapılmadı. Şəkli daha yaxından və işıqlı yerdə çəkin.';
  } catch (err) {
    tessLoading = null;
    ocrStatus.textContent = err.message || 'Xəta baş verdi.';
  }
}

function insertIntoText(chunk) {
  chunk = chunk.trim();
  if (!chunk) return;
  const cur = form.text.value.trim();
  form.text.value = cur ? cur + '\n' + chunk : chunk;
  ocrDialog.close();
  checkSimilar();
  form.text.focus();
}

// mode 'editor': the text goes into the open form; mode 'reader': it becomes a new fact/material from that book page.
let ocrMode = 'editor', ocrPage = null;
function openOcr(mode, page = null) {
  ocrMode = mode;
  ocrPage = page;
  const inReader = mode === 'reader';
  $('#ocr-pick').hidden = inReader;
  $('#btn-ocr-selection').hidden = $('#btn-ocr-all').hidden = inReader;
  $('#btn-ocr-fact').hidden = $('#btn-ocr-quote').hidden = !inReader;
  $('#ocr-preview').hidden = true;
  $('#ocr-result').hidden = true;
  ocrStatus.textContent = inReader ? `Səhifə ${page} oxunur…` : 'Kitab səhifəsinin şəklini çəkin və ya qalereyadan seçin.';
  ocrDialog.showModal();
}

// The selected part, or all of it when nothing is selected.
function ocrChosenText() {
  const { selectionStart: s, selectionEnd: e, value } = ocrText;
  return (s !== e ? value.slice(s, e) : value).trim();
}

$('#btn-ocr').addEventListener('click', () => openOcr('editor'));
$('#ocr-input').addEventListener('change', e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) runOcr(f);
});
ocrLang.addEventListener('change', () => localStorage.setItem(OCR_LANG_KEY, ocrLang.value));
$('#btn-ocr-selection').addEventListener('click', () => {
  const { selectionStart: s, selectionEnd: e, value } = ocrText;
  if (s === e) { ocrStatus.textContent = 'Əvvəlcə mətndən bir hissə seçin, ya da “Hamısını götür” basın.'; return; }
  insertIntoText(value.slice(s, e));
});
$('#btn-ocr-all').addEventListener('click', () => insertIntoText(ocrText.value));
for (const [btn, type] of [['#btn-ocr-fact', 'fact'], ['#btn-ocr-quote', 'quote']]) {
  $(btn).addEventListener('click', () => {
    const text = ocrChosenText();
    if (!text || !rd) return;
    ocrDialog.close();
    addFromBook(type, text, ocrPage);
  });
}
$('#btn-ocr-close').addEventListener('click', () => ocrDialog.close());
