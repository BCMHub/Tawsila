#!/usr/bin/env bash
# TAW-30 plan section 3 "Runbook snippet" (P-F7). README only, no fallback copy.
#   1. Extract the README block between <!-- taw30-cancel-snippet:start --> and
#      <!-- taw30-cancel-snippet:end --> (absent or repeated markers: exit 1, so
#      the script is red until T8).
#   2. Substitute <owner uuid> and <series uuid> with the fixture UUIDs (sed).
#   3. Compare its lines between begin; and commit; with the marked body of
#      taw30_cancel.test.sql exactly, after trimming trailing spaces.
#   4. Reset, Q, commit fixtures (a series with a live hold and a pending
#      request), run the substituted full snippet through owner SQL, and assert
#      the series and days cancelled, the hold released, the requests closed and
#      the events written. Reset on every exit path once the database is touched.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
here="$root/supabase/tests/taw30"
readme="$root/supabase/README.md"
cancel_test="$root/supabase/tests/database/taw30_cancel.test.sql"
container=supabase_db_tawsila
psql=(docker exec -i "$container" psql -X -q -A -t -U postgres -d postgres -v ON_ERROR_STOP=1)
owner=a30d0000-0000-4000-8000-000000000001
series=a30d0000-0000-4000-8000-000000000026
rider1=a30d0000-0000-4000-8000-000000000901
rider2=a30d0000-0000-4000-8000-000000000902
work=$(mktemp -d "${TMPDIR:-/tmp}/taw30-runbook-snippet.XXXXXX")
touched=0
on_exit() {
  local rc=$?
  rm -rf "$work"
  if ((touched)); then
    (cd "$root" && supabase db reset >/dev/null 2>&1) || { echo 'runbook-snippet: final reset failed' >&2; [[ $rc -eq 0 ]] && rc=2; }
  fi
  exit "$rc"
}
trap on_exit EXIT
fail() { echo "FAIL runbook snippet: $*" >&2; exit 1; }

# 1. Extract the README block.
[[ -f $readme ]] || { echo "runbook-snippet: missing $readme" >&2; exit 2; }
starts=$(grep -cF '<!-- taw30-cancel-snippet:start -->' "$readme" || true)
ends=$(grep -cF '<!-- taw30-cancel-snippet:end -->' "$readme" || true)
[[ $starts == 1 && $ends == 1 ]] || fail "README snippet markers absent or repeated (start $starts, end $ends)"
awk '/<!-- taw30-cancel-snippet:end -->/ { exit } found { print } /<!-- taw30-cancel-snippet:start -->/ { found = 1 }' \
  "$readme" > "$work/readme-block"

# 2. Substitute the placeholders.
sed -e "s/<owner uuid>/$owner/g" -e "s/<series uuid>/$series/g" "$work/readme-block" > "$work/snippet-full"
grep -qF '<owner uuid>' "$work/snippet-full" && fail 'owner placeholder left'
grep -qF '<series uuid>' "$work/snippet-full" && fail 'series placeholder left'
[[ $(grep -cx 'begin;' "$work/snippet-full" || true) == 1 && $(grep -cx 'commit;' "$work/snippet-full" || true) == 1 ]] \
  || fail 'the README snippet needs exactly one begin; line and one commit; line'
awk '/^commit;$/ { exit } found { print } /^begin;$/ { found = 1 }' "$work/snippet-full" \
  | sed -e 's/[[:space:]]*$//' > "$work/readme-body"
sed -n '/^begin;$/,/^commit;$/p' "$work/snippet-full" > "$work/snippet-run"
# Outside begin;..commit; the block may hold only blank lines, code fences and SQL
# comments: nothing an operator would run is silently left out of the test.
outside=$(awk '/^begin;$/ { inside = 1 } !inside { print } /^commit;$/ { inside = 0 }' "$work/snippet-full" \
  | grep -vE '^[[:space:]]*$|^[[:space:]]*```[a-z]*[[:space:]]*$|^[[:space:]]*--' || true)
