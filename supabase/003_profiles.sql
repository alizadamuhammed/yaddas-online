-- Yaddaş dəftəri (online): Mərhələ 3 — profillər (ad dəyişmə, görünən ad, profil şəkli).
-- 001 və 002-dən sonra Supabase SQL Editor-a yapışdırın. Təkrar işlətmək təhlükəsizdir.
--
-- Profile pictures live in a separate PUBLIC bucket "avatars", one file per user:
--   <user uuid>/avatar.jpg   (a small JPEG the app makes: 256×256)
-- Public, because profiles are shown to other users (friends, search, feeds) and a public
-- URL needs no signed-URL round trip per picture and caches well. Only the owner can write it.
-- The notes' own pictures stay in the private "images" bucket (002).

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

-- Display name: no empty string, no leading/trailing spaces, no control characters (line breaks etc.).
alter table public.profiles drop constraint if exists profiles_display_name_clean;
alter table public.profiles add constraint profiles_display_name_clean
  check (display_name is null or (display_name <> '' and display_name = btrim(display_name) and display_name !~ '[[:cntrl:]]'));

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
