'use strict';
// Critic's findings after stage 3: nothing may be lost or deleted by moving notes, switching
// accounts, a full localStorage or a closing tab.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startServer, fakeSupabase, user, device: mkDevice, signIn, signOut, addNote, texts, serverTexts, uidOf, fakeGithub, connectGithub } = require('./helpers');

let browser, srv;
before(async () => { srv = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); srv?.server.close(); });
const device = (supa, opts) => mkDevice(browser, srv, supa, opts);
const idle = page => page.waitForFunction(() => cloudState?.kind === 'ok' && pendingItems().length === 0, null, { timeout: 60000 });
const ghIdle = page => page.waitForFunction(() => ghState.kind === 'ok' && !syncRunning, null, { timeout: 30000 });

// The original app (github.com/…/yaddas) syncs the same data.json with the same rule:
// merge by id, newer `updated` wins, push the merged list. Its code, reduced to that rule.
const TYPES = ['fact', 'quote', 'question', 'draft', 'book', 'session'];
function mergeItems(local, remote) {
  const map = new Map(local.map(i => [i.id, i]));
  for (const it of remote) {
    if (!it?.id || !TYPES.includes(it.type)) continue;
    const cur = map.get(it.id);
    if (!cur || (it.updated || 0) > (cur.updated || 0)) map.set(it.id, it);
  }
  return [...map.values()];
}
const canon = list => JSON.stringify([...list].sort((a, b) => (a.id < b.id ? -1 : 1)));
function originalAppSync(orig, gh) {
  const remote = gh.items();
  orig.items = mergeItems(orig.items, remote);
  if (canon(orig.items) !== canon(remote)) { gh.data = JSON.stringify({ version: 1, items: orig.items }); gh.sha = 'orig' + Date.now(); }
}
const liveTexts = list => list.filter(i => !i.deleted).map(i => i.text).sort();

test('KRİTİK: iki cihaz + orijinal tətbiq eyni repoda; köçürmə və "Xeyr" heç bir qeydi silmir', async () => {
  const supa = fakeSupabase({ users: user('a@example.com', 'aaa') });
  const gh = fakeGithub();
  // The user's real notes, written in the original app.
  const now = Date.now() - 1e6;
  const orig = { items: [1, 2, 3].map(n => ({ id: 'orig-' + n, type: 'fact', text: 'Orijinal ' + n, answer: '', tags: [], images: [], created: now, updated: now + n })) };
  originalAppSync(orig, gh);

  const P = await device(supa, { github: gh });   // PC
  await addNote(P.page, 'Vacib qeyd');
  await connectGithub(P.page); await ghIdle(P.page); await P.page.click('#btn-sync-close');
  const M = await device(supa, { github: gh });   // phone, same repo, signed out
  await connectGithub(M.page); await ghIdle(M.page); await M.page.click('#btn-sync-close');
  assert.deepEqual(await texts(M.page), ['Orijinal 1', 'Orijinal 2', 'Orijinal 3', 'Vacib qeyd']);

  // PC: sign in, move everything, GitHub goes with the account.
  P.answers = [true, true];
  await signIn(P.page, 'a@example.com'); await idle(P.page); await ghIdle(P.page);
  assert.equal(await P.page.evaluate(() => syncCfg?.repo), 'someone/yaddas-data');
  // Phone: sign in, move everything, GitHub stays signed out ("Xeyr").
  M.answers = [true, false];
  await signIn(M.page, 'a@example.com'); await idle(M.page);
  await signOut(M.page); await M.page.evaluate(() => runSync()); await ghIdle(M.page);
  assert.deepEqual(await texts(M.page), [], 'the moved notes are not shown signed out');
  // Everyone syncs a few times.
  for (let k = 0; k < 2; k++) {
    await P.page.evaluate(() => runSync()); await ghIdle(P.page);
    await P.page.evaluate(() => runCloud()); await idle(P.page);
    await M.page.evaluate(() => runSync()); await ghIdle(M.page);
    originalAppSync(orig, gh);
  }
  const all = ['Orijinal 1', 'Orijinal 2', 'Orijinal 3', 'Vacib qeyd'];
  assert.ok(gh.items().every(i => !i.deleted), 'no deletion mark in GitHub: ' + JSON.stringify(gh.items().filter(i => i.deleted)));
  assert.deepEqual(liveTexts(gh.items()), all);
  assert.deepEqual(liveTexts(orig.items), all, 'the original app keeps every note');
  assert.deepEqual(await texts(P.page), all, 'PC account');
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'a@example.com')), all, 'server');
  assert.ok([...supa.state.rows.values()].every(r => !r.deleted));
  // The phone signs in again: the account has everything, nothing is offered twice.
  M.dialogs.length = 0;
  await signIn(M.page, 'a@example.com'); await idle(M.page);
  assert.deepEqual(M.dialogs, []);
  assert.deepEqual(await texts(M.page), all);
  // A note deleted by hand does reach GitHub (as in the original app).
  await P.page.evaluate(() => { const it = items.find(i => i.text === 'Orijinal 2'); touch(it, { deleted: true }); changed(); });
  await P.page.evaluate(() => runSync()); await ghIdle(P.page);
  originalAppSync(orig, gh);
  assert.deepEqual(liveTexts(orig.items), ['Orijinal 1', 'Orijinal 3', 'Vacib qeyd']);
  assert.deepEqual([...P.errors, ...M.errors], []);
  await P.ctx.close(); await M.ctx.close();
});

