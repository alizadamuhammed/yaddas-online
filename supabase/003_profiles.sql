-- Yaddaş dəftəri (online): Mərhələ 3 — profillər (ad dəyişmə, görünən ad, profil şəkli).
-- 001 və 002-dən sonra Supabase SQL Editor-a yapışdırın. 006-dan əvvəl təkrar işlətmək təhlükəsizdir; 006-dan sonra fayl özü dayanır.
--
-- Profile pictures live in a separate PUBLIC bucket "avatars", one file per user:
--   <user uuid>/avatar.jpg   (a small JPEG the app makes: 256×256)
-- Public, because profiles are shown to other users (friends, search, feeds) and a public
-- URL needs no signed-URL round trip per picture and caches well. Only the owner can write it.
-- The notes' own pictures stay in the private "images" bucket (002).

-- 006_hardening.sql artıq işlədilibsə, bu fayl dayanır: o, 006-nın qorumalarını geri qaytarardı
-- (köhnə username_available). Lazım olsa, yalnız 006-nı yenidən işlədin.
do $$ begin
  if to_regclass('public.item_usage') is not null then
    raise exception '006_hardening.sql artıq işlədilib: bu faylı (003) yenidən işlətməyin, lazım olsa 006-nı işlədin.';
  end if;
end $$;


-- ---------- profiles ----------
-- When the profile last changed: also the picture's cache-buster (?v=…).
alter table public.profiles add column if not exists updated_at timestamptz not null default now();

create or replace function public.profiles_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
revoke execute on function public.profiles_touch() from public, anon, authenticated;

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch
  before update on public.profiles
  for each row execute function public.profiles_touch();

-- The picture: exactly '<own uuid>/avatar.jpg' (also in 001, repeated so this file alone is enough).
alter table public.profiles drop constraint if exists profiles_avatar_path_format;
alter table public.profiles add constraint profiles_avatar_path_format
  check (avatar_path is null or avatar_path = id::text || '/avatar.jpg');

-- Display name: no empty string, no leading/trailing spaces, no control characters (line breaks etc.),
-- no invisible characters (zero-width space/joiner, direction marks, BOM, Hangul fillers…):
-- with them "ali" and "al\u200Bi" look the same, so one user could pass for another.
-- U+FE0F (emoji style selector) stays allowed. The app strips the same list (profile.js: INVISIBLE_RE).
-- U+200C (zero-width non-joiner) is part of normal spelling in Arabic-script names (Persian,
-- South Azerbaijani: "می\u200Cخواهم"), so it is allowed, but only between two visible characters:
-- not at the start or end, not next to a space, not twice in a row. U+200D (joiner) stays
-- forbidden: it only builds combined emoji (families), not worth a way to hide characters.
alter table public.profiles drop constraint if exists profiles_display_name_clean;
-- Rows saved before this rule: drop the invisible characters (else the constraint cannot be added).
update public.profiles
  set display_name = nullif(btrim(regexp_replace(display_name, '[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B\u200D-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\u3164\uFEFF\uFFA0]', '', 'g')), '')
  where display_name ~ '[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B\u200D-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\u3164\uFEFF\uFFA0]';
-- A non-joiner where it is not allowed: all non-joiners of that name go.
update public.profiles
  set display_name = nullif(btrim(regexp_replace(display_name, '\u200C', '', 'g')), '')
  where display_name ~ '(^|[[:space:]]|\u200C)\u200C|\u200C([[:space:]]|$)';
alter table public.profiles add constraint profiles_display_name_clean
  check (display_name is null or (
    display_name <> '' and display_name = btrim(display_name) and display_name !~ '[[:cntrl:]]'
    and display_name !~ '[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B\u200D-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\u3164\uFEFF\uFFA0]'
    and display_name !~ '(^|[[:space:]]|\u200C)\u200C|\u200C([[:space:]]|$)'));

-- Is a username free? For the live check while typing (the unique index still decides).
-- Signed-in users only: they can read profiles anyway, so this tells them nothing new.
create or replace function public.username_available(name text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select not exists (
    select 1 from public.profiles
    where lower(username) = lower(btrim(name)) and id <> auth.uid()
  );
$$;
revoke execute on function public.username_available(text) from public, anon;
grant execute on function public.username_available(text) to authenticated;

-- updated_at is set by the trigger only; the owner still edits just these columns.
revoke update on public.profiles from authenticated;
grant update (username, display_name, avatar_path) on public.profiles to authenticated;

-- ---------- Storage: avatars ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 1048576, array['image/jpeg'])   -- 1 MB; the app sends ~20–40 KB
-- Storage checks only the Content-Type header, not the bytes. The app always re-draws the chosen
-- picture on a canvas and sends canvas.toBlob('image/jpeg') (profile.js), so what it uploads is a
-- real JPEG; a hand-made request could still store other bytes under this name. They are served as
-- image/jpeg from a separate public bucket (no cookies, other origin), so at worst a broken picture.
on conflict (id) do update
  set public = true,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Reading goes through the public URL (/storage/v1/object/public/avatars/…), which needs no policy.
-- The select policy below only lets the owner upsert (an upsert also reads) and list their own file.
drop policy if exists "avatars: owner reads" on storage.objects;
create policy "avatars: owner reads" on storage.objects
  for select to authenticated
  using (bucket_id = 'avatars' and name = (select auth.uid()::text) || '/avatar.jpg');

drop policy if exists "avatars: owner uploads" on storage.objects;
create policy "avatars: owner uploads" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and name = (select auth.uid()::text) || '/avatar.jpg');

drop policy if exists "avatars: owner updates" on storage.objects;
create policy "avatars: owner updates" on storage.objects
  for update to authenticated
  using (bucket_id = 'avatars' and name = (select auth.uid()::text) || '/avatar.jpg')
  with check (bucket_id = 'avatars' and name = (select auth.uid()::text) || '/avatar.jpg');

drop policy if exists "avatars: owner deletes" on storage.objects;
create policy "avatars: owner deletes" on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and name = (select auth.uid()::text) || '/avatar.jpg');
