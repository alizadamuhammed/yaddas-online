-- 006 checks: others see only public_data (never note, reviews, bookPage...), types and sizes on write,
-- quotas, share limits, shared_at not lifted by private -> public, keyset feed, friend-request
-- cooldown, reserved usernames. Run after 006_hardening.sql. LOCAL ONLY: never on the real project.
\set ON_ERROR_STOP 1
-- QORUYUCU: real Supabase layihəsində bu fayl dərhal dayanır (orada supabase_admin rolu var).
do $$ begin
  if exists (select 1 from pg_roles where rolname in ('supabase_admin', 'supabase_auth_admin', 'authenticator')) then
    raise exception 'Bu fayl yalnız lokal test üçündür. Real Supabase-də İŞLƏTMƏYİN: bütün istifadəçiləri silir (truncate auth.users).';
  end if;
end $$;
truncate auth.users cascade;
truncate public.item_usage, public.share_log, storage.objects;
insert into auth.users (id, email, raw_user_meta_data) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a@example.com', '{"username":"aysel"}'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'b@example.com', '{"username":"bahruz"}'),
  ('cccccccc-0000-0000-0000-000000000003', 'c@example.com', '{"username":"cavid"}');
-- Small limits for the test.
create or replace function public.limits() returns jsonb language sql stable set search_path = '' as $$
  select '{"item_bytes":200000,"item_string":50000,"item_tags":100,"item_images":50,"user_items":60,
           "user_bytes":60000,"user_files":3,"user_file_bytes":1000,"shares_hour":50}'::jsonb $$;

set role authenticated;
-- ---------- A writes ----------
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
insert into public.items (id, type, data, updated) values
  ('pub', 'fact', '{"id":"pub","type":"fact","text":"Hamıya","note":"ŞƏXSİ QEYD","comment":"şərh","bookId":"b1","bookPage":42,
     "reviews":[{"at":1}],"star":true,"learn":true,"misses":3,"copiedFrom":{"owner":"x"},"fromDraft":"d1","used":true,
     "tags":["tarix"],"images":["images/p1.jpg","../evil.jpg","images/../x"],"link":"javascript:alert(1)","visibility":"public"}', 1),
  ('fr', 'quote', '{"id":"fr","type":"quote","text":"Dostlara","note":"sual ideyası","shareNote":true,"visibility":"friends"}', 1),
  ('priv', 'fact', '{"id":"priv","type":"fact","text":"Gizli","note":"gizli qeyd"}', 1),
  ('xq', 'question', '{"id":"xq","type":"question","qtype":"xemse","theme":"T","rows":[{"p":10,"q":"S","a":"C","x":"artıq"}],"comment":"gizli şərh","status":"new","visibility":"public"}', 1);
insert into storage.objects (bucket_id, name, metadata) values
  ('images', 'aaaaaaaa-0000-0000-0000-000000000001/images/p1.jpg', '{"size":100}');
insert into public.friendships (addressee) values ('bbbbbbbb-0000-0000-0000-000000000002');
do $$ begin
  assert (select public_data from public.items where id = 'priv') is null, 'private record has public_data';
  begin
    update public.items set shared_at = now() + interval '1 year' where id = 'pub';
    raise exception 'FAIL: client wrote shared_at';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.items set public_data = '{"text":"forged"}' where id = 'priv';
    raise exception 'FAIL: client wrote public_data';
  exception when insufficient_privilege then null;
  end;
end $$;
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
update public.friendships set status = 'accepted' where requester = 'aaaaaaaa-0000-0000-0000-000000000001';

