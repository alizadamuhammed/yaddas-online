'use strict';
// Stage 5: sharing (visibility), the feed, "➕ Mənə əlavə et". The fake PostgREST in helpers.js
// follows 005_sharing.sql: the column comes from data.visibility, shared_at, RLS for friends/public.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startServer, fakeSupabase, user, device: mkDevice, signIn, signOut, uidOf } = require('./helpers');

let browser, srv;
before(async () => { srv = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); srv?.server.close(); });
const device = (supa, opts) => mkDevice(browser, srv, supa, opts);
const idle = page => page.waitForFunction(() => cloudState?.kind === 'ok' && pendingItems().length === 0
  && filePaths().every(p => cloud.imgs[p]), null, { timeout: 30000 });

// Through the editor, like a user: text, optional picture, "Kim görə bilər".
async function writeNote(page, text, vis, withPicture = false) {
  await page.evaluate(() => openEditor());
  await page.fill('#f-text', text);
  if (withPicture) {
    await page.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = c.height = 8;
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg'));
      const path = 'images/' + newId() + '.jpg';
      await putImageRec({ path, blob, pending: true, sent: [] });
      draftImages.push(path);
    });
  }
  if (vis) await page.selectOption('#form [name=visibility]', vis);
  await page.click('#form button[type=submit]');
}
const feedTexts = page => page.evaluate(() => [...document.querySelectorAll('#feed-list .feed-card .pick-text')].map(e => e.textContent));
async function openFeed(page) {
  await page.click('#btn-menu');
  await page.click('#btn-feed');
  await page.waitForSelector('#feed-dialog[open]');
  await page.waitForFunction(() => !feed.loading && $('#feed-msg').textContent !== 'Yüklənir…');
}
async function chip(page, sel) {
  await page.click(sel);
  await page.waitForFunction(() => !feed.loading);
  await page.waitForTimeout(50);
}

