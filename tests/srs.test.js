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

test('ease bərpası, öyrənmədə səhv ease-i azaltmır, gündə bir azalma; gələcək tarixlər sıxılır; interval mətni', async () => {
  const D = await phone();
  const r = await D.page.evaluate(() => {
    const now = new Date(2026, 11, 15, 20, 0).getTime();
    const run = (it, grades, t = now) => { for (const g of grades) it.srs = nextSrs(it, g, t); if (grades.includes(0)) it.misses = it.srs.m; return it.srs; };
    const learning = run({ misses: 0 }, [0, 0, 0, 0]);
    const a = { misses: 0 };
    run(a, [2, 2]);
    const afterHard = run(a, [1, 1, 1, 1, 1, 1]).ease;
    const recovered = run(a, Array(12).fill(2)).ease;
    const b = { misses: 0 };
    run(b, [2, 2, 2]);
    b.srs = nextSrs(b, 0, now); b.misses = 1;
    b.srs = nextSrs(b, 2, now);
    b.srs = nextSrs(b, 0, now + 60000); b.misses = 2;
    const twoLapses = b.srs;
    // A clock running a year ahead.
    const ahead = now + 365 * 86400000;
    const fut = { id: 'f', type: 'fact', text: 't', answer: 'a', misses: 0, srs: { due: ahead + 2 * 86400000, ivl: 2, ease: 2.5, reps: 1, since: ahead, t: ahead } };
    const clampedDue = dueAt(fut, now) === now;
    const clampedSince = nextSrs(fut, 2, now).since === now;
    // Due again 10 minutes after a miss, not before.
    const m = { misses: 0 };
    m.srs = nextSrs(m, 0, now); m.misses = 1;
    const labels = [ivlLabel(m.srs, now), ivlLabel({ ivl: 1 }), ivlLabel({ ivl: 40 }), ivlLabel({ ivl: 90 }), ivlLabel({ ivl: 480 })];
    return { learning: [learning.ease, learning.lapses], afterHard, recovered, twoLapses: [twoLapses.ease, twoLapses.lapses],
      clampedDue, clampedSince, due: [isDueCard(m, now + 5 * 60000), isDueCard(m, now + 11 * 60000)], labels };
  });
  assert.deepEqual(r.learning, [2.5, 0]);
  assert.ok(r.afterHard < 1.8, String(r.afterHard));
  assert.ok(r.recovered >= r.afterHard + 0.5, `${r.afterHard} -> ${r.recovered}`);   // +0.05 per "Bilirdim"
  assert.deepEqual(r.twoLapses, [2.35, 2]);   // 2.5 + 0.05 (3rd Bilirdim capped) - 0.2 once: two misses on one day
  assert.equal(r.clampedDue, true);
  assert.equal(r.clampedSince, true);
  assert.deepEqual(r.due, [false, true]);
  assert.deepEqual(r.labels, ['10 dəq', '1 gün', '40 gün', '3 ay', '1,3 il']);
  // newToday ignores a stamp from the future.
  const n = await D.page.evaluate(() => {
    const t = Date.now() + 30 * 86400000;
    items.push({ id: 'fz', type: 'fact', text: 't', answer: 'a', created: 1, updated: 1, srs: { due: t, ivl: 1, ease: 2.5, reps: 1, since: t, t } });
    return newToday();
  });
  assert.equal(n, 0);
  assert.deepEqual(D.errors, []);
});

