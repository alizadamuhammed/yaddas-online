# Gecə işi: Supabase versiyası

İstifadəçi yatıb. İki agent — **Usta** (yazır) və **Tənqidçi** (yoxlayır, mübahisə edir) — mərhələ-mərhələ işləyir.
Bütün iş `gece-isi` qolundadır, `main`-ə toxunulmur. Səhər istifadəçi ilə birlikdə baxılıb birləşdiriləcək.

## Məlum olanlar
- Supabase layihəsinin ünvanı: `https://lqugnykkxpnsjvcyzfdx.supabase.co`
- Anon/publishable açar hələ yoxdur. Kod onsuz da işləməlidir: açar boşdursa, online hissələr gizlənir, tətbiq indiki kimi işləyir.
- Bu mühitdən supabase.co serverinə çıxış yoxdur. Testlər Playwright-da şəbəkə saxtalaşdırması ilə, SQL isə lokal PostgreSQL ilə yoxlanılır.
- Bazada SQL-i səhər istifadəçi Supabase-in SQL Editor-una yapışdıracaq. Ona görə bütün SQL `supabase/` qovluğunda, sıra ilə nömrələnmiş fayllarda olmalıdır.

## Mərhələlər
1. **Giriş və baza.** `profiles`, `items` cədvəlləri, RLS. Email/parolla qeydiyyat və giriş pəncərəsi. Açar yoxdursa, giriş düyməsi "hələ qoşulmayıb" deyir.
2. **Sinxronizasiya.** `items`-in Supabase ilə ikitərəfli sinxronu (indiki `mergeItems` məntiqi, `updated` ilə). Şəkillər Supabase Storage-də (`images` bucket, hər istifadəçi öz qovluğunda). GitHub sinxronu yanaşı qalır. GitHub-dakı və ya bu cihazdakı qeydlərin bir dəfəlik köçürülməsi.
3. **Profillər.** İstifadəçi adı (unikal), görünən ad, şəkil, statistika.
4. **Dostluq.** İstifadəçi adı ilə axtarış, sorğu göndərmək və qəbul etmək. Tokenli köhnə "Dostlar" bölməsi bununla əvəz olunur.
5. **Paylaşma.** Hər qeyd üçün `visibility`: `private` (standart), `friends`, `public`. Dostların lenti, "Yeni" işarəsi, "Mənə əlavə et".

## Müzakirə
`docs/muzakire.md`: agentlər burada bir-birinə yazır (tarix, kim, nə qərar verildi, niyə).
