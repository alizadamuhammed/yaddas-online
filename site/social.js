'use strict';
// Friends with an online account (stage 4, supabase/004_friends.sql): search by username,
// requests (sent, received), accept / decline, the friends list, ending a friendship.
// The old way (a friend's GitHub repo and read-only token, friends.js) stays: as it is
// when signed out, and as a secondary "Köhnə üsul" entry when signed in.

const socialDialog = $('#social-dialog');
// rows: friendships the server shows me; people: id -> profile row
let social = { rows: [], people: new Map(), loaded: false, uid: null };

const SOCIAL_LIMIT = 10;   // search results
const otherOf = r => (r.requester === account.user?.id ? r.addressee : r.requester);
const relationTo = id => social.rows.find(r => otherOf(r) === id) || null;

function socialErrorText(err) {
  const msg = String(err?.message || err || '');
  if (!navigator.onLine || /failed to fetch|networkerror|load failed/i.test(msg)) return 'İnternet bağlantısı yoxdur.';
  if (err?.code === '42P01' || err?.code === 'PGRST205') return 'Bazada dostluq hissəsi yoxdur (supabase/004_friends.sql işlədilməyib).';
  if (err?.code === 'P0001' && /today/.test(msg)) return 'Bu gün çox sorğu göndərmisiniz. Sabah yenidən cəhd edin.';
  if (err?.code === 'P0001' && /pending/.test(msg)) return 'Cavab gözləyən sorğularınız çoxdur (50). Bəzilərini ləğv edin və ya cavab gözləyin.';
  if (err?.code === 'P0001' && (err?.hint === 'friend_declined_cooldown' || /declined/.test(msg))) return 'Bu istifadəçi sorğunuzu bu yaxınlarda qəbul etməyib. Ona 30 gün yenidən sorğu göndərmək olmur.';
  if (err?.code === '23505') return 'Bu istifadəçi ilə artıq sorğu və ya dostluq var.';
  if (err?.code === '23503') return 'Bu istifadəçi artıq yoxdur (hesabı silinib).';
  if (err?.status === 401 || /jwt/i.test(msg)) return 'Sessiyanın vaxtı bitib: yenidən daxil olun.';
  return 'Xəta: ' + (msg || 'naməlum');
}
const socialMsg = (text, ok = false) => { const m = $('#social-msg'); m.textContent = text; m.classList.toggle('ok', ok); };

// ---------- Loading ----------
async function loadSocial() {
  const uid = account.user?.id;
  if (!sb || !uid) return;
  const { data, error } = await sb.from('friendships').select('requester, addressee, status, created_at, accepted_at');
  if (error) throw error;
  if (account.user?.id !== uid) return;   // signed out or switched meanwhile
  // All of them, every time: a friend may have changed name or picture since.
  const ids = [...new Set(data.map(r => (r.requester === uid ? r.addressee : r.requester)))];
  if (ids.length) {
    const { data: profs, error: e2 } = await sb.from('profiles').select('id, ' + PROFILE_COLS).in('id', ids);
    if (e2) throw e2;
    for (const p of profs) social.people.set(p.id, p);
  }
  if (account.user?.id !== uid) return;
  social = { ...social, rows: data, loaded: true, uid };
  updateSocialBadge();
}

function updateSocialBadge() {
  const n = social.rows.filter(r => r.status === 'pending' && r.addressee === account.user?.id).length;
  $('#count-social').textContent = n ? `${n} sorğu` : '';
}

// ---------- Drawing ----------
function socialRow(p, ...acts) {
  return el('div', { className: 'social-row' }, profileCard(p, { size: 44 }), el('div', { className: 'acts' }, ...acts.filter(Boolean)));
}
const actBtn = (text, fn, cls = '') => el('button', { type: 'button', className: cls, textContent: text, onclick: e => fn(e.currentTarget) });

function renderSocial() {
  const me = account.user?.id;
  const person = id => social.people.get(id) || { id, username: '…' };
  const incoming = social.rows.filter(r => r.status === 'pending' && r.addressee === me);
  const outgoing = social.rows.filter(r => r.status === 'pending' && r.requester === me);
  const friendsNow = social.rows.filter(r => r.status === 'accepted')
    .sort((a, b) => person(otherOf(a)).username.localeCompare(person(otherOf(b)).username));
  $('#social-in').replaceChildren(...incoming.map(r => socialRow(person(r.requester),
    actBtn('Qəbul et', b => socialAct(b, 'accept', r.requester), 'primary'),
    actBtn('İmtina', b => socialAct(b, 'remove', r.requester)))));
  $('#social-out').replaceChildren(...outgoing.map(r => socialRow(person(r.addressee),
    actBtn('Ləğv et', b => socialAct(b, 'remove', r.addressee)))));
  $('#social-friends').replaceChildren(...friendsNow.map(r => socialRow(person(otherOf(r)),
    actBtn('Dostluğu bitir', b => socialAct(b, 'end', otherOf(r)), 'danger'))));
  $('#social-in-box').hidden = !incoming.length;
  $('#social-out-box').hidden = !outgoing.length;
  $('#social-count').textContent = friendsNow.length ? `(${friendsNow.length})` : '';
  $('#social-empty').hidden = !social.loaded || friendsNow.length > 0;
  renderSearch();
}