test('mergeItems: məzmun və cədvəl ayrıca birləşir (iki cihaz, orijinal app, silinmə)', async () => {
  const D = await phone();
  const r = await D.page.evaluate(() => {
    const base = { id: 'k', type: 'fact', text: 'Köhnə', answer: 'C', note: '', created: 1, updated: 1000 };
    const clone = x => JSON.parse(JSON.stringify(x));
    const at = (t, fn) => { const real = Date.now; Date.now = () => t; try { fn(); } finally { Date.now = real; } };
    // Device A edits, device B grades later.
    const A = clone(base), B = clone(base);
    at(2000, () => touch(A, { text: 'Yeni' }));
    gradeCard(B, 2, 3000);
    const ab = mergeItems([clone(A)], [clone(B)])[0], ba = mergeItems([clone(B)], [clone(A)])[0];
    const out = { ab: [ab.text, ab.srs?.reps, ab.updated], ba: [ba.text, ba.srs?.reps, ba.updated], same: JSON.stringify(ab) === JSON.stringify(ba) };
    // Merging the result again changes nothing (both devices end the same).
    out.stable = mergeItems([clone(ab)], [clone(A)])[0].updated === ab.updated && mergeItems([clone(ab)], [clone(B)])[0].updated === ab.updated;
    // A content edit after a grade on the other device keeps the grade.
    const C = clone(ab);
    at(5000, () => touch(C, { note: 'qeyd' }));
    const D2 = clone(ab);
    gradeCard(D2, 1, 4000);
    const cd = mergeItems([clone(C)], [clone(D2)])[0];
    out.cd = [cd.text, cd.note, cd.srs.reps, cd.srs.t];
    // The original app (knows nothing of the stamps) edits the text later: its edit wins, the grade stays.
    const O = clone(ab);
    Object.assign(O, { text: 'Orijinaldan', srs: { ...O.srs, reps: 0 } }, { updated: 9000 });   // an older copy of srs, say
    const G = clone(ab);
    gradeCard(G, 2, 8000);
    const og = mergeItems([clone(G)], [clone(O)])[0];
    out.og = [og.text, og.srs.t];
    // The original app says "bilmirəm" later: the card is due, learn on.
    const M = clone(G);
    Object.assign(M, { learn: true, misses: (M.misses || 0) + 1 }, { updated: 9500 });
    const mg = mergeItems([clone(G)], [clone(M)])[0];
    out.mg = [mg.learn, dueAt(mg)];
    // A deletion newer than the content wins over a later grade.
    const X = clone(base);
    at(2500, () => { for (const k of Object.keys(X)) if (!['id', 'type', 'created'].includes(k)) delete X[k]; Object.assign(X, { deleted: true, updated: Date.now() }); });
    const xb = mergeItems([clone(B)], [clone(X)])[0];
    out.del = [!!xb.deleted, xb.updated > B.updated];
    return out;
  });
  assert.deepEqual(r.ab, ['Yeni', 1, 3001]);
  assert.deepEqual(r.ba, ['Yeni', 1, 3001]);
  assert.equal(r.same, true);
  assert.equal(r.stable, true);
  assert.deepEqual(r.cd, ['Yeni', 'qeyd', 2, 4000]);
  assert.deepEqual(r.og, ['Orijinaldan', 8000]);
  assert.deepEqual(r.mg, [true, 0]);
  assert.deepEqual(r.del, [true, true]);
  assert.deepEqual(D.errors, []);
});

test('iki cihaz bir hesabda: birində redaktə, digərində təkrar — sinxrondan sonra ikisi də qalır', async () => {
  const { user, signIn } = require('./helpers');
  const supa = fakeSupabase({ users: user('a@example.com', 'aysel') });
  const A = await mkDevice(browser, srv, supa), B = await mkDevice(browser, srv, supa);
  for (const d of [A, B]) {
    await d.page.setViewportSize({ width: 390, height: 844 });
    await signIn(d.page, 'a@example.com');
    await d.page.evaluate(() => { scheduleCloud = () => {}; });   // the test decides when each syncs
  }
  const sync = d => d.page.evaluate(() => runCloud());
  await A.page.evaluate(() => { const now = Date.now(); items.push({ id: 'kk', type: 'fact', text: 'Köhnə mətn', answer: 'Cavab', tags: [], note: '', created: now, updated: now }); changed(); });
  await sync(A); await sync(B);
  assert.equal(await B.page.evaluate(() => byId('kk')?.text), 'Köhnə mətn');
  // A (not yet synced) fixes the text; B, a moment later, grades the card.
  await A.page.evaluate(() => { touch(byId('kk'), { text: 'Düzəldilmiş mətn' }); changed(); });
  await new Promise(r => setTimeout(r, 20));
  await B.page.evaluate(() => { gradeCard(byId('kk'), 2); changed(); });
  await sync(A); await sync(B); await sync(A);
  // B grades again, A edits the note without having pulled it.
  await B.page.evaluate(() => { gradeCard(byId('kk'), 1); changed(); });
  await sync(B);
  await new Promise(r => setTimeout(r, 20));
  await A.page.evaluate(() => { touch(byId('kk'), { note: 'Qeyd' }); changed(); });
  await sync(A); await sync(B); await sync(A);
  const get = d => d.page.evaluate(() => { const k = byId('kk'); return [k.text, k.note, k.srs?.reps, k.updated]; });
  const a = await get(A), b = await get(B);
  assert.deepEqual(a.slice(0, 3), ['Düzəldilmiş mətn', 'Qeyd', 2]);
  assert.deepEqual(b, a);
  const row = [...supa.state.rows.values()].find(r => r.id === 'kk');
  assert.deepEqual([row.data.text, row.data.note, row.data.srs.reps, row.updated], a);
  assert.deepEqual([...A.errors, ...B.errors], []);
});

test('təkrarda ox düymələri səhifəni sürüşdürmür', async () => {
  const D = await phone();
  const page = D.page;
  await page.evaluate(() => { const now = Date.now(); items.push({ id: 'ar', type: 'fact', text: 'Mətn', answer: 'Cavab', created: now, updated: now }); changed(); });
  await page.click('.nav-btn[data-type=review]');
  await page.evaluate(() => startReview([byId('ar')]));
  await page.click('#review .card');
  await page.waitForSelector('#review .card.revealed');
  const prevented = await page.evaluate(() => {
    const e = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    document.dispatchEvent(e);
    return e.defaultPrevented;
  });
  assert.equal(prevented, true);
  assert.equal(await page.evaluate(() => byId('ar').srs.reps), 1);
  assert.equal(await page.evaluate(() => rv.results[0][4]), 1);
  assert.deepEqual(D.errors, []);
});
