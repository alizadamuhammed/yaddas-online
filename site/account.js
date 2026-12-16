'use strict';
// Online account (Supabase Auth): sign up, sign in, sign out, password reset.
// Off when SUPABASE_ANON_KEY (config.js) is empty: the app then works exactly as before.
// The library (vendor/supabase.js) is loaded only when a key is set.

const AUTH_KEY = 'yaddas-online.auth';
const onlineEnabled = typeof SUPABASE_ANON_KEY === 'string' && SUPABASE_ANON_KEY.length > 0;
let sb = null;                                  // Supabase client, once loaded
const account = { user: null, profile: null };  // signed-in user and their profile row
const accountListeners = [];                    // later stages: fn(account) on every change
const USERNAME_RE = /^[a-z0-9_]{3,20}$/;

function loadSupabaseLib() {
  if (window.supabase?.createClient) return Promise.resolve();
  return new Promise((ok, fail) => {
    document.head.append(el('script', { src: 'vendor/supabase.js', onload: ok, onerror: () => fail(new Error('lib')) }));
  });
}

let sbReady = null;
function initSupabase() {
  if (!onlineEnabled) return Promise.resolve(null);
  sbReady ??= loadSupabaseLib().then(() => {
    sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { storageKey: AUTH_KEY, storage: authStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
    sb.auth.onAuthStateChange((event, session) => {
      // Do not call Supabase inside this callback (it holds the auth lock).
      setTimeout(() => accountChanged(event, session), 0);
    });
    return sb;
  }).catch(err => { sbReady = null; throw err; });
  return sbReady;
}

// Every auth event bumps this; a profile that arrives after a newer event is dropped.
let accountSeq = 0;
const PROFILE_CACHE = uid => `yaddas-online.profile.${uid}`;

async function accountChanged(event, session) {
  const seq = ++accountSeq;
  const user = session?.user ?? null;
  const same = user?.id === account.user?.id;
  account.user = user;
  if (!user) account.profile = null;
  else if (!same) account.profile = cachedProfile(user) || { username: user.user_metadata?.username || null, loading: true };
  renderAccount();
  if (event === 'PASSWORD_RECOVERY') openAccount('newpass');
  if (!same || event === 'INITIAL_SESSION') for (const fn of accountListeners) { try { fn(account); } catch (e) { console.error(e); } }
  if (!user || (same && account.profile && !account.profile.loading)) return;
  const prof = await fetchProfile(user);
  if (seq !== accountSeq || account.user?.id !== user.id) return;   // signed out or switched meanwhile
  account.profile = prof;
  renderAccount();
}

function cachedProfile(user) {
  try { return JSON.parse(localStorage.getItem(PROFILE_CACHE(user.id))); } catch { return null; }
}

// The real profile row. Offline: the last one seen on this device, else nothing
// (never the name asked for at sign-up: it may have been taken and replaced).
const PROFILE_COLS = 'username, display_name, avatar_path, updated_at';
async function fetchProfile(user) {
  try {
    let { data, error } = await sb.from('profiles').select(PROFILE_COLS).eq('id', user.id).maybeSingle();
    // 003_profiles.sql not run yet: no updated_at column.
    if (error?.code === '42703') ({ data, error } = await sb.from('profiles').select('username, display_name, avatar_path').eq('id', user.id).maybeSingle());
    if (error) throw error;
    if (data) {
      lsSet(PROFILE_CACHE(user.id), JSON.stringify(data));
      return data;
    }
  } catch { /* offline or table missing */ }
  return cachedProfile(user);
}

const accountName = () => account.profile?.username || account.user?.email?.split('@')[0] || '';

// A profile row from the server for the signed-in user (after an edit): show and cache it.
function setOwnProfile(uid, data) {
  if (account.user?.id !== uid || !data) return;
  account.profile = data;
  lsSet(PROFILE_CACHE(uid), JSON.stringify(data));
  renderAccount();
}

// Sign-up asked for one name but the server gave another (it was taken).
function nameNote() {
  const asked = account.user?.user_metadata?.username;
  const real = account.profile?.username;
  if (!asked || !real || account.profile.loading || asked === real) return '';
  return `“${asked}” adı artıq tutulmuşdu, sənin istifadəçi adın “${real}” oldu. Onu aşağıda, “Profili redaktə et” bölməsində dəyişə bilərsən.`;
}

function renderAccount() {
  const pill = $('#btn-account');
  pill.hidden = !account.user;
  pill.textContent = account.user ? '👤 ' + accountName() : '';
  $('#account-name').textContent = account.user ? accountName() : '';
  if (accDialog.open && account.user && accMode !== 'newpass') setAccMode('me');
  else if (accDialog.open && !account.user && accMode === 'me') setAccMode('signin');
  else if (accMode === 'me') setAccMode('me');
}

// ---------- Error messages in Azerbaijani ----------
const AUTH_ERRORS = {
  invalid_credentials: 'E-poçt və ya parol yanlışdır.',
  email_not_confirmed: 'E-poçt hələ təsdiqlənməyib. Poçtundakı təsdiq linkinə bas (spam qovluğuna da bax), sonra yenidən daxil ol.',
  user_already_exists: 'Bu e-poçt ilə artıq hesab var. “Giriş”ə keç və ya parolu bərpa et.',
  email_exists: 'Bu e-poçt ilə artıq hesab var. “Giriş”ə keç və ya parolu bərpa et.',
  weak_password: 'Parol çox zəifdir: ən azı 6 simvol olsun, hərf və rəqəm qarışıq olsa daha yaxşıdır.',
  same_password: 'Yeni parol köhnəsi ilə eynidir.',
  email_address_invalid: 'Bu e-poçt ünvanı qəbul olunmadı. Düzgün yazıldığını yoxla.',
  validation_failed: 'Məlumat düzgün deyil. E-poçtu və parolu yoxla.',
  signup_disabled: 'Yeni qeydiyyat hazırda bağlıdır.',
  email_provider_disabled: 'E-poçt ilə qeydiyyat hazırda bağlıdır.',
  over_email_send_rate_limit: 'Çox tez-tez məktub istənildi. Bir neçə dəqiqə gözləyib yenidən cəhd et.',
  over_request_rate_limit: 'Çox sayda cəhd oldu. Bir az gözləyib yenidən cəhd et.',
  user_not_found: 'Belə istifadəçi tapılmadı.',
  session_not_found: 'Sessiyanın vaxtı bitib. Yenidən daxil ol.',
  unexpected_failure: 'Serverdə gözlənilməz xəta oldu. Bir az sonra yenidən cəhd et.',
};
// Older servers send no code: match on the English message instead.
const AUTH_MESSAGES = [
  [/invalid login credentials/i, 'invalid_credentials'],
  [/email not confirmed/i, 'email_not_confirmed'],
  [/already (been )?registered|already exists/i, 'user_already_exists'],
  [/password should be|weak password/i, 'weak_password'],
  [/rate limit|too many/i, 'over_request_rate_limit'],
  [/signups? not allowed|signups? (are )?disabled/i, 'signup_disabled'],
  [/invalid.*email|email.*invalid/i, 'email_address_invalid'],
  [/database error saving new user/i, 'unexpected_failure'],
];
function authErrorText(err) {
  if (!err) return '';
  const msg = String(err.message || err);
  if (err.name === 'AuthRetryableFetchError' || /failed to fetch|networkerror|load failed/i.test(msg) || !navigator.onLine)
    return 'İnternet bağlantısı yoxdur və ya server cavab vermir.';
  if (msg === 'lib') return 'Hesab kitabxanası yüklənmədi. İnterneti yoxlayıb səhifəni yeniləyin.';
  const code = AUTH_ERRORS[err.code] ? err.code : AUTH_MESSAGES.find(([re]) => re.test(msg))?.[1];
  return AUTH_ERRORS[code] || `Xəta: ${msg}`;
}

// ---------- Dialog ----------
const accDialog = $('#account-dialog');
const accForm = $('#account-form');
let accMode = 'signin';   // 'off' | 'signin' | 'signup' | 'reset' | 'newpass' | 'me'
const ACC_TITLES = { off: 'Hesab', signin: 'Hesaba giriş', signup: 'Yeni hesab', reset: 'Parolu bərpa et', newpass: 'Yeni parol', me: 'Hesab' };
const ACC_SUBMIT = { signin: 'Daxil ol', signup: 'Qeydiyyatdan keç', reset: 'Link göndər', newpass: 'Parolu dəyiş' };

function accMsg(text, ok = false) {
  const m = $('#acc-msg');
  m.textContent = text;
  m.classList.toggle('ok', ok);
}

function setAccMode(mode) {
  if (mode !== accMode) accMsg('');   // a message stays while the mode stays (e.g. "Daxil oldunuz.")
  accMode = mode;
  accForm.querySelectorAll('[data-acc]').forEach(n => { n.hidden = !n.dataset.acc.split(' ').includes(mode); });
  accForm.querySelectorAll('.seg [data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === mode));
  $('#acc-title').textContent = ACC_TITLES[mode];
  $('#acc-submit').textContent = ACC_SUBMIT[mode] || '';
  accForm.password.autocomplete = mode === 'signin' ? 'current-password' : 'new-password';
  if (mode === 'me') {
    $('#acc-email').textContent = account.user?.email || '';
    $('#acc-name-note').textContent = nameNote();
    if (typeof renderOwnProfile === 'function') renderOwnProfile();
    if (typeof updateMoveButton === 'function') updateMoveButton();
  }
}

async function openAccount(mode) {
  $('#menu-sheet').open && $('#menu-sheet').close();
  if (!onlineEnabled) { setAccMode('off'); accDialog.open || accDialog.showModal(); return; }
  if (!accDialog.open) accMsg('');
  setAccMode(mode || (account.user ? 'me' : 'signin'));
  accDialog.open || accDialog.showModal();
  try { await initSupabase(); } catch (err) { accMsg(authErrorText(err)); }
}

$('#btn-account-menu').addEventListener('click', () => openAccount());
// Not connected yet: say so in the menu itself (the window only explains it).
if (!onlineEnabled) {
  $('#account-menu-label').textContent = 'Hesab (tezliklə)';
  $('#btn-account-menu').classList.add('secondary');
}
$('#btn-account').addEventListener('click', () => openAccount());
$('#acc-close').addEventListener('click', () => accDialog.close());
accForm.querySelectorAll('.seg [data-mode]').forEach(b => b.addEventListener('click', () => setAccMode(b.dataset.mode)));
$('#acc-forgot').addEventListener('click', () => setAccMode('reset'));
$('#acc-back').addEventListener('click', () => setAccMode('signin'));
accForm.username.addEventListener('input', e => {
  const v = e.target.value.toLowerCase().replace(/\s/g, '_');
  if (v !== e.target.value) e.target.value = v;
});

// Where links in sign-up and reset emails lead back to.
const appUrl = () => location.origin + location.pathname;

accForm.addEventListener('submit', async e => {
  e.preventDefault();
  if (!['signin', 'signup', 'reset', 'newpass'].includes(accMode)) return;
  const email = accForm.email.value.trim();
  const password = accForm.password.value;
  const username = accForm.username.value.trim().toLowerCase();
  if (accMode !== 'newpass' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { accMsg('E-poçt ünvanını düzgün yaz.'); return; }
  if (accMode === 'signup' && !USERNAME_RE.test(username)) { accMsg('İstifadəçi adı 3–20 simvol olmalıdır: kiçik latın hərfləri, rəqəm və _.'); return; }
  if (accMode !== 'reset' && password.length < 6) { accMsg('Parol ən azı 6 simvol olmalıdır.'); return; }

  const btn = $('#acc-submit');
  btn.disabled = true;
  accMsg('Gözləyin…', true);
  try {
    await initSupabase();
    if (accMode === 'signin') {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
      accForm.password.value = '';
      setAccMode('me');
      accMsg('Daxil oldun.', true);
    } else if (accMode === 'signup') {
      const { data, error } = await sb.auth.signUp({
        email, password,
        options: { data: { username }, emailRedirectTo: appUrl() },
      });
      if (error) throw error;
      accForm.password.value = '';
      // With email confirmation on, an existing address comes back as a user with no identities.
      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) throw { code: 'user_already_exists' };
      if (!data.session) {
        setAccMode('signin');
        accForm.email.value = email;
        accMsg(`Təsdiq məktubu ${email} ünvanına göndərildi. Məktubdakı linkə bas (spam qovluğuna da bax), sonra burada daxil ol.`, true);
      } else {
        setAccMode('me');
        accMsg('Hesab yaradıldı, daxil oldun.', true);
      }
    } else if (accMode === 'reset') {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: appUrl() });
      if (error) throw error;
      accMsg('Bu e-poçt ilə hesab varsa, parolu yeniləmək üçün link göndərildi. Linkə basanda bu sayt açılacaq və yeni parol soruşulacaq.', true);
    } else if (accMode === 'newpass') {
      const { error } = await sb.auth.updateUser({ password });
      if (error) throw error;
      accForm.password.value = '';
      setAccMode('me');
      accMsg('Parol dəyişdirildi.', true);
    }
  } catch (err) {
    accMsg(authErrorText(err));
  } finally {
    btn.disabled = false;
  }
});

