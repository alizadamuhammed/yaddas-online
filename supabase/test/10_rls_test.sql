-- RLS checks. Run after 00_mock_auth.sql and ../001_schema.sql (twice).
-- Any failed check raises an exception, so psql -v ON_ERROR_STOP=1 exits non-zero.
\set ON_ERROR_STOP 1
-- QORUYUCU: real Supabase layihəsində bu fayl dərhal dayanır (orada supabase_admin rolu var).
do $$ begin
  if exists (select 1 from pg_roles where rolname in ('supabase_admin', 'supabase_auth_admin', 'authenticator')) then
    raise exception 'Bu fayl yalnız lokal test üçündür. Real Supabase-də İŞLƏTMƏYİN: bütün istifadəçiləri silir (truncate auth.users).';
  end if;
end $$;

truncate auth.users cascade;
insert into auth.users (id, email, raw_user_meta_data) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'aysel@example.com', '{"username":"Aysel_1"}'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'b.o-b@example.com', '{}'),
  ('cccccccc-0000-0000-0000-000000000003', 'c@example.com', '{"username":"aysel_1"}'),
  ('dddddddd-0000-0000-0000-000000000004', 'dd@example.com', '{"username":"x!"}');

-- Profiles made by the trigger
select id, username from public.profiles order by id;
do $$ begin
  assert (select count(*) from public.profiles) = 4, 'trigger must create 4 profiles';
  assert (select username from public.profiles where id = 'aaaaaaaa-0000-0000-0000-000000000001') = 'aysel_1', 'metadata username lower-cased';
  assert (select username from public.profiles where id = 'bbbbbbbb-0000-0000-0000-000000000002') ~ '^bob[0-9]{6}$', 'fallback from email';
  -- taken name falls back; a too-short email prefix gets 'user' in front
  assert (select username from public.profiles where id = 'cccccccc-0000-0000-0000-000000000003') ~ '^userc[0-9]{6}$', 'taken name falls back';
  assert (select username from public.profiles where id = 'dddddddd-0000-0000-0000-000000000004') ~ '^userdd[0-9]{6}$', 'invalid name falls back';
end $$;

-- ---------- as user A ----------
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
insert into public.items (id, type, data, updated) values
  ('a1', 'fact', '{"id":"a1","type":"fact","text":"A-nın faktı"}', 1),
  ('shared-id', 'fact', '{"id":"shared-id","type":"fact","text":"A"}', 1);

-- ---------- as user B ----------
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
insert into public.items (id, type, data, updated) values
  ('b1', 'quote', '{"id":"b1","type":"quote","text":"B-nin materialı"}', 1),
  ('shared-id', 'fact', '{"id":"shared-id","type":"fact","text":"B"}', 1);   -- same id, different owner: allowed

do $$
declare n int;
begin
  -- B sees only own rows
  assert (select count(*) from public.items) = 2, 'B must see only 2 own rows';
  assert not exists (select 1 from public.items where owner <> auth.uid()), 'B sees foreign rows';
  -- B cannot change A's rows
  update public.items set data = '{"hacked":true}' where id = 'a1';
  get diagnostics n = row_count; assert n = 0, 'B updated A row';
  delete from public.items where id = 'a1';
  get diagnostics n = row_count; assert n = 0, 'B deleted A row';
  update public.items set data = '{"hacked":true}' where owner = 'aaaaaaaa-0000-0000-0000-000000000001';
  get diagnostics n = row_count; assert n = 0, 'B updated A rows by owner';
  -- B can read all profiles (username search)
  assert (select count(*) from public.profiles) = 4, 'profiles readable by signed-in users';
  -- B cannot rename A
  update public.profiles set username = 'pwned' where id = 'aaaaaaaa-0000-0000-0000-000000000001';
  get diagnostics n = row_count; assert n = 0, 'B renamed A';
  -- B can rename self
  update public.profiles set display_name = 'Bob' where id = auth.uid();
  get diagnostics n = row_count; assert n = 1, 'B cannot edit own profile';
end $$;

