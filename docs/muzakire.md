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

## 2026-12-15 · Usta · Tənqidçinin Mərhələ 2 tapıntılarına cavab

### KRİTİK: localStorage kvotası → qeydlər IndexedDB-də
- **Yeni fayl `site/store.js`** (app.js-dən əvvəl yüklənir). Ayrıca DB: `yaddas-online-data`, bir store (`kv`).
  - Şəkillərin DB-si (`yaddas-online-images`) toxunulmaz qalır. Səbəb: onun versiyasını artırmaq köhnə açıq vərəqələrdə `blocked` riski yaradır, ayrıca DB isə heç bir miqrasiya tələb etmir.
  - Açarlar köhnə localStorage açarları ilə eynidir: `yaddas-online.v1` (hesabsız), `yaddas-online.u.<uid>.v1`, `yaddas-online.u.<uid>.cloud`.
  - Hər hesab bir yazıdır (bütün siyahı). Səbəb: sadədir, `mergeItems` məntiqinə uyğundur. 5000 qeyd üçün bir `put` onlarla ms çəkir, bu da hiss olunmur.
- **`cloud` vəziyyəti də IndexedDB-yə keçdi.** Səbəb: `sent` xəritəsi təkcə hər qeyd üçün ~50 bayt tutur, 5000 qeyddə ~250 KB edir.
  Tənqidçinin "3000-də dayanır" nəticəsinin əsl səbəbi `saveCloud`-un push zamanı kvotaya dirənməsi idi.
- **localStorage-də nə qalır:** yalnız kiçik ayarlar (sync/GitHub, friends, bookpos, uid, profil keşi). Test: 5000 qeyddən sonra `yaddas-online*` açarlarının cəmi 20 000 simvoldan azdır.
- **Bir dəfəlik köçürmə:** açılışda `yaddas-online(.u.<uid>.)?(v1|cloud)` açarları IndexedDB-yə köçürülür (v1 üçün `mergeItems` ilə), sonra localStorage-dən silinir.
  Köçürmə yarıda qalsa belə, `readItems` localStorage-də qalanı da birləşdirir, ona görə heç nə itmir.
- **Async açılış:** `items` əvvəlcə `[]` olur. `main.js` `startData()` çağırır, `dataReady`-dən sonra `render()` işləyir, sinxronlar başlayır və `body[data-ready]` qoyulur.
  - `itemsLoaded` false olduqca `saveLocal` heç nə yazmır. Səbəb: boş siyahı saxlanmış qeydlərin üstünə yazılmasın.
  - Oxuma xətası olanda da `itemsLoaded` false qalır.
  - `runSync`, `scheduleSync`, `cloudOn` də `itemsLoaded`-i yoxlayır.
- **Yazma növbəsi:** `kvSave` hər açar üçün yalnız son dəyəri saxlayır və ardıcıl yazır. `flushSaves()` növbənin bitməsini gözləyir.
- **Xəta görünür:** yazma alınmayanda `storeError` qoyulur.
  - Yuxarıda qırmızı zolaq çıxır: "Cihazın yaddaşı dolub… Səhifəni bağlamayın: yedək çıxarın", yanında "Yenidən yaz" düyməsi.
  - Sinxron düyməsində ən yüksək prioritetli hissə "Bu cihaz" olur. Server qəbul etsə belə "Sinxron ✓" görünmür.
  - Kiçik ayarlar `lsSet` ilə yazılır, xəta tutulur və eyni xəbərdarlıq göstərilir.
- **IndexedDB yoxdursa** (bəzi gizli rejimlər), köhnə kimi localStorage istifadə olunur (`kvLocal`). Bu halda miqrasiya edilmir.
- **Testlər** (`tests/scope.test.js`):
  - 5000 qeyd və orijinal tətbiqin 3 MB-lıq datası: 5000/5000 serverdə, hesab surəti 5000, qonaq surəti 0, yenidən yükləmədən sonra göndəriləsi heç nə qalmır;
  - köhnə localStorage-dən köçürmə;
  - `put` QuotaExceededError atanda zolaq görünür, düymə `error` olur və ✓ göstərmir; "Yenidən yaz" basılanda düzəlir.

### VACİB 1–2
- `switchScope` indi async-dir və ardıcıl işləyir (`scopeChain`). Əvvəl `closeReader(false)` çağırılır: kitab köhnə hesabda bağlanır, səhifəsi də orada saxlanır. Sonra digər açıq pəncərələr bağlanır.
- **Saxlanmamış mətn** (redaktor, sual redaktoru, sürətli qaralama qutusu) itmir: alert-də göstərilir ki, istifadəçi onu köçürə bilsin.
  Qaralama qutusu təmizlənir ki, A-nın yazdığı mətn B-nin qeydinə düşməsin. Mətni avtomatik qeydə çevirmədim, çünki yarımçıq mətn özbaşına qeyd olmamalıdır.
- `friends` (`scopePrefix+'friends'`) və `bookpos` hesaba görə ayrıldı. Hesabsız açarlar əvvəlki kimidir, ona görə köhnə istifadəçinin dostları itmir.
- Testlər: oxuyucu açıq və redaktorda mətn varkən sessiya başqa yerdən bağlanır. Nəticədə `rd === null`, alert-də mətn var, dostlar və bookpos boşdur, kitabın 7-ci səhifəsi A-nın yaddaşında qalır.
  `closeReader` sətri silinəndə test yıxılır (yoxladım).

### VACİB 3: GitHub və hesabsız qeydlər (yeni model)
- **Qayda: bir repo cihazda yalnız bir tərəfə aiddir** (ya bir hesaba, ya hesabsız qeydlərə).
  - Ayarlarda başqa tərəfin istifadə etdiyi repo qoşulmaq istənəndə aydın xəta çıxır (`repoUsedElsewhere`).
- **Köçürmə artıq kopyalama deyil, köçürmədir:** köçürülən qeydlər hesabsız siyahıdan çıxır.
  - Hesabsız tərəfdə GitHub yoxdursa, qeydlər sadəcə silinir.
  - Bütün qeydlər köçürülübsə və GitHub qoşuludursa, ikinci sual gəlir: "GitHub da hesaba keçsin?"
    - Bəli: ayar hesaba keçir və hesabsız tərəfdən silinir. Hesabda eyni repo artıq varsa, sual verilmədən belə edilir.
    - Xeyr və ya yalnız bir hissə köçürülübsə: GitHub hesabsız tərəfdə qalır. Köçürülən qeydlər orada **silinmə işarəsi** (tombstone) ilə əvəz olunur, ona görə növbəti hesabsız sinxron onları repodan silir və geri gətirmir.
  - Nəticə: çıxışdan sonra hesab qeydləri qonaq rejiminə qayıtmır. Hesab surətini silmək yenə mənalıdır.
  - Testlər: hər iki cavab yoxlanılıb. "Xeyr" halında repoda qeyd `deleted` olur, hesabsız siyahı boş qalır, yenidən girəndə heç nə təklif olunmur.