$('#acc-signout').addEventListener('click', async () => {
  if (!sb) return;
  if (typeof cloudBeforeSignOut === 'function' && !(await cloudBeforeSignOut())) return;
  const { error } = await sb.auth.signOut();
  // Server unreachable: still forget the session on this device.
  if (error) await sb.auth.signOut({ scope: 'local' });
  accDialog.close();
});

// A link from an email that failed (expired, already used): explain it and clean the address bar.
const LINK_ERRORS = {
  otp_expired: 'E-poçtdakı linkin vaxtı bitib və ya o artıq istifadə olunub. Yenidən daxil ol; parolu bərpa edirdinsə, yeni link istə.',
  access_denied: 'E-poçtdakı link qəbul olunmadı. Yenidən cəhd et.',
};
function handleLinkError() {
  const params = new URLSearchParams(location.hash.slice(1) + '&' + location.search.slice(1));
  if (!params.has('error_description') && !params.has('error_code')) return false;
  const code = params.get('error_code') || params.get('error');
  history.replaceState(history.state, '', location.pathname);
  const text = LINK_ERRORS[code] || `E-poçtdakı link işləmədi: ${params.get('error_description') || code}`;
  openAccount('signin').then(() => accMsg(text));
  return true;
}

// A saved session or a link from an email: start the client right away.
// The session lives in IndexedDB (store.js: authStorage); an older one may still be in localStorage.
// An account remembered without a session also starts it: the client then reports "signed out".
if (onlineEnabled && !handleLinkError()) {
  if (localStorage.getItem(AUTH_KEY) || /access_token=|type=recovery|[?&]code=/.test(location.hash + location.search)) initSupabase().catch(() => {});
  else {
    Promise.all([authStorage.getItem(AUTH_KEY), kvGet(UID_KEY).catch(() => null)])
      .then(([session, uid]) => { if (session || uid || scopeUid) initSupabase().catch(() => {}); })
      .catch(() => {});
  }
}
