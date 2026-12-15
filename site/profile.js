'use strict';
// Profiles (stage 3): your own profile in the "Hesab" window (username, display name,
// picture, numbers), and profileCard() — the small card for anyone's profile that
// friends and search use from stage 4 on.
// Pictures: public bucket "avatars", one file per user, '<uid>/avatar.jpg' (003_profiles.sql).

const AVATAR_PX = 256;

function avatarUrl(p) {
  if (!p?.avatar_path) return null;
  const v = p.updated_at ? Date.parse(p.updated_at) : 0;   // a new picture gets a new address
  return `${SUPABASE_URL}/storage/v1/object/public/avatars/${p.avatar_path.split('/').map(encodeURIComponent).join('/')}${v ? '?v=' + v : ''}`;
}

// A round picture; the first letter of the name until it loads (or when there is none, or offline).
function avatarEl(p, size = 40) {
  const name = p?.display_name || p?.username || '?';
  const box = el('span', { className: 'avatar' });
  box.setAttribute('aria-hidden', 'true');
  box.style.setProperty('--size', size + 'px');
  box.style.setProperty('--h', tagHue(p?.username || name));
  box.append(el('span', { className: 'avatar-letter', textContent: [...name][0].toLocaleUpperCase('az') }));
  const url = avatarUrl(p);
  if (url) {
    const img = el('img', { alt: '', src: url, decoding: 'async' });
    img.addEventListener('load', () => box.classList.add('has-img'));
    img.addEventListener('error', () => img.remove());
    box.append(img);
  }
  return box;
}

const STAT_NAMES = [['fact', 'fakt'], ['quote', 'material'], ['question', 'sual'], ['session', 'təkrar']];
const statsText = s => STAT_NAMES.map(([k, name]) => `${s[k] || 0} ${name}`).join(' · ');

// Your own numbers come from your notes (an account's notes are the server's copy).
function myStats() {
  const s = {};
  for (const i of live()) s[i.type] = (s[i.type] || 0) + 1;
  return s;
}

// Anyone's profile row { username, display_name, avatar_path, updated_at }.
// stats: optional counts; onclick: makes the card a button.
function profileCard(p, { stats = null, size = 56, onclick = null } = {}) {
  const card = onclick ? el('button', { type: 'button', className: 'profile-card', onclick }) : el('div', { className: 'profile-card' });
  const text = el('div', { className: 'pc-text' },
    el('b', { className: 'pc-name', textContent: p.display_name || p.username }),
    el('span', { className: 'pc-user', textContent: '@' + p.username }),
    stats ? el('span', { className: 'pc-stats', textContent: statsText(stats) }) : null);
  card.append(avatarEl(p, size), text);
  return card;
}

// Another user's profile by id or username (stage 4: friends, search).
async function getProfile({ id, username }) {
  await initSupabase();
  let q = sb.from('profiles').select('id, ' + PROFILE_COLS);
  q = id ? q.eq('id', id) : q.eq('username', String(username).toLowerCase());
  const { data, error } = await q.maybeSingle();
  if (error) throw error;
  return data;
}

// ---------- Your own profile in the "Hesab" window ----------
const unameInput = $('#acc-new-username');
const displayInput = $('#acc-display');

function renderOwnProfile() {
  const p = account.profile;
  if (!account.user || !p?.username) { $('#acc-card').replaceChildren(); return; }
  $('#acc-card').replaceChildren(profileCard(p, { stats: myStats(), size: 64 }));
  // Fill the form, unless the user is typing in it.
  if (!$('#acc-edit').contains(document.activeElement)) {
    unameInput.value = p.username;
    displayInput.value = p.display_name || '';
    unameHint('');
  }
  $('#acc-avatar-del').hidden = !p.avatar_path;
}