-- ---------- C (stranger): the attack from the analysis ----------
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
do $$
declare d jsonb;
begin
  assert not exists (select 1 from public.items where owner = 'aaaaaaaa-0000-0000-0000-000000000001'), 'C reads public.items of A';
  assert (select string_agg(id, ',' order by id) from public.shared_items) = 'pub,xq',
    'C sees: ' || coalesce((select string_agg(id, ',' order by id) from public.shared_items), '-');
  d := (select data from public.shared_items where id = 'pub');
  assert not (d ?| array['note', 'comment', 'bookId', 'bookPage', 'reviews', 'star', 'learn', 'misses', 'copiedFrom', 'fromDraft', 'used', 'visibility']),
    'private fields leaked: ' || d::text;
  assert d -> 'tags' = '["tarix"]', 'tags not cleaned: ' || (d -> 'tags')::text;
  assert d -> 'images' = '["images/p1.jpg"]', 'images not cleaned: ' || (d -> 'images')::text;
  assert not (d ? 'link'), 'javascript: link shared';
  assert d ->> 'text' = 'Hamıya';
  -- rows written before 006 (no type checks then) are cleaned when read
  assert public.items_public_data('{"tags":["a",5,{"x":1}],"images":"x","rows":{"a":1},"text":7}') = '{"tags":["a"],"images":[]}',
    'cleaning: ' || public.items_public_data('{"tags":["a",5,{"x":1}],"images":"x","rows":{"a":1},"text":7}')::text;
  d := (select data from public.shared_items where id = 'xq');
  assert d -> 'rows' = '[{"a":"C","p":10,"q":"S"}]', 'rows: ' || (d -> 'rows')::text;
  assert not (d ?| array['comment', 'status']), 'question fields leaked';
  assert (select string_agg(id, ',' order by id) from public.feed_page('public')) = 'pub,xq';
  assert not exists (select 1 from public.feed_page('friends')), 'friends feed for a stranger';
  assert not exists (select 1 from public.feed_page('nonsense'));
  assert public.can_read_shared_image('aaaaaaaa-0000-0000-0000-000000000001/images/p1.jpg');
  assert (select count(*) from storage.objects where name like 'aaaaaaaa%') = 1, 'C reads the public picture';
  assert public.feed_count('public') = 2;
end $$;

-- ---------- B (friend) ----------
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
do $$ begin
  assert not exists (select 1 from public.items where owner = 'aaaaaaaa-0000-0000-0000-000000000001'), 'B reads public.items of A';
  assert (select string_agg(id, ',' order by id) from public.feed_page('friends')) = 'fr,pub,xq';
  assert (select string_agg(id, ',' order by id) from public.feed_page('friends', 'quote')) = 'fr';
  assert (select string_agg(id, ',' order by id) from public.feed_page('public')) = 'pub,xq';
  assert (select data ->> 'note' from public.shared_items where id = 'fr') = 'sual ideyası', 'note shared on request';
  assert (select data ->> 'note' from public.shared_items where id = 'pub') is null;
end $$;

-- ---------- V3: types and sizes on write ----------
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
do $$
declare bad text[] := array[
  '{"id":"b1","type":"fact","tags":"x","visibility":"public"}',
  '{"id":"b1","type":"fact","text":5}',
  '{"id":"b1","type":"question","rows":{"a":1}}',
  '{"id":"b1","type":"question","rows":[null]}',
  '{"id":"b1","type":"fact","images":{}}',
  '{"id":"b1","type":"fact","tags":[{"x":1}]}',
  '[1,2]'];
  b text;
begin
  foreach b in array bad loop
    begin
      insert into public.items (id, type, data, updated) values ('b1', 'fact', b::jsonb, 1);
      raise exception 'FAIL: accepted %', b;
    exception when invalid_parameter_value then null;
    end;
  end loop;
  begin
    insert into public.items (id, type, data, updated) values ('big', 'fact', jsonb_build_object('id', 'big', 'type', 'fact', 'text', repeat('x', 210000)), 1);
    raise exception 'FAIL: 210 KB record accepted';
  exception when program_limit_exceeded then null;
  end;
  -- the type column follows data.type: a "fact" that is really a book is not shared
  insert into public.items (id, type, data, updated) values ('bk', 'fact', '{"id":"bk","type":"book","title":"K","file":"books/k.pdf","visibility":"public"}', 1);
  assert (select type || '/' || visibility from public.items where id = 'bk') = 'book/private';
  -- drafts and other types are not type-checked (only facts, materials, questions)
  insert into public.items (id, type, data, updated) values ('dr', 'draft', '{"id":"dr","type":"draft","text":{"ocr":1}}', 1);
end $$;

