-- Yaddaş dəftəri (online): 006 — paylaşmanın və limitlərin bərkidilməsi.
-- 001–005-dən sonra Supabase SQL Editor-a bütövlükdə yapışdırın. Bu faylı təkrar işlətmək təhlükəsizdir.
-- 006-dan sonra 002, 003 və 005 özləri dayanır (onlar bu faylın qorumalarını geri qaytarardı).
--
-- Triggers on items fire in name order:
--   items_a_guard (owner = me, before anything) -> items_touch (001: an older copy is skipped)
--   -> items_x1_check (types, sizes) -> items_x2_share (public_data, shared_at) -> items_x3_usage (quota).
-- So a skipped (stale) row is never checked, counted or logged.
--
-- 1. Others never read public.items. A shared record is seen only through public.shared_items:
--    a whitelist copy of its data (public_data), built by the trigger. note, comment, reviews,
--    star, learn, misses, bookId/bookPage, used, status, fromDraft, copiedFrom... never leave.
--    note goes along only when the owner asked for it (data.shareNote = true).
-- 2. Types and sizes of a record are checked on write (tags array of strings, text a string...).
-- 3. Quotas: records and bytes per user, files and bytes in Storage per user.
-- 4. Sharing: an hourly limit; shared_at is kept when a record goes private, so private -> public
--    again does not lift it to the top of the feed (once a day at most, and only to a wider audience).
-- 5. The feed: feed_page / feed_count RPCs (friends checked on the server, keyset paging).
-- 6. Friend requests: 30 days of cooldown after a decline.
-- 7. Usernames: a released name stays reserved for its old owner for 30 days; at most 5 renames in 30 days.

-- ====================================================================================
-- Limits (change here if needed)
-- ====================================================================================
create or replace function public.limits()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'item_bytes',     200000,               -- one record's data (JSON text)
    'item_string',    50000,                -- one text field
    'item_tags',      100,
    'item_images',    50,
    'user_items',     20000,                -- records per user (deleted ones not counted)
    'user_bytes',     52428800,             -- 50 MB of records per user
    'user_files',     3000,                 -- files in the "images" bucket per user
    'user_file_bytes', 157286400,           -- 150 MB of files per user (the free plan has 1 GB in all)
    'shares_hour',    30                    -- new shares per user per hour
  );
$$;
revoke execute on function public.limits() from public, anon;
grant execute on function public.limits() to authenticated;

-- ====================================================================================
-- 1. public_data: what others may see of a shared record
-- ====================================================================================
alter table public.items add column if not exists public_data jsonb;

