-- Stage 4 checks: friendships RLS, attacks, limits, are_friends. Run after 004_friends.sql.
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
-- 60 more users for the limits
insert into auth.users (id, email, raw_user_meta_data)
  select gen_random_uuid(), 'u' || g || '@example.com', jsonb_build_object('username', 'user' || g) from generate_series(1, 60) g;

set role authenticated;
-- ---------- A ----------
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
do $$
declare n int;
begin
  -- in someone else's name
  begin
    insert into public.friendships (requester, addressee) values ('bbbbbbbb-0000-0000-0000-000000000002', 'cccccccc-0000-0000-0000-000000000003');
    raise exception 'FAIL: request in B''s name';
  exception when insufficient_privilege then null;
  end;
  -- to yourself
  begin
    insert into public.friendships (addressee) values ('aaaaaaaa-0000-0000-0000-000000000001');
    raise exception 'FAIL: request to self';
  exception when check_violation or insufficient_privilege then null;
  end;
  -- already accepted, straight away (status is not an insertable column)
  begin
    insert into public.friendships (addressee, status) values ('bbbbbbbb-0000-0000-0000-000000000002', 'accepted');
    raise exception 'FAIL: inserted an accepted friendship';
  exception when insufficient_privilege then null;
  end;
  -- a proper request
  insert into public.friendships (addressee) values ('bbbbbbbb-0000-0000-0000-000000000002');
  assert (select status from public.friendships where addressee = 'bbbbbbbb-0000-0000-0000-000000000002') = 'pending';
  assert (select requester from public.friendships where addressee = 'bbbbbbbb-0000-0000-0000-000000000002') = auth.uid(), 'requester defaults to me';
  -- the same again
  begin
    insert into public.friendships (addressee) values ('bbbbbbbb-0000-0000-0000-000000000002');
    raise exception 'FAIL: duplicate request';
  exception when unique_violation then null;
  end;
  -- accept your own request
  update public.friendships set status = 'accepted' where addressee = 'bbbbbbbb-0000-0000-0000-000000000002';
  get diagnostics n = row_count; assert n = 0, 'FAIL: requester accepted own request';
  assert not public.are_friends(auth.uid(), 'bbbbbbbb-0000-0000-0000-000000000002'), 'pending is not friends';
end $$;

-- ---------- C: a stranger ----------
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
do $$
declare n int;
begin
  assert (select count(*) from public.friendships) = 0, 'FAIL: C sees A-B request';
  update public.friendships set status = 'accepted';
  get diagnostics n = row_count; assert n = 0, 'FAIL: C accepted A-B request';
  delete from public.friendships;
  get diagnostics n = row_count; assert n = 0, 'FAIL: C deleted A-B request';
  begin
    truncate public.friendships;
    raise exception 'FAIL: truncate';
  exception when insufficient_privilege then null;
  end;
  begin
    perform count(*) from public.friend_request_log;
    raise exception 'FAIL: C reads the request log';
  exception when insufficient_privilege then null;
  end;
end $$;

-- ---------- B: the addressee ----------
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
do $$
declare n int;
begin
  assert (select count(*) from public.friendships) = 1, 'B sees the request';
  -- the other direction while A's request is there
  begin
    insert into public.friendships (addressee) values ('aaaaaaaa-0000-0000-0000-000000000001');
    raise exception 'FAIL: second row for the same pair';
  exception when unique_violation then null;
  end;
  -- swap the sides / move the request to someone else
  begin
    update public.friendships set requester = 'cccccccc-0000-0000-0000-000000000003';
    raise exception 'FAIL: B changed requester';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.friendships set accepted_at = now();
    raise exception 'FAIL: B set accepted_at';
  exception when insufficient_privilege then null;
  end;
  update public.friendships set status = 'accepted' where requester = 'aaaaaaaa-0000-0000-0000-000000000001';
  get diagnostics n = row_count; assert n = 1, 'B accepts';
  assert (select accepted_at from public.friendships) is not null, 'accepted_at set';
  assert public.are_friends(auth.uid(), 'aaaaaaaa-0000-0000-0000-000000000001'), 'friends now';
  assert public.are_friends('aaaaaaaa-0000-0000-0000-000000000001', auth.uid()), 'either order';
  -- back to pending (to accept again later, or to hide it)
  update public.friendships set status = 'pending';
  get diagnostics n = row_count; assert n = 0, 'FAIL: accepted went back to pending';
end $$;

-- C cannot probe whether A and B are friends.
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
do $$ begin
  assert not public.are_friends('aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002'), 'FAIL: C learned A-B friendship';
end $$;

-- A ends the friendship.
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
do $$
declare n int;
begin
  delete from public.friendships where addressee = 'bbbbbbbb-0000-0000-0000-000000000002';
  get diagnostics n = row_count; assert n = 1, 'A ends it';
  assert not public.are_friends(auth.uid(), 'bbbbbbbb-0000-0000-0000-000000000002');
end $$;

-- B declines a new request from C (delete as addressee).
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
insert into public.friendships (addressee) values ('bbbbbbbb-0000-0000-0000-000000000002');
set request.jwt.claim.sub = 'bbbbbbbb-0000-0000-0000-000000000002';
do $$
declare n int;
begin
  delete from public.friendships where requester = 'cccccccc-0000-0000-0000-000000000003';
  get diagnostics n = row_count; assert n = 1, 'B declines';
end $$;

-- ---------- Limits ----------
-- C (already 1 request today) sends and cancels again and again: the 31st request of the day fails.
set request.jwt.claim.sub = 'cccccccc-0000-0000-0000-000000000003';
do $$
declare i int;
begin
  for i in 2..30 loop
    insert into public.friendships (addressee) values ('aaaaaaaa-0000-0000-0000-000000000001');
    delete from public.friendships where addressee = 'aaaaaaaa-0000-0000-0000-000000000001';
  end loop;
  begin
    insert into public.friendships (addressee) values ('aaaaaaaa-0000-0000-0000-000000000001');
    raise exception 'FAIL: 31 requests in a day';
  exception when raise_exception then
    if sqlerrm not like '%today%' then raise; end if;
  end;
end $$;

-- At most 50 waiting requests: 25 + 25 on two "days" (the log is cleared by hand), the 51st fails.
reset role;
delete from public.friend_request_log;
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
do $$
declare u uuid; n int := 0;
begin
  for u in select id from public.profiles where username like 'user%' order by username loop
    n := n + 1;
    exit when n > 25;
    insert into public.friendships (addressee) values (u);
  end loop;
end $$;
reset role;
delete from public.friend_request_log;
set role authenticated;
set request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
do $$
declare u uuid; n int := 0;
begin
  for u in select id from public.profiles where username like 'user%' and id not in (select addressee from public.friendships) order by username loop
    n := n + 1;
    if n <= 25 then
      insert into public.friendships (addressee) values (u);
    else
      begin
        insert into public.friendships (addressee) values (u);
        raise exception 'FAIL: 51 pending requests';
      exception when raise_exception then
        if sqlerrm not like '%pending%' then raise; end if;
      end;
      exit;
    end if;
  end loop;
  assert (select count(*) from public.friendships where requester = auth.uid()) = 50, 'exactly 50 pending';
end $$;

-- anon: nothing at all
set role anon;
do $$ begin
  begin
    perform count(*) from public.friendships;
    raise exception 'FAIL: anon reads friendships';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.are_friends('aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002');
    raise exception 'FAIL: anon calls are_friends';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
select 'DOSTLUQ TESTLƏRİ KEÇDİ' as netice;
