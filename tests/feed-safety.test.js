'use strict';
// 006_hardening.sql on the client: others' records come as a whitelist (no note, reviews, bookPage...),
// a broken record never empties the feed or my notes, a copy takes known fields only and is private,
// a late answer of an older feed request does not overwrite a newer one, the friends' (GitHub) list too.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startServer, fakeSupabase, user, device: mkDevice, signIn, uidOf, fakeGithub } = require('./helpers');

let browser, srv;
before(async () => { srv = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); srv?.server.close(); });
const device = (supa, opts) => mkDevice(browser, srv, supa, opts);

// A row as it would be stored, written straight into the fake table (like a hand-made REST request
// before 006's type checks, or by an attacker).
function seed(supa, owner, id, data, n, visibility = 'public', type = 'fact') {
  supa.state.rows.set(owner + '|' + id, { owner, id, type, data: { id, type, visibility, ...data }, updated: 1, deleted: false, visibility,
    shared_at: new Date(Date.UTC(2026, 11, 15, 0, 0, n)).toISOString(), server_updated: new Date().toISOString(), server_seq: ++supa.state.seq });
}
const cards = page => page.evaluate(() => [...document.querySelectorAll('#feed-list .feed-card')].map(c => c.textContent));
async function openFeed(page) {
  await page.click('#btn-menu');
  await page.click('#btn-feed');
  await page.waitForSelector('#feed-dialog[open]');
  await page.waitForFunction(() => !feed.loading && $('#feed-msg').textContent !== 'Yüklənir…');
}

