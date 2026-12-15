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

-- New sign-up: create the profile. Username comes from sign-up metadata;
-- if missing, taken or invalid, it is built from the email prefix + random digits.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  wanted text := lower(coalesce(new.raw_user_meta_data ->> 'username', ''));
  base   text;
  candidate text;
  tries  int := 0;
begin
  if wanted ~ '^[a-z0-9_]{3,20}$'
     and not exists (select 1 from public.profiles where lower(username) = wanted) then
    candidate := wanted;
  else
    base := left(regexp_replace(lower(split_part(coalesce(new.email, ''), '@', 1)), '[^a-z0-9_]', '', 'g'), 14);
    if length(base) < 3 then base := 'user' || base; end if;
    loop
      candidate := base || lpad((floor(random() * 1000000))::int::text, 6, '0');
      exit when not exists (select 1 from public.profiles where lower(username) = candidate);
      tries := tries + 1;
      if tries > 20 then raise exception 'could not pick a free username'; end if;
    end loop;
  end if;

  insert into public.profiles (id, username, display_name)
  values (new.id, candidate, nullif(new.raw_user_meta_data ->> 'display_name', ''))
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

alter table public.profiles enable row level security;

drop policy if exists "profiles: signed-in users read" on public.profiles;
create policy "profiles: signed-in users read" on public.profiles
  for select to authenticated using (true);

drop policy if exists "profiles: owner updates" on public.profiles;
create policy "profiles: owner updates" on public.profiles
  for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());
-- No insert/delete policy: the trigger creates the row, deleting the auth user removes it.

-- Owner may edit only these columns (id and created_at stay fixed).
grant select on public.profiles to authenticated;
revoke insert, update, delete on public.profiles from authenticated;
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

-- Pull changes since the last sync; later: friends' / public feeds.
create index if not exists items_owner_server_updated_idx on public.items (owner, server_updated);
create index if not exists items_visibility_idx on public.items (visibility, server_updated) where visibility <> 'private' and not deleted;

create or replace function public.items_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.server_updated := now();
  return new;
end;
$$;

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

grant select, insert, update, delete on public.items to authenticated;
-- Nothing is granted to anon.
