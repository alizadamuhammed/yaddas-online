-- Yaddaş dəftəri (online): Mərhələ 2 — şəkillər və kitab PDF-ləri üçün Storage.
-- 001_schema.sql-dən sonra Supabase SQL Editor-a yapışdırın. 006-dan əvvəl təkrar işlətmək təhlükəsizdir; 006-dan sonra fayl özü dayanır.
--
-- Private bucket "images". Every file lives in its owner's folder:
--   <user uuid>/<the app's own path>, e.g. 6f1c…/images/3a9e….jpg or 6f1c…/books/….pdf
-- The app's records keep their old paths ('images/…', 'books/…'), so GitHub sync keeps working;
-- only the cloud adds the '<uuid>/' prefix.

-- 006_hardening.sql artıq işlədilibsə, bu fayl dayanır: o, 006-nın qorumalarını geri qaytarardı
-- (kvotasız yükləmə policy-si). Lazım olsa, yalnız 006-nı yenidən işlədin.
do $$ begin
  if to_regclass('public.item_usage') is not null then
    raise exception '006_hardening.sql artıq işlədilib: bu faylı (002) yenidən işlətməyin, lazım olsa 006-nı işlədin.';
  end if;
end $$;


insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('images', 'images', false, 52428800,                 -- 50 MB: the free plan's per-file limit
        array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Owner only. Reading friends' / public pictures comes in stage 5 (a select policy that
-- joins items.visibility); until then nobody can read another user's folder.
drop policy if exists "images: owner reads" on storage.objects;
create policy "images: owner reads" on storage.objects
  for select to authenticated
  using (bucket_id = 'images' and (storage.foldername(name))[1] = (select auth.uid()::text));

drop policy if exists "images: owner uploads" on storage.objects;
create policy "images: owner uploads" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'images' and (storage.foldername(name))[1] = (select auth.uid()::text));

-- Upsert (x-upsert: true) needs update as well as insert and select.
drop policy if exists "images: owner updates" on storage.objects;
create policy "images: owner updates" on storage.objects
  for update to authenticated
  using (bucket_id = 'images' and (storage.foldername(name))[1] = (select auth.uid()::text))
  with check (bucket_id = 'images' and (storage.foldername(name))[1] = (select auth.uid()::text));

drop policy if exists "images: owner deletes" on storage.objects;
create policy "images: owner deletes" on storage.objects
  for delete to authenticated
  using (bucket_id = 'images' and (storage.foldername(name))[1] = (select auth.uid()::text));