test('lent: başqası şəxsi sahələri görmür, səhv qeyd lenti sındırmır, kopya yalnız ağ siyahı və private', async () => {
  const supa = fakeSupabase({ users: { ...user('a@example.com', 'aysel'), ...user('c@example.com', 'cavid') } });
  const ua = uidOf(supa, 'a@example.com');
  seed(supa, ua, 'ok', { text: 'Normal fakt', tags: ['tarix'], note: 'ŞƏXSİ QEYD', comment: 'gizli şərh', bookPage: 42,
    reviews: [{ at: 1 }], srs: { due: 1 }, star: true, learn: true, misses: 3, copiedFrom: { owner: 'x' }, deleted: false }, 1);
  seed(supa, ua, 'bad1', { text: 'Teqi sətir', tags: 'x', images: {} }, 2);
  seed(supa, ua, 'bad2', { qtype: 'xemse', theme: 'Mövzu', rows: [null, { p: 10, q: 'S1', a: 5 }, 'x'], tags: [{ a: 1 }, 'ok'] }, 3, 'public', 'question');
  seed(supa, ua, 'bad3', { text: 42, answer: { x: 1 }, images: ['../../evil', 'images/../x', 7] }, 4);
  seed(supa, ua, 'shared-note', { text: 'Qeydi ilə', note: 'paylaşılan qeyd', shareNote: true }, 5);

  const C = await device(supa);
  await signIn(C.page, 'c@example.com');
  // REST: someone else's items table gives nothing (only the feed RPC does).
  const direct = await C.page.evaluate(async owner => (await sb.from('items').select('data').eq('owner', owner)).data, ua);
  assert.deepEqual(direct, []);
  const page = await C.page.evaluate(() => sb.rpc('feed_page', { p_scope: 'public' }).then(r => r.data));
  const ok = page.find(r => r.id === 'ok').data;
  for (const k of ['note', 'comment', 'bookPage', 'reviews', 'srs', 'star', 'learn', 'misses', 'copiedFrom', 'visibility'])
    assert.equal(k in ok, false, k + ' leaked');

  await openFeed(C.page);
  await C.page.click('[data-fscope=public]');
  await C.page.waitForFunction(() => !feed.loading && document.querySelectorAll('#feed-list .feed-card').length === 5);
  const t = (await cards(C.page)).join('\n');
  assert.match(t, /Normal fakt/);
  assert.match(t, /Teqi sətir/);
  assert.match(t, /S1/);
  assert.match(t, /#ok/);
  assert.match(t, /paylaşılan qeyd/, 'a note shared on purpose is shown');
  assert.doesNotMatch(t, /ŞƏXSİ QEYD|gizli şərh/);
  // search over the cleaned records works too
  await C.page.fill('#feed-q', 'teqi');
  assert.equal((await cards(C.page)).length, 1);
  await C.page.fill('#feed-q', '');

  // Copy the broken one and the one with personal fields.
  for (const text of ['Teqi sətir', 'Normal fakt']) {
    const card = C.page.locator('#feed-list .feed-card', { hasText: text });
    await card.locator('button', { hasText: 'Mənə əlavə et' }).click();
    await card.locator('button', { hasText: '✓ Əlavə olundu' }).waitFor();
  }
  const copies = await C.page.evaluate(() => live().filter(i => i.copiedFrom));
  const bad = copies.find(c => c.text === 'Teqi sətir'), good = copies.find(c => c.text === 'Normal fakt');
  assert.deepEqual(bad.tags, []);
  assert.deepEqual(bad.images, []);
  assert.deepEqual(good.tags, ['tarix']);
  for (const c of copies) {
    assert.equal(c.visibility, 'private');
    assert.ok(Math.abs(c.updated - Date.now()) < 60000, 'updated is now');
    for (const k of ['note', 'comment', 'bookPage', 'reviews', 'srs', 'deleted']) assert.equal(k in c, false, k + ' copied');
    assert.deepEqual(Object.keys(c.copiedFrom).sort(), ['id', 'username']);
  }
  // My own list still draws.
  await C.page.click('#feed-close');
  await C.page.evaluate(() => { state.type = 'fact'; render(); });
  assert.ok((await C.page.textContent('#list')).includes('Teqi sətir'));
  assert.deepEqual(C.errors, []);
});

test('lent: bölmə tez dəyişəndə köhnə cavab yenisini əvəz etmir; "Yenilə" "Yeni"ni silmir; nişan yalnız dostlar', async () => {
  const supa = fakeSupabase({ users: { ...user('a@example.com', 'aysel'), ...user('b@example.com', 'bahruz') } });
  const ua = uidOf(supa, 'a@example.com'), ub = uidOf(supa, 'b@example.com');
  supa.state.friendships.push({ requester: ua, addressee: ub, status: 'accepted', created_at: '2026-12-15T00:00:00Z', accepted_at: '2026-12-15T00:00:00Z' });
  seed(supa, ua, 'f1', { text: 'Dostlara' }, 1, 'friends');
  seed(supa, ua, 'q1', { text: 'Sual', qtype: 'nhn', answer: 'C' }, 2, 'public', 'question');
  const B = await device(supa);
  await signIn(B.page, 'b@example.com');
  await B.page.waitForFunction(() => $('#count-feed').textContent === '2 yeni');
  await openFeed(B.page);
  assert.equal(await B.page.locator('#feed-list .friend-new').count(), 2);
  await B.page.click('#feed-refresh');
  await B.page.waitForFunction(() => !feed.loading);
  assert.equal(await B.page.locator('#feed-list .friend-new').count(), 2, '"Yenilə" keeps the marks');
  // the badge goes out once the friends section was seen
  await B.page.waitForFunction(() => $('#count-feed').textContent === '');
  // Slow server: switch sections and type quickly; the last choice wins.
  supa.state.feedDelay = 400;
  await B.page.click('[data-fscope=public]');
  await B.page.click('[data-ftype2=question]');
  await B.page.waitForTimeout(100);
  await B.page.click('[data-ftype2=fact]');
  await B.page.waitForFunction(() => !feed.loading);
  await B.page.waitForTimeout(500);
  assert.deepEqual(await cards(B.page), [], 'public facts: none (the friends-only fact must not show)');
  assert.match(await B.page.textContent('#feed-msg'), /hamıya açıq/);
  await B.page.click('[data-ftype2=question]');
  await B.page.waitForFunction(() => !feed.loading && document.querySelectorAll('#feed-list .feed-card').length === 1);
  // 006 missing: a clear message
  supa.state.feedDelay = 0;
  supa.state.noFeedRpc = true;
  await B.page.click('#feed-refresh');
  await B.page.waitForFunction(() => /006_hardening/.test($('#feed-msg').textContent));
  assert.deepEqual(B.errors, []);
});

test('köhnə dostlar (GitHub): səhv qeyd siyahını sındırmır, qeyd sahəsi göstərilmir, kopya private və ağ siyahı', async () => {
  const supa = fakeSupabase({ users: {} });
  const gh = fakeGithub();
  gh.data = JSON.stringify({ items: [
    { id: 'g1', type: 'fact', text: 'Dostun faktı', note: 'dostun gizli qeydi', tags: ['a'], created: 5, visibility: 'public', reviews: [1], srs: {}, updated: 9e15 },
    { id: 'g2', type: 'fact', text: 'Səhv teq', tags: 'x', images: { a: 1 }, created: 4 },
    { id: 'g3', type: 'fact', text: { x: 1 }, created: 'dünən' },
    null, 'x', { id: 5, type: 'fact' },
  ] });
  const D = await device(supa, { github: gh });
  const n = await D.page.evaluate(async () => {
    const f = { name: 'Dost', repo: 'dost/yaddas-data', token: 't', seen: 0 };
    friends.push(f);
    friendData.set(f.repo, { items: await loadFriend(f), at: Date.now() });
    renderFriends();
    return document.querySelectorAll('#friends-list .friend-card').length;
  });
  assert.equal(n, 3);
  const t = await D.page.textContent('#friends-list');
  assert.match(t, /Dostun faktı/);
  assert.match(t, /Səhv teq/);
  assert.doesNotMatch(t, /gizli qeydi/);
  await D.page.evaluate(() => friendsDialog.showModal());
  const card = D.page.locator('#friends-list .friend-card', { hasText: 'Dostun faktı' });
  await card.locator('button', { hasText: 'Mənə əlavə et' }).click();
  await card.locator('button', { hasText: '✓ Əlavə olundu' }).waitFor();
  const copy = await D.page.evaluate(() => live().find(i => i.text === 'Dostun faktı'));
  assert.equal(copy.visibility, 'private');
  assert.ok(copy.updated < Date.now() + 1000, 'updated is mine, not 9e15');
  for (const k of ['note', 'reviews', 'srs']) assert.equal(k in copy, false, k + ' copied');
  assert.deepEqual(D.errors, []);
});

test('xəta mətnləri: imtinadan sonra 30 gün, köhnə ad 30 gün, ad dəyişmə limiti', async () => {
  const supa = fakeSupabase({ users: {} });
  const D = await device(supa);
  const t = await D.page.evaluate(() => [
    socialErrorText({ code: 'P0001', message: 'friend request was declined recently', hint: 'friend_declined_cooldown' }),
    profileErrorText({ code: '23505', message: 'username was in use recently', hint: 'username_reserved' }),
    profileErrorText({ code: '23505', message: 'duplicate key value' }),
    profileErrorText({ code: 'P0001', message: 'too many username changes', hint: 'username_change_limit' }),
  ]);
  assert.match(t[0], /30 gün/);
  assert.match(t[1], /yaxınlarda başqasında/);
  assert.match(t[2], /artıq tutulub/);
  assert.match(t[3], /çox dəyişmisiniz/);
  assert.deepEqual(D.errors, []);
});
