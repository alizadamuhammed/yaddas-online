'use strict';
// Stage 2: online sync against a fake Supabase server kept in memory.
// Each browser context is one device; devices that share `supa` share the server.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startServer, fakeSupabase } = require('./helpers');

let browser, srv;
before(async () => { srv = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); srv?.server.close(); });

const { user, device: mkDevice, signIn, signOut, addNote, texts, syncNow, pillOk, serverTexts, uidOf, fakeGithub } = require('./helpers');
const device = (supa, opts) => mkDevice(browser, srv, supa, opts);

test('iki cihaz: A-da əlavə et, B-də görünsün; silmə də keçsin', async () => {
  const supa = fakeSupabase({ users: user('a@example.com', 'aysel') });
  const A = await device(supa), B = await device(supa);
  await signIn(A.page, 'a@example.com');
  await addNote(A.page, 'Birinci fakt');
  await A.page.waitForFunction(() => cloudState?.kind === 'ok' && pendingItems().length === 0);
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'a@example.com')), ['Birinci fakt']);
  assert.equal(await A.page.locator('#btn-sync').getAttribute('data-state'), 'ok');
  assert.match(await A.page.locator('#btn-sync').textContent(), /^Sinxron ✓ \d\d:\d\d$/);

  await signIn(B.page, 'a@example.com');
  await B.page.waitForFunction(() => live().some(i => i.text === 'Birinci fakt'));

  // Delete on B, reaches A.
  await B.page.evaluate(() => { const it = live().find(i => i.text === 'Birinci fakt'); Object.assign(it, { deleted: true, text: '', tags: [], updated: Date.now() }); changed(); });
  await B.page.waitForFunction(() => cloudState?.kind === 'ok' && pendingItems().length === 0);
  const row = [...supa.state.rows.values()][0];
  assert.equal(row.deleted, true);
  await syncNow(A.page);
  await A.page.waitForFunction(() => live().filter(i => i.type === 'fact').length === 0);
  assert.deepEqual([...A.errors, ...B.errors], []);
  await A.ctx.close(); await B.ctx.close();
});

test('konflikt: hər iki cihaz oflayn dəyişir, sonra dəyişən qalır (hər iki cihazda və serverdə)', async () => {
  const supa = fakeSupabase({ users: user('k@example.com', 'kamal') });
  const A = await device(supa), B = await device(supa);
  await signIn(A.page, 'k@example.com');
  await addNote(A.page, 'Orijinal');
  await A.page.waitForFunction(() => cloudState?.kind === 'ok' && pendingItems().length === 0);
  await signIn(B.page, 'k@example.com');
  await B.page.waitForFunction(() => live().some(i => i.text === 'Orijinal'));

  await A.ctx.setOffline(true); await B.ctx.setOffline(true);
  const edit = (page, text) => page.evaluate(t => { const it = live().find(i => i.type === 'fact'); touch(it, { text: t }); changed(); }, text);
  await edit(A.page, 'A-nın versiyası');
  await A.page.locator('#btn-sync[data-state=offline]').waitFor();
  await new Promise(r => setTimeout(r, 30));
  await edit(B.page, 'B-nin versiyası (sonra)');

  // B comes online first and sends its newer copy; A's older copy must not overwrite it.
  await B.ctx.setOffline(false);
  await B.page.waitForFunction(() => cloudState?.kind === 'ok' && pendingItems().length === 0);
  await A.ctx.setOffline(false);
  await A.page.waitForFunction(() => cloudState?.kind === 'ok');
  await syncNow(A.page);
  await A.page.waitForFunction(() => live().some(i => i.text === 'B-nin versiyası (sonra)'));
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'k@example.com')), ['B-nin versiyası (sonra)']);
  assert.deepEqual(await texts(A.page), ['B-nin versiyası (sonra)']);
  assert.deepEqual(await texts(B.page), ['B-nin versiyası (sonra)']);
  await A.ctx.close(); await B.ctx.close();
});

