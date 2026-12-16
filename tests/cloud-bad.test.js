'use strict';
// V2 (tenqid-7): a record the server refuses (006: wrong type, too big, quota) is set aside, the rest
// still syncs, and the reason is shown in Azerbaijani; Storage 403 does not stop the notes.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startServer, fakeSupabase, user, device: mkDevice, signIn, addNote, serverTexts, uidOf } = require('./helpers');

let browser, srv;
before(async () => { srv = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); srv?.server.close(); });
const device = (supa, opts) => mkDevice(browser, srv, supa, opts);
const settled = page => page.waitForFunction(() => cloudState && !cloudRunning && cloudState.kind !== 'busy', null, { timeout: 30000 });

test('bulud: pis qeyd ayrılır, qalanları gedir, səbəb Azərbaycanca; düzəldiləndə gedir', async () => {
  const supa = fakeSupabase({ users: user('a@example.com', 'aysel') });
  const ua = uidOf(supa, 'a@example.com');
  const D = await device(supa);
  await signIn(D.page, 'a@example.com');
  await settled(D.page);
  await addNote(D.page, 'Birinci');
  await addNote(D.page, 'Pis qeyd', { note: 7 });
  await addNote(D.page, 'Üçüncü');
  await D.page.evaluate(() => runCloud());
  await settled(D.page);
  assert.deepEqual(serverTexts(supa, ua), ['Birinci', 'Üçüncü'], 'the good ones went');
  const st = await D.page.evaluate(() => cloudState);
  assert.equal(st.kind, 'error');
  assert.match(st.detail, /1 qeyd hesaba göndərilmədi: qeydin sahələrindən biri düzgün deyil \(«Pis qeyd»\)/);
  assert.match(await D.page.getAttribute('#btn-sync', 'title'), /göndərilmədi/);
  // The next run does not send it again (no request with it) and the others keep syncing.
  const before = supa.state.calls.filter(c => c.method === 'POST' && c.path.startsWith('/rest/v1/items')).length;
  await addNote(D.page, 'Dördüncü');
  await D.page.evaluate(() => runCloud());
  await settled(D.page);
  const posts = supa.state.calls.filter(c => c.method === 'POST' && c.path.startsWith('/rest/v1/items')).slice(before);
  assert.equal(posts.length, 1, 'one request, without the bad record');
  assert.ok(serverTexts(supa, ua).includes('Dördüncü'));
  // Fixed: it goes, the warning goes away.
  await D.page.evaluate(() => { const it = live().find(i => i.text === 'Pis qeyd'); it.note = '7'; it.updated = Date.now(); changed(); });
  await D.page.evaluate(() => runCloud());
  await settled(D.page);
  assert.ok(serverTexts(supa, ua).includes('Pis qeyd'));
  assert.equal(await D.page.evaluate(() => cloudState.kind), 'ok');
  // Too big: its own text.
  supa.state.maxText = 100;
  await addNote(D.page, 'x'.repeat(200));
  await D.page.evaluate(() => runCloud());
  await settled(D.page);
  assert.match(await D.page.evaluate(() => cloudState.detail), /çox böyükdür/);
  assert.deepEqual(D.errors, []);
});

test('bulud: qeyd limiti dolanda yeni qeyd gözləyir, köhnələrin dəyişikliyi gedir; Storage 403 qeydləri dayandırmır', async () => {
  const supa = fakeSupabase({ users: user('b@example.com', 'bahruz') });
  const ub = uidOf(supa, 'b@example.com');
  const D = await device(supa);
  await signIn(D.page, 'b@example.com');
  await settled(D.page);
  await addNote(D.page, 'Bir');
  await D.page.evaluate(() => runCloud());
  await settled(D.page);
  supa.state.maxItems = 1;
  await addNote(D.page, 'İki');
  await D.page.evaluate(() => { const it = live().find(i => i.text === 'Bir'); it.text = 'Bir (dəyişib)'; it.updated = Date.now(); changed(); });
  await D.page.evaluate(() => runCloud());
  await settled(D.page);
  assert.deepEqual(serverTexts(supa, ub), ['Bir (dəyişib)']);
  assert.match(await D.page.evaluate(() => cloudState.detail), /qeyd limiti dolub/);
  // Storage refuses files: the notes still go.
  supa.state.maxItems = null;
  supa.state.denyUploads = true;
  await D.page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = c.height = 4;
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg'));
    const path = 'images/' + newId() + '.jpg';
    await putImageRec({ path, blob, pending: true, sent: [] });
    const now = Date.now();
    items.push({ id: newId(), type: 'fact', text: 'Şəkilli', tags: [], images: [path], created: now, updated: now });
    cloud.bad = {};   // as if the quota retry time had passed
    changed();
  });
  await D.page.evaluate(() => runCloud());
  await settled(D.page);
  assert.deepEqual(serverTexts(supa, ub), ['Bir (dəyişib)', 'Şəkilli', 'İki'].sort());
  assert.match(await D.page.evaluate(() => cloudState.detail), /şəkillər\/fayllar hesaba göndərilmədi/);
  assert.deepEqual(D.errors, []);
});