// What can be done with someone found by the search.
function searchActs(p) {
  const r = relationTo(p.id);
  if (!r) return actBtn('Sorğu göndər', b => socialAct(b, 'send', p.id), 'primary');
  if (r.status === 'accepted') return el('span', { className: 'muted', textContent: 'Dostsunuz' });
  if (r.addressee === account.user?.id) return actBtn('Qəbul et', b => socialAct(b, 'accept', p.id), 'primary');
  return el('span', { className: 'muted', textContent: 'Sorğu göndərilib' });
}

let searchHits = [];
function renderSearch() {
  $('#social-results').replaceChildren(...searchHits.map(p => socialRow(p, searchActs(p))));
}

// Prefix search on usernames (profiles are readable by every signed-in user).
let searchTimer = null, searchSeq = 0;
const likeEscape = s => s.replace(/[\\%_]/g, '\\$&');
async function runSearch() {
  const q = $('#social-q').value.trim().replace(/^@/, '').toLowerCase();
  const seq = ++searchSeq;
  if (q.length < 2 || !/^[a-z0-9_]+$/.test(q)) {
    searchHits = [];
    renderSearch();
    if (q && !/^[a-z0-9_]+$/.test(q)) socialMsg('İstifadəçi adında yalnız kiçik latın hərfləri, rəqəm və _ olur.');
    else socialMsg('');
    return;
  }
  try {
    const { data, error } = await sb.from('profiles').select('id, ' + PROFILE_COLS)
      .ilike('username', likeEscape(q) + '%').neq('id', account.user.id).order('username').limit(SOCIAL_LIMIT);
    if (error) throw error;
    if (seq !== searchSeq) return;   // a newer search is under way
    searchHits = data.filter(p => p.username.startsWith(q));
    for (const p of searchHits) social.people.set(p.id, p);
    socialMsg(searchHits.length ? '' : 'Belə istifadəçi tapılmadı.');
    renderSearch();
    $('#social-results').dataset.q = q;   // which search the list shows
  } catch (err) {
    if (seq === searchSeq) socialMsg(socialErrorText(err));
  }
}
$('#social-q').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 300); });

// ---------- Actions ----------
async function socialAct(btn, kind, other) {
  const me = account.user?.id;
  if (!sb || !me) return;
  const name = '@' + (social.people.get(other)?.username || '');
  if (kind === 'end' && !confirm(`${name} ilə dostluq bitirilsin? O, sizin dostlar siyahınızdan çıxacaq (siz də onunkundan).`)) return;
  btn.disabled = true;
  try {
    let res;
    if (kind === 'send') res = await sb.from('friendships').insert({ addressee: other });
    else if (kind === 'accept') res = await sb.from('friendships').update({ status: 'accepted' }).eq('requester', other).eq('addressee', me).select();
    else {
      const r = relationTo(other);   // one row per pair, in whichever direction it was sent
      if (!r) throw new Error('Bu sorğu artıq yoxdur.');
      res = await sb.from('friendships').delete().eq('requester', r.requester).eq('addressee', r.addressee);
    }
    if (res.error) throw res.error;
    if (kind === 'accept' && !res.data?.length) throw new Error('Sorğu artıq yoxdur (ləğv edilib).');
    socialMsg({ send: `${name} istifadəçisinə sorğu göndərildi.`, accept: `${name} artıq dostunuzdur.`, remove: '', end: `${name} ilə dostluq bitdi.` }[kind], true);
  } catch (err) {
    // They sent us one meanwhile: say so (the list below now shows it with "Qəbul et").
    socialMsg(err?.code === '23505' ? `${name} ilə artıq sorğu var: aşağıdakı siyahıya baxın.` : socialErrorText(err));
  }
  try { await loadSocial(); } catch { /* the message above says enough */ }
  renderSocial();
}

// ---------- Window, menu ----------
async function openSocial() {
  $('#menu-sheet').open && $('#menu-sheet').close();
  socialMsg('');
  renderSocial();
  socialDialog.open || socialDialog.showModal();
  try { await loadSocial(); renderSocial(); } catch (err) { socialMsg(socialErrorText(err)); }
}
$('#btn-social').addEventListener('click', openSocial);
$('#social-close').addEventListener('click', () => socialDialog.close());
$('#social-refresh').addEventListener('click', openSocial);
$('#social-old').addEventListener('click', () => { socialDialog.close(); openFriends(); });

// Signed in: "Dostlar" comes first, the token way moves down as "Köhnə üsul".
// Signed out: everything as before.
function placeFriendsMenu() {
  const on = !!account.user;
  const old = $('#btn-friends');
  $('#btn-social').hidden = !on;
  old.classList.toggle('secondary', on);
  $('#btn-friends-label').textContent = on ? 'Köhnə üsul (GitHub token): dostların qeydləri' : 'Dostların qeydləri';
  const list = old.parentElement;
  if (on) list.append(old);
  else list.insertBefore(old, $('#btn-social').nextSibling);
}

accountListeners.push(({ user }) => {
  const uid = user?.id || null;
  if (social.uid !== uid) {
    social = { rows: [], people: new Map(), loaded: false, uid };
    searchHits = [];
    $('#social-q').value = '';
    if (socialDialog.open) socialDialog.close();
  }
  placeFriendsMenu();
  updateSocialBadge();
  if (uid) loadSocial().catch(() => {});   // for the badge on the menu
});