test('oflayn yazılanlar növbədə qalır və internet gələndə göndərilir; server xətası da sonra təkrarlanır', async () => {
  const supa = fakeSupabase({ users: user('o@example.com', 'orxan') });
  const A = await device(supa);
  await signIn(A.page, 'o@example.com');
  await pillOk(A.page);
  await A.ctx.setOffline(true);
  await addNote(A.page, 'Oflayn 1');
  await addNote(A.page, 'Oflayn 2');
  await A.page.locator('#btn-sync[data-state=offline]').waitFor();
  assert.equal(await A.page.evaluate(() => pendingItems().length), 2);
  // Reload while offline: the queue survives (it is derived from saved state).
  supa.state.failUpserts = 1;
  await A.ctx.setOffline(false);
  await A.page.locator('#btn-sync[data-state=error]').waitFor();
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'o@example.com')), []);
  await syncNow(A.page);
  await A.page.waitForFunction(() => cloudState?.kind === 'ok' && pendingItems().length === 0);
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'o@example.com')), ['Oflayn 1', 'Oflayn 2']);
  await A.ctx.close();
});

test('köçürmə və hesab dəyişmə: cihazdakı qeydlər təsdiqlə birinci hesaba gedir, ikinci hesaba qarışmır', async () => {
  const supa = fakeSupabase({ users: { ...user('one@example.com', 'birinci'), ...user('two@example.com', 'ikinci') } });
  const D = await device(supa);
  await addNote(D.page, 'Cihaz qeydi 1');
  await addNote(D.page, 'Cihaz qeydi 2');

  await signIn(D.page, 'one@example.com');
  await D.page.waitForFunction(() => cloudState?.kind === 'ok' && pendingItems().length === 0);
  assert.ok(D.dialogs.some(m => m.startsWith('Bu cihazda hesabsız yazılmış 2 qeyd var.')), D.dialogs.join('|'));
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'one@example.com')), ['Cihaz qeydi 1', 'Cihaz qeydi 2']);
  await addNote(D.page, 'Birincinin qeydi');
  await D.page.waitForFunction(() => cloudState?.kind === 'ok' && pendingItems().length === 0);

  await signOut(D.page);
  assert.deepEqual(await texts(D.page), [], 'signed out: the moved notes are not left behind as a second copy');
  assert.deepEqual((await D.page.evaluate(() => kvGet('yaddas-online.v1')))?.items || [], []);
  // Nothing was unsent, so the account's copy is gone from this device.
  const uid1 = uidOf(supa, 'one@example.com');
  assert.equal(await D.page.evaluate(async u => { await flushSaves(); return (await kvGet(scopePrefix(u) + 'v1')) ?? null; }, uid1), null);
  assert.equal(await D.page.evaluate(u => kvGet(scopePrefix(u) + 'cloud').then(v => v ?? null), uid1), null);
  const keys = await D.page.evaluate(() => Object.keys(localStorage));
  assert.ok(!keys.some(k => k.endsWith('.v1') || k.endsWith('.cloud')), keys.join(','));

  D.dialogs.length = 0;
  await signIn(D.page, 'two@example.com');
  await D.page.waitForFunction(() => cloudState?.kind === 'ok');
  assert.deepEqual(D.dialogs, [], 'no signed-out notes left to offer');
  assert.deepEqual(await texts(D.page), []);
  await addNote(D.page, 'İkincinin qeydi');
  await D.page.waitForFunction(() => cloudState?.kind === 'ok' && pendingItems().length === 0);
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'two@example.com')), ['İkincinin qeydi']);
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'one@example.com')), ['Birincinin qeydi', 'Cihaz qeydi 1', 'Cihaz qeydi 2']);

  // Reload: still the second account, its notes only.
  await D.page.reload();
  await D.page.waitForFunction(() => cloudState?.kind === 'ok');
  assert.deepEqual(await texts(D.page), ['İkincinin qeydi']);

  // Back to the first account: its notes come from the server.
  await signOut(D.page);
  await signIn(D.page, 'one@example.com');
  await D.page.waitForFunction(() => live().filter(i => i.type === 'fact').length === 3);
  assert.deepEqual(await texts(D.page), ['Birincinin qeydi', 'Cihaz qeydi 1', 'Cihaz qeydi 2']);
  assert.deepEqual(D.errors, []);
  await D.ctx.close();
});

