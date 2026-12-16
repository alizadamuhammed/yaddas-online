# Səhər xülasəsi: gecə nə edildi və indi nə etməlisiniz

Bütün iş `gece-isi` qolundadır. `main`-ə heç nə yazılmayıb. Köhnə `yaddas` reposuna toxunulmayıb.

## Nə hazırdır

Tətbiq əvvəlki kimi hesabsız da işləyir. Supabase açarı boşdursa, online hissələr gizlənir.

1. **Hesab** (Mərhələ 1): email və parolla qeydiyyat, giriş, çıxış, parolun bərpası.
2. **Sinxronizasiya** (Mərhələ 2): qeydlər, şəkillər və kitab PDF-ləri hesabda saxlanır və bütün cihazlarda görünür. İnternet olmayanda da işləyir.
   - GitHub sinxronu yanaşı qala bilər.
   - Hesabsız yazılmış qeydlər bir dəfə hesaba köçürülməyi təklif edir.
3. **Profil** (Mərhələ 3): unikal istifadəçi adı, görünən ad, profil şəkli, statistika.
4. **Dostlar** (Mərhələ 4): istifadəçi adı ilə axtarış, sorğu göndərmək, qəbul etmək və ya imtina etmək, dostluğu bitirmək.
   Köhnə token üsulu da qalır, menyunun sonunda.
5. **Paylaşma** (Mərhələ 5):
   - Hər qeyd üçün "Kim görə bilər" seçimi: 🔒 Yalnız mən (standart), 👥 Dostlar, 🌍 Hamı.
   - **🌐 Lent**: dostların və hamının paylaşdıqları, ən yenilər yuxarıda. "Yeni" işarəsi, süzgəclər, axtarış var.
   - "➕ Mənə əlavə et" qeydi şəkilləri ilə birlikdə sizə köçürür. Menyuda yeni qeydlərin sayı görünür.
6. Tənqidçinin bütün tapıntıları düzəldilib. Ən vacibi: şəkillər artıq səhv GitHub reposuna yüklənmir.
7. **Təhlükəsizlik bərkidilməsi** (`006_hardening.sql`):
   - Başqaları sizin `items` cədvəlinizi ümumiyyətlə oxumur. Paylaşılan qeyddən yalnız bu sahələr gedir:
     mətn, cavab, mənbə, müəllif, səhifə, link (yalnız http/https), teqlər, şəkillər, sual tipi/mövzusu/sətirləri, qəbul/rədd.
     **"Qeyd" (sual ideyası), şərh, təkrar tarixçəsi, ulduz, kitab səhifəsi və s. getmir.**
   - Serverdə qeydin tipləri və ölçüsü yoxlanır (teqlər siyahı, mətn sətir, qeyd ≤ 200 KB).
   - Limitlər: istifadəçi başına 20 000 qeyd (silinmişlər sayılmır) və 50 MB qeyd mətni; 3000 fayl və 150 MB fayl; saatda 30 yeni paylaşma.
     Saatlıq limit keçiləndə qeyd xətasız yazılır, amma paylaşılmır: növbəti dəyişiklikdə (bir saatdan sonra) paylaşılır.
     Rəqəmlər `006_hardening.sql`-in əvvəlindəki `limits()` funksiyasındadır.
   - Qeydi gizlədib yenidən paylaşmaq onu lentin başına qaldırmır (gündə ən çox bir dəfə, yalnız daha geniş auditoriyaya).
   - Lent serverdə dostluğu yoxlayır, eyni anda paylaşılanlar səhifələmədə itmir. Menyu nişanı yalnız dostların qeydlərini sayır.
   - Dostluq sorğusundan imtina edilibsə, həmin adam 30 gün yenidən sorğu göndərə bilmir.
   - Dəyişdirilmiş istifadəçi adını 30 gün başqası götürə bilmir; 30 gündə ən çox 5 ad dəyişikliyi.

Testlər: brauzer testlərindən 59-u keçir. SQL testləri (RLS, yarışlar, Storage, profil, dostluq, paylaşma) lokal PostgreSQL-də keçir.

## Sizin edəcəyiniz addımlar (sıra ilə)