test('VACİB: açılışda, qeydlər oxunana qədər yazılan qeyd itmir (və boş siyahı köhnələri silmir)', async () => {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  let page = await ctx.newPage();
  await page.goto(srv.base); await page.waitForSelector('body[data-ready]');
  for (const t of ['Bir', 'İki', 'Üç']) await addNote(page, t);
  await page.evaluate(() => flushSaves());
  // Next start: the notes are read only after 800 ms; a note is written meanwhile.
  await page.route('**/main.js', async route => {
    const res = await route.fetch();
    await route.fulfill({ response: res, body: (await res.text()).replace('\nstartData();', '\nsetTimeout(startData, 800);') });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert.equal(await page.evaluate(() => itemsLoaded), false);
  await addNote(page, 'Açılışda yazılan');
  await page.waitForSelector('body[data-ready]');
  assert.deepEqual(await texts(page), ['Açılışda yazılan', 'Bir', 'Üç', 'İki']);
  await page.evaluate(() => flushSaves());
  await page.unroute('**/main.js');
  await page.reload(); await page.waitForSelector('body[data-ready]');
  assert.deepEqual(await texts(page), ['Açılışda yazılan', 'Bir', 'Üç', 'İki'], 'saved too');
  await ctx.close();
});

test('VACİB: hesab dəyişərkən (qeydlər oxunanda) yazılan qeyd yeni tərəfdə qalır', async () => {
  const supa = fakeSupabase({ users: user('a@example.com', 'aaa') });
  const D = await device(supa);
  await signIn(D.page, 'a@example.com');
  await addNote(D.page, 'A-nın qeydi');
  await idle(D.page);
  await D.page.evaluate(() => { const real = kvGet; window.kvGet = async k => { await new Promise(r => setTimeout(r, 800)); return real(k); }; });
  await D.page.evaluate(() => { document.querySelector('#btn-account').click(); document.querySelector('#acc-signout').click(); });
  await D.page.waitForFunction(() => !itemsLoaded);
  await addNote(D.page, 'Keçiddə yazılan');
  await D.page.waitForFunction(() => itemsLoaded && scopeUid === null);
  assert.deepEqual(await texts(D.page), ['Keçiddə yazılan']);
  await D.page.evaluate(() => flushSaves());
  const stored = await D.page.evaluate(() => kvGet('yaddas-online.v1').then(v => v.items.map(i => i.text)));
  assert.deepEqual(stored, ['Keçiddə yazılan']);
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'a@example.com')), ['A-nın qeydi'], 'the account did not get it');
  await D.ctx.close();
});

// The original app fills localStorage on the same domain (5.6 MB seen).
const fillLocalStorage = page => page.evaluate(() => {
  let chunk = 'ş'.repeat(1e5), i = 0;
  for (;;) {
    try { localStorage.setItem('yaddas.big' + i++, chunk); } catch { if (chunk.length < 50) break; chunk = chunk.slice(0, chunk.length / 2); }
  }
});

test('VACİB: localStorage dolu olanda sessiya və hesab IndexedDB-də qalır; ayar xətası gizlənmir', async () => {
  const supa = fakeSupabase({ users: user('a@example.com', 'aaa') });
  const D = await device(supa);
  await fillLocalStorage(D.page);
  await signIn(D.page, 'a@example.com');
  await addNote(D.page, 'Dolu yaddaşda');
  await idle(D.page);
  const uid = uidOf(supa, 'a@example.com');
  // A setting that could not be saved stays shown, even after the notes are saved fine.
  assert.equal(await D.page.evaluate(() => lsSet('yaddas-online.test', 'x'.repeat(1e5))), false);
  await addNote(D.page, 'Sonra');
  await D.page.evaluate(() => flushSaves());
  assert.match(await D.page.evaluate(() => storeError) || '', /ayarlar/);
  assert.equal(await D.page.isVisible('#store-warn'), true);
  // Reload: still signed in, the account's notes on screen.
  await D.page.reload(); await D.page.waitForSelector('body[data-ready]');
  await D.page.locator('#btn-account').waitFor({ state: 'visible' });
  assert.equal(await D.page.evaluate(() => scopeUid), uid);
  assert.deepEqual(await texts(D.page), ['Dolu yaddaşda', 'Sonra']);
  await D.ctx.close();
});

