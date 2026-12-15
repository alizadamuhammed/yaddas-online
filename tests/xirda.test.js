'use strict';
// Critic's small findings after stage 4 (XIRDA 4).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startServer, fakeSupabase, user, device: mkDevice, signIn, uidOf, addNote } = require('./helpers');

let browser, srv;
before(async () => { srv = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); srv?.server.close(); });
const device = (supa, opts) => mkDevice(browser, srv, supa, opts);

test('dostun yeni adı pəncərə yenidən açılanda görünür', async () => {
  const supa = fakeSupabase({ users: { ...user('a@example.com', 'aysel'), ...user('b@example.com', 'bahar') } });
  const ua = uidOf(supa, 'a@example.com'), ub = uidOf(supa, 'b@example.com');
  supa.state.friendships.push({ requester: ua, addressee: ub, status: 'accepted', created_at: new Date().toISOString(), accepted_at: new Date().toISOString() });
  const D = await device(supa);
  await signIn(D.page, 'a@example.com');
  await D.page.evaluate(() => openSocial());
  await D.page.waitForFunction(() => document.querySelector('#social-friends .pc-name')?.textContent === 'bahar');
  supa.state.users.get('b@example.com').profile.display_name = 'Bahar Yeni';
  await D.page.click('#social-refresh');
  await D.page.waitForFunction(() => document.querySelector('#social-friends .pc-name')?.textContent === 'Bahar Yeni');
  assert.equal(await D.page.evaluate(() => socialErrorText({ code: '23503', message: 'insert or update on table "friendships" violates foreign key constraint' })),
    'Bu istifadəçi artıq yoxdur (hesabı silinib).');
});

test('başqa açarın uğurlu yazısı qeydlərin yazı xətasını gizlətmir', async () => {
  const supa = fakeSupabase({});
  const D = await device(supa);
  await D.page.evaluate(() => {
    const real = kvPut;
    // The notes cannot be written; everything else can.
    kvPut = (k, v) => (k === STORE_KEY ? Promise.reject(Object.assign(new Error('disk'), { name: 'QuotaExceededError' })) : real(k, v));
  });
  await addNote(D.page, 'Yazılmayan');
  await D.page.waitForFunction(() => !!kvError);
  await D.page.evaluate(() => kvSave('yaddas-online.basqa', { x: 1 }));
  assert.match(await D.page.evaluate(() => kvError || ''), /yaddaşı dolub/);
  assert.equal(await D.page.isVisible('#store-warn'), true);
});

test('görünən ad: ZWNJ hərflər arasında qalır, kənarda və təkrarda atılır; ZWJ atılır', async () => {
  const supa = fakeSupabase({});
  const D = await device(supa);
  const out = await D.page.evaluate(() => [
    cleanDisplayName('\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645'),
    cleanDisplayName('\u200CAli \u200Cb\u200C\u200Cc\u200C'),
    cleanDisplayName('A\u200Db'),
  ].map(s => [...s].map(c => c.charCodeAt(0).toString(16)).join(' ')));
  assert.deepEqual(out, ['645 6cc 200c 62e 648 627 647 645', '41 6c 69 20 62 200c 63', '41 62']);
});
