#!/usr/bin/env bash
# TAW-30 plan T10 steps 6 and 8 (P-F18, P-F30, P-F32, P-F42..P-F55). Owner SQL
# only (docker exec); no supabase CLI call; prints no secret.
#   device-fixtures.sh <t_reset> <rider1 email> <rider2 email> <driver email>          step 6
#   device-fixtures.sh --phase departed <t_reset> <r1> <r2> <driver>                     step 8a
#   device-fixtures.sh --phase withdrawn-prepare [--stop-after publish|request|accept]
#                      <t_reset> <r1> <r2> <driver>                                      step 8b prepare
#   device-fixtures.sh --phase withdrawn <t_reset> <r1> <r2> <driver> <Z request id>    step 8b check
# Exit 2: usage, an argument or record mismatch (before any database access for
# --phase withdrawn and --stop-after), or a failed precondition (named); exit 1:
# a fixture state other than the expected one; exit 3: BLOCKED (8b prepare).
set -euo pipefail
root=$(git rev-parse --show-toplevel)
here="$root/supabase/tests/taw30"
EV=${TAW30_EV:-/Users/sherifehab/Developer/Tawsila/.clh/evidence/TAW-30}
record=${TAW30_PHASE_Z:-$EV/design/phase-z.txt}
container=supabase_db_tawsila
owner=(docker exec -i "$container" psql -X -q -A -t -U postgres -d postgres -v ON_ERROR_STOP=1)
usage() { echo 'usage: device-fixtures.sh [--phase departed|withdrawn-prepare [--stop-after publish|request|accept]|withdrawn] <t_reset> <rider1 email> <rider2 email> <driver email> [<Z request id>]' >&2; exit 2; }
fail() { echo "FAIL device fixtures: $*" >&2; exit 1; }
blocked() { echo "BLOCKED: $*"; exit 3; }

phase=main stop_after=''
if [[ ${1:-} == --phase ]]; then
  [[ $# -ge 2 ]] || usage
  phase=$2; shift 2
  case $phase in departed|withdrawn-prepare|withdrawn) ;; *) usage ;; esac
fi
if [[ ${1:-} == --stop-after ]]; then
  [[ $phase == withdrawn-prepare && $# -ge 2 ]] || usage
  case $2 in publish|request|accept) stop_after=$2 ;; *) usage ;; esac
  shift 2
fi
if [[ $phase == withdrawn ]]; then [[ $# -eq 5 ]] || usage; else [[ $# -eq 4 ]] || usage; fi
t_reset=$1 r1=$2 r2=$3 drv=$4 z_arg=${5:-}
[[ $r1 != "$r2" && $r1 != "$drv" && $r2 != "$drv" ]] || { echo 'device-fixtures: the three emails must be distinct' >&2; exit 2; }

# --phase withdrawn: the record must match before any database access (P-F44, P-F46).
if [[ $phase == withdrawn ]]; then
  [[ -f $record ]] || { echo "device-fixtures: no record $record" >&2; exit 2; }
  rec_t=$(sed -n 's/^t_reset=//p' "$record"); rec_req=$(sed -n 's/^request_id=//p' "$record")
  [[ $rec_t == "$t_reset" ]] || { echo 'device-fixtures: the record belongs to another t_reset' >&2; exit 2; }
  [[ $rec_req == "$z_arg" ]] || { echo 'device-fixtures: the request id differs from the record' >&2; exit 2; }
fi

# t_reset: a valid timestamptz not later than the database clock.
valid=$("${owner[@]}" -v t="$t_reset" -f - 2>/dev/null <<'SQL' || true
select (:'t'::timestamptz <= now())::text;
SQL
)
[[ $valid == true ]] || { echo 'device-fixtures: t_reset is not a valid timestamptz at or before now()' >&2; exit 2; }

# Preconditions (named; nothing written).
case $phase in withdrawn|withdrawn-prepare) driver_phone=false ;; *) driver_phone=true ;; esac
if ! out=$("${owner[@]}" -v section=checks -v t_reset="$t_reset" -v rider1="$r1" -v rider2="$r2" -v driver="$drv" -v driver_phone="$driver_phone" \
    -f - < "$here/device-fixtures.psql" 2>&1); then
  echo "device-fixtures: $(printf '%s\n' "$out" | sed -n 's/.*ERROR:  //p' | head -n 1)" >&2
  exit 2