[[ -z $outside ]] || fail "executable content outside begin;..commit;: $(printf '%s' "$outside" | head -n 1)"

# 3. Compare with the pgTAP body.
[[ $(grep -cx -- '-- taw30-cancel-snippet:start' "$cancel_test" || true) == 1 ]] || { echo 'runbook-snippet: pgTAP marker missing' >&2; exit 2; }
awk '/^-- taw30-cancel-snippet:end$/ { exit } found { print } /^-- taw30-cancel-snippet:start$/ { found = 1 }' \
  "$cancel_test" | sed -e 's/[[:space:]]*$//' > "$work/pgtap-body"
if ! diff -u "$work/pgtap-body" "$work/readme-body"; then
  fail 'README snippet body differs from the pgTAP body'
fi
echo 'snippet body matches the pgTAP body'

# 4. Committed fixtures on a reset, quiesced stack.
touched=1
(cd "$root" && supabase db reset >/dev/null 2>&1) || { echo 'runbook-snippet: reset failed' >&2; exit 2; }
bash "$here/quiesce.sh" || { echo 'runbook-snippet: Q not established' >&2; exit 2; }

"${psql[@]}" >/dev/null <<SQL || { echo 'runbook-snippet: fixture setup failed' >&2; exit 2; }
insert into auth.users(id) values ('$owner'), ('$rider1'), ('$rider2');
insert into public.communities(id, name) values ('a30d0000-0000-4000-8000-000000000910', 'TAW-30 runbook');
update public.legal_documents set is_current = false where is_current;
insert into public.legal_documents(kind, version, is_current) values
  ('terms', 'taw30-runbook-v1', true), ('privacy', 'taw30-runbook-v1', true);
insert into public.car_types(id, code, name, passenger_seats)
values ('a30d0000-0000-4000-8000-000000000911', 'taw30-runbook', 'TAW-30 runbook car type', 4);
insert into public.places(id, name) values
  ('a30d0000-0000-4000-8000-000000000912', 'TAW-30 runbook origin'),
  ('a30d0000-0000-4000-8000-000000000913', 'TAW-30 runbook destination');
insert into public.routes(id, place_a_id, place_b_id, duration_minutes) values
  ('a30d0000-0000-4000-8000-000000000914', 'a30d0000-0000-4000-8000-000000000912',
   'a30d0000-0000-4000-8000-000000000913', 50);
do \$\$
declare u uuid;
begin
  foreach u in array array['$owner', '$rider1', '$rider2']::uuid[] loop
    perform set_config('request.jwt.claims', jsonb_build_object('sub', u, 'role', 'authenticated')::text, true);
    perform public.complete_profile(case when u = '$owner' then 'Driver' else 'Rider' end, 'Fixture',
      'a30d0000-0000-4000-8000-000000000910', case when u = '$owner' then 'car_owner' else 'rider' end,
      true, 'taw30-runbook-v1', 'taw30-runbook-v1');
  end loop;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', '$owner', 'role', 'authenticated')::text, true);
  perform public.submit_car('a30d0000-0000-4000-8000-000000000915', null, 'Runbook brand', null, 'Runbook model',
    'a30d0000-0000-4000-8000-000000000911', 2020, 'ب31');
  perform set_config('request.jwt.claims', '{}', true);
  perform public.review_item('$owner', 'car_owner', 1, 'approved', null);
end
\$\$;
update public.accounts set phone_e164 = '+201003090' || right(user_id::text, 3), phone_verified = true
where user_id in ('$owner', '$rider1', '$rider2');
create temp table runbook_days as
select (row_number() over (order by d))::integer as k, d
from (select (now() at time zone 'Africa/Cairo')::date + n as d from generate_series(2, 9) n) x
where extract(dow from d) between 0 and 4 order by d limit 3;
begin;
-- The series references its first ride (deferrable foreign key): insert both in one transaction.
set constraints public.ride_series_published_ride_id_fkey deferred;
insert into public.ride_series(id, owner_id, request_id, route_id, direction, first_date,
  departure_time, flex_minutes, seats_offered, repeat, published_ride_id, published_ride_count)
