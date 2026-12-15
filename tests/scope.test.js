'use strict';
// Stage 2 fixes: notes in IndexedDB (big lists, full storage), what stays per account,
// account switches in the middle of things, and one GitHub repo for one side only.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startServer, fakeSupabase, user, device: mkDevice, signIn, signOut, addNote, texts, syncNow, pillOk, serverTexts, uidOf, fakeGithub, connectGithub } = require('./helpers');

let browser, srv;
before(async () => { srv = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); srv?.server.close(); });
const device = (supa, opts) => mkDevice(browser, srv, supa, opts);
const idle = page => page.waitForFunction(() => cloudState?.kind === 'ok' && pendingItems().length === 0, null, { timeout: 60000 });

test('5000 qeyd + orijinal tətbiqin 3 MB datası: hamısı serverə gedir, hesabda saxlanır, qonaqda dublikat qalmır', async () => {
  const supa = fakeSupabase({ users: user('big@example.com', 'boyuk') });
  const D = await device(supa);
  const N = 5000;
  // The original app on the same domain already uses ~3 MB of localStorage.
  await D.page.evaluate(() => localStorage.setItem('yaddas.v1', 'x'.repeat(1.5e6)));
  await D.page.evaluate(N => {
    const now = Date.now();
    for (let i = 0; i < N; i++) items.push({ id: newId(), type: 'fact', text: 'ş'.repeat(300) + i, answer: 'cavab', tags: ['tarix'], source: '', note: '', link: '', star: false, images: [], created: now, updated: now + i });
    changed();
  }, N);
  await signIn(D.page, 'big@example.com');
  await idle(D.page);
  assert.ok(D.dialogs.some(m => m.startsWith(`Bu cihazda hesabsız yazılmış ${N} qeyd var.`)), D.dialogs.join('|'));
  assert.equal(supa.state.rows.size, N, 'every note reached the server');
  await D.page.locator('#btn-sync[data-state=ok]').waitFor({ timeout: 30000 });
  assert.equal(await D.page.locator('#store-warn').isHidden(), true);
  const stored = await D.page.evaluate(async () => { await flushSaves(); return (await kvGet(STORE_KEY)).items.length; });
  assert.equal(stored, N, "the account's copy on this device holds them all");
  assert.equal(await D.page.evaluate(() => kvGet('yaddas-online.v1').then(v => v.items.length)), 0, 'no second copy left signed out');
  const lsSize = await D.page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('yaddas-online')).reduce((n, k) => n + localStorage.getItem(k).length, 0));
  assert.ok(lsSize < 20000, 'localStorage keeps only small settings: ' + lsSize);
  // Reload: all there, nothing to send again.
  await D.page.reload();
  await D.page.waitForSelector('body[data-ready]');
  await D.page.waitForFunction(N => live().length === N && cloudState?.kind === 'ok', N, { timeout: 60000 });
  assert.equal(await D.page.evaluate(() => pendingItems().length), 0);
  assert.deepEqual(D.errors, []);
  await D.ctx.close();
});

test('köhnə versiyanın localStorage-dəki qeydləri bir dəfə IndexedDB-yə köçür', async () => {
  const supa = fakeSupabase();
  const D = await device(supa);
  await D.page.evaluate(() => {
    const now = Date.now();
    const old = [1, 2].map(n => ({ id: 'old-' + n, type: 'fact', text: 'Köhnə ' + n, answer: '', tags: [], images: [], created: now, updated: now }));
    localStorage.setItem('yaddas-online.v1', JSON.stringify({ version: 1, items: old }));
  });
  await D.page.reload();
  await D.page.waitForSelector('body[data-ready]');
  assert.deepEqual(await texts(D.page), ['Köhnə 1', 'Köhnə 2']);
  assert.equal(await D.page.evaluate(() => localStorage.getItem('yaddas-online.v1')), null);
  assert.equal(await D.page.evaluate(() => kvGet('yaddas-online.v1').then(v => v.items.length)), 2);
  await D.page.reload();
  await D.page.waitForSelector('body[data-ready]');
  assert.deepEqual(await texts(D.page), ['Köhnə 1', 'Köhnə 2']);
  await D.ctx.close();
});

test('cihaza yazmaq alınmırsa: xəbərdarlıq, "Sinxron ✓" görünmür; yer açılanda "Yenidən yaz" düzəldir', async () => {
  const supa = fakeSupabase({ users: user('q@example.com', 'quota') });
  const D = await device(supa);
  await signIn(D.page, 'q@example.com');
  await pillOk(D.page);
  await D.page.evaluate(() => {
    window.realPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); };
  });
  await addNote(D.page, 'Yazılmayan');
  await D.page.locator('#store-warn:not([hidden])').waitFor();
  assert.match(await D.page.locator('#store-warn').textContent(), /yaddaşı dolub/);
  await idle(D.page);   // the server got it…
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'q@example.com')), ['Yazılmayan']);
  // …but the device did not: the pill must say so.
  assert.equal(await D.page.locator('#btn-sync').getAttribute('data-state'), 'error');
  assert.doesNotMatch(await D.page.locator('#btn-sync').textContent(), /✓/);
  assert.match(await D.page.locator('#btn-sync').getAttribute('title'), /Bu cihaz: Cihazın yaddaşı dolub/);
  await D.page.evaluate(() => { IDBObjectStore.prototype.put = window.realPut; });
  await D.page.click('#store-warn button');
  await D.page.locator('#store-warn').waitFor({ state: 'hidden' });
  assert.equal(await D.page.locator('#btn-sync').getAttribute('data-state'), 'ok');
  assert.deepEqual(await D.page.evaluate(() => kvGet(STORE_KEY).then(v => v.items.map(i => i.text))), ['Yazılmayan']);
  await D.ctx.close();
});