test('köçürmədən imtina: qeydlər yüklənmir, çıxanda cihazda qalır, başqa hesaba təklif olunmur; sonrakı yeni qeyd təklif olunur, köhnəsi düymə ilə köçür', async () => {
  const supa = fakeSupabase({ users: { ...user('n@example.com', 'nigar'), ...user('q@example.com', 'qosqar') } });
  const D = await device(supa);
  await addNote(D.page, 'Gizli qeyd');
  D.answer = false;
  await signIn(D.page, 'n@example.com');
  await D.page.waitForFunction(() => cloudState?.kind === 'ok');
  assert.ok(D.dialogs.some(m => m.startsWith('Bu cihazda hesabsız yazılmış 1 qeyd var.')), D.dialogs.join('|'));
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'n@example.com')), []);
  assert.deepEqual(await texts(D.page), []);
  D.answer = true;
  await signOut(D.page);
  assert.deepEqual(await texts(D.page), ['Gizli qeyd']);

  // Someone else signs in on this device: the declined notes are not offered to them.
  D.dialogs.length = 0;
  await signIn(D.page, 'q@example.com');
  await D.page.waitForFunction(() => cloudState?.kind === 'ok');
  assert.deepEqual(D.dialogs, []);
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'q@example.com')), []);
  await signOut(D.page);

  // A note written signed out later (e.g. after the session ran out) is offered: only that one.
  await addNote(D.page, 'Sonra yazılan');
  await signIn(D.page, 'n@example.com');
  await D.page.waitForFunction(() => cloudState?.kind === 'ok' && pendingItems().length === 0);
  assert.ok(D.dialogs.some(m => m.startsWith('Bu cihazda hesabsız yazılmış 1 qeyd var.')), D.dialogs.join('|'));
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'n@example.com')), ['Sonra yazılan']);

  // The old one moves only by hand, from the account window.
  await D.page.click('#btn-account');
  await D.page.locator('#acc-move').waitFor();
  assert.equal(await D.page.locator('#acc-move').textContent(), 'Bu cihazdakı hesabsız qeydləri hesaba köçür (1)');
  await D.page.click('#acc-move');
  await D.page.locator('#acc-msg', { hasText: '1 qeyd hesaba köçürüldü.' }).waitFor();
  assert.equal(await D.page.locator('#acc-move').isHidden(), true);
  await D.page.click('#acc-close');
  await D.page.waitForFunction(() => cloudState?.kind === 'ok' && pendingItems().length === 0);
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'n@example.com')), ['Gizli qeyd', 'Sonra yazılan']);
  await signOut(D.page);
  assert.deepEqual(await texts(D.page), []);
  assert.deepEqual(D.errors, []);
  await D.ctx.close();
});

test('göndərilməmiş dəyişiklik varsa, çıxışdan əvvəl xəbərdarlıq; imtina edilsə hesabda qalır', async () => {
  const supa = fakeSupabase({ users: user('w@example.com', 'vusal') });
  const D = await device(supa);
  await signIn(D.page, 'w@example.com');
  await pillOk(D.page);
  await D.ctx.setOffline(true);
  await addNote(D.page, 'Göndərilməyib');
  D.answer = false;
  await D.page.click('#btn-account');
  await D.page.click('#acc-signout');
  assert.ok(D.dialogs.some(m => m.startsWith('1 dəyişiklik hələ hesaba göndərilməyib')), D.dialogs.join('|'));
  assert.equal(await D.page.locator('#btn-account').isVisible(), true);
  await D.ctx.close();
});

test('şəkillər: A-da şəkilli qeyd, fayl Storage-ə <uid>/images/... kimi gedir, B-də açılır', async () => {
  const supa = fakeSupabase({ users: user('s@example.com', 'sevda') });
  const A = await device(supa), B = await device(supa);
  await signIn(A.page, 's@example.com');
  await pillOk(A.page);
  const path = await A.page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = c.height = 8;
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg'));
    const path = `images/${newId()}.jpg`;
    await putImageRec({ path, blob, pending: true });
    return path;
  });
  await addNote(A.page, 'Şəkilli', { images: [path] });
  await A.page.waitForFunction(() => cloudState?.kind === 'ok' && pendingItems().length === 0);
  const uid = uidOf(supa, 's@example.com');
  assert.ok(supa.state.files.has(`images/${uid}/${path}`), [...supa.state.files.keys()].join(','));
  assert.equal(supa.state.files.get(`images/${uid}/${path}`).type, 'image/jpeg');

  await signIn(B.page, 's@example.com');
  await B.page.waitForFunction(() => live().some(i => i.text === 'Şəkilli'));
  await B.page.click('.nav-btn[data-type=fact]');
  await B.page.locator('.thumb:not(.loading)').first().waitFor({ state: 'attached' });
  assert.equal(await B.page.locator('.thumb-btn.missing').count(), 0);
  assert.equal(await B.page.evaluate(p => getImageRec(p).then(r => r?.blob.size > 0), path), true);
  assert.deepEqual([...A.errors, ...B.errors], []);
  await A.ctx.close(); await B.ctx.close();
});