1. **Qolu birləşdirmək.** `gece-isi`-ni `main`-ə birləşdirməyi mənə deyin, birlikdə baxıb edək.
   Sayt yalnız `main`-dən yayımlanır.
2. **GitHub Pages-i yandırmaq.** GitHub-da `yaddas-online` reposunu açın:
   Settings → Pages → Build and deployment → Source: **GitHub Actions**.
3. **SQL-i işlətmək.** Supabase → SQL Editor. `supabase/` qovluğundakı faylları **bu sıra ilə**, hər birini bütövlükdə yapışdırıb "Run" basın:
   `001_schema.sql` → `002_storage.sql` → `003_profiles.sql` → `004_friends.sql` → `005_sharing.sql` → **`006_hardening.sql`**.
   006 işlədildikdən sonra 002, 003 və 005 özləri dayanır ("006 artıq işlədilib" xətası). Bu normaldır: onları yenidən işlətməyin.
   Yalnız 006-nı istənilən qədər yenidən işlətmək olar. 001-i yenidən işlətsəniz, ardınca 006-nı da işlədin.

   > ⛔ **`supabase/test/` QOVLUĞUNDAKI HEÇ BİR FAYLI REAL SUPABASE-DƏ İŞLƏTMƏYİN** (`00_mock_auth.sql`, `01_mock_storage.sql`, `10_…`–`75_…`, `*.sh`).
   > Onlar yalnız lokal yoxlama üçündür:
   > - `00_mock_auth.sql` `auth.uid()` funksiyasını saxtası ilə əvəz edir və **bütün RLS qorumasını sındırır**;
   > - test faylları `truncate auth.users cascade` edir, yəni **bütün istifadəçiləri və qeydləri silir**.
   >
   > Hər faylın əvvəlində qoruyucu var: Supabase rollarını görəndə dərhal dayanır. Amma ona güvənməyin.
   > SQL Editor-a yalnız `supabase/` qovluğunun **özündəki** `001`–`006` fayllarını yapışdırın.
4. **Authentication ayarları** (Supabase → Authentication):
   - Sign In / Providers → Email: aktiv olsun, **"Confirm email" yandırılsın**.
   - URL Configuration → **Site URL**: `https://alizadamuhammed.github.io/yaddas-online/`
   - **Redirect URLs** siyahısına əlavə edin:
     - `https://alizadamuhammed.github.io/yaddas-online/`
     - `https://alizadamuhammed.github.io/yaddas-online/**`
5. **Açarı vermək.** Supabase → Project Settings → API Keys → **anon / publishable** açarını kopyalayıb mənə göndərin. `site/config.js`-ə mən qoyacağam.
   Bu açar açıq olmaq üçündür, ondan qorxmaq lazım deyil.
   ⚠️ **`service_role` / secret açarı heç vaxt göndərməyin və sayta qoymayın.**

Bundan sonra saytı açın, qeydiyyatdan keçin, gələn məktubdakı linklə emaili təsdiqləyin və yoxlayın.

## Nə yoxlanmayıb (real Supabase-ə çıxış yox idi)

Hər şey saxta Supabase serveri (brauzer testləri) və lokal PostgreSQL 16 (SQL testləri) ilə yoxlanıb. Real layihədə bunlar ilk dəfə işləyəcək:
- SQL fayllarının Supabase-in öz `auth` və `storage` sxemləri ilə işləməsi. Lokal testdə onların sadə əvəzediciləri var idi.
  Ən çox risk 002, 003, 005 və 006-nın `storage.objects` policy-lərindədir.
- 006-nın fayl kvotası `storage.objects.metadata->>'size'`-a baxır. Real Supabase-də ölçünün orada olduğunu yoxlamaq lazımdır.
- **Fayl kvotası işləyirmi?** 006-dan sonra SQL Editor-da bunu işlədin:
  `select rolbypassrls from pg_roles where rolname = 'postgres';`
  Cavab `true` olmalıdır. `false` olsa, kvota yoxlaması heç bir faylı görmür və hər şeyi buraxır: mənə deyin.