- **Məhdudiyyət:** başqa cihazda eyni repo hesabsız rejimdə qoşulu qala bilər. Bunu bu cihazdan bilmək olmur. Mərhələ 4-də GitHub sinxronunu "yalnız yedək" rejiminə salmaq düşünülə bilər.

### Təklif qaydası (asked əvəzinə)
- `yaddas-online.guest-offered` cihaz üçün bir dəyərdir: son təklif zamanı hesabsız qeydlərin ən böyük `updated`-i.
  - Girişdə yalnız ondan yeni olan qeydlər təklif olunur.
  - "Xeyr" də yadda qalır, ona görə P-nin imtina etdiyi qeydlər Q-nun hesabına təklif edilmir.
  - Sessiyanın vaxtı bitəndən sonra yazılan yeni qeydlər isə növbəti girişdə təklif olunur (yalnız onlar).
- Köhnə qeydlər "Hesab" pəncərəsindəki **"Bu cihazdakı hesabsız qeydləri hesaba köçür (N)"** düyməsi ilə köçürülür.
- `moved-to` və `.asked` açarları artıq istifadə olunmur. Bu kod hələ yayımlanmayıb, ona görə köhnə vəziyyət üçün miqrasiya yazmadım.

### Testlərdəki boşluqlar
- `stale()`: server 1.5 s gecikir, bu vaxt çıxış edilir. Gələn sətirlər hesabsız siyahıya düşməməlidir. `cloudPull`-dakı `if (stale()) return;` silinəndə test yıxılır (yoxladım).
- Storage: WHERE-siz `update storage.objects set name = …` (WHERE olanda PG yeni sətri SELECT policy-si ilə də yoxlayır və zəif WITH CHECK-i gizlədir).
  002-də `with check (true)` ediləndə test "FAIL: B moved a file into A folder (no WHERE)" ilə yıxılır.

### Xırda
- `cloudBeforeSignOut` async oldu: bu cihazda olan, amma Storage-ə çatmayan faylları da sayır ("1 şəkil/fayl hələ hesaba göndərilməyib"). Test var.
- Çıxışda surət yalnız o halda silinir ki, keçid zamanı yeni dəyişiklik yaranmasın (məs. oxuyucunun son səhifəsi). Silinənlər: v1, cloud, bookpos.

### Test nəticəsi
`node --test tests/*.test.js`: 32/32 (2 dəfə ardıcıl). `supabase/test/run.sh` keçir.

## 2026-12-15 · Usta · Mərhələ 3 (Profillər)

### Server: `supabase/003_profiles.sql`
- **Avatarlar üçün ayrıca PUBLIC bucket `avatars`**: 1 MB limit, yalnız `image/jpeg`. Hər istifadəçinin bir faylı var: `<uid>/avatar.jpg`.
  - Niyə public, signed URL yox:
    - profillər onsuz da bütün daxil olmuş istifadəçilərə açıqdır;
    - dost və axtarış siyahılarında hər şəkil üçün ayrıca signed URL sorğusu lazım olmur;
    - public ünvan brauzer və CDN tərəfindən keşlənir.
  - Məhdudiyyət: linki bilən hər kəs (anon da) şəkli görə bilər. uuid təxmin olunmur, şəkil isə özü üçün profil şəklidir. Qeydlərin şəkilləri private `images` bucket-ində qalır.
  - Policy-lər: select/insert/update/delete yalnız `name = auth.uid() || '/avatar.jpg'` olanda icazəlidir.
    Select yalnız upsert üçündür, oxuma public URL ilə olur. Başqa ad, başqasının qovluğu və private şəkli avatars-a köçürmək bloklanır.
- `profiles.updated_at`: trigger ilə yenilənir, əl ilə dəyişdirilə bilmir (column grant). Şəklin ünvanında `?v=<updated_at>` kimi istifadə olunur ki, yeni şəkil köhnə keşdən görünməsin.
- `avatar_path` check-i dəqiqləşdi: `null` və ya `id || '/avatar.jpg'`. Bu 001-də də dəyişdirildi, çünki 001 hələ heç yerdə işlədilməyib.
- `display_name`: boş sətir, kənarlarda boşluq və idarəetmə simvolları (sətir keçidi, tab) olmamalıdır. Klient boşluqları özü sıxır.
- `username_available(name)`: yalnız `authenticated` üçündür, öz adı "boş" sayılır. Canlı yoxlama üçün istifadə olunur. Yekun qərarı unikal indeks verir (23505 → "artıq tutulub").
  Anon üçün açmadım, çünki qeydiyyatda Mərhələ 1-in fallback qaydası işləyir. Açıq sualı belə bağlayıram.
- Test: `supabase/test/40_profiles_test.sql` (run.sh-ə əlavə olunub, 003 iki dəfə işlədilir).
  Neqativ yoxlamalar: avatars update-də `with check (true)` olanda "FAIL: moved own avatar onto B", insert-də qovluq yoxlaması olanda "FAIL: other file name in avatars" ilə yıxılır.
  Qəbul etdiyim nüans: A öz avatarını öz private `images` qovluğuna köçürə bilər (images policy-si buna icazə verir). Bu zərərsizdir.

### Klient: `site/profile.js`
- **"👤 Hesab" pəncərəsi:**
  - profil kartı: şəkil (yoxdursa, rəngli hərf), görünən ad, @ad və statistika ("N fakt · N material · N sual · N təkrar");
  - "Profili redaktə et" bölməsi: şəkil seç/sil, istifadəçi adı (canlı yoxlama: format, sonra 400 ms sonra RPC), görünən ad.
- **Statistika lokal qeydlərdən hesablanır.** Hesabın qeydləri serverin surətidir, ona görə əlavə sorğu lazım deyil.
  Başqasının statistikası (dostlar üçün) Mərhələ 4-də RPC ilə olacaq. Gizli qeydlərin sayını yalnız dostlara göstərmək olar, bu hələ qərar verilməyib.
- **Şəkil:** mərkəzdən kəsilmiş kvadrat, 256 px, JPEG 0.85 (test: 900×600 PNG → 256×256, 40 KB-dan az).
  - Yükləmə cloud.js-dəki `storageFetch` ilə olur (`x-upsert`), sonra `avatar_path` yazılır. Bu həm də `updated_at`-i, yəni şəklin ünvanını yeniləyir.
  - Silmə zamanı əvvəl profil təmizlənir, sonra fayl silinir. Səbəb: arxasında fayl olmayan yol qırıq şəkil göstərərdi.
- **Ad dəyişəndə** `auth.updateUser({ data: { username } })` da çağırılır. Belə olmasa, Mərhələ 1-in "ad tutulmuşdu" qeydi yanlış yerə çıxardı.
- **Xətalar Azərbaycanca göstərilir:** tutulmuş ad, format, internet, 003 işlədilməyib (42703/PGRST202), bucket yoxdur, fayl şəkil deyil.
  `fetchProfile` `updated_at` olmayan köhnə bazada da işləyir (42703 olanda yenidən sorğu göndərir).
- **Mərhələ 4 üçün hazırdır:** `profileCard(p, { stats, size, onclick })`, `avatarEl(p, size)`, `getProfile({ id | username })`.

