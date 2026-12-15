'use strict';
// Review: the answer is not given away by the text; the optional "Təkrar sualı" (prompt).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startServer, fakeSupabase, device: mkDevice } = require('./helpers');

let browser, srv;
before(async () => { srv = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); srv?.server.close(); });
async function phone() {
  const D = await mkDevice(browser, srv, fakeSupabase({}));
  await D.page.setViewportSize({ width: 390, height: 844 });
  return D;
}

test('maskAnswer: cavab sözləri (şəkilçi ilə) mətndə ___ olur', async () => {
  const D = await phone();
  const out = await D.page.evaluate(() => [
    maskAnswer('İngilis yazıçısı Tomas Hardi (1840–1928). Hardinin romanları…', 'Tomas Hardi'),
    maskAnswer('Tomas Hardinin "Bir cüt mavi göz" romanı', '"Bir cüt mavi göz" (Tomas Hardi)'),
    maskAnswer('Musanın gördüyü yanar kolun özü', 'Yanar kol (monastır)'),
    maskAnswer('Misirdə Ra günəş tanrısıdır, rahiblər onu…', 'Ra'),
    maskAnswer('1863-cü ildə Gettisberq', '1863'),
    maskAnswer('Kanu və Ətriyyatçı', 'Kanu / "Ətriyyatçı"'),
    maskAnswer('Heç bir uyğunluq yoxdur', 'Osvald'),
    maskAnswer('ŞƏHƏR şəhərdə', 'şəhər'),
  ]);
  assert.deepEqual(out, [
    'İngilis yazıçısı ___ (1840–1928). ___ romanları…',
    'Tomas Hardinin "___" romanı',
    'Musanın gördüyü ___ özü',
    'Misirdə ___ günəş tanrısıdır, rahiblər onu…',
    '___ ildə Gettisberq',
    '___ və ___',
    'Heç bir uyğunluq yoxdur',
    '___',
  ]);
  assert.deepEqual(D.errors, []);
});

test('təkrar sualı: redaktorda yazılır, təkrarda soruşulur, mətn cavabla açılır; sualsız kartda cavab gizlənir', async () => {
  const D = await phone();
  const page = D.page;
  // A fact made in the editor, with a review question.
  await page.evaluate(() => openEditor(null, { type: 'fact' }));
  await page.fill('#form [name=text]', 'Tomas Hardinin "Bir cüt mavi göz" romanında qəhrəman qayadan asılı qalıb.');
  await page.fill('#form [name=answer]', 'Kliffhenqer');
  await page.fill('#form [name=prompt]', 'Hansı termin Hardinin romanından yaranıb?');
  await page.evaluate(() => submitEditor());
  await page.waitForFunction(() => live().some(i => i.answer === 'Kliffhenqer'));
  const rec = await page.evaluate(() => live().find(i => i.answer === 'Kliffhenqer'));
  assert.equal(rec.prompt, 'Hansı termin Hardinin romanından yaranıb?');
  // A fact without one: no "prompt" field is written at all.
  await page.evaluate(() => openEditor(null, { type: 'fact' }));
  await page.fill('#form [name=text]', 'İngilis yazıçısı Tomas Hardi "Qaranlıq Cud"dan sonra yalnız şeir yazıb.');
  await page.fill('#form [name=answer]', 'Tomas Hardi');
  await page.evaluate(() => submitEditor());
  const plain = await page.evaluate(() => live().find(i => i.answer === 'Tomas Hardi'));
  assert.equal('prompt' in plain, false);

  // Editing keeps it, and clearing it clears it.
  await page.evaluate(id => openEditor(byId(id)), rec.id);
  assert.equal(await page.inputValue('#form [name=prompt]'), 'Hansı termin Hardinin romanından yaranıb?');
  await page.evaluate(() => { document.querySelector('#editor').close(); });

  // Review: with the prompt, the text stays hidden until the answer.
  await page.click('.nav-btn[data-type=review]');
  await page.evaluate(id => startReview([byId(id)]), rec.id);
  assert.equal(await page.locator('#review .card-q').innerText(), 'Hansı termin Hardinin romanından yaranıb?');
  assert.equal(await page.locator('#review').innerText().then(t => t.includes('qayadan')), false);
  await page.click('#review .card');
  await page.waitForSelector('#review .card.revealed');
  assert.equal(await page.locator('#review .card-a').innerText(), 'Kliffhenqer');
  assert.match(await page.locator('#review .card-text').innerText(), /qayadan asılı/);
  await page.evaluate(() => endReview());

  // Without a prompt: the text, with the answer hidden; whole after the answer.
  await page.evaluate(id => startReview([byId(id)]), plain.id);
  assert.equal(await page.locator('#review .card-q').innerText(), 'İngilis yazıçısı ___ "Qaranlıq Cud"dan sonra yalnız şeir yazıb.');
  await page.click('#review .card');
  await page.waitForSelector('#review .card.revealed');
  assert.match(await page.locator('#review .card-q').innerText(), /Tomas Hardi "Qaranlıq/);
  await page.evaluate(() => endReview());

  // The setting turns the hiding off.
  await page.evaluate(id => { rvOpts.mask = false; startReview([byId(id)]); }, plain.id);
  assert.match(await page.locator('#review .card-q').innerText(), /Tomas Hardi "Qaranlıq/);
  assert.deepEqual(D.errors, []);
});
