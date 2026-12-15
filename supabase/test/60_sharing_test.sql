-- Stage 5 checks: sharing (items RLS for friends / public), the derived visibility column,
-- shared_at, and the pictures of shared records in Storage. Run after 005_sharing.sql.
\set ON_ERROR_STOP 1
-- QORUYUCU: real Supabase layihəsində bu fayl dərhal dayanır (orada supabase_admin rolu var).
do $$ begin
  if exists (select 1 from pg_roles where rolname in ('supabase_admin', 'supabase_auth_admin', 'authenticator')) then
    raise exception 'Bu fayl yalnız lokal test üçündür. Real Supabase-də İŞLƏTMƏYİN: bütün istifadəçiləri silir (truncate auth.users).';
  end if;
end $$;
truncate auth.users cascade;
insert into auth.users (id, email, raw_user_meta_data) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a@example.com', '{"username":"aysel"}'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'b@example.com', '{"username":"bahruz"}'),
  ('cccccccc-0000-0000-0000-000000000003', 'c@example.com', '{"username":"cavid"}');

set role authenticated;
-- ---------- A writes ----------
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
insert into public.items (id, type, data, updated, deleted) values
  ('pub',  'fact', '{"id":"pub","type":"fact","text":"Hamıya","visibility":"public","images":["images/p1.jpg"]}', 1, false),
  ('fr',   'fact', '{"id":"fr","type":"fact","text":"Dostlara","visibility":"friends","images":["images/f1.jpg"]}', 1, false),
  ('priv', 'fact', '{"id":"priv","type":"fact","text":"Gizli","images":["images/x.jpg"]}', 1, false),
  ('gone', 'fact', '{"id":"gone","type":"fact","deleted":true,"visibility":"public","images":["images/g.jpg"]}', 1, true),
  ('book', 'book', '{"id":"book","type":"book","title":"Kitab","visibility":"public","file":"books/b.pdf"}', 1, false),
  -- the column alone cannot share a record: it follows data.visibility
  ('sneak', 'fact', '{"id":"sneak","type":"fact","text":"Sütun"}', 1, false);
update public.items set visibility = 'public' where id = 'sneak';
insert into storage.objects (bucket_id, name) values
  ('images', 'aaaaaaaa-0000-0000-0000-000000000001/images/p1.jpg'),
  ('images', 'aaaaaaaa-0000-0000-0000-000000000001/images/f1.jpg'),
  ('images', 'aaaaaaaa-0000-0000-0000-000000000001/images/x.jpg'),
  ('images', 'aaaaaaaa-0000-0000-0000-000000000001/images/g.jpg'),
  ('images', 'aaaaaaaa-0000-0000-0000-000000000001/books/b.pdf');
do $$ begin
  assert (select visibility from public.items where id = 'pub') = 'public';
  assert (select visibility from public.items where id = 'fr') = 'friends';
  assert (select visibility from public.items where id = 'priv') = 'private';
  assert (select visibility from public.items where id = 'gone') = 'private', 'a deleted record is private';
  assert (select visibility from public.items where id = 'book') = 'private', 'books are not shared';
  assert (select visibility from public.items where id = 'sneak') = 'private', 'the column alone shared a record';
  assert (select shared_at from public.items where id = 'pub') is not null, 'shared_at set';
  assert (select shared_at from public.items where id = 'priv') is null;
end $$;
-- A and B become friends.
insert into public.friendships (addressee) values ('bbbbbbbb-0000-0000-0000-000000000002');
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
update public.friendships set status = 'accepted' where requester = 'aaaaaaaa-0000-0000-0000-000000000001';