create or replace function public.items_public_data(d jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'id',      case when jsonb_typeof(d -> 'id') = 'string' then d -> 'id' end,
    'type',    case when jsonb_typeof(d -> 'type') = 'string' then d -> 'type' end,
    'text',    case when jsonb_typeof(d -> 'text') = 'string' then d -> 'text' end,
    'answer',  case when jsonb_typeof(d -> 'answer') = 'string' then d -> 'answer' end,
    'source',  case when jsonb_typeof(d -> 'source') = 'string' then d -> 'source' end,
    'sources', case when jsonb_typeof(d -> 'sources') = 'string' then d -> 'sources' end,
    'author',  case when jsonb_typeof(d -> 'author') = 'string' then d -> 'author' end,
    'page',    case when jsonb_typeof(d -> 'page') in ('string', 'number') then to_jsonb(d ->> 'page') end,
    'link',    case when jsonb_typeof(d -> 'link') = 'string' and d ->> 'link' ~* '^https?://' then d -> 'link' end,
    'qtype',   case when d ->> 'qtype' in ('nhn', 'xemse') then d -> 'qtype' end,
    'theme',   case when jsonb_typeof(d -> 'theme') = 'string' then d -> 'theme' end,
    'accept',  case when jsonb_typeof(d -> 'accept') = 'string' then d -> 'accept' end,
    'reject',  case when jsonb_typeof(d -> 'reject') = 'string' then d -> 'reject' end,
    'note',    case when d -> 'shareNote' = 'true'::jsonb and jsonb_typeof(d -> 'note') = 'string' then d -> 'note' end,
    'tags', coalesce((
      select jsonb_agg(e) from jsonb_array_elements(case when jsonb_typeof(d -> 'tags') = 'array' then d -> 'tags' else '[]' end) e
      where jsonb_typeof(e) = 'string'), '[]'),
    'images', coalesce((
      select jsonb_agg(e) from jsonb_array_elements(case when jsonb_typeof(d -> 'images') = 'array' then d -> 'images' else '[]' end) e
      where jsonb_typeof(e) = 'string' and (e #>> '{}') ~ '^images/[^/.][^/]*$'), '[]'),
    'rows', case when jsonb_typeof(d -> 'rows') = 'array' then coalesce((
      select jsonb_agg(jsonb_build_object(
        'p', case when jsonb_typeof(e -> 'p') in ('number', 'string') then e -> 'p' end,
        'q', case when jsonb_typeof(e -> 'q') = 'string' then e -> 'q' end,
        'a', case when jsonb_typeof(e -> 'a') = 'string' then e -> 'a' end))
      from jsonb_array_elements(d -> 'rows') e where jsonb_typeof(e) = 'object'), '[]') end
  ));
$$;
revoke execute on function public.items_public_data(jsonb) from public, anon;
grant execute on function public.items_public_data(jsonb) to authenticated;

-- ====================================================================================
-- 0. Only in my own name, checked before any other trigger (they run as definer and would
--    otherwise answer, by their error, questions about someone else's records).
-- ====================================================================================
create or replace function public.items_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select auth.uid()) is not null and new.owner is distinct from (select auth.uid()) then
    raise exception 'new row violates row-level security policy for table "items"' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function public.items_guard() from public, anon, authenticated;
drop trigger if exists items_a_guard on public.items;
create trigger items_a_guard
  before insert or update on public.items
  for each row execute function public.items_guard();

-- ====================================================================================
-- 2. Checks on write: shape, types, sizes. The type column always follows data.type.
-- ====================================================================================
create or replace function public.items_check()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  lim jsonb := public.limits();
  k text;
  t text;
  e jsonb;
begin
  -- The type column is never chosen apart from the record: a draft cannot become a "fact"
  -- by changing only the column (and so skip the checks below).
  if jsonb_typeof(new.data -> 'type') = 'string' then new.type := new.data ->> 'type';
  elsif tg_op = 'UPDATE' then new.type := old.type;
  end if;
  -- an update that changes neither (e.g. this file's backfill) is not checked again
  if tg_op = 'UPDATE' and new.data is not distinct from old.data and new.type is not distinct from old.type then return new; end if;
  if jsonb_typeof(new.data) is distinct from 'object' then
    raise exception 'invalid record: data must be an object' using errcode = '22023', hint = 'item_invalid';
  end if;
  if octet_length(new.data::text) > (lim ->> 'item_bytes')::int then
    raise exception 'record too large (% bytes)', octet_length(new.data::text) using errcode = '54000', hint = 'item_too_large';
  end if;
  if new.type not in ('fact', 'quote', 'question') then return new; end if;

  foreach k in array array['text', 'answer', 'source', 'sources', 'author', 'page', 'link', 'note', 'comment',
                           'theme', 'accept', 'reject', 'venue', 'qtype', 'status'] loop
    t := jsonb_typeof(new.data -> k);
    if t is null or t = 'null' then continue; end if;
    if t <> 'string' and not (k = 'page' and t = 'number') then
      raise exception 'invalid record: % must be a string', k using errcode = '22023', hint = 'item_invalid';
    end if;
    if char_length(new.data ->> k) > (lim ->> 'item_string')::int then
      raise exception 'invalid record: % is too long', k using errcode = '54000', hint = 'item_too_large';
    end if;
  end loop;

  t := jsonb_typeof(new.data -> 'tags');
  if t is not null and t <> 'null' then
    if t <> 'array' then raise exception 'invalid record: tags must be an array' using errcode = '22023', hint = 'item_invalid'; end if;
    if jsonb_array_length(new.data -> 'tags') > (lim ->> 'item_tags')::int then
      raise exception 'invalid record: too many tags' using errcode = '54000', hint = 'item_too_large';
    end if;
    for e in select * from jsonb_array_elements(new.data -> 'tags') loop
      if jsonb_typeof(e) <> 'string' or char_length(e #>> '{}') > 100 then
        raise exception 'invalid record: tags must be short strings' using errcode = '22023', hint = 'item_invalid';
      end if;
    end loop;
  end if;

  t := jsonb_typeof(new.data -> 'images');
  if t is not null and t <> 'null' then
    if t <> 'array' then raise exception 'invalid record: images must be an array' using errcode = '22023', hint = 'item_invalid'; end if;
    if jsonb_array_length(new.data -> 'images') > (lim ->> 'item_images')::int then
      raise exception 'invalid record: too many images' using errcode = '54000', hint = 'item_too_large';
    end if;
    for e in select * from jsonb_array_elements(new.data -> 'images') loop
      if jsonb_typeof(e) <> 'string' then
        raise exception 'invalid record: images must be strings' using errcode = '22023', hint = 'item_invalid';
      end if;
    end loop;
  end if;

  t := jsonb_typeof(new.data -> 'rows');
  if t is not null and t <> 'null' then
    if t <> 'array' or jsonb_array_length(new.data -> 'rows') > 50 then
      raise exception 'invalid record: rows must be a short array' using errcode = '22023', hint = 'item_invalid';
    end if;
    for e in select * from jsonb_array_elements(new.data -> 'rows') loop
      if jsonb_typeof(e) <> 'object' then
        raise exception 'invalid record: rows must hold objects' using errcode = '22023', hint = 'item_invalid';
      end if;
    end loop;
  end if;
  return new;
end;
$$;
revoke execute on function public.items_check() from public, anon, authenticated;
drop trigger if exists items_check on public.items;          -- its first name
drop trigger if exists items_x1_check on public.items;
create trigger items_x1_check   -- after items_touch, before items_x2_share (name order)
  before insert or update on public.items
  for each row execute function public.items_check();

-- ====================================================================================
-- 3 + 4. Sharing: public_data, shared_at, hourly limit
-- ====================================================================================
create table if not exists public.share_log (
  owner uuid not null,
  at    timestamptz not null default now()
);
create index if not exists share_log_idx on public.share_log (owner, at);
alter table public.share_log enable row level security;   -- no policy: nobody reads it through the API
revoke all on public.share_log from anon, authenticated;

-- The widest audience a record has had so far (0 none, 1 friends, 2 public): only a wider one than
-- that lifts it again, so friends -> private -> friends a day later stays where it was.
alter table public.items add column if not exists shared_rank smallint not null default 0;
update public.items set shared_rank = case visibility when 'public' then 2 when 'friends' then 1 else 0 end
  where shared_rank = 0 and visibility <> 'private';

-- Replaces 005's version. security definer: reads the share log and the stored row.
create or replace function public.items_share()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  wanted   text := new.data ->> 'visibility';
  prev_at  timestamptz;
  rank_new int;
  rank_old int := 0;   -- the widest audience so far
begin
  new.visibility := case
    when new.type in ('fact', 'quote', 'question') and not new.deleted and wanted in ('friends', 'public') then wanted
    else 'private' end;
  new.public_data := case when new.visibility = 'private' then null else public.items_public_data(new.data) end;

  if tg_op = 'UPDATE' then
    prev_at := old.shared_at;
    rank_old := greatest(old.shared_rank, case when old.deleted then 0 when old.visibility = 'public' then 2 when old.visibility = 'friends' then 1 else 0 end);
  else
    select i.shared_at, i.shared_rank into prev_at, rank_old
      from public.items i where i.owner = new.owner and i.id = new.id;
    if found then
      -- an upsert of a stored record: the UPDATE pass that follows decides; keep the stored values
      new.shared_at := prev_at;
      new.shared_rank := rank_old;
      return new;
    end if;
    rank_old := 0;
  end if;

  rank_new := case new.visibility when 'public' then 2 when 'friends' then 1 else 0 end;
  new.shared_rank := rank_old;   -- raised below only when it is really shared
  if new.visibility = 'private' then
    new.shared_at := prev_at;                       -- kept: sharing again later is not "new"
  elsif prev_at is null or (rank_new > rank_old and prev_at < now() - interval '1 day') then
    -- first share, or a wider audience a day later: to the top of the feed, counted
    perform pg_advisory_xact_lock(hashtextextended('share:' || new.owner::text, 0));
    if (select count(*) from public.share_log where owner = new.owner and at > now() - interval '1 hour')
        >= (public.limits() ->> 'shares_hour')::int then
      -- Over the hourly limit: not shared now, but no error either (an error would stop the whole
      -- sync of this user). data.visibility stays, so the next write after an hour shares it.
      new.visibility := 'private';
      new.public_data := null;
      new.shared_at := prev_at;
      return new;
    end if;
    delete from public.share_log where owner = new.owner and at < now() - interval '1 day';
    insert into public.share_log (owner) values (new.owner);
    new.shared_at := clock_timestamp();             -- distinct within one big upsert
    new.shared_rank := greatest(rank_old, rank_new);
  else
    new.shared_at := prev_at;                       -- whatever the client sent
    new.shared_rank := greatest(rank_old, rank_new);
  end if;
  return new;
end;
$$;
revoke execute on function public.items_share() from public, anon, authenticated;
drop trigger if exists items_share on public.items;          -- 005's name: fired before items_touch
drop trigger if exists items_x2_share on public.items;
create trigger items_x2_share
  before insert or update on public.items
  for each row execute function public.items_share();

-- Clients write only these columns (shared_at, public_data, server_* come from the triggers).
revoke insert, update on public.items from authenticated;
grant insert (owner, id, type, data, updated, deleted, visibility) on public.items to authenticated;
grant update (owner, id, type, data, updated, deleted, visibility) on public.items to authenticated;

-- ====================================================================================
-- 3. Quotas on records (a running total per user; triggers keep it)
-- ====================================================================================
create table if not exists public.item_usage (
  owner uuid primary key,
  items integer not null default 0,
  bytes bigint  not null default 0
);
alter table public.item_usage enable row level security;   -- no policy
revoke all on public.item_usage from anon, authenticated;

-- Fires last (name order), after items_touch: a skipped row is not counted.
-- The total is raised HERE, row by row, under the row lock of item_usage: every row of a big insert
-- sees the rows before it, and parallel writers of one user wait for each other. An error rolls the
-- statement back, the total included. Deleted records (tombstones) are not counted as records.
create or replace function public.items_usage_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  lim     jsonb := public.limits();
  d_items int;
  d_bytes bigint;
  u       public.item_usage;
begin
  if tg_op = 'INSERT' then
    if exists (select 1 from public.items where owner = new.owner and id = new.id) then return new; end if;   -- upsert: the update counts
    d_items := case when new.deleted then 0 else 1 end;
    d_bytes := octet_length(new.data::text);
  else
    d_items := (case when new.deleted then 0 else 1 end) - (case when old.deleted then 0 else 1 end);
    d_bytes := octet_length(new.data::text) - octet_length(old.data::text);
  end if;
  if d_items = 0 and d_bytes = 0 then return new; end if;
  insert into public.item_usage as t (owner, items, bytes) values (new.owner, d_items, d_bytes)
    on conflict (owner) do update set items = t.items + excluded.items, bytes = t.bytes + excluded.bytes
    returning * into u;
  if d_items > 0 and u.items > (lim ->> 'user_items')::int then
    raise exception 'too many records' using errcode = '54000', hint = 'user_limit_items';
  end if;
  if d_bytes > 0 and u.bytes > (lim ->> 'user_bytes')::bigint then
    raise exception 'storage for records is full' using errcode = '54000', hint = 'user_limit_bytes';
  end if;
  return new;
end;
$$;
revoke execute on function public.items_usage_check() from public, anon, authenticated;
drop trigger if exists items_usage_check on public.items;     -- its first name
drop trigger if exists items_x3_usage on public.items;
create trigger items_x3_usage
  before insert or update on public.items
  for each row execute function public.items_usage_check();

-- A deleted row gives its place back.
create or replace function public.items_usage_track()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.item_usage
    set items = items - (case when old.deleted then 0 else 1 end), bytes = bytes - octet_length(old.data::text)
    where owner = old.owner;
  return null;
end;
$$;
revoke execute on function public.items_usage_track() from public, anon, authenticated;
drop trigger if exists items_usage_track on public.items;
create trigger items_usage_track
  after delete on public.items
  for each row execute function public.items_usage_track();

-- The totals, counted again (safe to repeat).
insert into public.item_usage as u (owner, items, bytes)
  select owner, count(*) filter (where not deleted), coalesce(sum(octet_length(data::text)), 0) from public.items group by owner
  on conflict (owner) do update set items = excluded.items, bytes = excluded.bytes;

-- ====================================================================================
-- 3. Quotas on files: "images" bucket, per user (checked on upload)
-- ====================================================================================
-- The new file's size counts when Storage already knows it (metadata.size); otherwise the files
-- before it. Each upload can still go over by one file (≤ the bucket's file_size_limit), and parallel
-- uploads by one each: the limit is set with that in mind.
-- NOTE: security definer, owned by postgres. On the real project postgres must bypass RLS
-- (select rolbypassrls from pg_roles where rolname = 'postgres';  → true), or this sees no files
-- and lets everything through. The setup notes (docs/seher-xulase.md) ask to check it.
drop policy if exists "images: owner uploads" on storage.objects;
drop function if exists public.storage_quota_ok();
create or replace function public.storage_quota_ok(new_size bigint default 0)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select count(*) < (public.limits() ->> 'user_files')::int
     and coalesce(sum(case when o.metadata ->> 'size' ~ '^[0-9]+$' then (o.metadata ->> 'size')::bigint end), 0)
         + greatest(coalesce(new_size, 0), 0) <= (public.limits() ->> 'user_file_bytes')::bigint
  from storage.objects o
  where o.bucket_id = 'images' and o.name like (select auth.uid())::text || '/%';
$$;
revoke execute on function public.storage_quota_ok(bigint) from public, anon;
grant execute on function public.storage_quota_ok(bigint) to authenticated;

-- 002's upload policy, with the quota.
create policy "images: owner uploads" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'images' and (storage.foldername(name))[1] = (select auth.uid()::text)
              and public.storage_quota_ok(case when metadata ->> 'size' ~ '^[0-9]+$' then (metadata ->> 'size')::bigint else 0 end));

-- ====================================================================================
-- 1. Reading others' records: only through shared_items
-- ====================================================================================
drop policy if exists "items: public records" on public.items;
drop policy if exists "items: friends' records" on public.items;

-- Runs as its owner (not the reader), so it can see past items' owner-only RLS; it decides itself
-- who sees what. security_barrier: the reader's own filters run only on rows the view lets out.
create or replace view public.shared_items
with (security_barrier = true, security_invoker = false) as
  select i.owner, i.id, i.type, i.visibility, i.shared_at, i.public_data as data
  from public.items i
  where i.visibility in ('friends', 'public') and not i.deleted
    and i.public_data is not null and i.shared_at is not null
    and (select auth.uid()) is not null and i.owner <> (select auth.uid())
    and (i.visibility = 'public' or public.are_friends(i.owner, (select auth.uid())));
revoke all on public.shared_items from public, anon, authenticated;
grant select on public.shared_items to authenticated;

-- Pictures of shared records: now looked up in what the reader may see of them.
create or replace function public.can_read_shared_image(object_name text)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select object_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/images/[^/.][^/]*$'
    and exists (
      select 1 from public.shared_items s
      where s.owner = split_part(object_name, '/', 1)::uuid
        and (s.data -> 'images') ? substr(object_name, 38)
    );
$$;
revoke execute on function public.can_read_shared_image(text) from public, anon;
grant execute on function public.can_read_shared_image(text) to authenticated;

-- ---------- Indexes ----------
drop index if exists public.items_visibility_idx;        -- 001: unused since 005
drop index if exists public.items_shared_idx;            -- 005: replaced by the keyset ones
drop index if exists public.items_owner_shared_idx;
drop index if exists public.items_shared_images_idx;     -- looked at data, now public_data
create index if not exists items_feed_idx on public.items (shared_at desc, owner desc, id desc)
  where visibility <> 'private' and not deleted;
create index if not exists items_owner_feed_idx on public.items (owner, shared_at desc, id desc)
  where visibility <> 'private' and not deleted;
create index if not exists items_public_images_idx on public.items using gin ((public_data -> 'images'))
  where visibility <> 'private' and not deleted;

-- Rows written before this file get their public_data (data is unchanged, so items_check skips them;
-- items_share keeps shared_at, since the audience does not change).
update public.items set visibility = visibility where visibility <> 'private' and public_data is null;

-- ====================================================================================
-- 5. The feed
-- ====================================================================================
-- One page, newest first. scope 'friends': my friends' shared records (friends-only and public);
-- 'public': everyone's public ones. Paging by (shared_at, owner, id) of the last row shown,
-- so records shared in the same moment are never skipped.
-- security definer, straight on items (not through the view): the conditions are plain, so the
-- keyset index (items_feed_idx) serves a page without reading every shared row. It returns
-- public_data only, and decides itself who sees what: nothing of mine, nothing deleted or private,
-- friends-only rows only of my friends.
drop function if exists public.feed_page(text, text, timestamptz, uuid, text, int);
create or replace function public.feed_page(
  p_scope text, p_type text default null,
  p_before_at timestamptz default null, p_before_owner uuid default null, p_before_id text default null,
  p_limit int default 30)
returns table (owner uuid, id text, type text, visibility text, shared_at timestamptz, data jsonb)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me     uuid := (select auth.uid());
  types  text[] := case when p_type is null then array['fact', 'quote', 'question'] else array[p_type] end;
  b_at   timestamptz := coalesce(p_before_at, 'infinity');
  b_own  uuid := coalesce(p_before_owner, 'ffffffff-ffff-ffff-ffff-ffffffffffff');
  b_id   text := case when p_before_at is null then chr(1114111) else coalesce(p_before_id, '') end;
  lim    int := least(greatest(coalesce(p_limit, 30), 1), 100);
begin
  if me is null then return; end if;
  if p_scope = 'public' then
    return query
      select i.owner, i.id, i.type, i.visibility, i.shared_at, i.public_data
      from public.items i
      where i.visibility = 'public' and not i.deleted and i.public_data is not null and i.shared_at is not null
        and i.owner <> me and i.type = any (types)
        and (i.shared_at, i.owner, i.id) < (b_at, b_own, b_id)
      order by i.shared_at desc, i.owner desc, i.id desc
      limit lim;
  elsif p_scope = 'friends' then
    return query
      select i.owner, i.id, i.type, i.visibility, i.shared_at, i.public_data
      from public.items i
      where i.owner in (select case when f.requester = me then f.addressee else f.requester end
                        from public.friendships f
                        where f.status = 'accepted' and me in (f.requester, f.addressee))
        and i.visibility in ('friends', 'public') and not i.deleted and i.public_data is not null and i.shared_at is not null
        and i.type = any (types)
        and (i.shared_at, i.owner, i.id) < (b_at, b_own, b_id)
      order by i.shared_at desc, i.owner desc, i.id desc
      limit lim;
  end if;
end;
$$;
revoke execute on function public.feed_page(text, text, timestamptz, uuid, text, int) from public, anon;
grant execute on function public.feed_page(text, text, timestamptz, uuid, text, int) to authenticated;

-- The menu badge: how many were shared after `since` (at most 100).
create or replace function public.feed_count(p_scope text, p_since timestamptz default null)
returns integer
language sql
stable
security invoker
set search_path = ''
as $$
  select count(*)::int from (
    select 1 from public.feed_page(p_scope, null, null, null, null, 100) p
    where p_since is null or p.shared_at > p_since
  ) x;
$$;
revoke execute on function public.feed_count(text, timestamptz) from public, anon;
grant execute on function public.feed_count(text, timestamptz) to authenticated;

-- ====================================================================================
-- 6. Friend requests: no new request for 30 days after the other side declined
-- ====================================================================================
create table if not exists public.friend_declines (
  requester uuid not null references public.profiles (id) on delete cascade,
  addressee uuid not null references public.profiles (id) on delete cascade,
  at        timestamptz not null default now(),
  primary key (requester, addressee)
);
alter table public.friend_declines enable row level security;   -- no policy
revoke all on public.friend_declines from anon, authenticated;

-- The addressee deleting a pending request is a decline (the requester cancelling is not).
create or replace function public.friendships_after_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status = 'pending' and (select auth.uid()) = old.addressee then
    insert into public.friend_declines (requester, addressee) values (old.requester, old.addressee)
      on conflict (requester, addressee) do update set at = now();
  end if;
  return null;
end;
$$;
revoke execute on function public.friendships_after_delete() from public, anon, authenticated;
drop trigger if exists friendships_after_delete on public.friendships;
create trigger friendships_after_delete
  after delete on public.friendships
  for each row execute function public.friendships_after_delete();

create or replace function public.friendships_cooldown()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.friend_declines d
             where d.requester = new.requester and d.addressee = new.addressee and d.at > now() - interval '30 days') then
    raise exception 'friend request was declined recently' using errcode = 'P0001', hint = 'friend_declined_cooldown';
  end if;
  return new;
end;
$$;
revoke execute on function public.friendships_cooldown() from public, anon, authenticated;
drop trigger if exists friendships_cooldown on public.friendships;
create trigger friendships_cooldown
  before insert on public.friendships
  for each row execute function public.friendships_cooldown();

-- ====================================================================================
-- 7. Usernames: a released name is reserved for 30 days; at most 5 renames in 30 days
-- ====================================================================================
create table if not exists public.username_history (
  username    text primary key,
  owner       uuid not null references public.profiles (id) on delete cascade,
  released_at timestamptz not null default now()
);
create index if not exists username_history_owner_idx on public.username_history (owner, released_at);
alter table public.username_history enable row level security;   -- no policy
revoke all on public.username_history from anon, authenticated;

create or replace function public.profiles_username_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and lower(new.username) = lower(old.username) then return new; end if;
  -- 23505 like a taken name: the sign-up trigger (001) then picks a fallback name
  if exists (select 1 from public.username_history h
             where h.username = lower(new.username) and h.owner <> new.id and h.released_at > now() - interval '30 days') then
    raise exception 'username was in use recently' using errcode = '23505', hint = 'username_reserved';
  end if;
  if tg_op = 'UPDATE' then
    if (select count(*) from public.username_history where owner = new.id and released_at > now() - interval '30 days') >= 5 then
      raise exception 'too many username changes' using errcode = 'P0001', hint = 'username_change_limit';
    end if;
    delete from public.username_history where released_at < now() - interval '30 days';
    insert into public.username_history (username, owner) values (lower(old.username), old.id)
      on conflict (username) do update set owner = excluded.owner, released_at = now();
  end if;
  return new;
end;
$$;
revoke execute on function public.profiles_username_guard() from public, anon, authenticated;
drop trigger if exists profiles_username_guard on public.profiles;
create trigger profiles_username_guard
  before insert or update of username on public.profiles
  for each row execute function public.profiles_username_guard();

-- 003's live check, now also saying "no" for a reserved name.
create or replace function public.username_available(name text)
returns boolean
language sql
stable
security definer   -- reads username_history, which users cannot see; answers only yes/no
set search_path = ''
as $$
  select not exists (
      select 1 from public.profiles
      where lower(username) = lower(btrim(name)) and id <> (select auth.uid()))
    and not exists (
      select 1 from public.username_history h
      where h.username = lower(btrim(name)) and h.owner <> (select auth.uid()) and h.released_at > now() - interval '30 days');
$$;
revoke execute on function public.username_available(text) from public, anon;
grant execute on function public.username_available(text) to authenticated;