### Testlər
- `tests/profile.test.js` (5 test): ad dəyişmə (tutulmuş, format, uğurlu, keş, metadata), görünən ad (oflayn xəta daxil), şəkil (ölçü, yol, `?v=`, yeni ünvan, silmə), bucket/003 yoxdur, statistika və başqasının kartı.
- Saxta Supabase: profiles PATCH (check və unikallıq), RPC, avatars bucket, public GET, DELETE.
- Ümumi nəticə: `node --test tests/*.test.js` 37/37 (2 dəfə ardıcıl). `supabase/test/run.sh`: hamısı keçir.

### Səhər istifadəçi üçün
- SQL Editor-da ardıcıllıq: 001, 002, 003.
- 003 `avatars` bucket-ini özü yaradır. Dashboard-da əl ilə heç nə etmək lazım deyil.

## 2026-12-15 · Usta · Tənqidçinin Mərhələ 3 tapıntılarına cavab

### KRİTİK 1: köçürmə GitHub-a heç vaxt silinmə yazmır
- **Yeni qayda:** köçürmə, hesab dəyişməsi və hesabsız/hesab bölgüsü GitHub reposuna heç nə silmir və heç bir silinmə işarəsi yazmır.
  GitHub-a silinmə yalnız istifadəçi qeydi əl ilə siləndə gedir, orijinal tətbiqdəki kimi.
- **Seçilən model:** Tənqidçinin birinci təklifi, yəni lokal "çıxarılıb" siyahısı (`yaddas-online.moved`, IndexedDB-də).
  - "Xeyr" seçiləndə (GitHub hesabsız tərəfdə qalır) köçən id-lər bu siyahıya yazılır, hesabsız siyahıdan isə sadəcə çıxarılır.
  - Hesabsız tərəfin sinxronu (`runSync`) GitHub-a həmişə `mergeItems(lokal, repo)` göndərir. Bu, repodakı hər şeyin üstəgəl bizim dəyişikliklərimizdir.
    Siyahıdakı id-lər repoda olduğu kimi qalır, sadəcə ekranda göstərilmir. Deməli, repo heç vaxt qeyd itirmir.
  - "GitHub da hesaba keçsin" (Bəli) olanda hesabsız tərəfdə əl ilə silinmiş qeydlər də (tombstone-lar) hesaba keçir. Belə olmasa, repo onları geri gətirərdi.
  - Niyə "GitHub həmişə qeydlərlə köçsün" yox: qismən köçürmədə (yalnız yeni qeydlər) və "Xeyr" cavabında bu mümkün deyil. İstifadəçinin seçimini əlindən almaq lazım gəlir.
- **Qəbul edilən nəticə:** başqa cihazda eyni repo hesabsız qoşulubsa, o cihazda hesabın GitHub-a düşən qeydləri hesabsız rejimdə də görünə bilər.
  Bu, silinmə deyil, artıqlıqdır. Heç nə itmir.
- **Testlər** (`tests/safety.test.js`, KRİTİK):
  - q2 ssenarisi: PC və telefon eyni repoya qoşulub, üstəlik **orijinal tətbiq** eyni `data.json` ilə işləyir.
    Orijinal tətbiq test daxilində onun öz qaydası ilə simulyasiya olunur: `mergeItems` + birləşmiş siyahını push etmək.
  - Nəticə:
    - repoda bir dənə də `deleted` yoxdur;
    - orijinalın 3 faktı və "Vacib qeyd" hər yerdə qalır: repoda, orijinal tətbiqdə, PC hesabında və serverdə;
    - əl ilə silinən qeyd isə orijinala da çatır.
  - Köhnə tombstone kodu geri qaytarılanda test yıxılır (yoxladım).
  - `scope.test.js`-dəki köhnə "repoda silinir" testi yeni qaydaya uyğun yenidən yazılıb. Hesabsız sinxron `merged` əvəzinə `items` göndərəndə bu test də yıxılır.

### VACİB 2: keçid və açılış zamanı yazılan qeyd
- `loadScope` artıq `items = mergeItems(diskdəkilər, yüklənmə zamanı yazılanlar)` edir.
  `items` hər keçiddə `[]` ilə başlayır, ona görə burada yalnız göstərilən (yeni) tərəfdə yazılanlar olur. Qarışma mümkün deyil.
- Bir şey birləşdirilibsə, `itemsLoaded`-dən sonra `saveLocal()` (və hesabdırsa `scheduleCloud`) çağırılır.
- UI-ı bağlamadım. Səbəb: birləşdirmə daha sadədir və istifadəçinin yazdığını heç vaxt rədd etmir.
- Testlər:
  - açılışda `startData` 800 ms gecikdirilir, bu vaxt yazılan qeyd və 3 köhnə qeyd qalır;
  - q1 ssenarisi: çıxış zamanı `kvGet` 800 ms gecikir, qeyd hesabsız tərəfdə qalır və hesaba getmir.

### VACİB 3: dolu localStorage
- **Xətalar ayrıldı.**
  - `kvError` qeydlərin IndexedDB-yə yazılmasının xətasıdır.
  - `lsFailed` uğursuz ayar açarlarının siyahısıdır. Açar yalnız özü uğurla yazılanda siyahıdan çıxır.
  - Zolaq əvvəl qeyd xətasını, yoxdursa "bəzi ayarlar saxlanılmadı" mesajını göstərir.
- **Auth sessiyası IndexedDB-də saxlanır.** supabase-js-ə async `auth.storage` adapteri verilib (`authStorage`, store.js).
  - Köhnə versiyanın localStorage-dəki sessiyası oxunur və ilk yazılışda köçür.
  - IndexedDB yoxdursa, localStorage istifadə olunur.
- **Hesab uid-i də IndexedDB-də saxlanır** (`saveScopeUid`). localStorage-dəki surət yalnız köhnə versiyalar üçündür.
  Açılışda IndexedDB üstündür. `SYNC_KEY` və `syncCfg` artıq scope loader-də yenidən oxunur.
- **Açılışda Supabase** localStorage-də sessiya olmasa da başladılır, əgər IndexedDB-də sessiya və ya uid varsa.
- **Test:** localStorage tam doldurulur (orijinal tətbiq kimi), sonra giriş edilir və səhifə yenilənir.
  Nəticədə istifadəçi hələ daxil olub, qeydlər görünür və ayar xətası qeydlər uğurla yazılandan sonra da göstərilir.
  - `storage: authStorage` silinəndə test yıxılır.
  - Uğurlu yazı `lsFailed`-i təmizləyəndə də yıxılır.

### VACİB 4: test əhatəsi (kod sındırılıb yoxlanılıb)
- `saveLocal`-dakı `if (!itemsLoaded)` silinəndə "açılışda yazılan qeyd" testi yıxılır: boş siyahı köhnə 3 qeydin üstünə yazılır.
- `readItems`-dəki localStorage birləşməsi silinəndə "köçürmə yarıda qalıb" testi yıxılır.
  Bu testdə ilk IndexedDB `put`-u QuotaExceededError atır, ona görə köçürmə yarıda qalır.