function profileErrorText(err) {
  const msg = String(err?.message || err || '');
  if (!navigator.onLine || /failed to fetch|networkerror|load failed/i.test(msg)) return 'İnternet bağlantısı yoxdur. Profil dəyişmədi.';
  if (err?.code === '23505' && (err?.hint === 'username_reserved' || /recently/.test(msg))) return 'Bu ad yaxınlarda başqasında olub: 30 gün yalnız əvvəlki sahibi götürə bilər. Başqasını seçin.';
  if (err?.code === 'P0001' && (err?.hint === 'username_change_limit' || /username changes/.test(msg))) return 'İstifadəçi adını son 30 gündə çox dəyişmisiniz. Bir az sonra yenidən cəhd edin.';
  if (err?.code === '23505') return 'Bu istifadəçi adı artıq tutulub. Başqasını seçin.';
  if (err?.code === '23514' && /username/.test(msg)) return 'İstifadəçi adı 3–20 simvol olmalıdır: kiçik latın hərfləri, rəqəm və _.';
  if (err?.code === '23514' && /display_name/.test(msg)) return 'Görünən ad ən çox 50 simvol ola bilər, sətir keçidi və görünməz simvollar olmadan.';
  if (err?.code === '23514' && /avatar/.test(msg)) return 'Şəklin yolu qəbul olunmadı (supabase/003_profiles.sql işlədilməyib?).';
  if (err?.code === '42703' || err?.code === '42883' || err?.code === 'PGRST202') return 'Bazada profil hissəsi yoxdur (supabase/003_profiles.sql işlədilməyib).';
  if (err?.status === 401 || /jwt/i.test(msg)) return 'Sessiyanın vaxtı bitib: yenidən daxil olun.';
  return 'Xəta: ' + (msg || 'naməlum');
}

async function updateOwnProfile(patch) {
  const uid = account.user.id;
  const { data, error } = await sb.from('profiles').update(patch).eq('id', uid).select(PROFILE_COLS).single();
  if (error) throw error;
  setOwnProfile(uid, data);
  // The sign-up name in the session goes along, so the "name was taken" note no longer shows.
  if (patch.username) sb.auth.updateUser({ data: { username: patch.username } }).catch(() => {});
  return data;
}

// Live check while typing: format first, then (after a pause) whether it is free.
let unameTimer = 0, unameSeq = 0;
function unameHint(text, ok = false) {
  const h = $('#acc-uname-hint');
  h.textContent = text || '3–20 simvol: kiçik latın hərfləri, rəqəm və _';
  h.classList.toggle('bad', !!text && !ok);
  h.classList.toggle('good', ok);
}
unameInput.addEventListener('input', () => {
  const v = unameInput.value.toLowerCase().replace(/\s/g, '_');
  if (v !== unameInput.value) unameInput.value = v;
  clearTimeout(unameTimer);
  const seq = ++unameSeq;
  if (!v || v === account.profile?.username) { unameHint(''); return; }
  if (!USERNAME_RE.test(v)) { unameHint('3–20 simvol olmalıdır: yalnız kiçik latın hərfləri, rəqəm və _'); return; }
  unameHint('Yoxlanılır…', true);
  unameTimer = setTimeout(async () => {
    try {
      const { data, error } = await sb.rpc('username_available', { name: v });
      if (seq !== unameSeq) return;
      if (error) throw error;
      unameHint(data ? `✓ “${v}” boşdur` : `“${v}” artıq tutulub`, !!data);
    } catch { if (seq === unameSeq) unameHint(''); }   // offline: the save will say it
  }, 400);
});

// Same list as the profiles_display_name_clean check (supabase/003_profiles.sql). U+FE0F (emoji style) stays allowed.
// U+200C (non-joiner, normal in Arabic-script names) stays too, but only between two visible characters.
const INVISIBLE_RE = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B\u200D-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\u3164\uFEFF\uFFA0]/g;
const cleanDisplayName = s => s.replace(INVISIBLE_RE, '').replace(/\s+/g, ' ').trim()
  .replace(/\u200C{2,}/g, '\u200C').replace(/(^|\s)\u200C+/g, '$1').replace(/\u200C+(?=\s|$)/g, '').trim();

