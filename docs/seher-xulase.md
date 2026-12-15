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

Testlər: brauzer testlərindən 59-u keçir. SQL testləri (RLS, yarışlar, Storage, profil, dostluq, paylaşma) lokal PostgreSQL-də keçir.

## Sizin edəcəyiniz addımlar (sıra ilə)

1. **Qolu birləşdirmək.** `gece-isi`-ni `main`-ə birləşdirməyi mənə deyin, birlikdə baxıb edək.
   Sayt yalnız `main`-dən yayımlanır.
2. **GitHub Pages-i yandırmaq.** GitHub-da `yaddas-online` reposunu açın:
   Settings → Pages → Build and deployment → Source: **GitHub Actions**.
3. **SQL-i işlətmək.** Supabase → SQL Editor. `supabase/` qovluğundakı faylları **bu sıra ilə**, hər birini bütövlükdə yapışdırıb "Run" basın:
   `001_schema.sql` → `002_storage.sql` → `003_profiles.sql` → `004_friends.sql` → `005_sharing.sql`.
   Hər faylı ikinci dəfə işlətmək zərərsizdir.
   ⚠️ `supabase/test/` qovluğundakı faylları Supabase-də **işlətməyin**. Onlar yalnız lokal yoxlama üçündür.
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
  Ən çox risk 002, 003 və 005-in `storage.objects` policy-lərindədir.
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
- **Paylaşma:** "🌍 Hamı" seçilmiş qeydi saytdakı **hər qeydiyyatlı istifadəçi** görə bilər, şəkilləri və qeyd sahəsi də daxil.
  Qeydi geri gizlətsəniz, başqalarının artıq "Mənə əlavə et" ilə götürdüyü surət onlarda qalır.
- **Pulsuz plan limitləri:** Supabase pulsuz planında 500 MB baza və 1 GB fayl yeri var. Kitab PDF-ləri yeri tez doldura bilər.
- **Yarımçıq qalanlar:**
  - teqə görə toplu paylaşma yoxdur (qəsdən; qeydləri tək-tək açmaq daha təhlükəsizdir);
  - lentdə axtarış yalnız yüklənmiş səhifələrdə işləyir;
  - dostun statistikası profil kartında göstərilmir.
- Supabase layihəsində **Database → Backups** bölməsinə baxın. Pulsuz planda avtomatik yedək məhduddur.