### XIRDA
- **5. Bağlanan vərəqə.**
  - `pagehide` və `visibilitychange: hidden` zamanı, növbədə yazı varsa, son uğurlu yazıdan sonra dəyişən qeydlər sinxron şəkildə `<açar>.recent` (localStorage) açarına yazılır.
    Hər açar üçün `savedStamps` (id → updated) saxlanır. 500-dən çox dəyişiklik olanda bu edilmir.
  - Açılışda `readItems` bunu birləşdirir. Növbəti uğurlu yazı açarı silir.
  - Headless Chromium-da yazı həmişə bitdi, Tənqidçinin itkisi burada təkrarlanmadı. Ona görə test ən pis halı süni yaradır: `kvPut` heç vaxt bitmir.
    `keepRecent` söndürüləndə test yıxılır.
- **6.** Köhnə `moved-to` və `u.<uid>.asked` açarları varsa, `guest-offered` hazırkı hesabsız qeydlərin ən böyük `updated`-i olur, köhnə açarlar silinir. Test var.
- **7.** `display_name`-də görünməz simvollar qadağandır: U+00AD, U+034F, U+061C, U+115F/1160, U+17B4/5, U+180E, U+200B–200F, U+202A–202E, U+2060–2064, U+2066–206F, U+3164, U+FEFF, U+FFA0.
  - Klient bunları səssizcə atır.
  - SQL check (003) eyni siyahını yoxlayır. 003 köhnə sətirləri əvvəlcə təmizləyir ki, constraint əlavə oluna bilsin.
  - U+FE0F (emoji) icazəlidir. ZWJ (U+200D) qadağandır, ona görə ailə emojiləri işləməyəcək. Təqlidə qarşı qorunma daha vacibdir.
  - SQL testi: 5 yeni pis ad və bir emoji.
- **8.** Klient artıq canvas → `toBlob('image/jpeg')` istifadə edir. Bucket-də 1 MB limit və yalnız `image/jpeg` icazəsi əvvəldən var idi. Məhdudiyyət 003-də şərh kimi sənədləşdirildi.

## 2026-12-15 · Usta · Mərhələ 4 (Dostluq)

### Server: `supabase/004_friends.sql`
- **`friendships(requester, addressee, status, created_at, accepted_at)`**, PK `(requester, addressee)`.
  - Hər iki istiqamət üçün unikallıq `least/greatest` indeksi ilə təmin olunur: bir cütün yalnız bir sətri ola bilər.
  - Check: `requester <> addressee`, status yalnız `pending` və ya `accepted` olur.
  - FK `profiles(id)`-yə qoyulub, `on delete cascade`.
- **RLS:**
  - select: yalnız iştirakçılar görür.
  - insert: yalnız öz adından, yalnız `pending` və özünə yox.
  - update: yalnız addressee, yalnız `pending → accepted`.
  - delete: hər iki tərəf silə bilər (imtina, ləğv, dostluğu bitirmək).
- **Grant-lar dardır:**
  - insert yalnız `(requester, addressee)` sütunlarına verilib. `status='accepted'` ilə insert permission denied verir.
  - update yalnız `(status)` sütununa verilib. requester, addressee və `accepted_at` dəyişdirilə bilmir.
  - anon heç nə ala bilmir.
- **Spam:**
  - cavab gözləyən sorğu sayı ən çox 50-dir;
  - gündə ən çox 30 yeni sorğu olur.
  - Günlük limit ayrıca `friend_request_log` cədvəlində sayılır (RLS var, grant yoxdur). Səbəb: "göndər, ləğv et" dövrü sətir saxlamır, amma loga düşür.
  - Trigger `security definer`-dir. Başqasının adından insert-i öz özünə rədd edir, ona görə başqasının limitini yandırmaq mümkün deyil.
  - Xəta `P0001` kimi qayıdır, mətnində `today` və ya `pending` olur.
- **`are_friends(a, b)`**: `security definer`, `search_path=''`, `stable`.
  - Yalnız çağıranın özünün də daxil olduğu cütlər üçün cavab verir (`auth.uid() in (a,b)`).
    Belə olmasa, istənilən istifadəçi başqa iki nəfərin dost olub-olmadığını yoxlaya bilərdi.
  - Mərhələ 5-də items RLS-də `are_friends(owner, auth.uid())` kimi işləyəcək.
- **Qərar:** qarşılıqlı sorğu avtomatik qəbul edilmir. B→A sorğusu varkən A→B göndərilsə, 23505 qayıdır.
  Klient bunu izah edir və gələn sorğunu "Qəbul et" düyməsi ilə göstərir. Trigger-də gizli update daha qarışıq olardı.
- **Test** (`test/50_friends_test.sql`, 3 istifadəçi + 60 əlavə). Yoxlanan hücumlar:
  - başqasının adından sorğu;
  - özünə sorğu;
  - birbaşa `accepted` yazmaq;
  - təkrar sorğu və əks istiqamətdə ikinci sətir;
  - requester-in öz sorğusunu qəbul etməsi;
  - kənar şəxsin görməsi, qəbul etməsi, silməsi, `truncate` və log oxuması;
  - requester və ya `accepted_at` dəyişmək;
  - `accepted → pending`;
  - C-nin A–B dostluğunu `are_friends` ilə yoxlaması;
  - 31-ci günlük sorğu və 51-ci gözləyən sorğu;
  - anon-un oxuması və `are_friends` çağırması.
- **Neqativ yoxlama:**
  - select policy `true` ediləndə test "C sees A-B request" ilə yıxılır;
  - `are_friends`-dən uid şərti silinəndə "C learned A-B friendship" ilə yıxılır;
  - update `using`-ə requester əlavə ediləndə yıxılır.

### Klient: `site/social.js`
- Menyuda **"👥 Dostlar"** yalnız hesabla görünür. Gələn sorğu varsa, yanında "N sorğu" nişanı olur.
  - Axtarış istifadəçi adının prefiksi ilə gedir: `ilike 'q%'`, `_` və `%` escape olunur, ən çox 10 nəticə, özü çıxarılır.
  - Nəticədə vəziyyətə görə düymə göstərilir: "Sorğu göndər", "Sorğu göndərilib", "Qəbul et" və ya "Dostsunuz".
  - Gələn sorğular: Qəbul et və İmtina.
  - Gedən sorğular: Ləğv et.
  - Dostlar siyahısı `profileCard` ilə göstərilir, "Dostluğu bitir" düyməsi təsdiq istəyir.
- **Köhnə token üsulu:**
  - hesabsız rejimdə heç nə dəyişmir;
  - hesabla menyuda sona keçir və "Köhnə üsul (GitHub token): dostların qeydləri" adlanır;
  - "Dostlar" pəncərəsinin altında da ona link var. Heç nə silinməyib.
- Hesab dəyişəndə pəncərə bağlanır, siyahı və axtarış təmizlənir.
- Xətalar Azərbaycanca göstərilir: 004 işlədilməyib, limitlər, internet, sessiya.
- **Testlər** (`tests/social.test.js`, 4 test). Saxta PostgREST-ə `friendships` əlavə olundu (004-ün qaydaları ilə), profiles-ə isə `in`, `neq`, `ilike` prefiksi, `order` və `limit`.
  Yoxlananlar:
  - menyunun yeri;
  - iki istifadəçinin tam axını: axtarış, sorğu, nişan, qəbul, dostlar, bitirmək;
  - imtina və ləğv;
  - qarşılıqlı sorğu;
  - `_` axtarışda hərf kimi işləyir;
  - 004 yoxdur və limit xətaları;
  - hesab dəyişməsi.

