-- Storage RLS checks. Run after 002_storage.sql.
\set ON_ERROR_STOP 1
-- QORUYUCU: real Supabase layihəsində bu fayl dərhal dayanır (orada supabase_admin rolu var).
do $$ begin
  if exists (select 1 from pg_roles where rolname in ('supabase_admin', 'supabase_auth_admin', 'authenticator')) then
    raise exception 'Bu fayl yalnız lokal test üçündür. Real Supabase-də İŞLƏTMƏYİN: bütün istifadəçiləri silir (truncate auth.users).';
  end if;
end $$;
truncate auth.users cascade;
insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a@example.com'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'b@example.com');
do $$ begin
  assert (select public from storage.buckets where id = 'images') = false, 'bucket must be private';
end $$;

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
insert into storage.objects (bucket_id, name) values ('images', 'aaaaaaaa-0000-0000-0000-000000000001/images/a.jpg');

set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
insert into storage.objects (bucket_id, name) values ('images', 'bbbbbbbb-0000-0000-0000-000000000002/images/b.jpg');
do $$
declare n int;
begin
  assert (select count(*) from storage.objects) = 1, 'B must see only own file';
  update storage.objects set name = name || 'x' where name like 'aaaaaaaa%';
  get diagnostics n = row_count; assert n = 0, 'B renamed A file';
  delete from storage.objects where name like 'aaaaaaaa%';
  get diagnostics n = row_count; assert n = 0, 'B deleted A file';
  begin
    insert into storage.objects (bucket_id, name) values ('images', 'aaaaaaaa-0000-0000-0000-000000000001/images/evil.jpg');
    raise exception 'FAIL: B wrote into A folder';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('images', 'evil.jpg');
    raise exception 'FAIL: B wrote outside any folder';
  exception when insufficient_privilege then null;
  end;
  begin
    update storage.objects set name = 'aaaaaaaa-0000-0000-0000-000000000001/images/moved.jpg' where name like 'bbbbbbbb%';
    raise exception 'FAIL: B moved a file into A folder';
  exception when insufficient_privilege then null;
  end;
  -- Without WHERE no SELECT policy is consulted: only the update policy's WITH CHECK
  -- stands between B and A's folder (a WHERE clause would hide a lax WITH CHECK).
  begin
    update storage.objects set name = 'aaaaaaaa-0000-0000-0000-000000000001/images/moved2.jpg';
    raise exception 'FAIL: B moved a file into A folder (no WHERE)';
  exception when insufficient_privilege then null;
  end;
  begin
    update storage.objects set name = 'loose.jpg';
    raise exception 'FAIL: B moved a file out of any folder';
  exception when insufficient_privilege then null;
  end;
  -- Moving inside one's own folder still works.
  update storage.objects set name = 'bbbbbbbb-0000-0000-0000-000000000002/images/b2.jpg';
  get diagnostics n = row_count; assert n = 1, 'B cannot rename own file';
end $$;

reset request.jwt.claim.sub;
set role anon;
do $$ begin
  assert (select count(*) from storage.objects) = 0, 'anon sees files';
end $$;
reset role;
select 'STORAGE TESTLƏRİ KEÇDİ' as netice;