select '$series', '$owner', 'a30d0000-0000-4000-8000-000000000916', 'a30d0000-0000-4000-8000-000000000914',
  'a_to_b', min(d), '07:00', 0, 4, 'weekdays', 'a30d0000-0000-4000-8000-000000000921', 3 from runbook_days;
insert into public.rides(id, series_id, owner_id, route_id, direction, ride_date, departs_at, seats_offered, share_code)
select ('a30d0000-0000-4000-8000-00000000092' || k)::uuid, '$series', '$owner',
  'a30d0000-0000-4000-8000-000000000914', 'a_to_b', d, (d + time '07:00') at time zone 'Africa/Cairo', 4,
  'RB00092' || k
from runbook_days;
commit;
SQL

# A held seat (rider 1, day 1) and a pending request (rider 2, day 2), each its own transaction.
call_as() {
  local who=$1 sql=$2
  "${psql[@]}" >/dev/null <<SQL
begin;
select set_config('request.jwt.claims', '{"sub":"$who","role":"authenticated"}', true);
set local role authenticated;
$sql;
commit;
SQL
}
call_as "$rider1" "select public.request_seat('a30d0000-0000-4000-8000-000000000931', 'a30d0000-0000-4000-8000-000000000921', 2, null, null)" \
  || { echo 'runbook-snippet: rider 1 request failed' >&2; exit 2; }
call_as "$rider2" "select public.request_seat('a30d0000-0000-4000-8000-000000000932', 'a30d0000-0000-4000-8000-000000000922', 1, null, null)" \
  || { echo 'runbook-snippet: rider 2 request failed' >&2; exit 2; }
r1=$("${psql[@]}" -c "select id from public.seat_requests where client_request_id = 'a30d0000-0000-4000-8000-000000000931'")
call_as "$owner" "select public.decide_request('$r1', 'accept')" || { echo 'runbook-snippet: accept failed' >&2; exit 2; }
"${psql[@]}" -c "select count(*) from public.seat_holds where status = 'held'" | grep -qx 1 \
  || { echo 'runbook-snippet: fixture has no live hold' >&2; exit 2; }
before_events=$("${psql[@]}" -c 'select coalesce(max(id), 0) from public.pilot_events')

# Run the substituted snippet exactly as the README gives it.
"${psql[@]}" < "$work/snippet-run" > "$work/snippet-run.out" 2>&1 || { cat "$work/snippet-run.out" >&2; fail 'the snippet failed'; }

result=$("${psql[@]}" <<SQL
select concat_ws(' ',
  (select status from public.ride_series where id = '$series'),
  (select count(*) from public.rides where series_id = '$series' and status = 'cancelled' and seats_taken = 0),
  (select count(*) from public.seat_holds where status = 'cancelled' and cancellation_id is not null),
  (select count(*) from public.seat_holds where status = 'held'),
  (select status || '/' || closed_by_side from public.seat_requests where client_request_id = 'a30d0000-0000-4000-8000-000000000931'),
  (select status || '/' || expired_cause from public.seat_requests where client_request_id = 'a30d0000-0000-4000-8000-000000000932'),
  (select count(distinct action_id) || '/' || count(*) from public.cancellations where series_id = '$series' and actor_side = 'owner'
     and actor_id = '$owner' and scope = 'all' and reason = 'something_else'),
  (select count(*) from public.pilot_events where id > $before_events and event_type = 'ride_cancelled'
     and user_id = '$owner' and scope = 'all' and reason = 'something_else' and day_count = 3),
  (select count(*) from public.pilot_events where id > $before_events and event_type = 'request_expired'
     and user_id is null and cause = 'ride_cancelled'),
  (select count(*) from public.pilot_events where id > $before_events));
SQL
)
expected='cancelled 3 1 0 cancelled/owner expired/ride_cancelled 1/3 1 1 2'
[[ $result == "$expected" ]] || fail "state after the snippet: [$result], expected [$expected]"
echo 'PASS runbook snippet'
