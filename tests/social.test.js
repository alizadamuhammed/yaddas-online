'use strict';
// Stage 4: friends with online accounts (fake PostgREST in helpers.js, like 004_friends.sql).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startServer, fakeSupabase, user, device: mkDevice, signIn, signOut, uidOf } = require('./helpers');

let browser, srv;
before(async () => { srv = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); srv?.server.close(); });
const device = (supa, opts) => mkDevice(browser, srv, supa, opts);

const menuIds = page => page.evaluate(() => [...document.querySelectorAll('#menu-sheet .menu-item')].filter(b => !b.hidden).map(b => b.id || b.dataset.go || ''));
async function openSocial(page) {
  await page.click('#btn-menu');
  await page.click('#btn-social');
  await page.waitForSelector('#social-dialog[open]');
}
async function search(page, q) {
  await page.fill('#social-q', q);
  await page.waitForFunction(q => document.querySelector('#social-results').dataset.q === q.toLowerCase(), q);
}
const rowNames = (page, box) => page.evaluate(box => [...document.querySelectorAll(box + ' .pc-user')].map(e => e.textContent), box);

test('menyu: hesabsız köhnə "Dostların qeydləri" yerində qalır; hesabla "Dostlar" önə, token üsulu sona keçir', async () => {
  const supa = fakeSupabase({ users: user('a@example.com', 'aysel') });
  const D = await device(supa);
  let ids = await menuIds(D.page);
  assert.ok(!ids.includes('btn-social'));
  assert.ok(ids.indexOf('btn-friends') < ids.indexOf('btn-account-menu'));
  assert.equal(await D.page.textContent('#btn-friends-label'), 'GitHub ilə dostlar (köhnə üsul)');
  await signIn(D.page, 'a@example.com');
  ids = await menuIds(D.page);
  assert.ok(ids.indexOf('btn-social') < ids.indexOf('btn-account-menu'), ids.join(','));
  assert.equal(ids.at(-1), 'btn-friends', ids.join(','));
  assert.equal(await D.page.textContent('#btn-friends-label'), 'GitHub ilə dostlar (köhnə üsul)');
  // The old way still opens from the new window.
  await openSocial(D.page);
  await D.page.click('#social-old');
  await D.page.waitForSelector('#friends-dialog[open]');
  await D.page.click('#friends-close');
  await signOut(D.page);
  ids = await menuIds(D.page);
  assert.ok(!ids.includes('btn-social'));
  assert.ok(ids.indexOf('btn-friends') < ids.indexOf('btn-account-menu'));
  assert.equal(await D.page.textContent('#btn-friends-label'), 'GitHub ilə dostlar (köhnə üsul)');
  assert.deepEqual(D.errors, []);
  await D.ctx.close();
});

test('axtarış, sorğu, qəbul, dostlar siyahısı, dostluğu bitirmək (iki istifadəçi)', async () => {
  const supa = fakeSupabase({ users: { ...user('a@example.com', 'aysel'), ...user('b@example.com', 'bahruz'), ...user('c@example.com', 'bahar') } });
  const A = await device(supa), B = await device(supa);
  const ua = uidOf(supa, 'a@example.com'), ub = uidOf(supa, 'b@example.com');
  await signIn(A.page, 'a@example.com');
  await openSocial(A.page);
  await search(A.page, 'bah');
  assert.deepEqual(await rowNames(A.page, '#social-results'), ['@bahar', '@bahruz']);
  await search(A.page, 'BAHR');
  assert.deepEqual(await rowNames(A.page, '#social-results'), ['@bahruz']);
  await search(A.page, 'ays');   // oneself is never found
  assert.deepEqual(await rowNames(A.page, '#social-results'), []);
  await search(A.page, 'bahr');
  await A.page.click('#social-results button:has-text("Sorğu göndər")');
  await A.page.locator('#social-results', { hasText: 'Sorğu göndərilib' }).waitFor();
  assert.deepEqual(supa.state.friendships.map(f => [f.requester, f.addressee, f.status]), [[ua, ub, 'pending']]);
  assert.deepEqual(await rowNames(A.page, '#social-out'), ['@bahruz']);
  assert.equal(await A.page.isVisible('#social-empty'), true);

  // B: a badge on the menu, the request, accept.
  await signIn(B.page, 'b@example.com');
  await B.page.waitForFunction(() => document.querySelector('#count-social').textContent === '1 sorğu');
  await openSocial(B.page);
  assert.deepEqual(await rowNames(B.page, '#social-in'), ['@aysel']);
  await B.page.click('#social-in button:has-text("Qəbul et")');
  await B.page.locator('#social-friends .pc-user', { hasText: '@aysel' }).waitFor();
  assert.equal(supa.state.friendships[0].status, 'accepted');
  assert.equal(await B.page.isVisible('#social-in-box'), false);
  assert.equal(await B.page.textContent('#count-social'), '');

  // A sees the friend after refreshing; search shows "Dostsunuz".
  await A.page.click('#social-refresh');
  await A.page.locator('#social-friends .pc-user', { hasText: '@bahruz' }).waitFor();
  await search(A.page, 'bahruz');
  await A.page.locator('#social-results', { hasText: 'Dostsunuz' }).waitFor();

  // A ends it (after a confirm).
  await A.page.click('#social-friends button:has-text("Dostluğu bitir")');
  await A.page.locator('#social-empty').waitFor();
  assert.deepEqual(supa.state.friendships, []);
  assert.ok(A.dialogs.some(m => /@bahruz ilə dostluq bitirilsin/.test(m)));
  assert.deepEqual([...A.errors, ...B.errors], []);
  await A.ctx.close(); await B.ctx.close();
});

