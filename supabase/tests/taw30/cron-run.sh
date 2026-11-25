#!/usr/bin/env bash
# TAW-30 spec 8.4 steps 1-5 and plan section 3 "cron-run.sh sequence" (P-F21,
# P-F26; F63, F70, F111, F117): a run started by pg_cron itself succeeded and
# did its work, for both writer jobs.
#   (1) supabase db reset (trap resets on every exit path);
#   (2) identity and activity of both cron.job rows; jobids recorded; the role
#       and database settings saved (printed for the evidence log);
#   (3) quiesce.sh, then the same rows inactive with the same jobids;
#   (4) committed fixtures: a departed stored-pending request; a weekdays series
#       with one missing non-anchor future weekday;
#   (5) per job: one transaction activates the same jobid at * * * * * and reads
#       m := clock_timestamp(); poll (3-minute deadline) for the fixture change at
#       t and a succeeded job_run_details row of that jobid with start_time >= m
#       and start_time <= t <= end_time; exactly one such row; job inactive again.
# Prints PASS cron-run. Exit 1 on a failed check, 2 on a harness problem.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
here="$root/supabase/tests/taw30"
container=supabase_db_tawsila
sql=(docker exec -i "$container" psql -X -q -A -t -U postgres -d postgres -v ON_ERROR_STOP=1)
cd "$root"
on_exit() {
  local rc=$?
  supabase db reset >/dev/null 2>&1 || { echo 'cron-run: final supabase db reset failed' >&2; [[ $rc -eq 0 ]] && rc=2; }
  exit "$rc"
}
trap on_exit EXIT
fail() { echo "FAIL cron-run: $*" >&2; exit 1; }

jobs=(taw30-expire-seat-requests taw29-extend-weekday-series)
schedule_of() { case $1 in taw30-expire-seat-requests) echo '*/5 * * * *' ;; *) echo '7 * * * *' ;; esac; }
command_of() { case $1 in taw30-expire-seat-requests) echo 'select public.expire_seat_requests()' ;; *) echo 'select public.extend_weekday_series()' ;; esac; }

# (1)
supabase db reset >/dev/null 2>&1 || { echo 'cron-run: reset failed' >&2; exit 2; }

# (2) Identity and activity, before Q (so the migrations' active state is asserted).
migration_user=$("${sql[@]}" -c 'select current_user')
echo "migration connection current_user: $migration_user"
# Only allowlisted setting names are logged (values of other settings may be credentials).
"${sql[@]}" -F $'\t' -c "select coalesce(r.rolname, '*'), coalesce(d.datname, '*'), c.setting
  from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole left join pg_database d on d.oid = s.setdatabase,
    unnest(s.setconfig) c(setting)
  where split_part(c.setting, '=', 1) ~ '^(cron\\.[a-z_]+|statement_timeout|lock_timeout|idle_in_transaction_session_timeout|search_path|role|default_transaction_isolation)$'
  order by 1, 2, 3" | sed 's/^/pg_db_role_setting: /'