-- B cannot insert a row owned by A
do $$ begin
  begin
    insert into public.items (owner, id, type, data) values ('aaaaaaaa-0000-0000-0000-000000000001', 'evil', 'fact', '{}');
    raise exception 'FAIL: B inserted a row as A';
  exception when insufficient_privilege then null; -- RLS violation (42501)
  end;
  -- B cannot move own row to A
  begin
    update public.items set owner = 'aaaaaaaa-0000-0000-0000-000000000001' where id = 'b1';
    raise exception 'FAIL: B gave a row to A';
  exception when insufficient_privilege then null;
  end;
  -- bad visibility
  begin
    insert into public.items (id, type, data, visibility) values ('v', 'fact', '{}', 'everyone');
    raise exception 'FAIL: bad visibility accepted';
  exception when check_violation then null;
  end;
  -- bad username
  begin
    update public.profiles set username = 'Bad Name' where id = auth.uid();
    raise exception 'FAIL: bad username accepted';
  exception when check_violation then null;
  end;
  -- taken username (case-insensitive)
  begin
    update public.profiles set username = 'aysel_1' where id = auth.uid();
    raise exception 'FAIL: duplicate username accepted';
  exception when unique_violation then null;
  end;
  -- profile id is not editable
  begin
    update public.profiles set id = gen_random_uuid() where id = auth.uid();
    raise exception 'FAIL: profile id changed';
  exception when insufficient_privilege then null;
  end;
  -- profile column limits
  begin
    update public.profiles set display_name = repeat('x', 51) where id = auth.uid();
    raise exception 'FAIL: 51-char display_name accepted';
  exception when check_violation then null;
  end;
  begin
    update public.profiles set avatar_path = 'javascript:alert(1)' where id = auth.uid();
    raise exception 'FAIL: bad avatar_path accepted';
  exception when check_violation then null;
  end;
  begin
    update public.profiles set avatar_path = 'aaaaaaaa-0000-0000-0000-000000000001/a.jpg' where id = auth.uid();
    raise exception 'FAIL: avatar in a foreign folder accepted';
  exception when check_violation then null;
  end;
  update public.profiles set avatar_path = auth.uid()::text || '/avatar.jpg', display_name = repeat('ə', 50) where id = auth.uid();
  -- no truncate (it would skip RLS)
  begin
    truncate public.items;
    raise exception 'FAIL: authenticated truncated items';
  exception when insufficient_privilege then null;
  end;
  -- trigger functions are not callable
  begin
    perform public.items_touch();
    raise exception 'FAIL: items_touch callable';
  exception when insufficient_privilege or feature_not_supported then null;
  end;
  -- no insert/delete on profiles
  begin
    delete from public.profiles where id = auth.uid();
    raise exception 'FAIL: profile deleted';
  exception when insufficient_privilege then null;
  end;
end $$;

-- server_updated is set by the trigger
do $$
declare t0 timestamptz;
begin
  select server_updated into t0 from public.items where id = 'b1';
  perform pg_sleep(0.01);
  update public.items set updated = 2, server_updated = '2000-01-01' where id = 'b1';
  assert (select server_updated from public.items where id = 'b1') > t0, 'server_updated not bumped';
end $$;

-- Newer `updated` wins on the server too; every write gets a bigger server_seq
do $$
declare s0 bigint; s1 bigint; n int;
begin
  select server_seq into s0 from public.items where id = 'b1';
  update public.items set data = '{"v":"old"}', updated = 1 where id = 'b1';   -- stored updated is 2
  get diagnostics n = row_count; assert n = 0, 'older copy must be skipped';
  assert (select data->>'v' from public.items where id = 'b1') is null, 'older copy overwrote newer';
  -- the same through an upsert, as PostgREST sends it
  insert into public.items (owner, id, type, data, updated) values (auth.uid(), 'b1', 'quote', '{"v":"old"}', 1)
    on conflict (owner, id) do update set data = excluded.data, updated = excluded.updated;
  assert (select data->>'v' from public.items where id = 'b1') is null, 'older upsert overwrote newer';
  insert into public.items (owner, id, type, data, updated) values (auth.uid(), 'b1', 'quote', '{"v":"new"}', 5)
    on conflict (owner, id) do update set data = excluded.data, updated = excluded.updated;
  select server_seq into s1 from public.items where id = 'b1';
  assert (select data->>'v' from public.items where id = 'b1') = 'new', 'newer upsert lost';
  assert s1 > s0, 'server_seq not increased';
end $$;

-- ---------- back to A: data intact ----------
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
do $$ begin
  assert (select count(*) from public.items) = 2, 'A must see own 2 rows';
  assert (select data->>'text' from public.items where id = 'a1') = 'A-nın faktı', 'A row was changed';
  assert (select data->>'text' from public.items where id = 'shared-id') = 'A', 'A sees B shared-id';
  assert (select username from public.profiles where id = auth.uid()) = 'aysel_1', 'A renamed';
end $$;

-- ---------- anon: nothing ----------
reset request.jwt.claim.sub;
set role anon;
do $$ begin
  begin
    perform 1 from public.items;
    raise exception 'FAIL: anon read items';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.profiles;
    raise exception 'FAIL: anon read profiles';
  exception when insufficient_privilege then null;
  end;
  begin
    truncate public.items;
    raise exception 'FAIL: anon truncated items';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.items (owner, id, type, data) values ('aaaaaaaa-0000-0000-0000-000000000001', 'x', 'fact', '{}');
    raise exception 'FAIL: anon inserted';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- Deleting the auth user removes profile and items
delete from auth.users where id = 'bbbbbbbb-0000-0000-0000-000000000002';
do $$ begin
  assert not exists (select 1 from public.items where owner = 'bbbbbbbb-0000-0000-0000-000000000002'), 'items not cascaded';
  assert not exists (select 1 from public.profiles where id = 'bbbbbbbb-0000-0000-0000-000000000002'), 'profile not cascaded';
end $$;

select 'RLS TESTLƏRİ KEÇDİ' as netice;