-- ---------- B (friend) ----------
do $$
declare n int;
begin
  assert (select string_agg(id, ',' order by id) from public.items where owner = 'aaaaaaaa-0000-0000-0000-000000000001') = 'fr,pub',
    'friend sees: ' || coalesce((select string_agg(id, ',' order by id) from public.items where owner = 'aaaaaaaa-0000-0000-0000-000000000001'), '-');
  -- writing is still the owner's alone
  update public.items set data = data || '{"visibility":"private"}' where id = 'pub';
  get diagnostics n = row_count; assert n = 0, 'B changed A visibility';
  update public.items set visibility = 'private' where id in ('pub', 'fr');
  get diagnostics n = row_count; assert n = 0, 'B changed A visibility column';
  delete from public.items where id = 'pub';
  get diagnostics n = row_count; assert n = 0, 'B deleted A record';
  begin
    insert into public.items (owner, id, type, data) values ('aaaaaaaa-0000-0000-0000-000000000001', 'evil', 'fact', '{"visibility":"public"}');
    raise exception 'FAIL: B wrote a record as A';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.items (owner, id, type, data, updated) values ('aaaaaaaa-0000-0000-0000-000000000001', 'pub', 'fact', '{"visibility":"private"}', 99)
      on conflict (owner, id) do update set data = excluded.data, updated = excluded.updated;
    raise exception 'FAIL: B upserted over A record';
  exception when insufficient_privilege then null;
  end;
  -- pictures: those of readable records only
  assert (select string_agg(name, ',' order by name) from storage.objects where name like 'aaaaaaaa%') =
    'aaaaaaaa-0000-0000-0000-000000000001/images/f1.jpg,aaaaaaaa-0000-0000-0000-000000000001/images/p1.jpg',
    'friend reads files: ' || coalesce((select string_agg(name, ',' order by name) from storage.objects where name like 'aaaaaaaa%'), '-');
  update storage.objects set name = name || 'x' where name like 'aaaaaaaa%';
  get diagnostics n = row_count; assert n = 0, 'B renamed a shared file';
  delete from storage.objects where name like 'aaaaaaaa%';
  get diagnostics n = row_count; assert n = 0, 'B deleted a shared file';
end $$;

-- ---------- C (not a friend) ----------
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
-- C's own public record pointing at A's private picture must not open it.
insert into public.items (id, type, data, updated) values
  ('trick', 'fact', '{"id":"trick","type":"fact","visibility":"public","images":["images/x.jpg","../aaaaaaaa-0000-0000-0000-000000000001/images/x.jpg"]}', 1);
do $$ begin
  assert (select string_agg(id, ',' order by id) from public.items where owner = 'aaaaaaaa-0000-0000-0000-000000000001') = 'pub', 'stranger sees only public';
  assert (select string_agg(name, ',' order by name) from storage.objects where name like 'aaaaaaaa%') =
    'aaaaaaaa-0000-0000-0000-000000000001/images/p1.jpg', 'stranger reads only the public picture';
  assert not public.can_read_shared_image('aaaaaaaa-0000-0000-0000-000000000001/images/x.jpg');
  assert not public.can_read_shared_image('aaaaaaaa-0000-0000-0000-000000000001/books/b.pdf');
  assert not public.can_read_shared_image('not-a-uuid/images/p1.jpg');
end $$;

-- ---------- A changes things ----------
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
select pg_sleep(0.01);
do $$
declare t0 timestamptz := (select shared_at from public.items where id = 'pub');
begin
  -- editing a shared record keeps its place in the feed; a forged shared_at is ignored
  update public.items set data = data || '{"text":"Hamıya 2"}', updated = 2, shared_at = now() + interval '1 year' where id = 'pub';
  assert (select shared_at from public.items where id = 'pub') = t0, 'edit moved shared_at';
  -- deleting a shared record hides it at once
  update public.items set data = '{"id":"fr","type":"fact","deleted":true}', deleted = true, updated = 2 where id = 'fr';
  assert (select visibility from public.items where id = 'fr') = 'private';
  -- private -> public: shared again now
  update public.items set data = data || '{"visibility":"public"}', updated = 2 where id = 'priv';
  assert (select shared_at from public.items where id = 'priv') > t0;
  update public.items set data = data || '{"visibility":"friends"}', updated = 3 where id = 'priv';
end $$;

set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
do $$ begin
  assert (select string_agg(id, ',' order by id) from public.items where owner = 'aaaaaaaa-0000-0000-0000-000000000001') = 'priv,pub', 'deleted record is gone';
  assert not exists (select 1 from storage.objects where name like '%/images/f1.jpg'), 'picture of a deleted record';
end $$;
-- the friendship ends: friends-only records and their pictures disappear
delete from public.friendships;
do $$ begin
  assert (select string_agg(id, ',' order by id) from public.items where owner = 'aaaaaaaa-0000-0000-0000-000000000001') = 'pub', 'after the friendship ended';
  assert (select string_agg(name, ',' order by name) from storage.objects where name like 'aaaaaaaa%') =
    'aaaaaaaa-0000-0000-0000-000000000001/images/p1.jpg', 'pictures after the friendship ended';
end $$;

-- ---------- anon ----------
reset request.jwt.claim.sub;
set role anon;
do $$ begin
  begin
    perform 1 from public.items;
    raise exception 'FAIL: anon reads items';
  exception when insufficient_privilege then null;
  end;
  assert (select count(*) from storage.objects) = 0, 'anon reads files';
  begin
    perform public.can_read_shared_image('aaaaaaaa-0000-0000-0000-000000000001/images/p1.jpg');
    raise exception 'FAIL: anon calls can_read_shared_image';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
select 'PAYLAŞMA TESTLƏRİ KEÇDİ' as netice;