test('imtina, ləğv, qarşılıqlı sorğu, "_" axtarışda hərfi, 004 yoxdursa aydın xəta', async () => {
  const supa = fakeSupabase({ users: { ...user('a@example.com', 'a_b'), ...user('x@example.com', 'axb'), ...user('b@example.com', 'bahruz') } });
  const A = await device(supa), B = await device(supa);
  await signIn(A.page, 'a@example.com');
  await signIn(B.page, 'b@example.com');
  // "_" is a letter here, not LIKE's any-character.
  await openSocial(B.page);
  await search(B.page, 'a_');
  assert.deepEqual(await rowNames(B.page, '#social-results'), ['@a_b']);
  // B sends, then cancels.
  await B.page.click('#social-results button:has-text("Sorğu göndər")');
  await B.page.locator('#social-out .pc-user').waitFor();
  await B.page.click('#social-out button:has-text("Ləğv et")');
  await B.page.waitForFunction(() => document.querySelector('#social-out-box').hidden);
  assert.deepEqual(supa.state.friendships, []);
  // B sends again; A, not knowing, sends one too from the search: told, and offered to accept.
  await B.page.click('#social-results button:has-text("Sorğu göndər")');
  await B.page.locator('#social-out .pc-user').waitFor();
  await openSocial(A.page);
  await A.page.evaluate(() => { social.rows = []; renderSocial(); });   // A's list is from before B's request
  await search(A.page, 'bahr');
  await A.page.evaluate(() => { social.rows = []; renderSearch(); });
  await A.page.click('#social-results button:has-text("Sorğu göndər")');
  await A.page.locator('#social-msg', { hasText: 'artıq sorğu var' }).waitFor();
  assert.deepEqual(await rowNames(A.page, '#social-in'), ['@bahruz']);
  // A declines.
  await A.page.click('#social-in button:has-text("İmtina")');
  await A.page.waitForFunction(() => document.querySelector('#social-in-box').hidden);
  assert.deepEqual(supa.state.friendships, []);
  // The database has no friends part yet.
  supa.state.noFriendships = true;
  await A.page.click('#social-refresh');
  await A.page.locator('#social-msg', { hasText: '004_friends.sql' }).waitFor();
  // Too many pending requests.
  supa.state.noFriendships = false;
  supa.state.friendLimit = 0;   // any send fails like the 51st
  await search(A.page, 'bahr');
  await A.page.click('#social-results button:has-text("Sorğu göndər")');
  await A.page.locator('#social-msg', { hasText: 'Cavab gözləyən sorğuların çoxdur' }).waitFor();
  assert.deepEqual([...A.errors, ...B.errors], []);
  await A.ctx.close(); await B.ctx.close();
});

test('hesab dəyişəndə dostlar pəncərəsi bağlanır və əvvəlki hesabın siyahısı görünmür', async () => {
  const supa = fakeSupabase({ users: { ...user('a@example.com', 'aysel'), ...user('b@example.com', 'bahruz') } });
  supa.state.friendships.push({ requester: uidOf(supa, 'b@example.com'), addressee: uidOf(supa, 'a@example.com'), status: 'accepted', created_at: '', accepted_at: '' });
  const A = await device(supa);
  await signIn(A.page, 'a@example.com');
  await openSocial(A.page);
  await A.page.locator('#social-friends .pc-user', { hasText: '@bahruz' }).waitFor();
  await A.page.evaluate(() => sb.auth.signOut({ scope: 'local' }));   // e.g. the session ended elsewhere
  await A.page.waitForFunction(() => !document.querySelector('#social-dialog').open);
  assert.equal(await A.page.evaluate(() => social.rows.length), 0);
  assert.equal(await A.page.isVisible('#btn-social'), false);
  await A.ctx.close();
});
