'use strict';
// Spaced repetition: three grades, `srs` schedule, today's due counter, daily limit of new cards,
// and soft migration of older records (the "bilmirəm" flag stays; the original app's marks count).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { startServer, fakeSupabase, device: mkDevice } = require('./helpers');

let browser, srv;
before(async () => { srv = await startServer(); browser = await chromium.launch(); });
after(async () => { await browser?.close(); srv?.server.close(); });
async function phone() {
  const D = await mkDevice(browser, srv, fakeSupabase({}));
  await D.page.setViewportSize({ width: 390, height: 844 });
  return D;
}
const DAY = 86400000;

test('nextSrs: intervallar, Çətin < Bilirdim, Bilmədim 10 dəqiqə və lapses', async () => {
  const D = await phone();
  const r = await D.page.evaluate(() => {
    const now = new Date(2026, 11, 15, 20, 0).getTime();
    const days = t => Math.round((t - dayStart(now)) / 86400000);
    const it = { misses: 0 };
    const out = [];
    for (const g of [2, 2, 2]) { it.srs = nextSrs(it, g, now); out.push([it.srs.ivl, days(it.srs.due)]); }
    const hard = nextSrs(it, 1, now), good = nextSrs(it, 2, now);
    const miss = nextSrs(it, 0, now);
    const fresh = [nextSrs({}, 1, now).ivl, nextSrs({}, 2, now).ivl];
    return { out, hard: hard.ivl, good: good.ivl, miss, fresh, since: it.srs.since === now };
  });
  assert.deepEqual(r.out, [[2, 2], [5, 5], [13, 13]]);
  assert.ok(r.hard < r.good && r.hard > 13, `${r.hard} < ${r.good}`);
  assert.deepEqual(r.fresh, [1, 2]);
  assert.equal(r.miss.ivl, 0);
  assert.equal(r.miss.reps, 0);
  assert.equal(r.miss.lapses, 1);
  assert.equal(r.miss.m, 1);
  assert.equal(r.miss.due, new Date(2026, 11, 15, 20, 10).getTime());
  assert.equal(r.since, true);
});

