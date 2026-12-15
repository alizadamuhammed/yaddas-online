#!/usr/bin/env bash
# Two sign-ups with the same username at the same time: both must succeed (one gets a fallback name).
# Called by run.sh with the psql command in "$@".
set -euo pipefail
"$@" -c "truncate auth.users cascade"
"$@" -c "begin; insert into auth.users (email, raw_user_meta_data) values ('first@example.com', '{\"username\":\"eyni_ad\"}'); select pg_sleep(1.5); commit;" >/dev/null &
sleep 0.5
"$@" -c "insert into auth.users (email, raw_user_meta_data) values ('second@example.com', '{\"username\":\"eyni_ad\"}')"
wait
"$@" -At -c "select string_agg(username, ' ' order by username) from public.profiles" | tee /dev/stderr | grep -Eq '^eyni_ad second[0-9]{6}$' \
  && echo "YARIŞ TESTİ KEÇDİ" || { echo "YARIŞ TESTİ YIXILDI"; exit 1; }
