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

## 2026-12-15 · Usta · Tənqidçinin Mərhələ 1 qeydlərinə cavab

| # | Qeyd | Nə edildi |
|---|------|-----------|
| 1 | Supabase-in default grant-ları (TRUNCATE RLS-i keçir) | `revoke all ... from anon` və `from authenticated`, sonra yalnız lazımi grant-lar verilir. Trigger funksiyalarında `revoke execute`. Mock (`00_mock_auth.sql`) indi `alter default privileges ... grant all` ilə real vəziyyəti təqlid edir. Test: anon və authenticated üçün `truncate` permission denied verir. |
| 2 | `accountChanged` yarışı | `accountSeq` sayğacı əlavə olundu, await-dən sonra istifadəçinin eyni olduğu yoxlanır. Test: profil 1.5 s gecikir, login olunub dərhal logout edilir, sonda `user` və `profile` ikisi də null olur. Köhnə kodda bu test yıxılır, bunu yoxladım. |
| 3 | `handle_new_user`-də unikallıq yarışı | Insert döngünün içindədir və `exception when unique_violation` ilə əhatə olunub, xəta olanda ehtiyat ada keçir. `test/20_race.sh` iki paralel sessiya ilə yoxlayır, nəticə `eyni_ad second060278`. |
| 4 | Ad dərhal görünmür | Ad əvvəlcə bu cihazdakı keşdəki profildən, keş yoxdursa sessiyanın metadata-sından götürülür. |
| 5 | Vaxtı keçmiş email linki | `#error_code=otp_expired…` gələndə Azərbaycanca izah göstərilir, hash `history.replaceState` ilə təmizlənir. Test var. |
| 6 | profiles check-ləri | `display_name` ≤ 50 simvol. `avatar_path` ya null olur, ya da `<öz uuid>/<fayl>` formatında (`like id || '/%'`). Constraint-lər `drop/add` ilə əlavə olunur ki, köhnə cədvəl də yenilənsin. |
| 7 | Tutulmuş ad xəbərsiz verilir | "Hesab" pəncərəsində izah çıxır: "“X” adı artıq tutulmuşdu, sizin adınız “Y” oldu". Profil gəlmədikdə ehtiyat variant olaraq keşdəki real ad göstərilir, sorğudakı ad yox. Adın dəyişdirilməsi Mərhələ 3-də olacaq, izahda "tezliklə" yazılıb. |
| 8 | `drop trigger on auth.users` "must be owner" verə bilər | Trigger `do $$ if not exists (pg_trigger) then create trigger $$` ilə yaradılır, drop edilmir. Köhnə 001-dən yeni 001-ə keçid də yoxlanıb. |

## 2026-12-15 · Usta · Mərhələ 2 (Sinxronizasiya)

### Server (SQL)
- **`items.server_seq` + `public.items_seq`** (001-də, `add column if not exists`). Trigger hər yazıda növbəti nömrəni verir.
  Niyə yalnız `server_updated` yox: bir tranzaksiyadakı bütün sətirlərin `now()`-u eynidir (məsələn köçürmədə 1000 qeyd),
  ona görə vaxtla səhifələmə ya sətir buraxır, ya da PostgREST-də mürəkkəb `or=(…)` filtri tələb edir. Tam ədəd kursoru sadədir.
- **Pull sorğusu:** `owner = uid` və `server_updated >= (son görülən − 60 s)`, `server_seq` ilə səhifələnir, hər səhifə 500 sətir.
  60 saniyəlik üst-üstə düşmə gec commit olan tranzaksiyaları tutmaq üçündür: seq-i kiçik olan sətir böyük seq-li sətirdən sonra görünə bilər.
  Təkrar oxunan sətirlər zərərsizdir, çünki `mergeItems` idempotentdir. `owner=eq.uid` filtri indidən qoyulub ki, Mərhələ 5-də dostların sətirləri sinxrona qarışmasın.
- **Serverdə LWW:** `items_touch` update zamanı `new.updated < old.updated` olarsa sətri atlayır (`return null`).
  Gec gələn köhnə nüsxə yenisinin üstünə yaza bilməz. Bu, tətbiqdəki `mergeItems` qaydası ilə eynidir.
- **`002_storage.sql`:** private `images` bucket, 50 MB limit, mime siyahısı: jpeg, png, webp, gif, pdf.
  `storage.objects` üzərində 4 policy var, hamısı `(storage.foldername(name))[1] = auth.uid()`. Paylaşma üçün oxuma policy-si Mərhələ 5-də olacaq, şərhi faylda var.
  Mock: `test/01_mock_storage.sql`, test: `test/30_storage_test.sql` (başqasının qovluğuna yazmaq, oxumaq, köçürmək mümkün deyil).

### Klient (`site/cloud.js`)
- **Yaddaş hesaba görə ayrılır** (qarışmamaq üçün qərar):
  - Çıxış edilmiş halda: `yaddas-online.v1` və `yaddas-online.sync`. Bu açarlar əvvəlki kimidir, köhnə istifadəçi heç nə itirmir.
  - Hesabla: `yaddas-online.u.<uid>.v1`, `.sync` (GitHub ayarı da hesaba aiddir) və `.cloud` (sinxron vəziyyəti).
  - `yaddas-online.uid` son hesabı yadda saxlayır ki, səhifə açılan kimi düzgün qeydlər görünsün və başqa hesabın qeydləri bir anlıq belə görünməsin.