test('pull zamanı hesabdan çıxılsa, gələn sətirlər hesabsız qeydlərə düşmür', async () => {
  const supa = fakeSupabase({ users: user('p@example.com', 'pervin') });
  const uid = uidOf(supa, 'p@example.com');
  // The account already has notes on the server that this device has never seen.
  for (const n of [1, 2, 3]) {
    const now = Date.now();
    supa.state.rows.set(uid + '|r' + n, { owner: uid, id: 'r' + n, type: 'fact', data: { id: 'r' + n, type: 'fact', text: 'Serverdən ' + n, answer: '', tags: [], images: [], created: now, updated: now },
      updated: now, deleted: false, visibility: 'private', server_updated: new Date().toISOString(), server_seq: ++supa.state.seq });
  }
  const D = await device(supa);
  supa.state.pullDelay = 1500;
  await signIn(D.page, 'p@example.com');
  await D.page.waitForFunction(() => cloudState?.kind === 'busy');
  await signOut(D.page);
  await new Promise(r => setTimeout(r, 2000));   // the slow answer arrives after the sign-out
  assert.deepEqual(await texts(D.page), []);
  assert.deepEqual(await D.page.evaluate(() => kvGet('yaddas-online.v1').then(v => v?.items || [])), []);
  supa.state.pullDelay = 0;
  await D.ctx.close();
});

test('hesab dəyişəndə: kitab oxuyucusu bağlanır, saxlanmamış mətn xəbərdarlıqla göstərilir, dostlar və kitab səhifəsi hesaba aiddir', async () => {
  const supa = fakeSupabase({ users: user('r@example.com', 'rena') });
  const D = await device(supa);
  await signIn(D.page, 'r@example.com');
  await pillOk(D.page);
  // A book open in the reader (stands in for a real PDF), and the account's friends.
  await D.page.evaluate(() => {
    const now = Date.now();
    const book = { id: 'bk1', type: 'book', title: 'A-nın kitabı', file: 'books/bk1.pdf', created: now, updated: now };
    items.push(book); changed();
    rd = { book, pdf: null, current: 7 };
    reader.hidden = false;
    friends = [{ name: 'Dost', repo: 'dost/data', token: 'github_pat_dost' }]; saveFriends();
    saveBookPos('bk1', 7);
  });
  await D.page.evaluate(() => openEditor());
  await D.page.fill('#f-text', 'Yarımçıq fikir');
  // The session ends from elsewhere (e.g. another tab signs out).
  await D.page.evaluate(() => sb.auth.signOut({ scope: 'local' }));
  await D.page.locator('#btn-account').waitFor({ state: 'hidden' });
  await D.page.waitForFunction(() => scopeUid === null && itemsLoaded);
  assert.equal(await D.page.evaluate(() => rd), null, 'reader closed');
  assert.equal(await D.page.locator('#reader').isHidden(), true);
  assert.equal(await D.page.locator('#editor').evaluate(d => d.open), false);
  assert.ok(D.dialogs.some(m => m.includes('Yarımçıq fikir')), D.dialogs.join('|'));
  assert.deepEqual(await D.page.evaluate(() => friends), [], "the account's friends are not shown signed out");
  assert.deepEqual(await D.page.evaluate(() => bookPos()), {});
  assert.equal(await D.page.evaluate(() => localStorage.getItem('yaddas-online.friends')), null);
  // The reader's last page was saved in the account it belongs to.
  const uid = uidOf(supa, 'r@example.com');
  const book = await D.page.evaluate(u => kvGet(scopePrefix(u) + 'v1').then(v => v.items.find(i => i.id === 'bk1')), uid);
  assert.equal(book.page, 7);
  // Back in: the friends are there again.
  await signIn(D.page, 'r@example.com');
  await D.page.waitForFunction(() => friends.length === 1);
  await D.ctx.close();
});