-- ---------- V4: quotas ----------
do $$
declare n int;
begin
  -- files: 3 per user in the test (1000 bytes)
  insert into storage.objects (bucket_id, name, metadata) values
    ('images', 'cccccccc-0000-0000-0000-000000000003/images/1.jpg', '{"size":10}'),
    ('images', 'cccccccc-0000-0000-0000-000000000003/images/2.jpg', '{"size":10}'),
    ('images', 'cccccccc-0000-0000-0000-000000000003/images/3.jpg', '{"size":10}');
  begin
    insert into storage.objects (bucket_id, name, metadata) values ('images', 'cccccccc-0000-0000-0000-000000000003/images/4.jpg', '{"size":10}');
    raise exception 'FAIL: 4th file over the quota';
  exception when insufficient_privilege then null;
  end;
  -- records: 60 per user in the test (C has 2)
  insert into public.items (id, type, data, updated)
    select 'n' || g, 'fact', jsonb_build_object('id', 'n' || g, 'type', 'fact', 'text', 'x'), 1 from generate_series(1, 58) g;
  assert (select count(*) from public.items) = 60;
  begin
    insert into public.items (id, type, data, updated) values ('n59', 'fact', '{"id":"n59","type":"fact"}', 1);
    raise exception 'FAIL: 61st record';
  exception when program_limit_exceeded then null;
  end;
  -- at the limit, an upsert of a stored record still goes through
  insert into public.items (id, type, data, updated) values ('n1', 'fact', '{"id":"n1","type":"fact","text":"y"}', 2)
    on conflict (owner, id) do update set data = excluded.data, updated = excluded.updated;
  assert (select data ->> 'text' from public.items where id = 'n1') = 'y';
  -- deleting frees a place
  delete from public.items where id = 'n58';
  insert into public.items (id, type, data, updated) values ('n59', 'fact', '{"id":"n59","type":"fact"}', 1);
  -- bytes: 60000 per user in the test
  begin
    update public.items set data = jsonb_build_object('id', 'n2', 'type', 'fact', 'text', repeat('x', 49000)), updated = 3 where id = 'n2';
    update public.items set data = jsonb_build_object('id', 'n3', 'type', 'fact', 'text', repeat('x', 49000)), updated = 3 where id = 'n3';
    raise exception 'FAIL: over the byte quota';
  exception when program_limit_exceeded then null;
  end;
  delete from public.items where id like 'n%';
end $$;
reset role;
do $$ begin
  assert (select string_agg(owner || ':' || items || '/' || bytes, ',' order by owner) from public.item_usage where items > 0)
       = (select string_agg(owner || ':' || n || '/' || b, ',' order by owner) from
           (select owner, count(*) n, sum(octet_length(data::text)) b from public.items group by owner) x),
    'usage totals drifted';
end $$;
set role authenticated;

-- ---------- V5: shared_at and the hourly limit ----------
reset role;
create or replace function public.limits() returns jsonb language sql stable set search_path = '' as $$
  select '{"item_bytes":200000,"item_string":50000,"item_tags":100,"item_images":50,"user_items":1000,
           "user_bytes":10000000,"user_files":3,"user_file_bytes":1000,"shares_hour":3}'::jsonb $$;
set role authenticated;
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
do $$
declare t0 timestamptz;
begin
  insert into public.items (id, type, data, updated) values ('s1', 'fact', '{"id":"s1","type":"fact","text":"1","visibility":"friends"}', 1);
  t0 := (select shared_at from public.items where id = 's1');
  perform pg_sleep(0.01);
  -- private, then shared again: keeps its place (no climbing to the top)
  update public.items set data = data || '{"visibility":"private"}', updated = 2 where id = 's1';
  assert (select shared_at from public.items where id = 's1') = t0, 'shared_at lost when private';
  update public.items set data = data || '{"visibility":"public"}', updated = 3 where id = 's1';
  assert (select shared_at from public.items where id = 's1') = t0, 'private -> public lifted the record';
  -- 3 new shares an hour in the test (s1 was the first)
  insert into public.items (id, type, data, updated) values
    ('s2', 'fact', '{"id":"s2","type":"fact","visibility":"public"}', 1),
    ('s3', 'fact', '{"id":"s3","type":"fact","visibility":"public"}', 1);
  -- the 4th is written, but not shared (no error: that would stop the whole sync)
  insert into public.items (id, type, data, updated) values ('s4', 'fact', '{"id":"s4","type":"fact","visibility":"public"}', 1);
  assert (select visibility || '/' || coalesce(shared_at::text, '-') || '/' || coalesce(public_data::text, '-') from public.items where id = 's4') = 'private/-/-',
    '4th share this hour was shared';
  -- a stale copy (older `updated`) is skipped by items_touch before it can be logged or checked
  update public.items set data = '{"id":"s2","type":"fact","tags":"bad","visibility":"public"}', updated = 0 where id = 's2';
  -- editing a shared one is not a new share
  update public.items set data = data || '{"text":"redaktə"}', updated = 5 where id = 's2';
  assert (select visibility from public.items where id = 's2') = 'public';
