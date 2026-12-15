# Yaddaş dəftəri (online)

İntellektual oyunlar üçün fakt dəftərinin hesablı versiyası. Burada qeydlər ortaq bazada (Supabase) saxlanılacaq. Hər kəsin öz profili olacaq, dostlarla paylaşmaq da olacaq.

Orijinal tətbiq olduğu kimi qalır: [alizadamuhammed/yaddas](https://github.com/alizadamuhammed/yaddas). Bu repo onun surəti üzərində mərhələ-mərhələ qurulur.

- Sayt: https://alizadamuhammed.github.io/yaddas-online/
- Yaddaş adları (`localStorage`, IndexedDB, keş) `yaddas-online` ilə başlayır. Buna görə eyni domendə yerləşən orijinal tətbiqin qeydlərinə toxunulmur.

## Mərhələlər

0. Supabase layihəsi yaradılır ✅
1. Giriş (email və parol), `profiles` və `items` cədvəlləri, RLS qaydaları
2. Qeydlərin və şəkillərin Supabase-ə sinxronlaşması, köhnə qeydlərin köçürülməsi (GitHub ehtiyat nüsxə kimi qalır)
3. Profillər
4. Dostluq (sorğu və qəbul)
5. Paylaşma: hər qeyd üçün 🔒 yalnız mən, 👥 dostlar və ya 🌍 hamı
6. GitHub sinxronizasiyası barədə qərar

## Deploy

`main` qoluna hər push-dan sonra GitHub Actions `site/` qovluğunu GitHub Pages-ə yayımlayır (Settings → Pages → Source: GitHub Actions).
