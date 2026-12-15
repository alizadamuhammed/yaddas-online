'use strict';
// Stage 3: profiles — username change, display name, picture, numbers, the profile card.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startServer, fakeSupabase, user, device: mkDevice, signIn, addNote, uidOf } = require('./helpers');

let browser, srv;
before(async () => { srv = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); srv?.server.close(); });
const device = (supa, opts) => mkDevice(browser, srv, supa, opts);

async function openProfile(page) {
  await page.click('#btn-account');
  await page.waitForSelector('#account-dialog[open]');
  if (!(await page.locator('#acc-edit').evaluate(d => d.open))) await page.click('#acc-edit summary');
}
const msg = page => page.locator('#acc-msg').textContent();

test('istifadəçi adını dəyişmək: canlı yoxlama, tutulmuş ad, uğurlu dəyişiklik hər yerdə görünür', async () => {
  const supa = fakeSupabase({ users: { ...user('a@example.com', 'aysel'), ...user('b@example.com', 'bahruz') } });
  const D = await device(supa);
  await signIn(D.page, 'a@example.com');
  await openProfile(D.page);
  assert.equal(await D.page.inputValue('#acc-new-username'), 'aysel');

  await D.page.fill('#acc-new-username', 'Bahruz');
  await D.page.locator('#acc-uname-hint', { hasText: '“bahruz” artıq tutulub' }).waitFor();
  assert.equal(await D.page.inputValue('#acc-new-username'), 'bahruz', 'lower-cased while typing');
  await D.page.click('#acc-save-profile');
  await D.page.locator('#acc-msg', { hasText: 'Bu istifadəçi adı artıq tutulub' }).waitFor();
  assert.equal(supa.state.users.get('a@example.com').profile.username, 'aysel');

  await D.page.fill('#acc-new-username', 'a!');
  await D.page.locator('#acc-uname-hint', { hasText: '3–20 simvol olmalıdır' }).waitFor();
  await D.page.click('#acc-save-profile');
  assert.match(await msg(D.page), /3–20 simvol/);

  await D.page.fill('#acc-new-username', 'aysel_m');
  await D.page.locator('#acc-uname-hint', { hasText: '✓ “aysel_m” boşdur' }).waitFor();
  await D.page.click('#acc-save-profile');
  await D.page.locator('#acc-msg', { hasText: 'Profil yeniləndi.' }).waitFor();
  assert.equal(supa.state.users.get('a@example.com').profile.username, 'aysel_m');
  assert.equal(await D.page.locator('#btn-account').textContent(), '👤 aysel_m');
  assert.equal(await D.page.locator('#acc-card .pc-user').textContent(), '@aysel_m');
  // The sign-up name in the session follows, so no "the name was taken" note.
  await D.page.waitForFunction(() => account.user.user_metadata.username === 'aysel_m');
  assert.equal(await D.page.locator('#acc-name-note').textContent(), '');
  // Kept on this device for offline start.
  const cached = await D.page.evaluate(u => JSON.parse(localStorage.getItem('yaddas-online.profile.' + u)), uidOf(supa, 'a@example.com'));
  assert.equal(cached.username, 'aysel_m');
  // Nothing changed: said so, no request.
  const before = supa.state.calls.length;
  await D.page.click('#acc-save-profile');
  await D.page.locator('#acc-msg', { hasText: 'Dəyişiklik yoxdur.' }).waitFor();
  assert.equal(supa.state.calls.filter(c => c.method === 'PATCH').length, supa.state.calls.slice(0, before).filter(c => c.method === 'PATCH').length);
  assert.deepEqual(D.errors, []);
  await D.ctx.close();
});

test('görünən ad: boşluqlar təmizlənir, kartda görünür, silmək olur; oflayn olanda aydın xəta', async () => {
  const supa = fakeSupabase({ users: user('d@example.com', 'dilara') });
  const D = await device(supa);
  await signIn(D.page, 'd@example.com');
  await openProfile(D.page);
  await D.page.fill('#acc-display', '  Dilara   Əliyeva ');
  await D.page.click('#acc-save-profile');
  await D.page.locator('#acc-msg', { hasText: 'Profil yeniləndi.' }).waitFor();
  assert.equal(supa.state.users.get('d@example.com').profile.display_name, 'Dilara Əliyeva');
  assert.equal(await D.page.locator('#acc-card .pc-name').textContent(), 'Dilara Əliyeva');
  assert.equal(await D.page.locator('#acc-card .pc-user').textContent(), '@dilara');
  assert.equal(await D.page.locator('#acc-card .avatar-letter').textContent(), 'D');

  await D.ctx.setOffline(true);
  supa.state.offline = true;   // routed requests ignore setOffline
  await D.page.fill('#acc-display', 'Başqa');
  await D.page.click('#acc-save-profile');
  await D.page.locator('#acc-msg', { hasText: 'İnternet bağlantısı yoxdur. Profil dəyişmədi.' }).waitFor();
  assert.equal(supa.state.users.get('d@example.com').profile.display_name, 'Dilara Əliyeva');
  await D.ctx.setOffline(false);
  supa.state.offline = false;

  await D.page.fill('#acc-display', '');
  await D.page.click('#acc-save-profile');
  await D.page.locator('#acc-msg', { hasText: 'Profil yeniləndi.' }).waitFor();
  assert.equal(supa.state.users.get('d@example.com').profile.display_name, null);
  assert.equal(await D.page.locator('#acc-card .pc-name').textContent(), 'dilara');
  await D.ctx.close();
});

