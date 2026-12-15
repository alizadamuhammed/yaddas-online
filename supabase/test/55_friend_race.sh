#!/usr/bin/env bash
# Ten friend requests of one user at the same time must not pass the daily limit together
# (the Critic's race5.sh). Called by run.sh with the psql command in "$@".
set -euo pipefail
A=aaaaaaaa-0000-0000-0000-0000000000a1
"$@" -c "truncate auth.users cascade" -c "truncate public.friend_request_log"
"$@" -c "insert into auth.users(id,email,raw_user_meta_data) values('$A','race@e.com','{\"username\":\"yaris\"}')" \
     -c "insert into auth.users(email,raw_user_meta_data) select 'r'||g||'@e.com', jsonb_build_object('username','raceuser'||g) from generate_series(1,10) g"
# 29 requests today already: exactly one more is allowed.
"$@" -c "insert into public.friend_request_log select '$A', now() from generate_series(1,29)"
AS="set role authenticated; set request.jwt.claim.sub='$A';"
for id in $("$@" -At -c "select id from public.profiles where username like 'raceuser%'"); do
  "$@" -c "begin; $AS insert into public.friendships(addressee) values('$id'); select pg_sleep(1); commit;" >/dev/null 2>&1 &
done
wait
rows=$("$@" -At -c "select count(*) from public.friendships where requester = '$A'")
log=$("$@" -At -c "select count(*) from public.friend_request_log where requester = '$A'")
echo "sorğu: $rows, log: $log"
[ "$rows" = 1 ] && [ "$log" = 30 ] && echo "DOSTLUQ YARIŞ TESTİ KEÇDİ" || { echo "DOSTLUQ YARIŞ TESTİ YIXILDI"; exit 1; }