### Nəticə
- `node --test tests/*.test.js`: 49/49.
- `supabase/test/run.sh`: RLS, yarış, Storage, profil və dostluq testləri keçir.

### Səhər istifadəçi üçün
SQL Editor-da ardıcıllıq: 001, 002, 003, sonra 004. 003-ü yenidən işlətmək lazımdır, çünki görünən ad qaydası dəyişib.

### Mərhələ 5 üçün qeydlər
- Dostun statistikası (`profileCard`-dakı `stats`) hələ göstərilmir. Bunun üçün RPC lazımdır və gizli qeydlərin sayının kimə görünəcəyi qərar tələb edir.
- `are_friends` hazırdır. items-in select policy-sinə `visibility='friends' and are_friends(owner, auth.uid())` əlavə olunacaq.

## 2026-12-15 · Usta · Tənqidçinin Mərhələ 4 tapıntılarına cavab

### VACİB 1: şəkillər səhv repoya gedirdi
- **Qərar: fayl "kimin qoşulu olduğuna" görə yox, "hansı reponun qeydləri ona istinad edir" qaydasına görə yüklənir.**
  Bu, sadə `scope` sahəsindən daha güclüdür:
  - eyni şəkil həm hesabın, həm hesabsız tərəfin qeydində ola bilər (köçürmə, "Xeyr" cavabı), `scope` isə yalnız bir tərəfi göstərə bilər;
  - köhnə versiyalardan qalan, tərəfi bilinməyən `pending` şəkillər üçün miqrasiya lazım olmur: onlar yalnız data.json-u onlara istinad edən repoya gedir.
    Heç bir qeydin istinad etmədiyi şəkil heç yerə yüklənmir.
- **Şəkil qeydi** (`images.js`):
  - `sent`: faylın olduğu repolar (kiçik hərflə `owner/name`);
  - `fails`/`failed`: hər repo üçün ayrıca uğursuz cəhdlər, 3-dən sonra o repo üçün dayanır.
  - Köhnə qeydlərdə `sent` yoxdur: `pending:true` "hələ heç yerə getməyib" deməkdir.
  - GitHub-dan endirilən fayl `sent:[həmin repo]`, Supabase-dən endirilən isə `sent:[]` alır. Yəni qeydi ona istinad edən GitHub reposu da surət alır.
- **`runSync`** əvvəldə `scope` və `cfg`-ni götürür. Bütün `gh()` çağırışlarına `cfg` ötürülür: `fetchRemote`, `pushRemote`, `uploadImage`.
  - `stale()`: tərəf və ya `syncCfg` dəyişibsə, hər addımda dayanır.
  - Şəkillər əvvəl lokal qeydlərin istinadları ilə yüklənir. Push-dan sonra isə `merged`-in, yəni repodakı data.json-un istinadları ilə yüklənir. Buraya movedOut qeydləri də daxildir.
- **cloud.js:** `cloudUploadFiles` `uid`-i parametr kimi alır (`cloudPath(path, uid)`).
  `storageFetch` sessiyanın istifadəçisi başqa uid-dirsə, göndərmir. Supabase tərəfi onsuz da yalnız hesabın canlı qeydlərinin istinad etdiyi faylları götürür.
- **Test** (`tests/images-scope.test.js`, 4 test, köhnə kodla dördü də yıxılır):
  - Tənqidçinin img.js ssenarisi;
  - əks istiqamət: hesabsız şəkil hesab reposuna getmir, çıxışdan sonra öz reposuna çatır;
  - köhnə `pending` qeydi yalnız istinad edən repoya gedir, yetim fayl heç yerə getmir;
  - yükləmə gedərkən çıxış edilir, köhnə run-un faylları hesabsız repoya getmir.

### ORTA 2: paralel dostluq sorğuları
- Trigger-ə `pg_advisory_xact_lock(hashtextextended('friend_request:' || requester, 0))` əlavə edildi.
  Lock sahibin öz adından olub-olmadığı yoxlanandan sonra götürülür, ona görə başqası sənin lock-unu tuta bilmir.
- `supabase/test/55_friend_race.sh` (race5.sh əsasında): 29 log, 10 paralel sorğu. Nəticə 1 sətir və 30 log olmalıdır.
  Lock silinəndə test yıxılır: 10 sətir və 39 log.

### XIRDA 3: 360 px
`.social-row .profile-card { min-width:0 }` əlavə edildi, `.pc-user` üçün ellipsis qoyuldu. Ekran görüntüsü ilə yoxlanıb: düymələr yerində qalır, ad "bahruz_cox_…" kimi kəsilir.

### XIRDA 4
- `loadSocial` hər dəfə bütün dostların profillərini təzədən oxuyur, ona görə dəyişən ad və şəkil görünür (test var).
- 23503 xətası üçün mesaj: "Bu istifadəçi artıq yoxdur (hesabı silinib)".
- `kvSave`: xətalar açara görə saxlanır (`kvFailed`). Başqa açarın uğurlu yazısı qeydlərin xətasını gizlətmir (test var).
- `loadScope` əvvəlcə `flushSaves()`-i gözləyir.
- **ZWNJ (U+200C) qərarı:** icazəlidir, amma yalnız iki görünən simvol arasında. Başda, sonda, boşluğun yanında və ardıcıl iki dəfə ola bilməz.
  - Səbəb: fars və Cənubi Azərbaycan adlarında bu normal yazı qaydasıdır.
  - Görünən ad onsuz da unikal deyil, kimlik `@username`-dir. Təqlid riski kiçikdir.
  - ZWJ (U+200D) qadağan qalır. O, yalnız birləşmiş emojilər üçündür. SQL regex-i `\p{Emoji}` bilmir, bu dəyərə mürəkkəblik əlavə etməyə dəyməz.
  - Klient (`cleanDisplayName`), saxta server və SQL eyni qaydanı tətbiq edir. 003 köhnə səhv ZWNJ-li adları təmizləyir. SQL testi: 4 pis variant və 1 fars adı.

### İstifadəçi üçün aydın qeyd: "Moved" modeli
Hesabsız qeydləri hesaba köçürəndə "GitHub da hesaba keçsin?" sualına **"Xeyr"** desəniz, GitHub reposu hesabsız rejimdə qalır.
Köçürülən qeydlər o repodan **silinmir**, sadəcə bu cihazda hesabsız rejimdə gizlədilir.
Ona görə **başqa cihazda (və ya köhnə tətbiqdə) eyni repo hesabsız qoşulubsa, bu qeydlər orada görünməyə davam edəcək**.
Bu, itki deyil, təkrardır. Qeydlərin yalnız hesabda olmasını istəyirsinizsə, o biri cihazda da hesaba daxil olun və köçürün, ya da "Bəli" seçin.

## 2026-12-15 · Usta · Mərhələ 5 (Paylaşma)