$('#acc-save-profile').addEventListener('click', async () => {
  const p = account.profile;
  if (!sb || !account.user || !p || p.loading) { accMsg('Profil hələ yüklənməyib. Bir az sonra yenidən cəhd edin.'); return; }
  const username = unameInput.value.trim().toLowerCase();
  // Invisible characters (zero-width, direction marks…) would let a name look like someone else's.
  const display = cleanDisplayName(displayInput.value);
  if (!USERNAME_RE.test(username)) { accMsg('İstifadəçi adı 3–20 simvol olmalıdır: kiçik latın hərfləri, rəqəm və _.'); return; }
  if ([...display].length > 50) { accMsg('Görünən ad ən çox 50 simvol ola bilər.'); return; }
  const patch = {};
  if (username !== p.username) patch.username = username;
  if ((display || null) !== (p.display_name || null)) patch.display_name = display || null;
  if (!Object.keys(patch).length) { accMsg('Dəyişiklik yoxdur.', true); return; }
  const btn = $('#acc-save-profile');
  btn.disabled = true;
  accMsg('Gözləyin…', true);
  try {
    await updateOwnProfile(patch);
    document.activeElement?.blur();
    renderOwnProfile();
    accMsg('Profil yeniləndi.', true);
  } catch (err) {
    accMsg(profileErrorText(err));
  } finally {
    btn.disabled = false;
  }
});

// ---------- Picture ----------
// Square, centred, 256 px JPEG (~20–40 KB): small enough for lists of friends.
async function makeAvatar(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const side = Math.min(bmp.width, bmp.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.min(AVATAR_PX, side);
  canvas.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  return new Promise((ok, fail) => canvas.toBlob(b => (b ? ok(b) : fail(new Error('image'))), 'image/jpeg', 0.85));
}

async function avatarStorageError(res) {
  const text = await res.text().catch(() => '');
  if (/bucket not found/i.test(text)) return new Error('Storage-də "avatars" bucket-i yoxdur (supabase/003_profiles.sql işlədilməyib).');
  if (res.status === 413 || /too large|exceeded/i.test(text)) return new Error('Şəkil çox böyükdür.');
  return Object.assign(new Error(`Şəkil yüklənmədi (${res.status})`), { status: res.status });
}

$('#acc-avatar-input').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file || !account.user) return;
  const uid = account.user.id;
  const label = $('#acc-avatar-label');
  label.textContent = 'Yüklənir…';
  try {
    let blob;
    try { blob = await makeAvatar(file); } catch { throw new Error('Bu fayl şəkil kimi oxunmadı.'); }
    const res = await storageFetch('POST', `avatars/${uid}/avatar.jpg`, blob);
    if (!res.ok) throw await avatarStorageError(res);
    await updateOwnProfile({ avatar_path: `${uid}/avatar.jpg` });   // also a new updated_at: the new address
    accMsg('Profil şəkli yeniləndi.', true);
  } catch (err) {
    accMsg(err.code || err.status ? profileErrorText(err) : (err.message === 'Failed to fetch' ? profileErrorText(err) : err.message));
  } finally {
    label.textContent = '🖼 Şəkil seç';
  }
});

$('#acc-avatar-del').addEventListener('click', async () => {
  if (!account.user || !confirm('Profil şəkli silinsin?')) return;
  const uid = account.user.id;
  try {
    await updateOwnProfile({ avatar_path: null });   // first the profile: a missing file behind a path would show broken
    const res = await storageFetch('DELETE', `avatars/${uid}/avatar.jpg`);
    if (!res.ok && res.status !== 404) console.warn('avatar file not deleted', res.status);
    accMsg('Profil şəkli silindi.', true);
  } catch (err) {
    accMsg(profileErrorText(err));
  }
});