test('paylaşma: dost "Dostlar"ı və "Hamı"nı görür, kənar yalnız "Hamı"nı; Yeni, süzgəc, kopyalama şəkli ilə', async () => {
  const supa = fakeSupabase({ users: { ...user('a@example.com', 'aysel'), ...user('b@example.com', 'bahruz'), ...user('c@example.com', 'cavid') } });
  const ua = uidOf(supa, 'a@example.com'), ub = uidOf(supa, 'b@example.com');
  supa.state.friendships.push({ requester: ua, addressee: ub, status: 'accepted', created_at: '2026-12-15T00:00:00Z', accepted_at: '2026-12-15T00:00:00Z' });

  const A = await device(supa);
  // Signed out: no visibility field, no feed.
  await A.page.evaluate(() => openEditor());
  assert.equal(await A.page.isVisible('#form [name=visibility]'), false, 'no visibility without an account');
  await A.page.click('#btn-cancel');
  assert.equal(await A.page.isHidden('#btn-feed'), true);
  await signIn(A.page, 'a@example.com');
  await A.page.evaluate(() => openEditor());
  assert.equal(await A.page.inputValue('#form [name=visibility]'), 'private', 'private by default');
  await A.page.click('#btn-cancel');
  await writeNote(A.page, 'Gizli fakt');
  await writeNote(A.page, 'Dostlara fakt', 'friends', true);
  await writeNote(A.page, 'Hamıya fakt', 'public');
  await idle(A.page);
  const rows = [...supa.state.rows.values()].filter(r => r.owner === ua);
  const visOfText = t => rows.find(r => r.data.text === t)?.visibility;
  assert.deepEqual([visOfText('Gizli fakt'), visOfText('Dostlara fakt'), visOfText('Hamıya fakt')], ['private', 'friends', 'public']);
  assert.match(await A.page.evaluate(() => renderItem(live().find(i => i.text === 'Dostlara fakt')).textContent), /👥 Dostlar/, 'shared records are marked in my list');

  // B (friend): badge, feed, new marks, author card.
  const B = await device(supa);
  await signIn(B.page, 'b@example.com');
  await B.page.waitForFunction(() => $('#count-feed').textContent === '2 yeni');
  await openFeed(B.page);
  assert.deepEqual((await feedTexts(B.page)).sort(), ['Dostlara fakt', 'Hamıya fakt']);
  assert.equal(await B.page.locator('#feed-list .friend-new').count(), 2, 'both new');
  assert.equal(await B.page.textContent('#feed-list .feed-card .pc-user'), '@aysel');
  await B.page.waitForFunction(() => [...document.querySelectorAll('#feed-list .pick-pics img')].some(i => i.src.startsWith('blob:')));
  // Filters: type and search (in what is loaded).
  await chip(B.page, '[data-ftype2=quote]');
  assert.deepEqual(await feedTexts(B.page), []);
  await chip(B.page, '[data-ftype2=fact]');
  await B.page.fill('#feed-q', 'hamiya');   // folded: "hamıya"
  assert.deepEqual(await feedTexts(B.page), ['Hamıya fakt']);
  await B.page.fill('#feed-q', '');
  await chip(B.page, '[data-fscope=public]');
  assert.deepEqual(await feedTexts(B.page), ['Hamıya fakt']);
  await chip(B.page, '[data-fscope=friends]');
  // Copy the friends-only record with its picture.
  const card = B.page.locator('#feed-list .feed-card', { hasText: 'Dostlara fakt' });
  await card.locator('button', { hasText: 'Mənə əlavə et' }).click();
  await card.locator('button', { hasText: '✓ Əlavə olundu' }).waitFor();
  const copy = await B.page.evaluate(() => live().find(i => i.text === 'Dostlara fakt'));
  assert.equal(copy.copiedFrom.owner, undefined, 'the author is kept by username only (006)');
  assert.equal(copy.copiedFrom.username, 'aysel');
  assert.equal(copy.visibility, 'private', 'a copy is private');
  assert.equal(copy.images.length, 1);
  assert.ok(await B.page.evaluate(p => getImageRec(p).then(r => !!r?.blob), copy.images[0]), 'picture copied to this device');
  await idle(B.page);
  assert.ok(supa.state.files.has(`images/${ub}/${copy.images[0]}`), 'picture copied into my own Storage folder');
  // Seen: no badge; reopened: no "Yeni", the copied one says "Məndə var".
  await B.page.click('#feed-close');
  await B.page.waitForFunction(() => $('#count-feed').textContent === '');
  await openFeed(B.page);
  assert.equal(await B.page.locator('#feed-list .friend-new').count(), 0);
  assert.equal(await B.page.locator('#feed-list button', { hasText: '✓ Məndə var' }).count(), 1);
  await B.page.click('#feed-close');

  // C (not a friend): friends feed empty, public one only.
  const C = await device(supa);
  await signIn(C.page, 'c@example.com');
  await openFeed(C.page);
  assert.deepEqual(await feedTexts(C.page), []);
  assert.match(await C.page.textContent('#feed-msg'), /dostunuz yoxdur/);
  await chip(C.page, '[data-fscope=public]');
  assert.deepEqual(await feedTexts(C.page), ['Hamıya fakt']);
  // Someone else's private picture is not served to C.
  const pic = rows.find(r => r.data.text === 'Dostlara fakt').data.images[0];
  const st = await C.page.evaluate(([p, owner]) => storageFetch('GET', 'authenticated/images/' + cloudPath(p, owner)).then(r => r.status), [pic, ua]);
  assert.notEqual(st, 200, 'a friends-only picture for a stranger');

  // A stops sharing (view window), deletes the public one: B sees nothing more.
  await A.page.evaluate(() => openView(live().find(i => i.text === 'Dostlara fakt')));
  assert.equal(await A.page.inputValue('#view-vis'), 'friends');
  await A.page.selectOption('#view-vis', 'private');
  await A.page.click('#view-close');
  await A.page.evaluate(() => { const it = live().find(i => i.text === 'Hamıya fakt'); for (const k of Object.keys(it)) if (!['id', 'type', 'created'].includes(k)) delete it[k]; Object.assign(it, { deleted: true, updated: Date.now() }); changed(); });
  await idle(A.page);
  await openFeed(B.page);
  assert.deepEqual(await feedTexts(B.page), []);
  // B's copy stays B's.
  assert.ok(await B.page.evaluate(() => live().some(i => i.text === 'Dostlara fakt')));

  // A new share shows up in B's badge.
  await writeNote(A.page, 'Yeni paylaşım', 'friends');
  await idle(A.page);
  await B.page.click('#feed-close');
  await B.page.evaluate(() => updateFeedBadge());
  await B.page.waitForFunction(() => $('#count-feed').textContent === '1 yeni');

  // Sign out: the visibility field and the feed go away.
  await signOut(B.page);
  assert.equal(await B.page.isHidden('#btn-feed'), true);
  await B.page.evaluate(() => openEditor());
  assert.equal(await B.page.isVisible('#form [name=visibility]'), false);
  for (const D of [A, B, C]) assert.deepEqual(D.errors, []);
});

