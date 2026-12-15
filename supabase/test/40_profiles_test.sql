-- Stage 3 checks: profile edits and the avatars bucket. Run after 003_profiles.sql.
\set ON_ERROR_STOP 1
-- QORUYUCU: real Supabase layihəsində bu fayl dərhal dayanır (orada supabase_admin rolu var).
do $$ begin
  if exists (select 1 from pg_roles where rolname in ('supabase_admin', 'supabase_auth_admin', 'authenticator')) then
    raise exception 'Bu fayl yalnız lokal test üçündür. Real Supabase-də İŞLƏTMƏYİN: bütün istifadəçiləri silir (truncate auth.users).';
  end if;
end $$;
truncate auth.users cascade;
delete from storage.objects;
insert into auth.users (id, email, raw_user_meta_data) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a@example.com', '{"username":"aysel"}'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'b@example.com', '{"username":"bahruz"}');
do $$ begin
  assert (select public from storage.buckets where id = 'avatars'), 'avatars bucket must be public';
  assert (select allowed_mime_types from storage.buckets where id = 'avatars') = array['image/jpeg'], 'jpeg only';
  assert (select public from storage.buckets where id = 'images') = false, 'images bucket stays private';
end $$;

set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
do $$
declare n int;
begin
  -- username: free / taken / own
  assert public.username_available('yeni_ad'), 'free name';
  assert not public.username_available('bahruz'), 'taken name';
  assert not public.username_available('  BAHRUZ '), 'taken name, other case and spaces';
  assert public.username_available('aysel'), 'own name counts as free';
  -- rename; the taken one fails on the unique index
  update public.profiles set username = 'aysel_m' where id = auth.uid();
  get diagnostics n = row_count; assert n = 1, 'rename';
  begin
    update public.profiles set username = 'bahruz' where id = auth.uid();
    raise exception 'FAIL: took a taken username';
  exception when unique_violation then null;
  end;
  begin
    update public.profiles set username = 'ab' where id = auth.uid();
    raise exception 'FAIL: 2-letter username';
  exception when check_violation then null;
  end;
  -- display name rules
  foreach n in array array[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13] loop
    begin
      update public.profiles set display_name = (array['', ' Aysel', E'Ay\nsel', E'Ay\tsel',
        U&'Ay\200Bsel', U&'Ay\200Dsel', U&'\FEFFAysel', U&'Ay\202Esel', U&'Ay\3164sel',
        U&'\200CAysel', U&'Aysel\200C', U&'Ay\200C\200Csel', U&'Ay \200Csel'])[n] where id = auth.uid();
      raise exception 'FAIL: bad display_name % accepted', n;
    exception when check_violation then null;
    end;
  end loop;
  update public.profiles set display_name = U&'Aysel \2764\FE0F' where id = auth.uid();   -- emoji with FE0F is fine
  -- a non-joiner between two letters is normal spelling in Arabic script (Persian "mi-khaham")
  update public.profiles set display_name = U&'\0645\06CC\200C\062E\0648\0627\0647\0645' where id = auth.uid();
  update public.profiles set display_name = 'Aysel Məmmədova' where id = auth.uid();
  -- updated_at cannot be set by hand (that it moves is checked below, in a later transaction)
  perform set_config('test.t0', (select updated_at from public.profiles where id = auth.uid())::text, false);
  begin
    update public.profiles set updated_at = '2000-01-01' where id = auth.uid();
    raise exception 'FAIL: updated_at set by hand';
  exception when insufficient_privilege then null;
  end;
  -- avatar_path: only the own '<uid>/avatar.jpg'
  begin
    update public.profiles set avatar_path = auth.uid()::text || '/other.jpg' where id = auth.uid();
    raise exception 'FAIL: other avatar file name';
  exception when check_violation then null;
  end;
  begin
    update public.profiles set avatar_path = 'bbbbbbbb-0000-0000-0000-000000000002/avatar.jpg' where id = auth.uid();
    raise exception 'FAIL: foreign avatar path';
  exception when check_violation then null;
  end;
  update public.profiles set avatar_path = auth.uid()::text || '/avatar.jpg' where id = auth.uid();
  -- B's profile cannot be changed
  update public.profiles set display_name = 'pwned' where id = 'bbbbbbbb-0000-0000-0000-000000000002';
  get diagnostics n = row_count; assert n = 0, 'A changed B profile';

  -- avatars bucket: own file only
  insert into storage.objects (bucket_id, name) values ('avatars', 'aaaaaaaa-0000-0000-0000-000000000001/avatar.jpg');
  update storage.objects set name = name where bucket_id = 'avatars';   -- upsert path: own update works
  get diagnostics n = row_count; assert n = 1, 'own avatar update';
  begin
    insert into storage.objects (bucket_id, name) values ('avatars', 'aaaaaaaa-0000-0000-0000-000000000001/big.jpg');
    raise exception 'FAIL: other file name in avatars';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('avatars', 'bbbbbbbb-0000-0000-0000-000000000002/avatar.jpg');
    raise exception 'FAIL: wrote B avatar';
  exception when insufficient_privilege then null;
  end;
  begin
    -- no WHERE: only the update policy's WITH CHECK can stop this
    update storage.objects set name = 'bbbbbbbb-0000-0000-0000-000000000002/avatar.jpg';
    raise exception 'FAIL: moved own avatar onto B';
  exception when insufficient_privilege then null;
  end;
  -- the images policies do not open the avatars bucket (and the other way round)
  begin
    insert into storage.objects (bucket_id, name) values ('avatars', 'aaaaaaaa-0000-0000-0000-000000000001/images/x.jpg');
    raise exception 'FAIL: images-style path in avatars';
  exception when insufficient_privilege then null;
  end;
  -- A private picture cannot be made public by moving it into avatars under another name.
  insert into storage.objects (bucket_id, name) values ('images', 'aaaaaaaa-0000-0000-0000-000000000001/images/p.jpg');
  begin
    update storage.objects set bucket_id = 'avatars';   -- no WHERE: WITH CHECK alone decides
    raise exception 'FAIL: private picture moved into public avatars';
  exception when insufficient_privilege then null;
  end;
end $$;

select pg_sleep(0.01);
update public.profiles set display_name = 'Aysel M.' where id = auth.uid();
do $$ begin
  assert (select updated_at from public.profiles where id = auth.uid()) > current_setting('test.t0')::timestamptz, 'updated_at bumped';
end $$;

set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
do $$
declare n int;
begin
  assert (select display_name from public.profiles where id = 'aaaaaaaa-0000-0000-0000-000000000001') = 'Aysel M.', 'B reads A profile';
  assert (select count(*) from storage.objects where bucket_id = 'avatars') = 0, 'B does not list A avatar (public URL is the way)';
  delete from storage.objects where bucket_id = 'avatars';
  get diagnostics n = row_count; assert n = 0, 'B deleted A avatar';
end $$;

reset request.jwt.claim.sub;
set role anon;
do $$ begin
  begin
    perform public.username_available('x');
    raise exception 'FAIL: anon called username_available';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from public.profiles;
    raise exception 'FAIL: anon read profiles';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
select 'PROFİL TESTLƏRİ KEÇDİ' as netice;