### Server: `supabase/005_sharing.sql`
- **`visibility` sütunu `data.visibility`-dən trigger ilə törənir** (`items_share`). Klient sütunu da göndərir, amma qərar `data`-dadır.
  - Səbəb: sütun ilə qeyd heç vaxt fərqli ola bilməz. Seçim qeydlə birlikdə başqa cihazlara və GitHub-a gedir. Yalnız sütunu dəyişməklə qeydi paylaşmaq olmur (test var).
  - Yalnız `fact`, `quote`, `question` paylaşıla bilər. Qaralama, kitab və təkrar sessiyası həmişə `private` qalır. Silinmiş qeyd də `private` olur.
- **`shared_at`**: `private`-dən `friends` və ya `public`-ə keçəndə trigger `now()` qoyur.
  - Redaktə qeydi lentdə yuxarı qaldırmır.
  - Klientin göndərdiyi `shared_at` nəzərə alınmır (test var).
  - Lent bu sahəyə görə sıralanır və səhifələnir (`lt`).
- **Oxuma policy-ləri:**
  - `public and not deleted`: daxil olmuş hər kəs oxuya bilər;
  - `friends and not deleted and are_friends(owner, auth.uid())`: yalnız dostlar.
  - Yazma 001-dəki kimi yalnız sahibə aiddir. anon heç nə görmür.
- **Şəkillər:** `can_read_shared_image(name)`, **security invoker**.
  - Yol `<uuid>/images/<fayl>` olmalıdır, `books/` heç vaxt paylaşılmır.
  - Axtarış oxuyanın **öz RLS-i ilə** gedir: həmin sahibin `data->'images'`-də bu yolu saxlayan, oxuyanın görə bildiyi qeyd olmalıdır.
  - Definer yox, invoker seçdim: funksiya oxuyanın görə biləcəyindən artığını heç vaxt göstərə bilməz.
  - Qovluq qeydin sahibi ilə eyni olmalıdır. Ona görə C öz qeydində A-nın yolunu yazsa da, A-nın faylını aça bilmir (test var).
  - İndeks: GIN `(data->'images')`, partial (paylaşılan və silinməmiş qeydlər).
- **Lent indeksləri:** `(shared_at desc)` və `(owner, shared_at desc)`, ikisi də partial.
  RPC və view lazım olmadı: PostgREST sorğusu ilə RLS kifayətdir.
- **Test** (`test/60_sharing_test.sql`). Yoxlananlar:
  - dost görür; kənar yalnız public-i görür; private-i heç kim görmür;
  - B A-nın qeydini dəyişə, silə, upsert edə bilmir, A-nın adından yaza bilmir;
  - kitab və silinmiş qeyd paylaşılmır;
  - dostluq bitəndən sonra friends qeydi və onun şəkli itir;
  - storage: icazəsiz şəkil, kitab, saxta yol və anon;
  - `shared_at` saxtalaşdırıla bilmir.
- **Neqativ yoxlama:**
  - `are_friends` policy-dən silinəndə test yıxılır;
  - funksiya `security definer` ediləndə yıxılır: C friends şəklini görür;
  - `shared_at` qorunması silinəndə yıxılır.

### Klient
- **Redaktorda** (fakt, material, sual) "Kim görə bilər" seçimi var: 🔒 Yalnız mən (standart), 👥 Dostlar, 🌍 Hamı.
  Baxış pəncərəsində də chip-select var.
  - Hesab yoxdursa, sahə gizlənir və qeydin dəyəri dəyişmir.
  - Siyahıda paylaşılan qeydin yanında "👥 Dostlar" və ya "🌍 Hamı" nişanı görünür.
- **Sinxron:** `cloudPush` `visibility` sütununu `data` ilə birlikdə göndərir.
- **`site/feed.js`: "🌐 Lent"** (menyuda, yalnız hesabla).
  - "👥 Dostlar": dostların friends və public qeydləri. "🌍 Hamı": hamının public qeydləri.
  - Tip süzgəci var. Axtarış hərfləri qatlayaraq (`fold`) yüklənmiş qeydlərdə gedir.
  - 30-luq səhifələr və "Daha çox" düyməsi.
  - Müəllifin `profileCard`-ı göstərilir. Şəkillər Storage-dən gəlir.
  - **"Yeni"**: lent son dəfə açılandan sonra paylaşılanlar (`<hesab>.feed-seen`, ən yeni `shared_at`).
  - Menyudakı nişan: "N yeni" (serverdə sayılır, ən çox 99+). 5 dəqiqədən bir və hesab dəyişəndə yenilənir.
  - **"➕ Mənə əlavə et"**: qeydin şəxsi surəti. Şəkillər mənim fayllarıma köçürülür, müəllif qeydi silsə də qalır.
    `copiedFrom: { owner, username, id }` saxlanır, sonra düymə "✓ Məndə var" olur.
- **Testlər** (`tests/sharing.test.js`, 3 test, saxta PostgREST 005 qaydaları ilə). Yoxlananlar:
  - hesabsız sahə gizlidir;
  - üç səviyyə serverə düzgün gedir;
  - dost B: nişan, iki qeyd, "Yeni", müəllif kartı, şəkil, süzgəclər, kopya şəkli ilə və öz Storage qovluğuna;
  - kənar C: yalnız public, friends şəkli ona verilmir;
  - A paylaşmanı geri alır və silir, B artıq heç nə görmür, öz surəti qalır;
  - yeni paylaşım nişanı; sual redaktoru; 005 yoxdursa xəta mətni;
  - 35 qeyd ilə səhifələmə.

### Edilmədi (qərar)
- **Teqə görə toplu seçim** edilmədi. Səbəb: hər qeyd tək-tək açılmalıdır, toplu "hamıya aç" səhvən çox şey açmaq riski daşıyır.
  Lazım olsa, sonra "Teqləri idarə et" pəncərəsinə təsdiqlə əlavə etmək olar.
- **Lentdə serverdə axtarış** edilmədi, yalnız yüklənmiş səhifələrdə axtarılır. Sadə və kifayətdir; böyüsə `pg_trgm` + RPC.

## 2026-12-15 · Usta · Oyunçu-analitikin P1 işləri (paket, cavabı gizlətmə, aralıqlı təkrar)

### 1. Paket importu (`pack.js`, `packRecord`)
- Paketin `check` xəbərdarlığı karta **"⚠ …" kimi Qeyd**ə yazılır; kartın öz `note`-u varsa, ondan sonra yeni sətirdə. Təkrarda ⚠ olan qeyd sarı fonda görünür.
- `fromPack: { id, title, group, groupTitle, question?, answer?, comment? }` saxlanır. `question/answer/comment` paketin `groups[]`-ində olarsa götürülür (indiki paketlərdə yoxdur, format hazırdır). Baxış pəncərəsində "📦 Paket · Sual N — …" və açılan "Orijinal sual".
- **Mənbəyə qrup yazılmadı** (analitik bunu təklif edirdi): mənbə "Mənbələr" görünüşündə qruplaşdırma açarıdır, hər sual ayrıca mənbəyə çevrilərdi. Qrup `fromPack`-dadır.
- Paket kartında `prompt` varsa, o da keçir.