test('paylaşma: sual redaktoru, 005 yoxdursa aydın xəta', async () => {
  const supa = fakeSupabase({ users: user('q@example.com', 'sualci') });
  const D = await device(supa);
  await signIn(D.page, 'q@example.com');
  await D.page.evaluate(() => openQEditor());
  assert.equal(await D.page.isVisible('#q-form [name=visibility]'), true);
  await D.page.fill('#q-form [name=text]', 'Sual mətni');
  await D.page.fill('#q-form [name=answer]', 'Cavab');
  await D.page.selectOption('#q-form [name=visibility]', 'public');
  await D.page.click('#q-form button[type=submit]');
  await D.page.waitForFunction(() => cloudState?.kind === 'ok' && pendingItems().length === 0);
  const row = [...supa.state.rows.values()].find(r => r.type === 'question');
  assert.equal(row.visibility, 'public');
  assert.equal(row.data.visibility, 'public');
  assert.equal(await D.page.evaluate(() => feedErrorText({ code: '42703', message: 'column items.shared_at does not exist' })),
    'Bazada paylaşma hissəsi yoxdur (supabase/005_sharing.sql işlədilməyib).');
  assert.deepEqual(D.errors, []);
});

test('lent: səhifələmə ("Daha çox"), yenilər yuxarıda, təkrar yoxdur', async () => {
  const supa = fakeSupabase({ users: { ...user('p@example.com', 'paylasan'), ...user('r@example.com', 'oxuyan') } });
  const up = uidOf(supa, 'p@example.com');
  for (let n = 1; n <= 35; n++) {
    const id = 'x' + n;
    supa.state.rows.set(up + '|' + id, { owner: up, id, type: 'fact', data: { id, type: 'fact', text: 'Fakt ' + n, visibility: 'public', updated: n }, updated: n,
      deleted: false, visibility: 'public', shared_at: new Date(Date.UTC(2026, 11, 15, 0, 0, n)).toISOString(), server_updated: new Date().toISOString(), server_seq: ++supa.state.seq });
  }
  const D = await device(supa);
  await signIn(D.page, 'r@example.com');
  // The badge counts friends' records only (006): a stranger's public ones do not light it.
  await D.page.waitForFunction(() => cloudState?.kind === 'ok');
  assert.equal(await D.page.textContent('#count-feed'), '');
  await openFeed(D.page);
  await chip(D.page, '[data-fscope=public]');
  let t = await feedTexts(D.page);
  assert.equal(t.length, 30);
  assert.equal(t[0], 'Fakt 35', 'newest first');
  assert.equal(await D.page.isVisible('#feed-more'), true);
  await D.page.click('#feed-more');
  await D.page.waitForFunction(() => document.querySelectorAll('#feed-list .feed-card').length === 35);
  t = await feedTexts(D.page);
  assert.equal(new Set(t).size, 35);
  assert.equal(t.at(-1), 'Fakt 1');
  assert.equal(await D.page.isVisible('#feed-more'), false);
  assert.deepEqual(D.errors, []);
});
