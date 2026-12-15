'use strict';
// Critic's finding after stage 4 (VACİB 1): a picture goes only to the GitHub repo of the side
// (account or signed out) whose notes point at it, never to whatever repo is connected now.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startServer, fakeSupabase, user, device: mkDevice, signIn, signOut, addNote, fakeGithub, connectGithub } = require('./helpers');

let browser, srv;
before(async () => { srv = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); srv?.server.close(); });
const device = (supa, opts) => mkDevice(browser, srv, supa, opts);
const ghIdle = page => page.waitForFunction(() => ghState.kind === 'ok' && !syncRunning, null, { timeout: 30000 });

// Two fake repos behind one route: someone/guest-data and someone/acc-data.
function twoRepos() {
  const r = { guest: fakeGithub(), acc: fakeGithub() };
  r.handler = route => {
    const m = new URL(route.request().url()).pathname.match(/^\/repos\/someone\/([^/]+)/);
    const which = m?.[1] === 'acc-data' ? r.acc : r.guest;
    return which.handler(route);
  };
  return r;
}

// A note with a picture, added through the app's own code path (addImage + changed()).
const addPictureNote = (page, text, name) => page.evaluate(async ([text, name]) => {
  const c = document.createElement('canvas'); c.width = c.height = 8;
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg'));
  const path = `images/${name}.jpg`;
  await putImageRec({ path, blob, pending: true, sent: [] });
  const now = Date.now();
  items.push({ id: newId(), type: 'fact', text, answer: '', tags: [], source: '', note: '', link: '', star: false, images: [path], created: now, updated: now });
  changed();
  return path;
}, [text, name]);

const syncAndWait = async page => { await page.evaluate(() => runSync()); await ghIdle(page); };

test('VACİB 1: hesabın şəkli çıxışdan sonra hesabsız tərəfin reposuna yüklənmir (Tənqidçinin img.js)', async () => {
  const supa = fakeSupabase({ users: user('g@example.com', 'gulnar') });
  const repos = twoRepos();
  const D = await device(supa, { github: repos });
  await addNote(D.page, 'Qonaq qeydi');
  await connectGithub(D.page, 'someone/guest-data'); await ghIdle(D.page);
  await D.page.click('#btn-sync-close');
  D.answers = [false, false]; D.answer = false;   // do not move anything
  await signIn(D.page, 'g@example.com');
  // The account has no GitHub: its picture must stay out of any repo.
  await addPictureNote(D.page, 'Hesab qeydi şəkilli', 'hesab-sekli');
  await D.page.waitForTimeout(500);
  D.answers = []; D.answer = true; await signOut(D.page);
  await syncAndWait(D.page);
  await syncAndWait(D.page);
  assert.deepEqual([...repos.guest.files.keys()], [], 'the account picture is not in the signed-out repo');
  assert.ok(!repos.guest.items().some(i => i.text === 'Hesab qeydi şəkilli'));
  // It is still waiting for its own side (the account's Storage), not marked as uploaded.
  const rec = await D.page.evaluate(() => getImageRec('images/hesab-sekli.jpg'));
  assert.deepEqual(rec.sent, []);
  assert.deepEqual(D.errors, []);
});