### 2. Cavab mətndə görünməsin (`review.js`, `maskAnswer`)
- Kartda isteğe bağlı **"Təkrar sualı"** (`prompt`, redaktorda, yalnız fakt). Varsa təkrarda sual odur; mətn yalnız "Cavabı göstər"-dən sonra açılır. Boşdursa sahə ümumiyyətlə yazılmır.
- Sual yoxdursa mətndə cavab sözləri `___` olur: mötərizə və dırnaq atılır, `/ , ;` və "və" alternativ sayılır; 4+ hərfli sözlər kökü ilə (5 hərf, uzun sözdə uzunluq−2: "Hardinin" ← "Hardi"), qısa sözlər və rəqəmlər yalnız tam söz kimi, 3 hərflilər bütöv ifadənin içində kökü ilə ("yanar kolun"). Yan-yana gizlənən sözlər bir `___` olur (söz sayı ipucu olmasın).
- Paket 282 + Excel: cavabı mətndə görünən 127 kartdan təxminən 108-də tam gizlənir; qalanları təsviri cavablardır ("…ilk restavrasiyaları").
- Təkrar ayarlarında "Mətndə cavabı gizlət (___)" (standart: açıq). Günün faktında da gizlənir.

### 3. Aralıqlı təkrar (sadə SM-2)
- Cavabdan sonra üç düymə: **✗ Bilmədim · ~ Çətin · ✓ Bilirdim**, altında növbəti interval ("10 dəq", "1 gün", "2 gün"). Svayp: sol = Bilmədim, sağ = Bilirdim. Klaviatura: 1/2/3, ←/↓/→.
- Kartda **bir iç-içə sahə**: `srs: { due, ivl, ease, reps, lapses, since, m }`. Qeydin içində olduğu üçün `updated` ilə adi qayda üzrə sinxronlaşır (GitHub, Supabase `data`).
  - Bilmədim: `due = indi + 10 dəq`, `ivl = 0`, `lapses+1`, ease −0.2. Çətin: 1 gün, sonra ×1.2, ease −0.15. Bilirdim: 2, 5, sonra ×ease; həmişə Çətindən böyük. Ən çox 10 il.
  - `due` günün əvvəlinə yuvarlanır: "bu gün vaxtı çatanlar" = `due < sabahın əvvəli`.
- **Köhnə məlumatlar, yumşaq miqrasiya (heç nə yazılmır, hamısı oxunanda törənir):**
  - `srs` yoxdur + `learn: true` → vaxtı çatıb; `srs` yoxdur, `learn` yox → **yeni kart**.
  - `learn` və `misses` əvvəlki kimi yazılır (Bilmədim → `learn: true`, `misses+1`; Bilirdim → `learn: false`; Çətin dəyişmir). "Bilmədiklərim" itmir.
  - `srs.m` = sonuncu qiymətdəki `misses`. Orijinal tətbiq sonradan "bilmirəm" desə (`misses > m`), kart dərhal vaxtı çatmış sayılır.
- **Gündə yeni kart limiti** (5/10/15/20/30/Limitsiz, standart 15, bu cihazda `rvopts`). Bu gün ilk dəfə qiymətləndirilən yeni kartlar `srs.since`-dən sayılır (sinxronlaşır). Paketdən gələn 46 kart beləcə günlərə paylanır. Analitikin "paket əlavə ediləndə necə paylansın" sualı (1.2) edilmədi: ümumi limit eyni işi görür.
- Təkrar səhifəsi: "bu gün vaxtı çatıb / yeni (bu gün) / bilmədiklərim / kart"; "Kartlar" seçimində **"Vaxtı çatanlar (N)"** (standart; bir dəfəlik keçid `srsV`), əvvəl vaxtı keçənlər (ən çox gecikən birinci), sonra yenilər, qarışdırılmadan. Ana səhifədə "N bu gün təkrarlanmalı · X vaxtı çatıb · Y yeni" və "▶ Bu günün təkrarı". Menyudakı nişan artıq vaxtı çatanların sayıdır.
- Sessiya nəticəsi 5-ci element alır: `[id, knew, ms, timeout, grade]`; Çətin "bildi" sayılır, xülasədə "~ Çətin: N".
- Dost və lent surətinə başqasının `srs`-i keçmir.

### Orijinal app ilə uyğunluq (yoxlandı, ona toxunulmadı)
- Orijinal `touch` = `Object.assign`, `mergeItems` və GitHub sinxronu bütöv qeydi saxlayır. Naməlum `srs`, `prompt`, `fromPack` silinmir. Orijinal yalnız `learn` və `misses`-i dəyişir, bunu yuxarıdakı `m` yoxlaması tutur (test var).
- Açıq qalan: orijinal tətbiqin köhnə "Dostlar" surəti (`...it`) dostun `srs`-ini köçürə bilər. Kiçik məsələdir, orada düzəltmək lazımdır.

### Testlər
`tests/pack.test.js`, `tests/review.test.js`, `tests/srs.test.js` (390x844): import, maskalama halları, prompt redaktoru və təkrarı, intervallar, miqrasiya, orijinalın "bilmirəm"i, limit, sayğaclar, ana səhifə.

## 2026-12-16 · Usta (UI) · Dizayner-analitikin mobil UX bəndləri

Hər dəyişiklik Playwright ilə 360x740 və 390x844, açıq və tünd temada yoxlanıb. Test: `tests/mobile-ux.test.js` (360x740). SW v14, v15.

### Edildi
- **iOS zoom:** bütün `input/textarea/select` 16px (dialoqlarda da). Label-lər kiçik qala bilər.
- **Başlıq:** `h1` ellipsis, `.top-actions` sıxılmır. Telefonda (≤420px) hesab düyməsində yalnız 👤 görünür, ad menyudadır. ☰ uzun adda da ekrandadır.
- **Menyu:** bəndlər sətrə bükülür, üfüqi sürüşmə yoxdur. "Kart paketini aç (seçərək əlavə et)" → "Kart paketi aç".
- **"Sinxron deyil" → "Bu cihazda"** (title: "Qeydlər yalnız bu cihazdadır…"). "Yalnız bu cihazda" 360px-də "Materiallar" başlığı ilə sığmır.
- **Təkrar:** cavab açılanda üç düymə alt naviqasiyanın üstündə yapışqan qalır. Cavab mətni (`.card-a`) görünən hissəyə sürüşdürülür. Yeni kart yuxarıdan başlayır. "Bitir" artıq təsdiq soruşur.
  Alt naviqasiya gizlədilmədi: təkrar zamanı başqa bölməyə keçmək mümkün qalsın.
- **Paket:** 4 düymə 360px-ə sığır. ⚠ kartın yuxarısındadır (sarı fon). Uzun kart aşağıda solğunlaşır ("davamı var"), sona çatanda solğunluq yox olur.
  "Qalmasın"dan sonra klaviatura açılmır. Paneldə 4 hazır səbəb var (bir toxunuşla yazılır və növbəti karta keçir), həmçinin "↶ Geri al" və "Səbəbsiz".
  Statistikada baş " · " silindi, "seçilməyib" yalnız altda qaldı. Alətlərin sırası: Yalnız seçilməyənlər → Hamısı qalsın → Rədd edilənləri göndər (yalnız rədd olan varsa) → Sıfırla (qırmızı).
  `alert` əvəzinə toast ("Faktlara bax →"). Paketin sonunda kartın içində də "Əlavə et (N)" var.