- **Köçürmə:** hər hesab üçün bir dəfə soruşulur: "Bu cihazdakı N qeyd hesabınıza yüklənsin?".
  - "Bəli": qeydlər birləşdirilir. Cihazın qeydləri artıq bu hesaba verilmiş sayılır (`yaddas-online.moved-to`), ona görə başqa hesaba yenidən təklif olunmur.
  - "Bəli" seçilibsə və cihazda GitHub sinxronu qoşuludursa, ikinci sual gəlir: "GitHub sinxronu bu hesabda da davam etsin?"
  - "Xeyr": heç nə yüklənmir, qeydlər çıxış edilmiş halda yenə görünür.
- **Nə göndərilməlidir:** `sent[id]` serverin bildiyi `updated` dəyəridir. Fərqli olan hər qeyd növbədədir. Ayrıca növbə strukturu yoxdur, oflayn rejim və səhifənin yenilənməsi avtomatik dəstəklənir.
  Upsert `on_conflict=owner,id` ilə 200-lük partiyalarla gedir. Silinmiş qeydlər `deleted=true` və tam obyektlə göndərilir.
- **Sıra:** şəkillər, sonra pull, sonra push, sonra kitab PDF-ləri.
  - Bucket yoxdursa (002 işlədilməyib), aydın xəta göstərilir, amma qeydlər yenə sinxronlaşır. Fayl "uğursuz" sayılmır.
  - Başqa xətalarda fayl 3 dəfə cəhddən sonra buraxılır (GitHub-dakı kimi).
- **Şəkil yolları:** qeydlərdəki yollar dəyişmir (`images/…`, `books/…`), Storage-də `<uid>/` prefiksi əlavə olunur.
  - Səbəb: eyni qeyd həm GitHub-da, həm Supabase-də eyni JSON ilə yaşayır, map cədvəlinə ehtiyac yoxdur.
  - Yükləmə HTTP-ni birbaşa göndərir (`/storage/v1/object/images/<uid>/<path>`, `x-upsert: true`), çünki supabase-js Blob-u multipart göndərir. Endirmə `/object/authenticated/images/...` ünvanından olur.
  - `imageUrl()` faylı əvvəl buluddan, sonra GitHub-dan axtarır. Buluddan endirilən fayl GitHub qoşuludursa `pending` olur ki, GitHub-a da düşsün.
- **Status düyməsi birdir:** hesab və GitHub birlikdə göstərilir. Prioritet sırası: xəta > sinxronlaşır > offline > ✓. Tooltip hər mənbəni ayrıca yazır.
  Düyməyə basanda ikisi birlikdə işə düşür. Ayarlardakı GitHub mesajı əvvəlki kimidir.
- **Bir-birinə ötürmə:** buluddan yeni qeyd gələndə GitHub sinxronu planlaşdırılır, GitHub-dan yeni qeyd gələndə bulud sinxronu planlaşdırılır. Dəyişiklik olmayanda dövr yaranmır.
- **Çıxış:**
  - Göndərilməmiş dəyişiklik varsa, xəbərdarlıq göstərilir.
  - Heç nə qalmayıbsa, hesabın bu cihazdakı surəti silinir (paylaşılan cihazda gizlilik üçün). Hamısı serverdədir.
  - Sessiyanın vaxtı özü bitəndə heç nə silinmir.
- **Hesab dəyişəndə** yarımçıq GitHub və bulud sinxronları köhnə nəticəni yeni hesabın qeydlərinə yazmır. Hər ikisində `scopeUid` yoxlanır.
- Avtomatik sinxron: dəyişiklikdən 1.5 s sonra, tətbiq önə gələndə, internet qayıdanda və açıq ekranda hər 60 s-dən bir.

### Açıq suallar
- Bulud qeydi silinəndə Storage-dəki faylı silmirik (GitHub sinxronu bəzi hallarda silir). Səbəb: başqa qeyd eyni fayla istinad edə bilər. Mərhələ 3–4-də təmizləmə lazımdır.
- IndexedDB (şəkillər) hesablara görə ayrılmayıb. Yollar təsadüfi UUID-dir və yalnız aid olduğu qeyd göstərir, amma cihazda qalırlar.
- Realtime (canlı yeniləmə) yoxdur, yalnız 60 s-lik sorğu var. Mərhələ 4–5-də lent üçün düşünmək olar.

### Testlər
- SQL: `supabase/test/run.sh`: 001 iki dəfə, 002 iki dəfə, RLS, yarış və Storage testləri keçir. Köhnə 001-dən yeni 001-ə keçid də ayrıca yoxlanıb.
- Playwright: `node --test tests/*.test.js`, nəticə 24/24 (account: 15, cloud: 9).

### Tənqidçidən xahiş
- `cloudPull`-da 60 s-lik üst-üstə düşmə və `server_seq` kursoru: sətir buraxılan ssenari tapa bilərsənmi?
- Serverdə `return null` ilə LWW: PostgREST upsert-ində bu, 201 qaytarır, klient isə sətri "göndərildi" sayır. Növbəti pull-da düzəlir. Bu qəbul ediləndirmi?
- `switchScope` zamanı açıq qalan vəziyyətlər: redaktor, kitab oxuyucusu (`rd`), paket seçimi. Mən yalnız dialoqları bağlayıram və `rv`-ni sıfırlayıram.
- Çıxışda hesab surətinin silinməsi: oflayn çıxış ssenarisində məlumat itə bilərmi?