test('VACİB 1 (əks istiqamət): hesabsız şəkil hesabın reposuna getmir, öz reposuna çatır', async () => {
  const supa = fakeSupabase({ users: user('h@example.com', 'hesab') });
  const repos = twoRepos();
  const D = await device(supa, { github: repos });
  await connectGithub(D.page, 'someone/guest-data'); await ghIdle(D.page);
  await D.page.click('#btn-sync-close');
  // Signed out, offline: the picture cannot go anywhere yet.
  await D.ctx.setOffline(true);
  await addPictureNote(D.page, 'Qonaq şəkilli', 'qonaq-sekli');
  await D.page.waitForTimeout(300);
  await D.ctx.setOffline(false);
  D.answers = [false]; D.answer = false;   // keep the signed-out notes where they are
  await signIn(D.page, 'h@example.com');
  await connectGithub(D.page, 'someone/acc-data'); await ghIdle(D.page);
  await D.page.click('#btn-sync-close');
  await addPictureNote(D.page, 'Hesab şəkilli', 'hesab-sekli');
  await syncAndWait(D.page);
  assert.deepEqual([...repos.acc.files.keys()], ['images/hesab-sekli.jpg'], 'only the account picture in the account repo');
  assert.equal((await D.page.evaluate(() => getImageRec('images/qonaq-sekli.jpg'))).sent.length, 0, 'the guest picture is still waiting');
  D.answers = []; D.answer = true; await signOut(D.page);
  await syncAndWait(D.page);
  assert.deepEqual([...repos.guest.files.keys()], ['images/qonaq-sekli.jpg'], 'the guest picture reached its own repo');
  assert.deepEqual([...repos.acc.files.keys()], ['images/hesab-sekli.jpg']);
  assert.deepEqual(D.errors, []);
});

test('VACİB 1: köhnə versiyadan qalan pending şəkil yalnız ona istinad edən reposa gedir', async () => {
  const supa = fakeSupabase({ users: user('k@example.com', 'kohne') });
  const repos = twoRepos();
  const D = await device(supa, { github: repos });
  // An older version left a picture of a signed-out note with only `pending: true`.
  await D.page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = c.height = 8;
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg'));
    await putImageRec({ path: 'images/kohne.jpg', blob, pending: true });
    await putImageRec({ path: 'images/yetim.jpg', blob, pending: true });   // no note points at it
    const now = Date.now();
    items.push({ id: newId(), type: 'fact', text: 'Köhnə şəkilli', answer: '', tags: [], images: ['images/kohne.jpg'], created: now, updated: now });
    changed();
  });
  D.answers = [false]; D.answer = false;
  await signIn(D.page, 'k@example.com');
  await connectGithub(D.page, 'someone/acc-data'); await ghIdle(D.page);
  await D.page.click('#btn-sync-close');
  await syncAndWait(D.page);
  assert.deepEqual([...repos.acc.files.keys()], [], 'nothing of the signed-out side in the account repo');
  D.answers = []; D.answer = true; await signOut(D.page);
  await connectGithub(D.page, 'someone/guest-data'); await ghIdle(D.page);
  await D.page.click('#btn-sync-close');
  await syncAndWait(D.page);
  assert.deepEqual([...repos.guest.files.keys()], ['images/kohne.jpg'], 'an unknown picture is never uploaded');
  assert.deepEqual(D.errors, []);
});

test('VACİB 1: hesab dəyişəndə köhnə sinxronun faylları yeni tərəfin reposuna getmir', async () => {
  const supa = fakeSupabase({ users: user('s@example.com', 'switch') });
  const repos = twoRepos();
  const D = await device(supa, { github: repos });
  await connectGithub(D.page, 'someone/guest-data'); await ghIdle(D.page);
  await D.page.click('#btn-sync-close');
  D.answers = [false]; D.answer = false;
  await signIn(D.page, 's@example.com');
  await connectGithub(D.page, 'someone/acc-data'); await ghIdle(D.page);
  await D.page.click('#btn-sync-close');
  // Account: two pictures; the first upload is slow, the account signs out meanwhile.
  await addPictureNote(D.page, 'Bir', 'bir');
  await addPictureNote(D.page, 'İki', 'iki');
  let release;
  const gate = new Promise(r => { release = r; });
  await D.page.route('https://api.github.com/repos/someone/acc-data/contents/images/**', async route => { await gate; return repos.handler(route); });
  const run = D.page.evaluate(() => { clearTimeout(syncTimer); return runSync(); });
  await D.page.waitForTimeout(300);
  D.answers = []; D.answer = true; await signOut(D.page);
  release();
  await run;
  await syncAndWait(D.page);
  assert.deepEqual([...repos.guest.files.keys()], [], 'nothing of the account in the signed-out repo');
  assert.ok([...repos.acc.files.keys()].every(p => /bir|iki/.test(p)));
  assert.deepEqual(D.errors, []);
});