test('köhnə qeydlər: bilmirəm = vaxtı çatıb, qalanı yeni; orijinal tətbiqin "bilmirəm"i və gündəlik limit', async () => {
  const D = await phone();
  const page = D.page;
  const info = await page.evaluate(DAY => {
    const now = Date.now();
    const card = (id, extra) => ({ id, type: 'fact', text: 'Mətn ' + id, answer: 'Cavab ' + id, tags: [], created: now - 1000 + Number(id.slice(1)), updated: now, ...extra });
    items.push(
      card('c1', { learn: true, misses: 2 }),                                                  // old "bilmirəm": due
      card('c2', { srs: { due: now + 5 * DAY, ivl: 5, ease: 2.5, reps: 2, lapses: 0, since: now - 9 * DAY, m: 0 } }),   // later
      card('c3', { srs: { due: now + 5 * DAY, ivl: 5, ease: 2.5, reps: 2, lapses: 0, since: now - 9 * DAY, m: 0 }, misses: 1, learn: true }),   // original app said "bilmirəm" after
      card('c4', { srs: { due: now - DAY, ivl: 3, ease: 2.5, reps: 2, lapses: 0, since: now - 9 * DAY, m: 0 } }),   // overdue
    );
    for (let i = 10; i < 30; i++) items.push(card('c' + i));                                    // 20 new (a pack)
    rvOpts.newPerDay = 5;
    changed();
    const q = todayQueue(live().filter(isCard));
    return { due: q.due.map(i => i.id), fresh: q.fresh.map(i => i.id), badge: document.querySelector('#count-review').textContent };
  }, DAY);
  assert.deepEqual(info.due.sort(), ['c1', 'c3', 'c4']);
  assert.deepEqual(info.fresh, ['c10', 'c11', 'c12', 'c13', 'c14']);
  assert.equal(info.badge, '3');

  // The review page: counters and the "Vaxtı çatanlar" choice (the default).
  await page.click('.nav-btn[data-type=review]');
  const head = await page.locator('#review .review-head').innerText();
  assert.match(head, /3\s*bu gün vaxtı çatıb/);
  assert.match(head, /5\s*yeni \(bu gün\)/);
  assert.match(head, /2\s*bilmədiklərim/);
  assert.match(await page.locator('#review .seg button.on').first().innerText(), /Vaxtı çatanlar \(8\)/);
  assert.match(await page.locator('#review .start').innerText(), /Başla: 8 kart/);

  // Today's review: due ones first, then the new ones. Grade them all.
  await page.click('#review .start');
  const order = await page.evaluate(() => rv.queue);
  assert.deepEqual(order.slice(3), ['c10', 'c11', 'c12', 'c13', 'c14']);
  for (let i = 0; i < 8; i++) {
    await page.click('#review .card');
    await page.waitForSelector('#review .answer-btns.three');
    const label = ['✗ Bilmədim', '~ Çətin', '✓ Bilirdim'][i % 3];
    await page.locator('#review .answer-btns.three button', { hasText: label }).click();
  }
  await page.waitForSelector('#review .summary');
  const after = await page.evaluate(() => ({
    newToday: newToday(), left: newLeft(),
    q: todayQueue(live().filter(isCard)), c1: byId('c1'), c3: byId('c3'), c10: byId('c10'), c11: byId('c11'), c12: byId('c12'),
    session: live().find(i => i.type === 'session').results.map(r => r[4]),
  }));
  assert.equal(after.newToday, 5);
  assert.equal(after.left, 0);
  // The misses (grade 0) are due again in 10 minutes, the rest later; no more new cards today.
  assert.deepEqual(after.q.fresh, []);
  assert.deepEqual(after.session, [0, 1, 2, 0, 1, 2, 0, 1]);
  assert.match(await page.locator('#review .summary .pills').innerText(), /~ Çətin: 3/);
  const queue = order;
  const byGrade = id => [0, 1, 2, 0, 1, 2, 0, 1][queue.indexOf(id)];
  for (const k of ['c1', 'c3', 'c10', 'c11', 'c12']) {
    const it = after[k], g = byGrade(k);
    if (g === 0) { assert.equal(it.learn, true, k); assert.equal(it.srs.m, it.misses, k); assert.equal(it.srs.ivl, 0, k); }
    if (g === 2) assert.ok(!it.learn, k);
    if (g === 1) assert.ok(it.srs.ivl >= 1, k);
  }
  assert.deepEqual(D.errors, []);
});

test('orijinal tətbiq naməlum srs sahəsini saxlayır; dost/lent surəti cədvəli götürmür', async () => {
  const D = await phone();
  const page = D.page;
  const r = await page.evaluate(() => {
    const now = Date.now();
    const it = { id: 'o1', type: 'fact', text: 'x', answer: 'y', created: now, updated: now };
    items.push(it);
    // Our app grades it.
    touch(it, { srs: nextSrs(it, 2) });
    const ours = JSON.parse(JSON.stringify(it));
    // The original app (same touch / mergeItems: Object.assign, whole records) marks "bilmirəm" later.
    const orig = JSON.parse(JSON.stringify(ours));
    Object.assign(orig, { learn: true, misses: (orig.misses || 0) + 1 }, { updated: now + 5000 });
    items = mergeItems(items, [orig]);
    const back = byId('o1');
    return { kept: !!back.srs && back.srs.reps === 1, due: dueAt(back), isDue: isDueCard(back) };
  });
  assert.equal(r.kept, true);
  assert.equal(r.due, 0);
  assert.equal(r.isDue, true);
  assert.deepEqual(D.errors, []);
});

test('ana səhifə: "Bu günün təkrarı" sayğacı və düyməsi', async () => {
  const D = await phone();
  const page = D.page;
  await page.evaluate(() => {
    const now = Date.now();
    for (let i = 0; i < 3; i++) items.push({ id: 'h' + i, type: 'fact', text: 'Mətn', answer: 'Cavab', created: now + i, updated: now + i, learn: i === 0 });
    rvOpts.newPerDay = 15;
    changed();
  });
  const card = await page.locator('#home .h-review').innerText();
  assert.match(card, /3\s*bu gün təkrarlanmalı · 1 vaxtı çatıb · 2 yeni/);
  await page.locator('#home .h-review button', { hasText: 'Bu günün təkrarı (3)' }).click();
  assert.equal(await page.evaluate(() => rv.queue[0]), 'h0');
  assert.deepEqual(D.errors, []);
});