test('profil şəkli: 256 px kvadrat JPEG <uid>/avatar.jpg kimi yüklənir, public ünvandan görünür, silinir', async () => {
  const supa = fakeSupabase({ users: user('p@example.com', 'pervane') });
  const D = await device(supa);
  await signIn(D.page, 'p@example.com');
  await openProfile(D.page);
  const png = await D.page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 900; c.height = 600;
    const g = c.getContext('2d'); g.fillStyle = '#c33'; g.fillRect(0, 0, 900, 600);
    return c.toDataURL('image/png').split(',')[1];
  });
  await D.page.setInputFiles('#acc-avatar-input', { name: 'men.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await D.page.locator('#acc-msg', { hasText: 'Profil şəkli yeniləndi.' }).waitFor();
  const uid = uidOf(supa, 'p@example.com');
  const file = supa.state.files.get(`avatars/${uid}/avatar.jpg`);
  assert.ok(file, [...supa.state.files.keys()].join(','));
  assert.equal(file.type, 'image/jpeg');
  assert.ok(file.body.length < 40000, 'small: ' + file.body.length);
  assert.equal(supa.state.users.get('p@example.com').profile.avatar_path, `${uid}/avatar.jpg`);
  await D.page.locator('#acc-card .avatar.has-img').waitFor();
  const img = await D.page.locator('#acc-card .avatar img').evaluate(i => ({ src: i.src, w: i.naturalWidth, h: i.naturalHeight }));
  assert.match(img.src, new RegExp(`/storage/v1/object/public/avatars/${uid}/avatar\\.jpg\\?v=\\d+$`));
  assert.deepEqual([img.w, img.h], [256, 256]);
  assert.equal(await D.page.locator('#acc-avatar-del').isVisible(), true);

  // A new picture gets a new address (the old one may be cached).
  const firstSrc = img.src;
  await D.page.setInputFiles('#acc-avatar-input', { name: 'men.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await D.page.waitForFunction(s => document.querySelector('#acc-card .avatar img')?.src !== s, firstSrc);

  await D.page.click('#acc-avatar-del');
  await D.page.locator('#acc-msg', { hasText: 'Profil şəkli silindi.' }).waitFor();
  assert.equal(supa.state.users.get('p@example.com').profile.avatar_path, null);
  assert.equal(supa.state.files.has(`avatars/${uid}/avatar.jpg`), false);
  assert.equal(await D.page.locator('#acc-card .avatar img').count(), 0);
  assert.equal(await D.page.locator('#acc-avatar-del').isHidden(), true);
  assert.deepEqual(D.errors, []);
  await D.ctx.close();
});

test('avatars bucket-i və ya 003 yoxdursa: aydın xəta, profil yenə açılır', async () => {
  const supa = fakeSupabase({ users: user('n@example.com', 'nermin') });
  supa.state.noAvatarBucket = true;
  supa.state.noProfileUpdatedAt = true;
  const D = await device(supa);
  await signIn(D.page, 'n@example.com');
  await openProfile(D.page);
  await D.page.locator('#acc-card .pc-user', { hasText: '@nermin' }).waitFor();
  await D.page.waitForFunction(() => account.profile && !account.profile.loading);
  const png = await D.page.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 50; return c.toDataURL('image/png').split(',')[1]; });
  await D.page.setInputFiles('#acc-avatar-input', { name: 'x.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await D.page.locator('#acc-msg', { hasText: '003_profiles.sql işlədilməyib' }).waitFor();
  assert.match(await msg(D.page), /"avatars" bucket-i yoxdur/);
  // Not a picture at all.
  supa.state.noAvatarBucket = false;
  await D.page.setInputFiles('#acc-avatar-input', { name: 'x.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
  await D.page.locator('#acc-msg', { hasText: 'Bu fayl şəkil kimi oxunmadı.' }).waitFor();
  await D.ctx.close();
});

test('statistika və başqasının profil kartı', async () => {
  const supa = fakeSupabase({ users: { ...user('s@example.com', 'samir'), ...user('t@example.com', 'tural') } });
  supa.state.users.get('t@example.com').profile = { id: uidOf(supa, 't@example.com'), username: 'tural', display_name: 'Tural Quliyev', avatar_path: null, updated_at: '2026-12-15T00:00:00.000Z' };
  const D = await device(supa);
  await signIn(D.page, 's@example.com');
  await addNote(D.page, 'Bir');
  await addNote(D.page, 'İki');
  await addNote(D.page, 'Sitat', { type: 'quote' });
  await addNote(D.page, 'Sual', { type: 'question' });
  await addNote(D.page, 'Silinib', { deleted: true });
  await D.page.click('#btn-account');
  assert.equal(await D.page.locator('#acc-card .pc-stats').textContent(), '2 fakt · 1 material · 1 sual · 0 təkrar');
  await D.page.click('#acc-close');

  const card = await D.page.evaluate(async () => {
    const p = await getProfile({ username: 'TURAL' });
    let clicked = false;
    const c = profileCard(p, { size: 40, onclick: () => { clicked = true; } });
    document.body.append(c);
    c.click();
    return { tag: c.tagName, name: c.querySelector('.pc-name').textContent, user: c.querySelector('.pc-user').textContent, letter: c.querySelector('.avatar-letter').textContent, stats: !!c.querySelector('.pc-stats'), clicked };
  });
  assert.deepEqual(card, { tag: 'BUTTON', name: 'Tural Quliyev', user: '@tural', letter: 'T', stats: false, clicked: true });
  assert.equal(await D.page.evaluate(() => getProfile({ username: 'yoxdur' })), null);
  assert.deepEqual(D.errors, []);
  await D.ctx.close();
});
