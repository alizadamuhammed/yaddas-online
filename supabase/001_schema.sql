-- Yaddaş dəftəri (online): Mərhələ 1 — profillər, qeydlər, RLS.
-- Supabase SQL Editor-a bütövlükdə yapışdırın. Təkrar işlətmək təhlükəsizdir.

-- ---------- profiles ----------
create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  username     text not null,
  display_name text,
  avatar_path  text,
  created_at   timestamptz not null default now(),
  constraint profiles_username_format check (username ~ '^[a-z0-9_]{3,20}$')
);

-- Case-insensitive uniqueness (the check already forces lower case; this guards future changes).
create unique index if not exists profiles_username_lower_idx on public.profiles (lower(username));

-- Limits on the owner-editable columns (added separately so re-running upgrades an older table).
alter table public.profiles drop constraint if exists profiles_display_name_len;
alter table public.profiles add constraint profiles_display_name_len
  check (display_name is null or char_length(display_name) <= 50);
-- Avatar: a Storage path inside the user's own folder, e.g. '<uuid>/avatar.jpg'.
alter table public.profiles drop constraint if exists profiles_avatar_path_format;
alter table public.profiles add constraint profiles_avatar_path_format
  check (avatar_path is null or (avatar_path ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,100}$' and avatar_path like id::text || '/%'));

-- New sign-up: create the profile. Username comes from sign-up metadata;
-- if missing, taken or invalid, it is built from the email prefix + random digits.
-- Two sign-ups racing for the same name: the loser gets a fallback name instead of a failed sign-up.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  wanted text := lower(btrim(coalesce(new.raw_user_meta_data ->> 'username', '')));
  base   text;
  candidate text;
  tries  int := 0;
begin
  base := left(regexp_replace(lower(split_part(coalesce(new.email, ''), '@', 1)), '[^a-z0-9_]', '', 'g'), 14);
  if length(base) < 3 then base := 'user' || base; end if;
  candidate := case when wanted ~ '^[a-z0-9_]{3,20}$' then wanted end;
  loop
    if candidate is not null and not exists (select 1 from public.profiles where lower(username) = candidate) then
      begin
        insert into public.profiles (id, username, display_name)
        values (new.id, candidate, left(nullif(btrim(new.raw_user_meta_data ->> 'display_name'), ''), 50))
        on conflict (id) do nothing;
        return new;
      exception when unique_violation then
        null;  -- taken in the meantime: try a fallback name
      end;
    end if;
    tries := tries + 1;
    if tries > 30 then raise exception 'could not pick a free username'; end if;
    candidate := base || lpad((floor(random() * 1000000))::int::text, 6, '0');
  end loop;
end;
$$;
-- A trigger function, never called through the API.
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- Create the trigger only once: on Supabase the SQL editor's role may not own auth.users,
-- so dropping and recreating it on a second run could fail with "must be owner".
do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'on_auth_user_created' and tgrelid = 'auth.users'::regclass) then
    create trigger on_auth_user_created
      after insert on auth.users
      for each row execute function public.handle_new_user();
  end if;
end $$;

alter table public.profiles enable row level security;

drop policy if exists "profiles: signed-in users read" on public.profiles;
create policy "profiles: signed-in users read" on public.profiles
  for select to authenticated using (true);

drop policy if exists "profiles: owner updates" on public.profiles;
create policy "profiles: owner updates" on public.profiles
  for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());
-- No insert/delete policy: the trigger creates the row, deleting the auth user removes it.

-- Supabase gives anon and authenticated ALL on new public tables by default: take back what is not needed.
-- (TRUNCATE ignores RLS, so it must never stay granted.) Owner may edit only these columns.
revoke all on public.profiles from anon;
revoke all on public.profiles from authenticated;
grant select on public.profiles to authenticated;
grant update (username, display_name, avatar_path) on public.profiles to authenticated;

-- ---------- items ----------
create table if not exists public.items (
  owner          uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id             text not null,
  type           text not null,
  data           jsonb not null,
  updated        bigint not null default 0,          -- ms, the app's own `updated`
  deleted        boolean not null default false,
  visibility     text not null default 'private',
  server_updated timestamptz not null default now(),
  primary key (owner, id),
  constraint items_visibility_check check (visibility in ('private', 'friends', 'public')),
  constraint items_id_length check (length(id) between 1 and 200)
);

-- Sync cursor: every insert/update gets the next number, so a device can ask
-- "what changed after N" and page through the answer without ties.
create sequence if not exists public.items_seq;
alter table public.items add column if not exists server_seq bigint not null default 0;

-- Pull changes since the last sync; later: friends' / public feeds.
drop index if exists public.items_owner_server_updated_idx;
create index if not exists items_owner_seq_idx on public.items (owner, server_seq);
create index if not exists items_visibility_idx on public.items (visibility, server_updated) where visibility <> 'private' and not deleted;

-- Stamps every write; on update the newer `updated` wins (the same rule as the app's mergeItems),
-- so a device that pushes an older copy late can never overwrite a newer one.
create or replace function public.items_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.updated < old.updated then
      return null;   -- skip this row: the stored copy is newer
    end if;
  end if;
  new.server_updated := now();
  new.server_seq := nextval('public.items_seq');
  return new;
end;
$$;

revoke execute on function public.items_touch() from public, anon, authenticated;

drop trigger if exists items_touch on public.items;
create trigger items_touch
  before insert or update on public.items
  for each row execute function public.items_touch();

alter table public.items enable row level security;

-- Stage 1: only the owner. Friends / public read policies come in stages 4–5.
drop policy if exists "items: owner reads" on public.items;
create policy "items: owner reads" on public.items
  for select to authenticated using (owner = auth.uid());

drop policy if exists "items: owner inserts" on public.items;
create policy "items: owner inserts" on public.items
  for insert to authenticated with check (owner = auth.uid());

drop policy if exists "items: owner updates" on public.items;
create policy "items: owner updates" on public.items
  for update to authenticated
  using (owner = auth.uid()) with check (owner = auth.uid());

drop policy if exists "items: owner deletes" on public.items;
create policy "items: owner deletes" on public.items
  for delete to authenticated using (owner = auth.uid());

revoke all on public.items from anon;
revoke all on public.items from authenticated;
grant select, insert, update, delete on public.items to authenticated;
-- items_touch runs as the writing user and needs the sequence.
revoke all on sequence public.items_seq from anon, authenticated;
grant usage on sequence public.items_seq to authenticated;
-- anon gets nothing: every table above is revoked from it explicitly.
