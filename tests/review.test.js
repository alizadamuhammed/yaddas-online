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
    '___ "___" romanı',   // the part in brackets is hidden too
    'Musanın gördüyü ___ özü',
    'Misirdə ___ günəş tanrısıdır, rahiblər onu…',
    '___ ildə Gettisberq',
    '___ və ___',
    'Heç bir uyğunluq yoxdur',
    '___',
  ]);
  // Critic 6: short answers with endings, hyphens, consonant change, numbers and names in longer
  // answers; and fewer needless hides.
  const more = await D.page.evaluate(() => [
    ['Nilin sahili', 'Nil'], ['Ayı gördü', 'Ay'], ['suyu içdi', 'Su'], ['Lirin qızları', 'Lir'], ['Əlinin oğlu', 'Əli'],
    ['Sankt-Peterburqda', 'Peterburq'], ['Peterburqda', 'Sankt-Peterburq'],
    ['Babəyin üsyanı', 'Babək'], ['Qazağın xalçası', 'Qazaq'],
    ['Oğlu Timoti Vea ABŞ', 'Corc Vea'], ['"420" rəqəmi', '"420" mifləri'], ['MILE 419.99 yazılıb', '419.99 mil nişanı'],
    ['Qürur və qərəz romanı', 'Qürur və qərəz'], ['pi 3,14 və 3 alma', '3,14'],
    ['Romantika', 'Roma'], ['Almaniya', 'alma'], ['Leninqrad', 'Lenin'], ['Hardinq', 'Hardi'], ['Bu son kitab', 'Son qiyamət'],
  ].map(([t, a]) => maskAnswer(t, a)));
  assert.deepEqual(more, [
    '___ sahili', '___ gördü', '___ içdi', '___ qızları', '___ oğlu',
    '___', '___',
    '___ üsyanı', '___ xalçası',
    'Oğlu Timoti ___ ABŞ', '"___" rəqəmi', 'MILE ___ yazılıb',
    '___ romanı', 'pi ___ və 3 alma',
    'Romantika', 'Almaniya', 'Leninqrad', 'Hardinq', 'Bu son kitab',
  ]);
  assert.deepEqual(D.errors, []);
});

test('maskAnswer real paket kartlarında: cavab sözü görünmür', async () => {
  const D = await phone();
  const cards = [
    { text: 'İngilis yazıçısı Tomas Hardi (1840–1928) … "Qaranlıq Cud" kəskin tənqid olunduqdan sonra Hardi roman yazmağı buraxıb.', answer: 'Tomas Hardi', hidden: ['Hardi'] },
    { text: 'Tomas Hardinin "Bir cüt mavi göz" romanı 1872–1873-cü illərdə hissə-hissə çap olunub.', answer: '"Bir cüt mavi göz" (Tomas Hardi)', hidden: ['mavi göz', 'Hardinin'] },
    { text: 'Corc Vea Liberiyanın prezidentidir. Oğlu Timoti Vea ABŞ millisində oynayıb.', answer: 'Corc Vea', hidden: ['Vea', 'Corc'] },
    { text: 'Avropada bitən Dictamnus albus isti havada efir yağı buraxır. İngiliscə "burning bush" (yanar kol) adlanır.', answer: 'Dictamnus albus ("yanar kol")', hidden: ['Dictamnus', 'yanar kol'] },
    { text: 'Rahiblər onu Musanın gördüyü yanar kolun özü hesab edirlər.', answer: 'Yanar kol (Müqəddəs Yekaterina monastırı)', hidden: ['yanar kolun'] },
    { text: '2021-ci ildə NASA-nın Marsdakı "Ingenuity" helikopteri, 1969-da Armstronq Aya aparıb.', answer: 'Rayt qardaşlarının təyyarəsinin parçası (Ay, Mars)', hidden: ['Marsdakı', 'Aya'] },
    { text: 'Rəvayətə görə, O. Henri 1910-cu ildə ölüm yatağında "İşığı yandırın" deyib.', answer: 'O. Henrinin son sözləri', hidden: ['Henri'] },
  ];
  const out = await D.page.evaluate(cs => cs.map(c => maskAnswer(c.text, c.answer)), cards);
  cards.forEach((c, i) => {
    for (const h of c.hidden) assert.ok(!out[i].includes(h), `${c.answer}: "${h}" görünür: ${out[i]}`);
    assert.match(out[i], /___/);
  });
  // The rest of the text stays.
  assert.match(out[0], /^İngilis yazıçısı ___ \(1840–1928\)/);
  assert.match(out[4], /Rahiblər onu Musanın gördüyü ___ özü/);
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