fi

uid() { "${owner[@]}" -v e="$1" -f - <<'SQL'
select id from auth.users where email = :'e';
SQL
}
R1=$(uid "$r1"); R2=$(uid "$r2"); DR=$(uid "$drv")
# call ACTOR SQL: one writer call in its own transaction under ACTOR's claims; prints the result.
call() {
  "${owner[@]}" -v section=call -v actor="$1" -v sql="$2" -f - < "$here/device-fixtures.psql" | sed -n '2,$p' | tail -n 1
}
val() { "${owner[@]}" -c "$1"; }
key() { val "select md5('$1:' || '$t_reset')::uuid"; }
route=$(val "select id from public.routes where active order by sort_order, id limit 1")
[[ -n $route ]] || { echo 'device-fixtures: no active route' >&2; exit 2; }
view_as() { # actor request -> "state hold day_state cancellable"
  "${owner[@]}" -c "begin; set local role authenticated;
    select set_config('request.jwt.claims', json_build_object('sub', '$1', 'role', 'authenticated')::text, true) is null;
    select concat_ws(' ', v->>'state', v->'hold'->>'state', v->>'day_state', v->>'cancellable') from public.get_seat_request('$2') v;
    commit;" | tail -n 1
}

case $phase in
main)
  # 6a: X once tomorrow 08:00; W weekdays from the first Sunday-Thursday after tomorrow, 17:00.
  # review_item is owner-only: approve the driver's car through owner SQL.
  "${owner[@]}" -c "select public.review_item('$DR', 'car_owner', (select revision from public.verification_items where user_id = '$DR' and kind = 'car_owner'), 'approved', null)" >/dev/null
  tomorrow=$(val "select ((now() at time zone 'Africa/Cairo')::date + 1)")
  wfirst=$(val "select min(d) from (select ((now() at time zone 'Africa/Cairo')::date + n) d from generate_series(2, 9) n) x where extract(dow from d) between 0 and 4")
  call "$DR" "select (public.publish_ride('$(key taw30-x)', '$route', 'a_to_b', '$tomorrow', time '08:00', 0, 3, null, null, 'once'))->>'series_id'" >/dev/null
  X=$(val "select r.id from public.rides r join public.ride_series s on s.id = r.series_id where s.request_id = '$(key taw30-x)'")
  call "$DR" "select (public.publish_ride('$(key taw30-w)', '$route', 'a_to_b', '$wfirst', time '17:00', 0, 3, null, null, 'weekdays'))->>'series_id'" >/dev/null
  W=$(val "select id from public.ride_series where request_id = '$(key taw30-w)'")
  days=($(val "select id from public.rides where series_id = '$W' order by ride_date"))
  ((${#days[@]} >= 7)) || fail "W has ${#days[@]} days, expected at least 7"
  dlast=${days[$((${#days[@]} - 1))]}
  # 6b: R6 on X.
  rq() { call "$1" "select public.request_seat(gen_random_uuid(), '$2', $3, null, null)->>'request_id'"; }
  decide() { call "$DR" "select public.decide_request('$1', '$2')->>'result'"; }
  x1=$(rq "$R1" "$X" 2); x2=$(rq "$R2" "$X" 2)
  [[ $(decide "$x1" accept) == accepted ]] || fail 'driver accept of rider 1 on X'
  short=$(call "$DR" "select concat_ws(' ', r->>'result', r->>'seats_left') from public.decide_request('$x2', 'accept') r")
  [[ $short == 'seats_unavailable 1' ]] || fail "R6 accept of rider 2 returned [$short]"
  # 6c: one state per day of W.
  a=$(rq "$R1" "${days[0]}" 1); [[ $(decide "$a" decline) == declined ]] || fail 'decline on d1'
  b=$(rq "$R1" "${days[1]}" 1); call "$R1" "select public.withdraw_request('$b')->>'state'" >/dev/null
  c=$(rq "$R1" "${days[2]}" 1); decide "$c" accept >/dev/null
  call "$R1" "select public.cancel_my_seat('$c', 'change_of_plans')->>'state'" >/dev/null
  d=$(rq "$R1" "${days[3]}" 1); decide "$d" accept >/dev/null
  e=$(rq "$R2" "${days[4]}" 1)
  call "$DR" "select public.cancel_my_ride('$W', 'chosen_days', array['${days[3]}', '${days[4]}']::uuid[], 'car_not_available')->>'series_status'" >/dev/null
  # 6d: identity fixtures on d_last.
  f=$(rq "$R1" "$dlast" 1); decide "$f" accept >/dev/null
  g=$(rq "$R2" "$dlast" 1)
  got=$(val "select string_agg(status || coalesce('/' || expired_cause, '') || coalesce('/' || closed_by_side, ''), ' ' order by array_position(array['$x1','$x2','$a','$b','$c','$d','$e','$f','$g']::uuid[], id))
    from public.seat_requests where id in ('$x1','$x2','$a','$b','$c','$d','$e','$f','$g')")
  want='accepted pending declined/owner withdrawn/rider cancelled/rider cancelled/owner expired/ride_cancelled/owner accepted pending'
  [[ $got == "$want" ]] || fail "states [$got], expected [$want]"
  echo "PASS device fixtures (X $X, W $W, d_last $dlast)"
  ;;
departed)
  y_time=$(val "with c as (select date_trunc('minute', now() + interval '10 minutes') + interval '1 minute' as t0)
    select to_char(t at time zone 'Africa/Cairo', 'HH24:MI') from c, generate_series(c.t0, c.t0 + interval '24 hours', interval '30 minutes') t
    where (t at time zone 'Africa/Cairo')::date = (now() at time zone 'Africa/Cairo')::date
      and not exists (select 1 from public.rides r where r.owner_id = '$DR' and r.status = 'scheduled'
        and r.route_id = '$route' and r.direction = 'a_to_b' and abs(extract(epoch from r.departs_at - t)) <= 3600)
    order by t limit 1")
  [[ -n $y_time ]] || blocked 'no free departure before Cairo midnight; run the phase after midnight'
  today=$(val "select (now() at time zone 'Africa/Cairo')::date")
  call "$DR" "select (public.publish_ride('$(key taw30-y)', '$route', 'a_to_b', '$today', time '$y_time', 0, 3, null, null, 'once'))->>'series_id'" >/dev/null
  Y=$(val "select r.id from public.rides r join public.ride_series s on s.id = r.series_id where s.request_id = '$(key taw30-y)'")
  y1=$(call "$R2" "select public.request_seat('$(key taw30-y-request)', '$Y', 1, null, null)->>'request_id'")
  [[ $(call "$DR" "select public.decide_request('$y1', 'accept')->>'result'") == accepted ]] || fail 'accept on Y'
  val "select pg_sleep_until((select departs_at from public.rides where id = '$Y') + interval '2 seconds')" >/dev/null
  got=$(view_as "$R2" "$y1")
  [[ $got == 'accepted departed departed false' ]] || fail "Y view [$got], expected [accepted departed departed false]"
  echo "PASS device fixtures departed (Y $Y)"
  ;;
withdrawn-prepare)
  kp=$(key taw30-z-publish); kr=$(key taw30-z-request)
  [[ $(val "select phone_verified from public.accounts where user_id = '$DR'") == t ]] \
    || blocked 'driver not verified: owner restores it (step 8c) and reruns prepare'
  zs=$(val "select id from public.ride_series where owner_id = '$DR' and request_id = '$kp'")
  stage2=1 stage1=1
  if [[ -n $zs ]]; then
    stage1=0
    Z=$(val "select id from public.rides where series_id = '$zs'")
    zstate=$(val "select (status = 'scheduled' and departs_at > now() + interval '6 hours')::text from public.rides where id = '$Z'")
    [[ $zstate == true ]] || blocked "Z $Z is cancelled, departed or stale on this reset"
    rstate=$(val "select status from public.seat_requests where rider_id = '$R1' and client_request_id = '$kr'")
    case $rstate in
      accepted)
        [[ $(view_as "$R1" "$(val "select id from public.seat_requests where client_request_id = '$kr' and rider_id = '$R1'")") == 'accepted confirmed '* ]] \
          && stage2=0 ;;
      ''|pending) ;;
      *) blocked "the request with Kr is $rstate" ;;
    esac
  fi
  if ((stage1)); then
    z_date=$(val "select max(d) from (select ((now() at time zone 'Africa/Cairo')::date + n) d from generate_series(2, public.ride_window_days() - 1) n) x
      where not exists (select 1 from public.rides r where r.owner_id = '$DR' and r.status = 'scheduled'
        and abs(extract(epoch from r.departs_at - ((d + time '12:00') at time zone 'Africa/Cairo'))) <= 3600)")
    [[ -n $z_date ]] || blocked 'duplicate_ride: no free date for Z'
    out=$("${owner[@]}" -v section=z_publish -v driver_id="$DR" -v kp="$kp" -v route_id="$route" -v z_date="$z_date" \
      -f - < "$here/device-fixtures.psql" 2>&1) || fail "stage publish: $(printf '%s' "$out" | sed -n 's/.*ERROR:  //p' | head -n 1)"
    echo 'Z stage publish: done'
    zs=$(val "select id from public.ride_series where owner_id = '$DR' and request_id = '$kp'")
    Z=$(val "select id from public.rides where series_id = '$zs'")
    [[ $stop_after == publish ]] && { echo 'Z stopped after publish'; exit 0; }
  elif ((stage2)); then
    echo 'Z stage publish: found'
    [[ $stop_after == publish ]] && { echo 'Z stopped after publish'; exit 0; }
  fi
  if ((stage2)); then
    out=$("${owner[@]}" -v section=z_request -v rider1_id="$R1" -v kr="$kr" -v z_ride="$Z" -f - < "$here/device-fixtures.psql" 2>&1) \
      || fail "stage request: $(printf '%s' "$out" | sed -n 's/.*ERROR:  //p' | head -n 1)"
    line=$(printf '%s\n' "$out" | grep -E '^[0-9a-f-]{36} (true|false)$' | tail -n 1)
    zr=${line%% *}
    [[ $zr == "$(val "select id from public.seat_requests where rider_id = '$R1' and client_request_id = '$kr'")" ]] || fail 'stage request: the returned id is not the Kr row'
    if [[ ${line##* } == true ]]; then echo 'Z stage request: replayed'; else echo 'Z stage request: created'; fi
    [[ $stop_after == request ]] && { echo 'Z stopped after request'; exit 0; }
    if [[ $(val "select status from public.seat_requests where id = '$zr'") == pending ]]; then
      out=$("${owner[@]}" -v section=z_accept -v driver_id="$DR" -v z_request_id="$zr" -f - < "$here/device-fixtures.psql" 2>&1) \
        || fail "stage accept: $(printf '%s' "$out" | sed -n 's/.*ERROR:  //p' | head -n 1)"
      [[ $(printf '%s\n' "$out" | tail -n 1) == accepted ]] || fail "stage accept: $(printf '%s\n' "$out" | tail -n 1)"
      echo 'Z stage accept: done'
    else
      echo 'Z stage accept: already'
    fi
  else
    echo "reusing Z $Z"
    case $stop_after in publish|request) echo "Z stopped after $stop_after (already accepted)"; exit 0 ;; esac
  fi
  zr=$(val "select id from public.seat_requests where rider_id = '$R1' and client_request_id = '$kr'")
  hold=$(view_as "$R1" "$zr")
  [[ $hold == 'accepted confirmed '* ]] || fail "rider 1's hold on Z is not confirmed [$hold]"
  [[ $(val "select (departs_at > now() + interval '6 hours')::text from public.rides where id = '$Z'") == true ]] || fail 'Z departs within 6 hours'
  [[ $stop_after == accept ]] && { echo 'Z stopped after accept'; exit 0; }
  mkdir -p "$(dirname "$record")"
  tmp=$(mktemp "$(dirname "$record")/.phase-z.XXXXXX")
  {
    echo "t_reset=$t_reset"; echo "ride_id=$Z"; echo "series_id=$zs"; echo "request_id=$zr"
    echo "departs_at=$(val "select departs_at from public.rides where id = '$Z'")"
  } > "$tmp"
  mv "$tmp" "$record"
  echo "PASS device fixtures withdrawn-prepare (record $record)"
  ;;
withdrawn)
  got=$(view_as "$R1" "$z_arg")
  [[ $got == 'accepted unavailable withdrawn true' ]] || fail "Z view [$got], expected [accepted unavailable withdrawn true]"
  echo "PASS device fixtures withdrawn ($z_arg)"
  ;;
esac
