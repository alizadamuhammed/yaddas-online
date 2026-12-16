'use strict';
// Phone layout at 360x740: nothing pushes ☰ off the screen, fields do not trigger iOS zoom,
// the grade buttons are in view once the answer is open, the pack fits and a drop does not open the keyboard.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startServer, fakeSupabase, device: mkDevice } = require('./helpers');

let browser, srv;
before(async () => { srv = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); srv?.server.close(); });
async function phone() {
  const D = await mkDevice(browser, srv, fakeSupabase({}));
  await D.page.setViewportSize({ width: 360, height: 740 });
  return D;
}
const wide = page => page.evaluate(() => document.body.scrollWidth);

const LONG = 'Tomas Hardinin "Bir cüt mavi göz" romanı 1872–1873-cü illərdə "Tinsley\'s Magazine" jurnalında hissə-hissə çap olunub. '.repeat(5);
const PACK = {
  version: 1, kind: 'yaddas-pack', id: 'ux-pack', title: 'UX paketi',
  items: [
    { id: 'ux-1', type: 'fact', text: LONG, answer: 'Kliffhenqer', check: 'Bağlantı sübut olunmayıb' },
    { id: 'ux-2', type: 'fact', text: 'Qısa', answer: 'Cavab' },
  ],
};

test('ilk açılış: xoş gəldin kartı və əsas düymə görünən hissədədir; "Bu cihazda"', async () => {
  const { page, errors } = await phone();
  const r = await page.evaluate(() => {
    const b = [...document.querySelectorAll('.h-welcome button')].find(x => x.textContent.includes('İlk faktı'));
    return { bottom: b?.getBoundingClientRect().bottom, sync: document.querySelector('#btn-sync').textContent, hero: !!document.querySelector('.h-review') };
  });
  assert.ok(r.bottom && r.bottom < 740, 'button in view: ' + r.bottom);
  assert.equal(r.sync, 'Bu cihazda');
  assert.equal(r.hero, false);
  assert.deepEqual(errors, []);
});

test('başlıq və menyu: uzun ad və uzun menyu bəndi üfüqi daşmır, ☰ ekrandadır', async () => {
  const { page } = await phone();
  await page.evaluate(() => {
    const p = document.querySelector('#btn-account'); p.hidden = false; p.textContent = '👤 aysel_memmedova_1990';
    go('quote');
  });
  assert.equal(await wide(page), 360);
  const menu = await page.evaluate(() => document.querySelector('#btn-menu').getBoundingClientRect().right);
  assert.ok(menu <= 360, 'menu button at ' + menu);
  await page.click('#btn-menu');
  await page.evaluate(() => { document.querySelector('#btn-friends-label').textContent = 'Köhnə üsul (GitHub token): dostların qeydləri'; });
  const sw = await page.evaluate(() => { const b = document.querySelector('#menu-sheet .sheet-body'); return [b.scrollWidth, b.clientWidth]; });
  assert.ok(sw[0] <= sw[1], 'menu scrolls sideways: ' + sw);
});

test('sahələr 16px: iPhone fokusda səhifəni böyütmür', async () => {
  const { page } = await phone();
  await page.click('.nav-btn[data-type=fact]');
  await page.click('#btn-add');
  const sizes = await page.evaluate(() => [...document.querySelectorAll('dialog[open] input:not([type=hidden]):not([type=file]):not([type=checkbox]), dialog[open] textarea, dialog[open] select, #search')]
    .map(i => parseFloat(getComputedStyle(i).fontSize)));
  assert.ok(sizes.length > 3);
  assert.ok(sizes.every(s => s >= 16), sizes.join(','));
});

test('təkrar: cavab açılanda üç düymə görünən hissədə, alt naviqasiyanın üstündədir', async () => {
  const { page } = await phone();
  await page.evaluate(long => {
    items.push({ id: 'c1', type: 'fact', text: long, answer: 'Kliffhenqer', note: 'Uzun qeyd\n'.repeat(6), created: 1, updated: 1 });
    changed(); go('review');
  }, LONG);
  await page.evaluate(() => [...document.querySelectorAll('#review button')].find(b => b.textContent.includes('Başla')).click());
  await page.click('#review .card');
  await page.waitForTimeout(500);
  const r = await page.evaluate(() => {
    const btns = [...document.querySelectorAll('#review .answer-btns button')].map(b => b.getBoundingClientRect());
    return { n: btns.length, bottom: Math.max(...btns.map(b => b.bottom)), top: Math.min(...btns.map(b => b.top)), nav: document.querySelector('.bottom-nav').getBoundingClientRect().top };
  });
  assert.equal(r.n, 3);
  assert.ok(r.top > 0 && r.bottom <= r.nav + 1, JSON.stringify(r));
});

test('paket 360px: düymələr sığır, ⚠ yuxarıdadır, "Qalmasın" klaviaturanı açmır, səbəb chip-i yazılır, "Geri al"', async () => {
  const { page, dialogs } = await phone();
  await page.evaluate(pk => openPack(pk), PACK);
  await page.waitForFunction(() => document.querySelector('.pick-card.more'), null, { timeout: 2000 }).catch(() => {});
  const r = await page.evaluate(() => {
    const nav = document.querySelector('.pick-nav'), card = document.querySelector('.pick-card'), chk = document.querySelector('.pick-check');
    return { nav: [nav.scrollWidth, nav.clientWidth], next: document.querySelectorAll('.pick-nav .nav')[1].getBoundingClientRect().right,
      checkIn: chk.getBoundingClientRect().bottom < card.getBoundingClientRect().bottom, more: card.classList.contains('more') };
  });
  assert.ok(r.nav[0] <= r.nav[1], 'pick-nav overflows: ' + r.nav);
  assert.ok(r.next <= 360, '› at ' + r.next);
  assert.ok(r.checkIn, '⚠ is below the fold');
  assert.ok(r.more, 'long card has no "more below" fade');

  await page.click('.pick-nav .no');
  await page.waitForTimeout(150);
  assert.notEqual(await page.evaluate(() => document.activeElement?.id), 'pick-why-text');
  await page.click('.why-chip >> text=Çox məşhurdur');
  const why = await page.evaluate(() => [pickWhy['ux-1'], pickMarks['ux-1'], pickI]);
  assert.deepEqual(why, ['Çox məşhurdur', 'drop', 1]);

  // undo: the card is open again and stays on screen
  await page.click('.pick-nav .no');
  await page.click('#pick-why-undo');
  assert.deepEqual(await page.evaluate(() => [pickMarks['ux-2'], pickI, document.querySelector('#pick-why-sheet').hidden]), [undefined, 1, true]);

  await page.click('.pick-nav .yes');
  await page.click('#pick-save');
  await page.waitForSelector('#pick-dialog .toast');
  assert.match(await page.locator('#pick-dialog .toast').innerText(), /1 kart əlavə olundu/);
  assert.deepEqual(dialogs, []);
});
