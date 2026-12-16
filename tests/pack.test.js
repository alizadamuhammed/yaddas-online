'use strict';
// Pack import: the pack's warning (`check`) becomes the note, the question group and the original question stay.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startServer, fakeSupabase, device: mkDevice } = require('./helpers');

let browser, srv;
before(async () => { srv = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); srv?.server.close(); });

const PACK = {
  version: 1, kind: 'yaddas-pack', id: 'test-pack', title: 'Test paketi',
  groups: [
    { key: '1', title: 'Sual 1 — Kliffhenqer', question: 'Hansı termin qayadan asılı qalan qəhrəmandan yaranıb?', answer: 'Kliffhenqer', comment: 'Hardi' },
    { key: '2', title: 'Sual 2 — Yanar kol' },
  ],
  items: [
    { id: 'tp-1', type: 'fact', text: 'Tomas Hardinin romanı…', answer: 'Kliffhenqer', tags: ['ədəbiyyat'], source: 'Paket', group: '1', check: 'Bağlantı sübut olunmayıb' },
    { id: 'tp-2', type: 'fact', text: 'Musa yanar kol gördü', answer: 'Yanar kol', group: '2', note: 'Öz qeydi', check: 'Mif' },
    { id: 'tp-3', type: 'fact', text: 'Sadə kart', answer: 'Cavab', prompt: 'Bu nədir?' },
  ],
};

test('paket: check qeydə keçir, qrup və orijinal sual saxlanır', async () => {
  const D = await mkDevice(browser, srv, fakeSupabase({}));
  const page = D.page;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(pk => { openPack(pk); for (const c of pk.items) pickMarks[c.id] = 'keep'; savePickMarks(); renderPick(); }, PACK);
  await page.click('#pick-save');
  await page.waitForFunction(() => items.filter(i => i.id.startsWith('tp-')).length === 3);
  const got = await page.evaluate(() => ['tp-1', 'tp-2', 'tp-3'].map(id => byId(id)));
  assert.equal(got[0].note, '⚠ Bağlantı sübut olunmayıb');
  assert.equal(got[1].note, 'Öz qeydi\n⚠ Mif');
  assert.equal(got[2].note, '');
  assert.deepEqual(got[0].fromPack, {
    id: 'test-pack', title: 'Test paketi', group: '1', groupTitle: 'Sual 1 — Kliffhenqer',
    question: 'Hansı termin qayadan asılı qalan qəhrəmandan yaranıb?', answer: 'Kliffhenqer', comment: 'Hardi',
  });
  assert.deepEqual(got[1].fromPack, { id: 'test-pack', title: 'Test paketi', group: '2', groupTitle: 'Sual 2 — Yanar kol' });
  assert.deepEqual(got[2].fromPack, { id: 'test-pack', title: 'Test paketi' });
  assert.equal(got[2].prompt, 'Bu nədir?');
  assert.equal(got[0].prompt, undefined);

  // The view shows where the card came from, and the original question on demand.
  await page.click('#pick-close');
  await page.evaluate(() => openView(byId('tp-1')));
  const view = await page.locator('#view-body').innerText();
  assert.match(view, /⚠ Bağlantı sübut olunmayıb/);
  assert.match(view, /📦 Test paketi · Sual 1 — Kliffhenqer/);
  await page.click('#view-body .from-pack summary');
  assert.match(await page.locator('#view-body .from-pack').innerText(), /qayadan asılı[\s\S]*Cavab: Kliffhenqer[\s\S]*Şərh: Hardi/);
  assert.deepEqual(D.errors, []);
});

test('paket yenidən açılanda: əvvəl əlavə olunmuş kartlara xəbərdarlıq və mənbə əlavə olunur', async () => {
  const D = await mkDevice(browser, srv, fakeSupabase({}));
  const page = D.page;
  await page.setViewportSize({ width: 390, height: 844 });
  // Added earlier, the old way: no warning, no origin; graded since.
  await page.evaluate(() => {
    const now = Date.now();
    items.push({ id: 'tp-1', type: 'fact', text: 'Köhnə', answer: 'Kliffhenqer', note: 'Mənim qeydim', created: now, updated: now,
      srs: { due: now + 86400000, ivl: 1, ease: 2.5, reps: 1, since: now, t: now } });
    changed();
  });
  await page.evaluate(pk => openPack(pk), PACK);
  assert.equal(await page.isVisible('#pick-refresh'), true);
  assert.match(await page.locator('#pick-refresh').innerText(), /\(1\)/);
  await page.click('#pick-refresh');
  await page.waitForFunction(() => !!byId('tp-1').fromPack);
  const it = await page.evaluate(() => byId('tp-1'));
  assert.equal(it.note, 'Mənim qeydim\n⚠ Bağlantı sübut olunmayıb');
  assert.equal(it.fromPack.groupTitle, 'Sual 1 — Kliffhenqer');
  assert.equal(it.text, 'Köhnə');
  assert.equal(it.srs.reps, 1);
  assert.equal(await page.isVisible('#pick-refresh'), false);
  assert.deepEqual(D.errors, []);
});