test('çıxışda yüklənməmiş şəkil də sayılır', async () => {
  const supa = fakeSupabase({ users: user('f@example.com', 'fidan') });
  supa.state.noBucket = true;   // the picture cannot be uploaded
  const D = await device(supa);
  await signIn(D.page, 'f@example.com');
  await pillOk(D.page);
  const path = await D.page.evaluate(async () => {
    const path = `images/${newId()}.jpg`;
    await putImageRec({ path, blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }), pending: true });
    return path;
  });
  await addNote(D.page, 'Şəkilli', { images: [path] });
  await D.page.locator('#btn-sync[data-state=error]').waitFor();
  assert.equal(await D.page.evaluate(() => pendingItems().length), 0);
  D.answer = false;
  await D.page.click('#btn-account');
  await D.page.click('#acc-signout');
  for (let i = 0; i < 50 && !D.dialogs.length; i++) await new Promise(r => setTimeout(r, 100));
  assert.ok(D.dialogs.some(m => m.startsWith('1 şəkil/fayl hələ hesaba göndərilməyib')), D.dialogs.join('|'));
  assert.equal(await D.page.locator('#btn-account').isVisible(), true);
  await D.ctx.close();
});

test('GitHub bir tərəfə aiddir: hesabsız qeydlərlə birlikdə hesaba keçir, sonra hesabsız rejimdə həmin repo qoşulmur', async () => {
  const supa = fakeSupabase({ users: user('g@example.com', 'gulnar') });
  const gh = fakeGithub();
  const D = await device(supa, { github: gh });
  await addNote(D.page, 'Qonaq qeydi');
  await connectGithub(D.page);
  await D.page.waitForFunction(() => ghState.kind === 'ok');
  await D.page.click('#btn-sync-close');
  assert.deepEqual(gh.items().map(i => i.text), ['Qonaq qeydi']);

  D.answers = [true, true];   // move the notes; take GitHub along
  await signIn(D.page, 'g@example.com');
  await idle(D.page);
  await D.page.waitForFunction(() => ghState.kind === 'ok');
  assert.ok(D.dialogs.some(m => m.startsWith('Hesabsız rejimdə GitHub sinxronu (someone/yaddas-data) qoşulub.')), D.dialogs.join('|'));
  assert.equal(await D.page.evaluate(() => syncCfg?.repo), 'someone/yaddas-data');
  assert.equal(await D.page.evaluate(() => localStorage.getItem('yaddas-online.sync')), null);
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'g@example.com')), ['Qonaq qeydi']);
  await addNote(D.page, 'Hesab qeydi');
  await idle(D.page);
  await D.page.waitForFunction(() => ghState.kind === 'ok' && !syncRunning);

  // Signed out: no GitHub, and nothing of the account's comes back here.
  await signOut(D.page);
  assert.equal(await D.page.evaluate(() => syncCfg), null);
  assert.deepEqual(await texts(D.page), []);
  // The same repo cannot be connected to the signed-out notes now.
  await connectGithub(D.page);
  await D.page.locator('#sync-msg', { hasText: 'başqa hesab üçün qoşulub' }).waitFor();
  assert.equal(await D.page.evaluate(() => syncCfg), null);
  await D.ctx.close();
});

test('GitHub hesabsız rejimdə qalanda köçürülən qeydlər repoda qalır (silinmir), hesabsız tərəfə qayıtmır', async () => {
  const supa = fakeSupabase({ users: user('h@example.com', 'hikmet') });
  const gh = fakeGithub();
  const D = await device(supa, { github: gh });
  await addNote(D.page, 'Köçəcək');
  await connectGithub(D.page);
  await D.page.waitForFunction(() => ghState.kind === 'ok');
  await D.page.click('#btn-sync-close');

  D.answers = [true, false];   // move the notes; GitHub stays signed out
  await signIn(D.page, 'h@example.com');
  await idle(D.page);
  assert.equal(await D.page.evaluate(() => syncCfg), null, 'the account has no GitHub');
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'h@example.com')), ['Köçəcək']);
  await signOut(D.page);
  await D.page.waitForFunction(() => ghState.kind === 'ok' && !syncRunning);
  assert.equal(await D.page.evaluate(() => syncCfg?.repo), 'someone/yaddas-data');
  assert.deepEqual(await texts(D.page), [], 'the moved note is not shown signed out again');
  assert.deepEqual(gh.items().map(i => [i.text, !!i.deleted]), [['Köçəcək', false]], 'nothing deleted in GitHub');
  // A new signed-out note still syncs, and the moved one stays in the repo untouched.
  await addNote(D.page, 'Hesabsız yeni');
  await D.page.evaluate(() => runSync());
  await D.page.waitForFunction(() => ghState.kind === 'ok' && !syncRunning);
  assert.deepEqual(gh.items().filter(i => !i.deleted).map(i => i.text).sort(), ['Hesabsız yeni', 'Köçəcək']);
  assert.deepEqual(await texts(D.page), ['Hesabsız yeni']);
  // Signing in again: only the new note is offered (Cancel), the moved one is in the account.
  D.dialogs.length = 0;
  D.answers = [false];
  await signIn(D.page, 'h@example.com');
  await idle(D.page);
  assert.equal(D.dialogs.length, 1);
  assert.match(D.dialogs[0], /1 qeyd/);
  assert.deepEqual(await texts(D.page), ['Köçəcək']);
  await D.ctx.close();
});
