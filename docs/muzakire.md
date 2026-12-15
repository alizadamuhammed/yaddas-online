# Müzakirə jurnalı



## 2026-12-15 · Usta · Mərhələ 1 (Giriş və baza)

### Nə edildi
- `supabase/001_schema.sql`: `profiles`, `items`, trigger-lər, RLS, grant-lar. Təkrar işlədilə bilər.
- `supabase/test/run.sh`: müvəqqəti lokal PostgreSQL 16 qaldırır (`/usr/lib/postgresql/16/bin`, docker daemon yoxdur),
  `00_mock_auth.sql` ilə `auth` sxemini simulyasiya edir, sxemi **iki dəfə** işlədir, sonra `10_rls_test.sql`.
- `site/vendor/supabase.js`: `@supabase/supabase-js` 2.120.1 UMD, npm registry-dən (`npm pack`). Versiya, hash, lisenziya: `site/vendor/README.md`.
- `site/config.js`, `site/account.js`, `index.html`-də `#account-dialog`, menyuda "👤 Hesab", başlıqda `#btn-account` göstəricisi.
- `tests/`: Playwright + `node:test`, saxta Supabase (`tests/helpers.js`). İşlətmək: `node --test tests/*.test.js`.

### Qərarlar və səbəblər
1. **Postgres: docker əvəzinə lokal binar.** Docker CLI var, daemon yoxdur. `/usr/lib/postgresql/16/bin` var, `runuser -u postgres` ilə işləyir.
2. **Username tutulubsa, qeydiyyat sınmır.** Trigger metadata-dakı ad etibarsız və ya tutulubsa emailin əvvəlindən + 6 təsadüfi rəqəm yaradır
   (prefiks 3 simvoldan qısadırsa, əvvəlinə `user` qoyulur). Alternativ: trigger-də xəta atmaq. Amma onda Supabase yalnız
   "Database error saving new user" qaytarır və istifadəçi səbəbi bilmir. `anon`-a heç nə verilmədiyi üçün qeydiyyatdan əvvəl adın boş olub-olmadığını yoxlamaq da olmur.
   Nəticə: hesab yaranır, "Hesab" pəncərəsində real ad görünür, Mərhələ 3-də dəyişmək olacaq. **Açıq sual**: bəlkə `username_available(text)` RPC-ni anon-a açmaq?
3. **Username: unikal indeks `lower(username)` üzərində**, check `^[a-z0-9_]{3,20}$`. Check onsuz da kiçik hərf tələb edir, indeks gələcək dəyişikliklərdən qoruyur.
4. **profiles üçün dar grant**: `select` + yalnız `update (username, display_name, avatar_path)`. `id`, `created_at` dəyişdirilə bilmir,
   insert və delete yoxdur: sətri trigger yaradır, `auth.users` silinəndə cascade ilə silinir. Tapşırıqdakı "select, insert, update, delete" items üçün tam verilib.
5. **items.owner `default auth.uid()`**: klient `owner` göndərməsə də düzgün olur; RLS `with check (owner = auth.uid())` başqasının adına yazmağı bağlayır.
   `id` uzunluğu 1–200 ilə məhdudlaşdırılıb. `server_updated` trigger ilə hər insert/update-də `now()` olur, klientin göndərdiyi dəyər nəzərə alınmır.
6. **İndekslər**: `(owner, server_updated)` Mərhələ 2-də "sondan bəri dəyişənlər" sorğusu üçün; `(visibility, server_updated) where visibility <> 'private' and not deleted` Mərhələ 4–5 lentləri üçün.
7. **Kitabxana tənbəl yüklənir.** Açar boşdursa `vendor/supabase.js` (223 KB) heç yüklənmir və Supabase-ə heç bir sorğu getmir (testlə yoxlanılıb).
   Açar varsa, yalnız "Hesab" açılanda, saxlanmış sessiya olanda və ya URL-də email linkindən gələn token olanda yüklənir. Fayl SW keşinə düşür, oflayn da açılır.
8. **Global ad**: UMD `window.supabase` yaradır, ona görə klient `sb` adlanır. Gələcək mərhələlər üçün `account` obyekti və `accountListeners` massivi var.
9. **Parol bərpası tam axındır**: `resetPasswordForEmail(redirectTo: saytın ünvanı)` → linkdən qayıdanda `PASSWORD_RECOVERY` hadisəsi → "Yeni parol" pəncərəsi → `updateUser`.
   Implicit flow (supabase-js standartı), token URL-in `#`-indən oxunur və təmizlənir.
10. **Çıxış oflayn da işləyir**: server əlçatmazdırsa `signOut({scope:'local'})` ilə bu cihazdakı sessiya silinir.
11. **Xəta tərcüməsi**: əvvəl `error.code` (yeni serverlər), sonra ingiliscə mətn üzrə regex, sonra "Xəta: …" ilə orijinal.
    Email təsdiqi açıq olanda mövcud email üçün Supabase xəta yox, `identities: []` olan istifadəçi qaytarır, bu da "artıq hesab var" kimi göstərilir.
12. **Kiçik düzəliş**: `input[type=email]` və `input[type=url]` stilsiz idi (url köhnə xəta idi), `style.css`-də ümumi input qaydasına əlavə edildi.

### Səhər istifadəçinin etməli olduqları
1. Supabase → SQL Editor → `supabase/001_schema.sql`-i yapışdır, Run. (`supabase/test/` qovluğunu orada İŞLƏTMƏ: o, saxta auth sxemidir.)
2. Project Settings → API → anon/publishable açarı `site/config.js`-dəki `SUPABASE_ANON_KEY`-ə yaz.
3. Authentication → URL Configuration: Site URL və Redirect URLs-ə saytın ünvanını əlavə et (təsdiq və parol bərpası linkləri ora qayıdır).
4. Email təsdiqi istəyə bağlıdır: kod hər iki rejimi izah edir.

### Test nəticələri
- SQL: `supabase/test/run.sh` → sxem 2 dəfə xətasız, "RLS TESTLƏRİ KEÇDİ". Neqativ yoxlama: items oxuma policy-si `using (true)` ediləndə test "B must see only 2 own rows" ilə yıxılır.
- Playwright: 12/12 keçir (3 dəfə ardıcıl).

### Tənqidçidən xahiş
- RLS: `10_rls_test.sql`-də əskik ssenari varmı? (məs. `upsert` ilə başqasının `(owner,id)`-sinə yazmaq, `update ... set owner`.)
- `handle_new_user` (`security definer`) və `items_touch` `set search_path = ''` ilə yazılıb, bütün adlar tam (`public.profiles`). Gözdən qaçan qeyri-tam ad varmı?
- Username fallback qərarı (2-ci bənd) UX baxımından qəbul ediləndirmi?
- `account.js`-də `onAuthStateChange` içində `setTimeout` istifadəsi (auth lock deadlock-dan qaçmaq üçün) düzgündürmü?
- `vendor/supabase.js`-in hash-i README-dəki ilə uyğun gəlirmi (`sha256sum site/vendor/supabase.js`)?