end $$;
-- A day later, friends -> public is a wider audience: back to the top, once.
reset role;
alter table public.items disable trigger user;
-- s1: only ever friends so far; s3: was public, now private; s2: friends, then private.
update public.items set shared_at = now() - interval '2 days', visibility = 'friends', shared_rank = 1, data = data || '{"visibility":"friends"}' where id = 's1';
update public.items set shared_at = now() - interval '2 days', visibility = 'private', shared_rank = 2, data = data || '{"visibility":"private"}' where id = 's3';
update public.items set shared_at = now() - interval '2 days', visibility = 'private', shared_rank = 1, data = data || '{"visibility":"private"}' where id = 's2';
alter table public.items enable trigger user;
truncate public.share_log;
set role authenticated;
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
do $$ begin
  update public.items set data = data || '{"visibility":"public"}', updated = 9 where id = 's1';
  assert (select shared_at from public.items where id = 's1') > now() - interval '1 minute', 'wider audience after a day is new';
  assert (select shared_rank from public.items where id = 's1') = 2;
  -- X2: back to an audience it already had is not "new", a day later or not
  update public.items set data = data || '{"visibility":"friends"}', updated = 9 where id = 's3';
  assert (select shared_at from public.items where id = 's3') < now() - interval '1 day', 'public -> private -> friends lifted s3';
  update public.items set data = data || '{"visibility":"friends"}', updated = 9 where id = 's2';
  assert (select shared_at from public.items where id = 's2') < now() - interval '1 day', 'friends -> private -> friends lifted s2';
  update public.items set data = data || '{"visibility":"public"}', updated = 10 where id = 's2';
  assert (select shared_at from public.items where id = 's2') > now() - interval '1 minute', 'friends -> public is wider';
end $$;
reset role;
do $$ begin assert (select count(*) from public.share_log) = 2, 'only real widenings are counted'; end $$;

-- ---------- Keyset paging: 40 records shared in one statement ----------
reset role;
create or replace function public.limits() returns jsonb language sql stable set search_path = '' as $$
  select '{"item_bytes":200000,"item_string":50000,"item_tags":100,"item_images":50,"user_items":1000,
           "user_bytes":10000000,"user_files":3,"user_file_bytes":1000,"shares_hour":100}'::jsonb $$;
set role authenticated;
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
insert into public.items (id, type, data, updated)
  select 'k' || g, 'fact', jsonb_build_object('id', 'k' || g, 'type', 'fact', 'visibility', 'public'), 1 from generate_series(1, 40) g;