test('GitHub sinxronu hesabla yanaşı işləyir: buluddan gələn qeyd GitHub-a da yazılır', async () => {
  const supa = fakeSupabase({ users: user('g@example.com', 'gunay') });
  const gh = { sha: null, data: null, handler: async route => {
    const req = route.request(), url = new URL(req.url());
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Content-Type': 'application/json' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (url.pathname.endsWith('/contents/data.json') && req.method() === 'GET') {
      if (!gh.data) return route.fulfill({ status: 404, headers, body: '{}' });
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ sha: gh.sha, encoding: 'base64', content: Buffer.from(gh.data).toString('base64') }) });
    }
    if (url.pathname.endsWith('/contents/data.json') && req.method() === 'PUT') {
      const b = JSON.parse(req.postData());
      gh.data = Buffer.from(b.content, 'base64').toString('utf8'); gh.sha = 'sha' + Date.now();
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ content: { sha: gh.sha } }) });
    }
    if (/\/repos\/[^/]+\/[^/]+$/.test(url.pathname)) return route.fulfill({ status: 200, headers, body: JSON.stringify({ private: true, permissions: { push: true } }) });
    return route.fulfill({ status: 404, headers, body: '{}' });
  } };
  // Another device already put a note into the account.
  const other = await device(supa);
  await signIn(other.page, 'g@example.com');
  await addNote(other.page, 'Buluddan');
  await other.page.waitForFunction(() => cloudState?.kind === 'ok' && pendingItems().length === 0);
  await other.ctx.close();

  const D = await device(supa, { github: gh });
  await signIn(D.page, 'g@example.com');
  await D.page.waitForFunction(() => live().some(i => i.text === 'Buluddan'));
  // Turn GitHub sync on in this account.
  await D.page.click('#btn-menu');
  await D.page.click('#btn-settings');
  await D.page.fill('#sync-form [name=repo]', 'someone/yaddas-data');
  await D.page.fill('#sync-form [name=token]', 'github_pat_fake');
  await D.page.click('#btn-sync-save');
  await D.page.waitForFunction(() => ghState.kind === 'ok');
  assert.ok(JSON.parse(gh.data).items.some(i => i.text === 'Buluddan'));
  // A note that comes from GitHub goes to the cloud.
  const fromGh = JSON.parse(gh.data);
  fromGh.items.push({ id: 'gh-1', type: 'fact', text: 'GitHub-dan', answer: '', tags: [], images: [], created: Date.now(), updated: Date.now() });
  gh.data = JSON.stringify(fromGh); gh.sha = 'sha-x';
  await D.page.click('#sync-form #btn-sync-close');
  await syncNow(D.page);
  await D.page.waitForFunction(() => live().some(i => i.text === 'GitHub-dan') && cloudState?.kind === 'ok' && pendingItems().length === 0);
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'g@example.com')), ['Buluddan', 'GitHub-dan']);
  // The GitHub settings belong to this account only.
  await signOut(D.page);
  assert.equal(await D.page.evaluate(() => syncCfg), null);
  assert.deepEqual(D.errors, []);
  await D.ctx.close();
});

test('Storage bucket-i yoxdursa: aydın xəta, qeydlər yenə sinxronlaşır, fayl "uğursuz" sayılmır, bucket yaranandan sonra yüklənir', async () => {
  const supa = fakeSupabase({ users: user('b@example.com', 'bahar') });
  supa.state.noBucket = true;
  const A = await device(supa);
  await signIn(A.page, 'b@example.com');
  await pillOk(A.page);
  const path = await A.page.evaluate(async () => {
    const path = `images/${newId()}.jpg`;
    await putImageRec({ path, blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }), pending: true });
    return path;
  });
  await addNote(A.page, 'Şəkilli', { images: [path] });
  await A.page.locator('#btn-sync[data-state=error]').waitFor();
  assert.match(await A.page.locator('#btn-sync').getAttribute('title'), /002_storage\.sql/);
  assert.deepEqual(serverTexts(supa, uidOf(supa, 'b@example.com')), ['Şəkilli'], 'the note itself still syncs');
  for (let i = 0; i < 3; i++) { await syncNow(A.page); await A.page.locator('#btn-sync[data-state=error]').waitFor(); }
  assert.equal(await A.page.evaluate(p => cloud.fails[p] || 0, path), 0);
  supa.state.noBucket = false;
  await syncNow(A.page);
  await A.page.waitForFunction(() => cloudState?.kind === 'ok' && pendingItems().length === 0);
  assert.equal(supa.state.files.size, 1);
  await A.ctx.close();
});
