-- Yaddaş dəftəri (online): Mərhələ 4 — dostluq.
-- 001, 002, 003-dən sonra Supabase SQL Editor-a yapışdırın. Təkrar işlətmək təhlükəsizdir.
--
-- One row per pair of users:
--   requester sends a request (status 'pending'); only the addressee can accept it ('accepted');
--   either side can delete the row: decline, cancel, or end the friendship.
-- A pair has at most one row, in either direction.

create table if not exists public.friendships (
  requester   uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  addressee   uuid not null references public.profiles (id) on delete cascade,
  status      text not null default 'pending',
  created_at  timestamptz not null default now(),
  accepted_at timestamptz,
  primary key (requester, addressee)
);

alter table public.friendships drop constraint if exists friendships_status;
alter table public.friendships add constraint friendships_status check (status in ('pending', 'accepted'));
alter table public.friendships drop constraint if exists friendships_not_self;
alter table public.friendships add constraint friendships_not_self check (requester <> addressee);

-- One row per pair, whichever side asked: B cannot send A a second request while A's is there.
create unique index if not exists friendships_pair_idx
  on public.friendships (least(requester, addressee), greatest(requester, addressee));
create index if not exists friendships_addressee_idx on public.friendships (addressee);

-- ---------- Limits against spam ----------
-- At most 50 requests waiting for an answer, and at most 30 new requests a day per user.
-- Sending and cancelling over and over also counts (the log keeps every request, rows do not).
create table if not exists public.friend_request_log (
  requester uuid not null references public.profiles (id) on delete cascade,
  at        timestamptz not null default now()
);
create index if not exists friend_request_log_idx on public.friend_request_log (requester, at);
alter table public.friend_request_log enable row level security;   -- no policy: nobody reads it through the API
revoke all on public.friend_request_log from anon, authenticated;

create or replace function public.friendships_before_insert()
returns trigger
language plpgsql
security definer   -- reads and writes the request log, which users cannot see
set search_path = ''
as $$
begin
  -- RLS checks this too (after the trigger, rolling the log back); say it first and plainly.
  if new.requester is distinct from auth.uid() then
    raise exception 'friend requests only in your own name' using errcode = '42501';
  end if;
  -- One request of a user at a time (until the transaction ends): parallel requests would all
  -- count the same rows and together pass the limits below.
  perform pg_advisory_xact_lock(hashtextextended('friend_request:' || new.requester::text, 0));
  if (select count(*) from public.friendships where requester = new.requester and status = 'pending') >= 50 then
    raise exception 'too many pending friend requests' using errcode = 'P0001', hint = 'friend_limit_pending';
  end if;
  if (select count(*) from public.friend_request_log where requester = new.requester and at > now() - interval '1 day') >= 30 then
    raise exception 'too many friend requests today' using errcode = 'P0001', hint = 'friend_limit_daily';
  end if;
  delete from public.friend_request_log where requester = new.requester and at < now() - interval '1 day';
  insert into public.friend_request_log (requester) values (new.requester);
  new.status := 'pending';
  new.created_at := now();
  new.accepted_at := null;
  return new;
end;
$$;
revoke execute on function public.friendships_before_insert() from public, anon, authenticated;

create or replace function public.friendships_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'accepted' and old.status = 'pending' then new.accepted_at := now(); end if;
  return new;
end;
$$;
revoke execute on function public.friendships_before_update() from public, anon, authenticated;

drop trigger if exists friendships_before_insert on public.friendships;
create trigger friendships_before_insert
  before insert on public.friendships
  for each row execute function public.friendships_before_insert();
drop trigger if exists friendships_before_update on public.friendships;
create trigger friendships_before_update
  before update on public.friendships
  for each row execute function public.friendships_before_update();

-- ---------- RLS ----------
alter table public.friendships enable row level security;

drop policy if exists "friendships: members read" on public.friendships;
create policy "friendships: members read" on public.friendships
  for select to authenticated
  using ((select auth.uid()) in (requester, addressee));

-- Only in your own name, only as a request, never to yourself (the check constraint too).
drop policy if exists "friendships: requester sends" on public.friendships;
create policy "friendships: requester sends" on public.friendships
  for insert to authenticated
  with check (requester = (select auth.uid()) and status = 'pending' and addressee <> (select auth.uid()));

-- Only the addressee, only pending -> accepted (status is the only column that can be updated).
drop policy if exists "friendships: addressee accepts" on public.friendships;
create policy "friendships: addressee accepts" on public.friendships
  for update to authenticated
  using (addressee = (select auth.uid()) and status = 'pending')
  with check (addressee = (select auth.uid()) and status = 'accepted');

-- Either side: decline, cancel, or end the friendship.
drop policy if exists "friendships: members delete" on public.friendships;
create policy "friendships: members delete" on public.friendships
  for delete to authenticated
  using ((select auth.uid()) in (requester, addressee));

revoke all on public.friendships from anon, authenticated;
grant select, delete on public.friendships to authenticated;
grant insert (requester, addressee) on public.friendships to authenticated;
grant update (status) on public.friendships to authenticated;

-- ---------- are_friends ----------
-- For stage 5 (items RLS: visibility 'friends'). security definer: the caller cannot always see
-- the row through RLS (a policy on items runs as the reader). It answers only about pairs that
-- include the caller, so nobody can probe who else is friends with whom.
create or replace function public.are_friends(a uuid, b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.uid()) in (a, b) and exists (
    select 1 from public.friendships f
    where f.status = 'accepted'
      and least(f.requester, f.addressee) = least(a, b)
      and greatest(f.requester, f.addressee) = greatest(a, b)
  );
$$;
revoke execute on function public.are_friends(uuid, uuid) from public, anon;
grant execute on function public.are_friends(uuid, uuid) to authenticated;