-- the worst case: all in the same moment (like 005's backfill or now() in one transaction)
reset role;
alter table public.items disable trigger user;
update public.items set shared_at = '2026-12-01 00:00:00+00' where id like 'k%';
alter table public.items enable trigger user;
set role authenticated;
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
do $$
declare
  seen text[] := '{}';
  r record;
  b_at timestamptz; b_owner uuid; b_id text;
  n int;
  pages int := 0;
begin
  loop
    n := 0;
    for r in select * from public.feed_page('public', null, b_at, b_owner, b_id, 30) loop
      seen := seen || r.id; n := n + 1;
      b_at := r.shared_at; b_owner := r.owner; b_id := r.id;
    end loop;
    pages := pages + 1;
    exit when n < 30 or pages > 5;
  end loop;
  assert (select count(*) from unnest(seen) x where x like 'k%') = 40, 'keyset lost records: ' || array_length(seen, 1);
  assert (select count(distinct x) from unnest(seen) x) = array_length(seen, 1), 'keyset repeated records';
end $$;

-- ---------- Friend requests: 30 days after a decline ----------
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
insert into public.friendships (addressee) values ('bbbbbbbb-0000-0000-0000-000000000002');
insert into public.friendships (addressee) values ('aaaaaaaa-0000-0000-0000-000000000001');
delete from public.friendships where addressee = 'aaaaaaaa-0000-0000-0000-000000000001';   -- C cancels: no cooldown
insert into public.friendships (addressee) values ('aaaaaaaa-0000-0000-0000-000000000001');
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
delete from public.friendships where requester = 'cccccccc-0000-0000-0000-000000000003';   -- B declines
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
do $$ begin
  begin
    insert into public.friendships (addressee) values ('bbbbbbbb-0000-0000-0000-000000000002');
    raise exception 'FAIL: asked again right after a decline';
  exception when raise_exception then
    if sqlerrm not like '%declined%' then raise; end if;
  end;
end $$;
-- B may still ask C (the other direction)
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
insert into public.friendships (addressee) values ('cccccccc-0000-0000-0000-000000000003');

-- ---------- Usernames: reserved for 30 days ----------
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
update public.profiles set username = 'aysel_new' where id = 'aaaaaaaa-0000-0000-0000-000000000001';
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
do $$ begin
  assert not public.username_available('aysel'), 'a released name is shown as free';
  assert public.username_available('tamam_yeni');
  begin
    update public.profiles set username = 'aysel' where id = 'cccccccc-0000-0000-0000-000000000003';
    raise exception 'FAIL: took a released name';
  exception when unique_violation then null;
  end;
end $$;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
do $$
declare i int;
begin
  assert public.username_available('aysel'), 'the old owner may take it back';
  update public.profiles set username = 'aysel' where id = 'aaaaaaaa-0000-0000-0000-000000000001';
  update public.profiles set username = 'aysel_x' where id = 'aaaaaaaa-0000-0000-0000-000000000001';
  update public.profiles set display_name = 'Aysel' where id = 'aaaaaaaa-0000-0000-0000-000000000001';   -- not a rename
  begin
    for i in 1..6 loop
      update public.profiles set username = 'aysel_' || i where id = 'aaaaaaaa-0000-0000-0000-000000000001';
    end loop;
    raise exception 'FAIL: no limit on renames';
  exception when raise_exception then
    if sqlerrm not like '%username changes%' then raise; end if;
  end;
end $$;
-- A new sign-up asking for a reserved name gets a fallback name.
reset role;
insert into auth.users (id, email, raw_user_meta_data) values ('dddddddd-0000-0000-0000-000000000004', 'aysel@example.com', '{"username":"aysel"}');
do $$ begin
  assert (select username from public.profiles where id = 'dddddddd-0000-0000-0000-000000000004') <> 'aysel', 'sign-up took a reserved name';
end $$;

-- ---------- Review of 006 (tenqid-7): bulk quota, owner guard, type column, old files ----------
reset role;
create or replace function public.limits() returns jsonb language sql stable set search_path = '' as $$
  select '{"item_bytes":200000,"item_string":50000,"item_tags":100,"item_images":50,"user_items":60,
           "user_bytes":60000,"user_files":3,"user_file_bytes":1000,"shares_hour":30}'::jsonb $$;
delete from public.items;
update public.item_usage set items = 0, bytes = 0;
set role authenticated;
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
do $$
declare n int;
begin
  -- H1: 500 rows in one statement against a limit of 60
  begin
    insert into public.items (id, type, data, updated)
      select 'b' || g, 'draft', jsonb_build_object('id', 'b' || g, 'type', 'draft'), 1 from generate_series(1, 500) g;
    raise exception 'FAIL: one statement went over the record quota';
  exception when program_limit_exceeded then null;
  end;
  assert (select count(*) from public.items) = 0;
  -- bytes: 2 x 40 KB against 60 KB in one statement
  begin
    insert into public.items (id, type, data, updated)
      select 'y' || g, 'draft', jsonb_build_object('id', 'y' || g, 'type', 'draft', 'text', repeat('x', 40000)), 1 from generate_series(1, 2) g;
    raise exception 'FAIL: one statement went over the byte quota';
  exception when program_limit_exceeded then null;
  end;
  -- tombstones do not count as records
  insert into public.items (id, type, data, updated, deleted)
    select 't' || g, 'fact', jsonb_build_object('id', 't' || g, 'type', 'fact', 'deleted', true), 1, true from generate_series(1, 70) g;
  insert into public.items (id, type, data, updated)
    select 'v' || g, 'fact', jsonb_build_object('id', 'v' || g, 'type', 'fact'), 1 from generate_series(1, 60) g;
  -- deleting a live record (a tombstone, like the app) frees its place
  update public.items set data = '{"id":"v1","type":"fact","deleted":true}', deleted = true, updated = 2 where id = 'v1';
  insert into public.items (id, type, data, updated) values ('v61', 'fact', '{"id":"v61","type":"fact"}', 1);
  begin
    insert into public.items (id, type, data, updated) values ('v62', 'fact', '{"id":"v62","type":"fact"}', 1);
    raise exception 'FAIL: 61 live records';
  exception when program_limit_exceeded then null;
  end;
  delete from public.items where id like 'v%';

  -- O4: in someone else's name the answer is always the same, before any other trigger
  begin
    insert into public.items (owner, id, type, data, updated) values
      ('aaaaaaaa-0000-0000-0000-000000000001', 'pub', 'fact', '{"id":"pub","type":"fact","visibility":"public"}', 1);
    raise exception 'FAIL: wrote as A';
  exception when insufficient_privilege then
    assert sqlerrm like '%row-level security%', sqlerrm;
  end;

  -- O3: a draft does not become a "fact" by changing the column only
  insert into public.items (id, type, data, updated) values ('dr2', 'draft', '{"id":"dr2","type":"draft","text":"x","visibility":"public"}', 1);
  update public.items set type = 'fact', updated = 2 where id = 'dr2';
  assert (select type || '/' || visibility from public.items where id = 'dr2') = 'draft/private', 'type column changed alone';
  update public.items set data = data - 'type', type = 'fact', updated = 3 where id = 'dr2';
  assert (select type from public.items where id = 'dr2') = 'draft', 'type column changed with data.type gone';

  -- O5: the new file's size counts when known
  delete from storage.objects;
  insert into storage.objects (bucket_id, name, metadata) values ('images', 'cccccccc-0000-0000-0000-000000000003/images/a.jpg', '{"size":600}');
  begin
    insert into storage.objects (bucket_id, name, metadata) values ('images', 'cccccccc-0000-0000-0000-000000000003/images/b.jpg', '{"size":600}');
    raise exception 'FAIL: new file size ignored';
  exception when insufficient_privilege then null;
  end;
  insert into storage.objects (bucket_id, name, metadata) values ('images', 'cccccccc-0000-0000-0000-000000000003/images/c.jpg', '{"size":300}');
