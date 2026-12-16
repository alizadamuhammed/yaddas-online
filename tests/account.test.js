'use strict';
// Stage 1: online account UI with a fake Supabase, plus smoke tests of old features.
// Run: node --test tests/
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startServer, fakeSupabase, SUPA } = require('./helpers');

let browser, srv;
before(async () => { srv = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); srv?.server.close(); });

// A fresh page. key: anon key put into config.js ('' = online off).
async function open({ key = 'test-anon-key', supa = fakeSupabase(), sw = 'block', init } = {}) {
  const ctx = await browser.newContext({ serviceWorkers: sw });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  const libRequests = [];
  page.on('request', r => { if (r.url().includes('vendor/supabase.js')) libRequests.push(r.url()); });
  await page.route('**/config.js', async route => {
    const res = await route.fetch();
    const body = (await res.text()).replace("SUPABASE_ANON_KEY = ''", `SUPABASE_ANON_KEY = '${key}'`);
    await route.fulfill({ response: res, body });
  });
  await page.route(SUPA + '/**', supa.handler);
  page.on('dialog', d => d.accept());
  if (init) await page.addInitScript(init);
  await page.goto(srv.base);
  await page.waitForSelector('#list, #home');
  return { ctx, page, errors, supa, libRequests };
}

async function openAccount(page) {
  await page.click('#btn-menu');
  await page.click('#btn-account-menu');
  await page.waitForSelector('#account-dialog[open]');
}

const msg = page => page.locator('#acc-msg');

async function fill(page, { username, email, password }) {
  if (username != null) await page.fill('#account-form [name=username]', username);
  if (email != null) await page.fill('#account-form [name=email]', email);
  if (password != null) await page.fill('#account-form [name=password]', password);
  await page.click('#acc-submit');
}