jobids=()
problems=()
for job in "${jobs[@]}"; do
  row=$("${sql[@]}" -F $'\t' -c "select jobid, schedule, regexp_replace(btrim(command), '\s+', ' ', 'g'), username,
      database = current_database(), active from cron.job where jobname = '$job'")
  if [[ -z $row || $(printf '%s\n' "$row" | wc -l | tr -d ' ') != 1 ]]; then
    problems+=("$job: expected exactly one cron.job row"); jobids+=(-); continue
  fi
  IFS=$'\t' read -r jobid schedule command username same_db active <<<"$row"
  echo "identity $job: jobid=$jobid schedule=$schedule command=$command username=$username database_ok=$same_db active=$active"
  [[ $schedule == "$(schedule_of "$job")" ]] || problems+=("$job: schedule $schedule")
  [[ $command == "$(command_of "$job")" ]] || problems+=("$job: command $command")
  [[ $username == "$migration_user" ]] || problems+=("$job: username $username")
  [[ $same_db == t ]] || problems+=("$job: database differs")
  [[ $active == t ]] || problems+=("$job: not active after the migrations")
  jobids+=("$jobid")
done
((${#problems[@]} == 0)) || fail "$(printf '%s; ' "${problems[@]}")"

# (3) Q, then the same rows inactive.
bash "$here/quiesce.sh" || { echo 'cron-run: Q not established' >&2; exit 2; }
for i in "${!jobs[@]}"; do
  state=$("${sql[@]}" -c "select jobid || ':' || case when active then 't' else 'f' end from cron.job where jobname = '${jobs[$i]}'")
  [[ $state == "${jobids[$i]}:f" ]] || fail "${jobs[$i]} after Q: $state"
done

# (4) Fixtures, committed while Q holds.
"${sql[@]}" >/dev/null <<'SQL' || { echo 'cron-run: fixture setup failed' >&2; exit 2; }
begin;
insert into auth.users(id) values ('a30c7000-0000-4000-8000-000000000001'), ('a30c7000-0000-4000-8000-000000000002');
insert into public.communities(id, name) values ('a30c7000-0000-4000-8000-000000000010', 'TAW-30 cron');
update public.legal_documents set is_current = false where is_current;
insert into public.legal_documents(kind, version, is_current) values
  ('terms', 'taw30-cron-v1', true), ('privacy', 'taw30-cron-v1', true);
insert into public.car_types(id, code, name, passenger_seats)
values ('a30c7000-0000-4000-8000-000000000011', 'taw30-cron', 'TAW-30 cron car type', 4);
insert into public.places(id, name) values
  ('a30c7000-0000-4000-8000-000000000012', 'TAW-30 cron origin'), ('a30c7000-0000-4000-8000-000000000013', 'TAW-30 cron destination');
insert into public.routes(id, place_a_id, place_b_id, duration_minutes) values
  ('a30c7000-0000-4000-8000-000000000014', 'a30c7000-0000-4000-8000-000000000012', 'a30c7000-0000-4000-8000-000000000013', 50);
do $$
begin
  perform set_config('request.jwt.claims', '{"sub":"a30c7000-0000-4000-8000-000000000001","role":"authenticated"}', true);
  perform public.complete_profile('Driver', 'Fixture', 'a30c7000-0000-4000-8000-000000000010', 'car_owner', true,
    'taw30-cron-v1', 'taw30-cron-v1');
  perform public.submit_car('a30c7000-0000-4000-8000-000000000015', null, 'Cron brand', null, 'Cron model',
    'a30c7000-0000-4000-8000-000000000011', 2020, 'ب51');
  perform set_config('request.jwt.claims', '{"sub":"a30c7000-0000-4000-8000-000000000002","role":"authenticated"}', true);
  perform public.complete_profile('Rider', 'Fixture', 'a30c7000-0000-4000-8000-000000000010', 'rider', true,
    'taw30-cron-v1', 'taw30-cron-v1');
  perform set_config('request.jwt.claims', '{}', true);
  perform public.review_item('a30c7000-0000-4000-8000-000000000001', 'car_owner', 1, 'approved', null);
end
$$;
update public.accounts set phone_e164 = '+20100311000' || right(user_id::text, 1), phone_verified = true
where user_id::text like 'a30c7000-0000-4000-8000-00000000000_';
-- Expiry: once series 21 with a ride that departed yesterday and a stored-pending request.
insert into public.ride_series(id, owner_id, request_id, route_id, direction, first_date, departure_time,
  flex_minutes, seats_offered, repeat, published_ride_id, published_ride_count)
values ('a30c7000-0000-4000-8000-000000000021', 'a30c7000-0000-4000-8000-000000000001',
  'a30c7000-0000-4000-8000-000000000031', 'a30c7000-0000-4000-8000-000000000014', 'b_to_a',
  ((now() - interval '1 day') at time zone 'Africa/Cairo')::date, '06:00', 0, 3, 'once',
  'a30c7000-0000-4000-8000-000000000041', 1);
insert into public.rides(id, series_id, owner_id, route_id, direction, ride_date, departs_at, seats_offered, share_code)
values ('a30c7000-0000-4000-8000-000000000041', 'a30c7000-0000-4000-8000-000000000021',
  'a30c7000-0000-4000-8000-000000000001', 'a30c7000-0000-4000-8000-000000000014', 'b_to_a',
  ((now() - interval '1 day') at time zone 'Africa/Cairo')::date,
  (((now() - interval '1 day') at time zone 'Africa/Cairo')::date + time '06:00') at time zone 'Africa/Cairo', 3, 'CR000041');
insert into public.seat_requests(id, rider_id, client_request_id, series_id, ride_id, seats, created_at)
values ('a30c7000-0000-4000-8000-000000000051', 'a30c7000-0000-4000-8000-000000000002',
  'a30c7000-0000-4000-8000-000000000052', 'a30c7000-0000-4000-8000-000000000021',
  'a30c7000-0000-4000-8000-000000000041', 1, now() - interval '2 days');
-- Extension: weekdays series 22 with every window weekday present, then one
-- non-anchor future day (the last) deleted; it has no requests.
create temp table cron_days as
select d, row_number() over (order by d) as k
from (select (now() at time zone 'Africa/Cairo')::date + n as d from generate_series(0, public.ride_window_days() - 1) n) x
where extract(dow from d) between 0 and 4 and ((d + time '12:00') at time zone 'Africa/Cairo') > now() + interval '10 minutes';
insert into public.ride_series(id, owner_id, request_id, route_id, direction, first_date, departure_time,
  flex_minutes, seats_offered, repeat, published_ride_id, published_ride_count)
select 'a30c7000-0000-4000-8000-000000000022', 'a30c7000-0000-4000-8000-000000000001',
  'a30c7000-0000-4000-8000-000000000032', 'a30c7000-0000-4000-8000-000000000014', 'a_to_b',
  min(d), '12:00', 0, 3, 'weekdays', 'a30c7000-0000-4000-8000-000000000101', count(*) from cron_days;
insert into public.rides(id, series_id, owner_id, route_id, direction, ride_date, departs_at, seats_offered, share_code)
select ('a30c7000-0000-4000-8000-000000000' || (100 + k))::uuid, 'a30c7000-0000-4000-8000-000000000022',
  'a30c7000-0000-4000-8000-000000000001', 'a30c7000-0000-4000-8000-000000000014', 'a_to_b', d,
  (d + time '12:00') at time zone 'Africa/Cairo', 3, 'CR000' || (100 + k)
from cron_days;
create schema taw30_cron;
create table taw30_cron.target as
select ride_date as d from public.rides where series_id = 'a30c7000-0000-4000-8000-000000000022'
  and id <> 'a30c7000-0000-4000-8000-000000000101' order by ride_date desc limit 1;
delete from public.rides where series_id = 'a30c7000-0000-4000-8000-000000000022'
  and ride_date = (select d from taw30_cron.target);
commit;
SQL
"${sql[@]}" -c "select count(*) from taw30_cron.target" | grep -qx 1 || { echo 'cron-run: no extension target day' >&2; exit 2; }

# (5) Per job: activate the recorded jobid and read m in the same transaction.
change_time_sql() {
  case $1 in
    taw30-expire-seat-requests) echo "select e.occurred_at from public.seat_requests q join public.pilot_events e
      on e.request_id = q.id and e.event_type = 'request_expired'
      where q.id = 'a30c7000-0000-4000-8000-000000000051' and q.status = 'expired' and q.expired_cause = 'departed'" ;;
    *) echo "select r.created_at from public.rides r where r.series_id = 'a30c7000-0000-4000-8000-000000000022'
      and r.ride_date = (select d from taw30_cron.target) and r.seats_taken = 0 and r.status = 'scheduled'" ;;
  esac
}
for i in "${!jobs[@]}"; do
  job=${jobs[$i]} jobid=${jobids[$i]}
  m=$("${sql[@]}" <<SQL | tail -n 1
begin;
select cron.alter_job($jobid, schedule => '* * * * *', active => true);
select clock_timestamp();
commit;
SQL
)
  echo "run $job: jobid=$jobid m=$m"
  deadline=$(( $(date +%s) + 180 ))
  t='' rows=''
  while (( $(date +%s) < deadline )); do
    t=$("${sql[@]}" -c "$(change_time_sql "$job")")
    if [[ -n $t ]]; then
      rows=$("${sql[@]}" -F $'\t' -c "select runid, start_time, end_time, status, coalesce(return_message, '')
        from cron.job_run_details where jobid = $jobid and start_time >= '$m'::timestamptz
          and start_time <= '$t'::timestamptz and '$t'::timestamptz <= end_time and status = 'succeeded'
          and coalesce(return_message, '') not like '%unsupported_isolation%'")
      [[ -n $rows ]] && break
    fi
    sleep 5
  done
  "${sql[@]}" -c "select cron.alter_job($jobid, active => false)" >/dev/null
  [[ -n $t ]] || fail "$job: the fixture change was not visible within 3 minutes"
  [[ -n $rows ]] || fail "$job: change at $t but no matching succeeded run of jobid $jobid"
  [[ $(printf '%s\n' "$rows" | wc -l | tr -d ' ') == 1 ]] || fail "$job: more than one matching run: $rows"
  echo "attributed run $job: t=$t $(printf '%s' "$rows" | tr '\t' ' ')"
done
echo 'PASS cron-run'
