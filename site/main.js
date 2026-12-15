'use strict';
// Start-up, after all other scripts are loaded.

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadSw = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').then(reg => {
    // Look for a new version whenever the app comes back to the front.
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg?.update().catch(() => {}); });
  }).catch(() => {});
  // A new version took over: reload once to show it, unless something is being edited.
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadSw || reloaded || document.querySelector('dialog[open], #reader:not([hidden])')) return;
    reloaded = true;
    location.reload();
  });
}

// On phones, windows are sheets that slide up from the bottom: drag the handle down to close.
const phone = matchMedia('(max-width: 560px)');
document.querySelectorAll('dialog:not(#lightbox)').forEach(d => {
  const handle = el('div', { className: 'sheet-handle', title: 'Bağlamaq üçün aşağı çəkin' });
  handle.setAttribute('aria-hidden', 'true');
  d.prepend(handle);
  let y0 = null, dy = 0;
  handle.addEventListener('pointerdown', e => {
    if (!phone.matches) return;
    y0 = e.clientY; dy = 0;
    d.classList.add('dragging');
    handle.setPointerCapture?.(e.pointerId);
  });
  handle.addEventListener('pointermove', e => {
    if (y0 === null) return;
    dy = Math.max(0, e.clientY - y0);
    d.style.transform = `translateY(${dy}px)`;
  });
  const end = () => {
    if (y0 === null) return;
    y0 = null;
    d.classList.remove('dragging');
    d.style.transform = '';
    if (dy > 80) d.close();
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
});
// Sheets that hold nothing typed close with a tap outside them.
for (const id of ['filter-sheet', 'menu-sheet', 'random-dialog', 'session-dialog']) {
  const d = document.getElementById(id);
  d?.addEventListener('click', e => { if (e.target === d) d.close(); });
}

// The search bar sticks right under the header on phones; keep its offset exact.
const topEl = document.querySelector('.top');
new ResizeObserver(() => document.documentElement.style.setProperty('--top-h', topEl.offsetHeight + 'px')).observe(topEl);

// Every script has registered its part: read the notes, then show them.
startData();
$('#store-warn button').addEventListener('click', () => { saveLocal(); if (typeof saveCloud === 'function') saveCloud(); });
dataReady.then(() => {
  render();
  setSyncStatus(syncCfg ? 'busy' : 'off');
  if (syncCfg) runSync();
});