- **Security Advisor** `shared_items` üçün "Security Definer View" xəbərdarlığı (ERROR) göstərəcək. Bu qəsdəndir.
  **"Düzəlt" etməyin** (`security_invoker = true` etməyin), `items` üçün `force row level security` də yandırmayın: paylaşılan şəkillər görünməz olar.
  Kvota dolanda Storage 403 qaytara bilər; bu halda indiki tətbiq bütün sinxronu xəta ilə dayandırır (bax: açıq suallar).
- 006-dan sonra iki hesabla yoxlayın: B A-nın dostlara açıq qeydini və şəklini lentdə görür, C görmür;
  C `items?owner=eq.<A>` sorğusu ilə heç nə almır.
- Email təsdiqi və parol bərpası məktubları, redirect linkləri.
- Storage-ə real yükləmə: ölçü limitləri (profil şəkli üçün 1 MB, digər fayllar üçün 50 MB) və MIME tipləri.
- supabase-js kitabxanasının real serverlə sessiyanı yeniləməsi (token vaxtı bitəndə).
- Real GitHub API: sinxron yalnız saxta GitHub ilə yoxlanıb. Əvvəlki versiya ilə eyni məntiqdir.

## Riskli yerlər və tövsiyələr

- **İlk dəfə kiçik başlayın.** Əvvəl bir test hesabı ilə bir-iki qeyd yazın, şəkil əlavə edin, ikinci cihazda (və ya gizli pəncərədə) yoxlayın.
  Sonra əsl qeydləri köçürün.
- **Köçürmədən əvvəl yedək alın:** ☰ → Ayarlar → Yedəklə. Köçürmə GitHub reposundan heç nə silmir, amma yedək yenə də yaxşıdır.
- **"GitHub da hesaba keçsin?" sualına "Xeyr" desəniz:** köçürülən qeydlər GitHub reposunda qalır, sadəcə bu cihazda hesabsız rejimdə gizlənir.
  Başqa cihazda eyni repo hesabsız qoşulubsa, qeydlər orada görünməyə davam edəcək. Bu itki deyil, təkrardır.
  Qeydlərin yalnız hesabda olmasını istəyirsinizsə, o cihazda da hesaba daxil olub köçürün.
- **Paylaşma:** "🌍 Hamı" seçilmiş qeydi saytdakı **hər qeydiyyatlı istifadəçi** görə bilər: mətni, cavabı, mənbəyi, teqləri və şəkilləri.
  "Qeyd" sahəsi (sual ideyası) paylaşılmır (006).
  Qeydi geri gizlətsəniz, başqalarının artıq "Mənə əlavə et" ilə götürdüyü surət onlarda qalır.
  Dostlar üçün olan qeydi götürən adamda GitHub sinxronu açıqdırsa, surət onun GitHub reposuna da gedir (tətbiq bunu soruşur).
- **Limitlər** dolanda sinxron xəta göstərəcək (məsələn "too many records"). Lazım olsa, `limits()`-dəki rəqəmləri dəyişib 006-nı yenidən işlədin.
  Diqqət: hələlik bir səhv və ya çox böyük qeyd (məsələn 50 000 simvoldan uzun mətn) bütün bulud sinxronunu dayandırır. Bu, tətbiqdə (`cloud.js`) düzəldilməlidir.
- Fayl kvotası təxminidir: hər yükləmə limiti bir fayl qədər (50 MB-a qədər) keçə bilər. Qeydiyyat hamıya açıqdırsa, istifadəçi kvotası çoxlu hesab açmağa qarşı kömək etmir: email təsdiqi və CAPTCHA vacibdir.
- İstifadəçi 30 gündə 5 ad dəyişib bu adları 30 gün başqalarından "saxlaya" bilər. Bu qəbul edilib.
- **Pulsuz plan limitləri:** Supabase pulsuz planında 500 MB baza və 1 GB fayl yeri var. Kitab PDF-ləri yeri tez doldura bilər.
- **Yarımçıq qalanlar:**
  - teqə görə toplu paylaşma yoxdur (qəsdən; qeydləri tək-tək açmaq daha təhlükəsizdir);
  - lentdə axtarış yalnız yüklənmiş səhifələrdə işləyir;
  - dostun statistikası profil kartında göstərilmir.
- Supabase layihəsində **Database → Backups** bölməsinə baxın. Pulsuz planda avtomatik yedək məhduddur.