end $$;
reset role;
do $$ begin
  assert (select items from public.item_usage where owner = 'cccccccc-0000-0000-0000-000000000003')
       = (select count(*) from public.items where owner = 'cccccccc-0000-0000-0000-000000000003' and not deleted), 'live count drifted';
end $$;
-- O2: the public feed page comes from the keyset index, not a scan of every shared row
reset request.jwt.claim.sub;
create or replace function public.limits() returns jsonb language sql stable set search_path = '' as $$
  select '{"item_bytes":200000,"item_string":50000,"item_tags":100,"item_images":50,"user_items":100000,
           "user_bytes":100000000,"user_files":3,"user_file_bytes":1000,"shares_hour":100000}'::jsonb $$;
insert into public.items (owner, id, type, data, updated)
  select 'aaaaaaaa-0000-0000-0000-000000000001', 'perf' || g, 'fact', jsonb_build_object('id', 'perf' || g, 'type', 'fact', 'visibility', 'public'), 1
  from generate_series(1, 3000) g;
analyze public.items;
-- as the function's owner (it is security definer), so items' RLS is not in the plan
do $$
declare l text; plan text := '';
begin
  -- the function body, as the planner sees it
  for l in execute $q$explain select i.owner from public.items i
      where i.visibility = 'public' and not i.deleted and i.public_data is not null and i.shared_at is not null
        and i.owner <> 'cccccccc-0000-0000-0000-000000000003' and i.type = any (array['fact'])
        and (i.shared_at, i.owner, i.id) < ('infinity'::timestamptz, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid, 'z')
      order by i.shared_at desc, i.owner desc, i.id desc limit 30$q$ loop
    plan := plan || l || E'\n';
  end loop;
  assert plan like '%items_feed_idx%' and plan not like '%Sort%', 'feed plan: ' || plan;
end $$;
set role authenticated;
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
do $$ begin
  assert (select count(*) from public.feed_page('public', null, null, null, null, 100)) = 100;
end $$;
reset role;

-- ---------- anon ----------
set role anon;
do $$ begin
  begin
    perform 1 from public.shared_items;
    raise exception 'FAIL: anon reads shared_items';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.feed_page('public');
    raise exception 'FAIL: anon calls feed_page';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.username_history;
    raise exception 'FAIL: anon reads username_history';
  exception when insufficient_privilege then null;
  end;
end $$;
set role authenticated;
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
do $$ begin
  begin
    perform 1 from public.share_log;
    raise exception 'FAIL: user reads share_log';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.friend_declines;
    raise exception 'FAIL: user reads friend_declines';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.shared_items (owner, id, type, visibility, shared_at, data)
      values ('aaaaaaaa-0000-0000-0000-000000000001', 'z', 'fact', 'public', now(), '{}');
    raise exception 'FAIL: wrote through the view';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
select 'BƏRKİTMƏ TESTLƏRİ (006) KEÇDİ' as netice;