test('açar boşdursa: "hələ qoşulmayıb", kitabxana yüklənmir, Supabase-ə sorğu yoxdur', async () => {
  const { ctx, page, errors, supa, libRequests } = await open({ key: '' });
  await openAccount(page);
  await assert.doesNotReject(page.getByText('Onlayn hesab hələ qoşulmayıb.').waitFor());
  assert.equal(await page.textContent('#account-menu-label'), 'Hesab (tezliklə)');
  assert.equal(await page.locator('#acc-submit').isVisible(), false);
  assert.equal(await page.locator('#account-form [name=email]').isVisible(), false);
  assert.equal(await page.locator('#btn-account').isVisible(), false);
  assert.deepEqual(libRequests, []);
  assert.equal(supa.state.calls.length, 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('qeydiyyat (email təsdiqi olmadan): daxil olur, başlıqda ad, sessiya IndexedDB-də (yaddas-online.auth)', async () => {
  const { ctx, page, errors, supa } = await open();
  await openAccount(page);
  await page.click('#account-form [data-mode=signup]');
  await fill(page, { username: 'Aysel_M', email: 'a@example.com', password: 'secret1' });
  await page.locator('#btn-account').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#btn-account').textContent(), '👤 aysel_m');
  const call = supa.state.calls.find(c => c.path.startsWith('/auth/v1/signup'));
  assert.equal(call.body.data.username, 'aysel_m');
  assert.equal(call.apikey, 'test-anon-key');
  const keys = await page.evaluate(() => Object.keys(localStorage));
  assert.ok(!keys.includes('yaddas-online.auth'), 'session not in localStorage: ' + keys.join(','));
  assert.match(await page.evaluate(() => kvGet('yaddas-online.auth')), /fake-access-/, 'session in IndexedDB');
  assert.ok(keys.every(k => k.startsWith('yaddas-online.')), 'all keys prefixed: ' + keys.join(','));
  assert.equal(await page.locator('#acc-title').textContent(), 'Hesab');
  assert.equal(await page.locator('#acc-card .pc-user').textContent(), '@aysel_m');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('qeydiyyat (email təsdiqi tələb olunur): izah, sonra təsdiqsiz giriş xətası', async () => {
  const { ctx, page, errors } = await open({ supa: fakeSupabase({ confirmEmails: true }) });
  await openAccount(page);
  await page.click('#account-form [data-mode=signup]');
  await fill(page, { username: 'orxan', email: 'o@example.com', password: 'secret1' });
  await assert.doesNotReject(msg(page).filter({ hasText: 'Təsdiq məktubu o@example.com' }).waitFor());
  assert.equal(await page.locator('#acc-title').textContent(), 'Hesaba giriş');
  assert.equal(await page.locator('#btn-account').isVisible(), false);
  await fill(page, { password: 'secret1' });
  await assert.doesNotReject(msg(page).filter({ hasText: 'E-poçt hələ təsdiqlənməyib' }).waitFor());
  assert.deepEqual(errors.filter(e => !e.includes('400')), []);
  await ctx.close();
});

test('mövcud email ilə qeydiyyat: "artıq hesab var" (hər iki server rejimində)', async () => {
  for (const confirmEmails of [false, true]) {
    const supa = fakeSupabase({ confirmEmails, users: { 'x@example.com': { id: crypto.randomUUID(), password: 'secret1', confirmed: true, username: 'x_user' } } });
    const { ctx, page } = await open({ supa });
    await openAccount(page);
    await page.click('#account-form [data-mode=signup]');
    await fill(page, { username: 'yeni_ad', email: 'x@example.com', password: 'secret2' });
    await assert.doesNotReject(msg(page).filter({ hasText: 'Bu e-poçt ilə artıq hesab var' }).waitFor(), 'confirmEmails=' + confirmEmails);
    await ctx.close();
  }
});

test('giriş: yanlış parol, düzgün parol, səhifə yenilənəndə qalır, çıxış', async () => {
  const supa = fakeSupabase({ users: { 'b@example.com': { id: crypto.randomUUID(), password: 'right-pass', confirmed: true, username: 'meta_name', profileName: 'bahar' } } });
  const { ctx, page, errors, libRequests } = await open({ supa });
  assert.deepEqual(libRequests, [], 'library loads only when needed');
  await openAccount(page);
  await fill(page, { email: 'b@example.com', password: 'wrong-pass' });
  await assert.doesNotReject(msg(page).filter({ hasText: 'E-poçt və ya parol yanlışdır.' }).waitFor());
  await fill(page, { password: 'right-pass' });
  await page.locator('#btn-account').waitFor({ state: 'visible' });
  // Name comes from the profiles table, not only from sign-up metadata.
  await assert.doesNotReject(page.locator('#btn-account', { hasText: 'bahar' }).waitFor());
  await assert.doesNotReject(msg(page).filter({ hasText: 'Daxil oldun.' }).waitFor());
  await page.waitForTimeout(200);   // later auth events must not wipe the message
  assert.equal(await msg(page).textContent(), 'Daxil oldun.');
  assert.equal(await page.locator('#account-name').textContent(), 'bahar');

  await page.reload();
  await page.locator('#btn-account', { hasText: 'bahar' }).waitFor();

  await page.click('#btn-account');
  await page.click('#acc-signout');
  await page.locator('#btn-account').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => localStorage.getItem('yaddas-online.auth')), null);
  assert.equal(await page.evaluate(() => kvGet('yaddas-online.auth')), undefined);
  assert.ok(supa.state.calls.some(c => c.path.startsWith('/auth/v1/logout')));
  assert.deepEqual(errors.filter(e => !e.includes('400')), []);
  await ctx.close();
});

test('çıxış server əlçatmaz olanda da bu cihazda sessiyanı silir', async () => {
  const supa = fakeSupabase({ users: { 'c@example.com': { id: crypto.randomUUID(), password: 'secret1', confirmed: true, username: 'cavid' } } });
  const { ctx, page } = await open({ supa });
  await openAccount(page);
  await fill(page, { email: 'c@example.com', password: 'secret1' });
  await page.locator('#btn-account').waitFor({ state: 'visible' });
  supa.state.offline = true;
  // The dialog stays open in "me" mode after signing in.
  assert.equal(await page.locator('#acc-title').textContent(), 'Hesab');
  await page.click('#acc-signout');
  await page.locator('#btn-account').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => localStorage.getItem('yaddas-online.auth')), null);
  assert.equal(await page.evaluate(() => kvGet('yaddas-online.auth')), undefined);
  await ctx.close();
});

test('parolu unutdum: recover sorğusu və izah', async () => {
  const { ctx, page, supa } = await open();
  await openAccount(page);
  await page.click('#acc-forgot');
  assert.equal(await page.locator('#acc-title').textContent(), 'Parolu bərpa et');
  assert.equal(await page.locator('#account-form [name=password]').isVisible(), false);
  await fill(page, { email: 'r@example.com' });
  await assert.doesNotReject(msg(page).filter({ hasText: 'link göndərildi' }).waitFor());
  const call = supa.state.calls.find(c => c.path.startsWith('/auth/v1/recover'));
  assert.equal(call.body.email, 'r@example.com');
  assert.ok(call.path.includes('redirect_to='), call.path);
  await page.click('#acc-back');
  assert.equal(await page.locator('#acc-title').textContent(), 'Hesaba giriş');
  await ctx.close();
});

test('forma yoxlamaları və internet xətası', async () => {
  const supa = fakeSupabase();
  const { ctx, page } = await open({ supa });
  await openAccount(page);
  await fill(page, { email: 'not-an-email', password: 'secret1' });
  assert.equal(await msg(page).textContent(), 'E-poçt ünvanını düzgün yaz.');
  await fill(page, { email: 'a@example.com', password: '123' });
  assert.equal(await msg(page).textContent(), 'Parol ən azı 6 simvol olmalıdır.');
  await page.click('#account-form [data-mode=signup]');
  await fill(page, { username: 'ab', email: 'a@example.com', password: 'secret1' });
  assert.match(await msg(page).textContent(), /İstifadəçi adı 3–20 simvol/);
  await fill(page, { username: 'ad-soyad', email: 'a@example.com', password: 'secret1' });
  assert.match(await msg(page).textContent(), /İstifadəçi adı 3–20 simvol/);
  assert.equal(supa.state.calls.filter(c => c.path.startsWith('/auth/v1/signup')).length, 0);
  supa.state.offline = true;
  await fill(page, { username: 'ad_soyad', email: 'a@example.com', password: 'secret1' });
  await assert.doesNotReject(msg(page).filter({ hasText: 'İnternet bağlantısı yoxdur' }).waitFor({ timeout: 20000 }));
  await ctx.close();
});

for (const key of ['test-anon-key', '']) test(`köhnə funksiyalar (${key ? 'açarla' : 'açarsız'}): qeyd əlavə et, təkrar, paket aç`, async () => {
  const { ctx, page, errors } = await open({ key });
  // Add a fact with an answer (becomes a review card).
  await page.click('.nav-btn[data-type=fact]');
  await page.click('#btn-add');
  await page.fill('#f-text', 'Azərbaycanın paytaxtı');
  await page.fill('#form [name=answer]', 'Bakı');
  await page.click('#form button[type=submit]');
  await page.locator('#list', { hasText: 'Azərbaycanın paytaxtı' }).waitFor();
  // Notes are kept in IndexedDB now; localStorage only has small settings.
  const saved = await page.evaluate(async () => { await flushSaves(); return (await kvGet('yaddas-online.v1')).items.length; });
  assert.equal(await page.evaluate(() => localStorage.getItem('yaddas-online.v1')), null);
  assert.equal(saved, 1);

  // Review.
  await page.click('.nav-btn[data-type=review]');
  await page.click('button.start');
  await page.click('.card');
  await page.locator('.card-a', { hasText: 'Bakı' }).waitFor();
  await page.click('button.yes');

  // Card pack.
  const packJson = JSON.stringify({ id: 'test-pack', title: 'Test', items: [
    { id: 'p1-a', type: 'fact', text: 'Sual 1', answer: 'Cavab 1' },
    { id: 'p1-b', type: 'fact', text: 'Sual 2', answer: 'Cavab 2' },
  ] });
  await page.click('#btn-menu');
  await page.setInputFiles('#file-pack', { name: 'pack.json', mimeType: 'application/json', buffer: Buffer.from(packJson) });
  await page.waitForSelector('#pick-dialog[open]');
  await page.click('#pick-all-keep');
  await page.click('#pick-save');
  await page.waitForFunction(() => live().filter(i => i.type === 'fact').length === 3);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('emaildəki parol bərpası linki: yeni parol pəncərəsi açılır və parol dəyişir', async () => {
  const id = crypto.randomUUID();
  const supa = fakeSupabase({ users: { 'r@example.com': { id, password: 'old-pass', confirmed: true, username: 'rena' } } });
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/config.js', async route => {
    const res = await route.fetch();
    await route.fulfill({ response: res, body: (await res.text()).replace("SUPABASE_ANON_KEY = ''", "SUPABASE_ANON_KEY = 'k'") });
  });
  await page.route(SUPA + '/**', supa.handler);
  const exp = Math.floor(Date.now() / 1000) + 3600;
  await page.goto(`${srv.base}#access_token=fake-access-${id}&refresh_token=fake-refresh-${id}&expires_in=3600&expires_at=${exp}&token_type=bearer&type=recovery`);
  await page.waitForSelector('#account-dialog[open]');
  assert.equal(await page.locator('#acc-title').textContent(), 'Yeni parol');
  assert.equal(await page.locator('#account-form [name=email]').isVisible(), false);
  await page.fill('#account-form [name=password]', 'new-pass');
  await page.click('#acc-submit');
  await assert.doesNotReject(msg(page).filter({ hasText: 'Parol dəyişdirildi.' }).waitFor());
  assert.equal(supa.state.users.get('r@example.com').password, 'new-pass');
  assert.ok(!page.url().includes('access_token'), 'token removed from the address bar');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('profil gec gəlir: ad dərhal metadata-dan, gec gələn profil çıxışdan sonra geri qayıtmır', async () => {
  const supa = fakeSupabase({ users: { 'd@example.com': { id: crypto.randomUUID(), password: 'secret1', confirmed: true, username: 'dilan' } } });
  supa.state.profileDelay = 1500;
  const { ctx, page, errors } = await open({ supa });
  await openAccount(page);
  await fill(page, { email: 'd@example.com', password: 'secret1' });
  await page.locator('#btn-account').waitFor({ state: 'visible', timeout: 1000 });
  assert.equal(await page.locator('#acc-card .pc-user').textContent(), '@dilan', 'filled before the profile arrives');
  await page.click('#acc-signout');
  await page.locator('#btn-account').waitFor({ state: 'hidden' });
  await page.waitForTimeout(2000);   // the slow profile answer arrives now
  assert.deepEqual(await page.evaluate(() => ({ user: account.user, profile: account.profile })), { user: null, profile: null });
  assert.equal(await page.locator('#btn-account').isVisible(), false);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('istənilən ad tutulmuşdusa: real ad göstərilir və izah olunur', async () => {
  const supa = fakeSupabase({ users: { 'e@example.com': { id: crypto.randomUUID(), password: 'secret1', confirmed: true, username: 'elvin', profileName: 'e482913' } } });
  const { ctx, page } = await open({ supa });
  await openAccount(page);
  await fill(page, { email: 'e@example.com', password: 'secret1' });
  await page.locator('#btn-account', { hasText: 'e482913' }).waitFor();
  await assert.doesNotReject(page.locator('#acc-name-note', { hasText: '“elvin” adı artıq tutulmuşdu' }).waitFor());
  // Offline later: the last real name is shown, not the one asked for.
  await page.reload();
  supa.state.offline = true;
  await page.locator('#btn-account', { hasText: 'e482913' }).waitFor();
  await ctx.close();
});

test('emaildəki linkin vaxtı bitib: izah göstərilir, ünvan təmizlənir', async () => {
  const supa = fakeSupabase();
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/config.js', async route => {
    const res = await route.fetch();
    await route.fulfill({ response: res, body: (await res.text()).replace("SUPABASE_ANON_KEY = ''", "SUPABASE_ANON_KEY = 'k'") });
  });
  await page.route(SUPA + '/**', supa.handler);
  await page.goto(`${srv.base}#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired`);
  await page.waitForSelector('#account-dialog[open]');
  await assert.doesNotReject(msg(page).filter({ hasText: 'linkin vaxtı bitib' }).waitFor());
  assert.equal(new URL(page.url()).hash, '');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('service worker bütün faylları (vendor/supabase.js daxil) keşə yazır', async () => {
  const { ctx, page, errors } = await open({ key: '', sw: 'allow' });
  const CACHE_NAME = require('fs').readFileSync(require('path').join(__dirname, '../site/sw.js'), 'utf8').match(/const CACHE = '([^']+)'/)[1];
  const cached = await page.evaluate(async name => {
    await navigator.serviceWorker.ready;
    const c = await caches.open(name);
    return (await c.keys()).map(r => new URL(r.url).pathname);
  }, CACHE_NAME);
  for (const f of ['/account.js', '/config.js', '/vendor/supabase.js', '/index.html'])
    assert.ok(cached.includes(f), f + ' not cached: ' + cached.join(','));
  assert.deepEqual(errors, []);
  await ctx.close();
});
