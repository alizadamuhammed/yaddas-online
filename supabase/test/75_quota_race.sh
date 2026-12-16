#!/usr/bin/env bash
# Ten parallel writers of one user must not pass the record quota together (tenqid-7 V1, a11.sql).
# Called by run.sh with the psql command in "$@". LOCAL ONLY.
set -euo pipefail
A=aaaaaaaa-0000-0000-0000-0000000000a7
"$@" -c "truncate auth.users cascade" -c "truncate public.item_usage, public.share_log"
"$@" -c "insert into auth.users(id,email,raw_user_meta_data) values('$A','quota@e.com','{\"username\":\"kvota\"}')"
"$@" -c "create or replace function public.limits() returns jsonb language sql stable set search_path = '' as \$\$
  select '{\"item_bytes\":200000,\"item_string\":50000,\"item_tags\":100,\"item_images\":50,\"user_items\":5,
           \"user_bytes\":6000000,\"user_files\":3,\"user_file_bytes\":1000,\"shares_hour\":30}'::jsonb \$\$"
AS="set role authenticated; set request.jwt.claim.sub='$A';"
for g in $(seq 1 10); do
  "$@" -c "begin; $AS insert into public.items(id,type,data,updated) values('r$g','fact','{\"id\":\"r$g\",\"type\":\"fact\"}',1); select pg_sleep(1); commit;" >/dev/null 2>&1 &
done
wait
rows=$("$@" -At -c "select count(*) from public.items where owner = '$A'")
usage=$("$@" -At -c "select items from public.item_usage where owner = '$A'")
echo "qeyd: $rows, sayğac: $usage"
[ "$rows" = 5 ] && [ "$usage" = 5 ] && echo "KVOTA YARIŞ TESTİ KEÇDİ" || { echo "KVOTA YARIŞ TESTİ YIXILDI"; exit 1; }