test('VACİB: localStorage-dən köçürmə yarıda qalıbsa, qalan qeydlər də oxunur', async () => {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.goto(srv.base); await page.waitForSelector('body[data-ready]');
  await addNote(page, 'IndexedDB-də');
  await page.evaluate(() => flushSaves());
  // An older version's list is still in localStorage, and moving it fails (disk full).
  await page.evaluate(() => {
    const now = Date.now();
    localStorage.setItem('yaddas-online.v1', JSON.stringify({ version: 1, items: [{ id: 'old-1', type: 'fact', text: 'localStorage-də', tags: [], images: [], created: now, updated: now }] }));
  });
  await page.addInitScript(() => {
    let fail = 1;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...a) {
      if (fail-- > 0) throw new DOMException('full', 'QuotaExceededError');
      return put.apply(this, a);
    };
  });
  await page.reload(); await page.waitForSelector('body[data-ready]');
  assert.deepEqual(await texts(page), ['IndexedDB-də', 'localStorage-də']);
  await ctx.close();
});

test('XIRDA: dəyişiklikdən dərhal sonra bağlanan vərəqə (5000 qeyd) dəyişikliyi itirmir', async () => {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  let page = await ctx.newPage();
  await page.goto(srv.base); await page.waitForSelector('body[data-ready]');
  await page.evaluate(() => {
    const now = Date.now();
    for (let i = 0; i < 5000; i++) items.push({ id: 'n' + i, type: 'fact', text: 'ş'.repeat(300) + i, answer: '', tags: [], images: [], created: now, updated: now });
    changed();
    return flushSaves();
  });
  // The browser kills the tab before the queued write ends (here Chromium always finished it,
  // so the write is made to hang: the worst case).
  await page.evaluate(() => { window.kvPut = () => new Promise(() => {}); });
  await page.evaluate(() => { touch(items[0], { text: 'C1' }); changed(); touch(items[1], { text: 'C2' }); changed(); });
  await page.close({ runBeforeUnload: true });
  page = await ctx.newPage();
  await page.goto(srv.base); await page.waitForSelector('body[data-ready]');
  assert.deepEqual(await page.evaluate(() => [items.some(i => i.text === 'C1'), items.some(i => i.text === 'C2'), items.length]), [true, true, 5000]);
  await page.evaluate(() => flushSaves());
  assert.equal(await page.evaluate(() => localStorage.getItem('yaddas-online.v1.recent')), null, 'merged and cleaned up');
  await ctx.close();
});

test('XIRDA: köhnə versiyanın moved-to/.asked açarları: köçürülmüş qeydlər yenidən təklif olunmur', async () => {
  const supa = fakeSupabase({ users: user('a@example.com', 'aaa') });
  const D = await device(supa);
  await addNote(D.page, 'Köhnə qeyd');
  await D.page.evaluate(() => { localStorage.setItem('yaddas-online.moved-to', 'someone'); localStorage.setItem('yaddas-online.u.someone.asked', '1'); });
  await signIn(D.page, 'a@example.com');
  await D.page.waitForTimeout(500);
  assert.deepEqual(D.dialogs, []);
  assert.deepEqual(await D.page.evaluate(() => Object.keys(localStorage).filter(k => /moved-to|asked/.test(k))), []);
  assert.ok(+(await D.page.evaluate(() => localStorage.getItem('yaddas-online.guest-offered'))) > 0);
  // The button still moves them by hand.
  await D.page.click('#btn-account');
  await D.page.locator('#acc-move', { hasText: '(1)' }).waitFor();
  await D.ctx.close();
});

test('XIRDA: görünən addakı görünməz simvollar (U+200B və s.) atılır', async () => {
  const supa = fakeSupabase({ users: user('a@example.com', 'aaa') });
  const D = await device(supa);
  await signIn(D.page, 'a@example.com');
  await D.page.click('#btn-account');
  if (!(await D.page.locator('#acc-edit').evaluate(d => d.open))) await D.page.click('#acc-edit summary');
  await D.page.fill('#acc-display', 'Ay​sel⁠ ‮M﻿');
  await D.page.click('#acc-save-profile');
  await D.page.waitForFunction(() => account.profile?.display_name === 'Aysel M');
  const patch = supa.state.calls.filter(c => c.method === 'PATCH' && c.path.startsWith('/rest/v1/profiles')).pop();
  assert.equal(patch.body.display_name, 'Aysel M');
  await D.ctx.close();
});