- **İlk açılış:** qeyd yoxdursa, "0 ✅" əvəzinə xoş gəldin kartı göstərilir: qısa izah, "+ İlk faktı yaz", "📦 Kart paketi aç", (online açıqdırsa) "Hesaba gir", "Qeydlər hələlik yalnız bu cihazda saxlanılır". Kart yoxdursa 🗂 və "kart yoxdur".
- **P2:** `--muted` #5b6270 (5.6:1), sahə haşiyəsi `--field-line` (açıq 3.2:1, tünd 3.2:1), ulduz #a87400. Toxunma hədəfləri ≥40px (teq 32px). Ayarlar açılanda fokus başlıqdadır.
  Mətnlər: "Suallarım" → "Suallar"; təkrarda "Kart sayı / Hər karta vaxt / Başla: N kart"; fakt redaktorunda "Mətn"; "Oynanıb"; "Son dəyişdirilən"; "Yedəyi endir (JSON)"; filtr izahı; teq seçicidə tək ipucu.
- **"sən" müraciəti:** öz fayllarımda (app, books, cloud, drafts, home, main, ocr, pack, review, store, sync, index.html-in uyğun hissələri).

### Sonraya (başqa Ustanın faylları və ya ayrıca iş)
- `social.js`: "Köhnə üsul (GitHub token): dostların qeydləri" → "GitHub ilə dostlar (köhnə üsul)". Menyu artıq daşmır, amma mətn uzundur.
- "sən" müraciəti `account.js`, `social.js`, `friends.js`, `feed.js`, `profile.js`-də və index.html-də onların dialoqlarında (hesab, dostlar, lent, köhnə dostlar). Dialoqun içində qarışıq olmasın deyə toxunulmadı. "Email" → "E-poçt", "İmtina", "Dostluğu bitir" də orada.
- Analizin 6-cı (Lent spoileri: cavab sualdan əvvəl) və 7-ci (Dostlar, Lent, köhnə üsul: adlar və keçidlər) bəndləri, Lent filtrləri, tarix formatı, Lentin "Bu gün"də nişanı.
- Hesab mümkün olmayanda menyudakı "Hesab" bəndi (account.js).
- P3: redaktoru qısaltmaq (`<details>`), Xəmsə redaktoru, sheet-lərdə yuxarıda ✕.

## 2026-12-16 · Usta · Tənqid 6-ya cavab (SRS birləşməsi, maskAnswer)

### V1: məzmun və təkrar cədvəli ayrıca birləşir
- Damğalar:
  - `srs.t`: qiymətləndirmə vaxtı;
  - `cupdated`: məzmunun damğası, yalnız `srs`-i olan kartda;
  - `updated`: sinxron üçün versiya, hər zaman ən yenisi.
  Server və GitHub "yeni `updated` qalib" qaydası ilə işləyir. Ona görə qiymətləndirmə `updated`-i qaldırır (yoxsa sinxron getməzdi), `cupdated`-i isə qaldırmır.
- `mergeRecord`:
  - məzmun `contentStamp`-ı böyük olandan götürülür, `srs`/`learn` isə `srs.t`-si böyük olandan;
  - `misses` iki tərəfin maksimumudur; o biri tərəfdə yeni səhv varsa, `learn = true`.
  - İki tərəfdən bir şey götürülübsə, yeni versiya yaranır: `updated = max + 1`, `mv` = bu versiya. Bu versiya push olunur və hər yerdə qalib gəlir. İkinci birləşmə heç nə dəyişmir (test var).
  - Silinmə məzmun sayılır.
- **Orijinal app (`main`)** bütöv qeydi LWW edir və bu damğaları tanımır. Damğalardan (`cupdated`, `srs.t`, `mv`) yeni `updated` görsək, onu orijinalın yazısı sayırıq, məzmun damğası `updated` olur.
  - Orijinalda edilən redaktə itmir, bizim cədvəl də qalır. Orijinal köhnə `srs` surətini yazsa, onu `srs.t` tutur.
  - Orijinal öz tərəfində cədvəli qoruya bilmir: başqa cihazın təkrarı ilə öz redaktəsi toqquşanda bütöv qeyd qalib gəlir. Online tətbiq sinxrondan sonra bunu bərpa edir və birləşmiş versiyanı geri yazır. Orijinal üçün itki yalnız onun bilmədiyi sahələrdədir.
- Testlər:
  - `mergeItems` unit (iki cihaz, orijinal, "bilmirəm", silinmə);
  - saxta Supabase ilə iki real cihaz.

### V2/V3/O3/O4/O5/X4/X5: maskAnswer
- Şəkilçi yoxlanışı (`ENDING_RE`: cəm, mənsubiyyət, hal, -ki/-dır/-dək): "Nilin", "Ayı", "suyu", "Əlinin" gizlənir, "Romantika", "Almaniya", "Leninqrad", "Hardinq" gizlənmir.
- k→y, q→ğ; cavabdakı söz şəkilçili olanda da tutulur ("Henri" ← "Henrinin").
- Tireli sözlər hissə-hissə yoxlanır, bütöv söz gizlənir. "419.99" və "3,14" tək tokendir.
- Çoxsözlü cavabda qısa söz təkbaşına gizlənir, əgər rəqəmdir və ya cavabda böyük hərflə yazılıb və stop-söz deyil ("Vea", "420").
- "və" artıq alternativ sayılmır ("və ya" sayılır).
- Mötərizədəki hissə də gizlənir: orada çox vaxt başqa ad və ya müəllif olur.
- Real kartlarla test var.

### Qalanlar
- **Ease:** öyrənmədə (`reps = 0`) dəyişmir. "Bilirdim" +0.05, ən çox 2.5-ə qədər. Lapse gündə bir dəfə −0.2.
- **Gələcək tarixlər:** `due > now + (ivl + 1) gün` → now; `since` now-a sıxılır, `newToday` yalnız `[bu gün, now + 1 gün]` aralığını sayır. Sinxronda gələn gələcək `updated` sıxılmadı: bu, cloud.js işidir.
- **"10 dəq" indi həqiqətən 10 dəqiqədir:** `isDueCard` = `due <= now` (gün başlanğıcları da buna uyğundur).
- Ay və il etiketləri; oxlarda `preventDefault`; Günün faktı `prompt` və maska ayarına əməl edir; "Vaxtı çatanlar (N)" seçilmiş filtrlə sayılır.
- **Paket:** "↻ Mövcud kartları yenilə (N)". Qeyddə check mətni yoxdursa onu əlavə edir, `fromPack` və `prompt` yazır. Mətn və `srs` dəyişmir.
- **O7** (`prompt` dost/lent surətində): edilmədi, digər Ustanın sahəsidir (friends.js/006 ağ siyahısı).
