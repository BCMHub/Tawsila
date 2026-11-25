# shellcheck shell=bash
# TAW-30 spec 8.2 scenarios 1-10. Sourced by concurrency.sh (functions only).
# Conventions: sessions run as the API role with the actor's claims (as_user);
# a scenario returns non-zero on its first failed assertion and ends with
# common_end (seat invariant, capacity, hold coherence, exact event counts).

scenario_title() {
  case $1 in
    1) echo 'Two accepts for the last seat' ;;
    2) echo 'Accept vs withdraw, both orders' ;;
    3) echo 'Accept vs cancel_my_ride all, both orders' ;;
    4) echo 'Same key and payload twice; same key on another ride' ;;
    5) echo 'One open request per day; two days of one series' ;;
    6) echo 'cancel_my_seat vs cancel_my_ride one_day, both orders' ;;
    7) echo 'request_seat vs cancel_my_ride all, both orders' ;;
    8) echo 'Decline vs withdraw; decline vs expire_seat_requests' ;;
    9) echo 'expire_seat_requests vs cancel_my_ride all; tie fixture' ;;
    10) echo 'Job vs cancel_my_ride chosen_days and all, both orders' ;;
    11) echo 'Cycle checks (a)-(e)' ;;
    12) echo 'Lock waits crossing departure, every writer and the job' ;;
    13) echo 'Phone revocation vs request and accept, both orders and account positions' ;;
    14) echo 'Limits at the boundary; accepted seat cancelled mid-send (F107)' ;;
    15) echo 'Lock-strength probes' ;;
    16) echo 'Ownership before locks' ;;
    17) echo 'One snapshot per read' ;;
    18) echo 'Isolation contract' ;;
    19) echo 'Ride reload' ;;
    20) echo 'Duplicate closes' ;;
    21) echo 'D2 across a commit' ;;
    22) echo 'One decision point (F61)' ;;
    23) echo 'Job skips a held series; multi-row catalogue update' ;;
    24) echo 'Reconciliation after replacement' ;;
    25) echo 'Client-writer chain (F80)' ;;
    26) echo 'Same-transaction catalogue and review (F85)' ;;
    27) echo 'Sweep without account waits' ;;
    28) echo 'Catalogue table lock (F85)' ;;
    29) echo 'Two-account service_role transaction (F92)' ;;
    30) echo 'Inherited publish cycle stays outside TAW-30' ;;
    31) echo 'Sweep across a send decision time (F104)' ;;
  esac
}

# Call helpers inside a session: print one scalar, or the error message.
call() { sess_q "$1" "$2" >/dev/null || return 2; printf '%s' "$SESS_LAST"; }
err_of() { sess_qe "$1" "$2" >/dev/null || return 2; sess_error; }
want_error() { local got; got=$(err_of "$1" "$2") || return 2; expect_eq "$3 error" "$got" "$4"; }

scenario_1() {
  local r1 r2 out
  fx 1 3 once 1 1; riders 1 11 2
  r1=$(req "${R[0]}" "$(id 1 201)" "${D[0]}"); r2=$(req "${R[1]}" "$(id 1 202)" "${D[0]}")
  sess_open a; sess_open b
  sess_q a "$(as_user "$O") begin; select public.decide_request('$r1', 'accept')->>'result';" >/dev/null
  expect_eq 'first accept' "$SESS_LAST" accepted
  sess_send b "$(as_user "$O") select public.decide_request('$r2', 'accept')->>'result';"
  wait_until_waiting b a
  sess_q a 'commit;' >/dev/null
  sess_sync b; expect_eq 'second accept' "$SESS_LAST" seats_unavailable
  expect_eq 'states' "$(st "$r1") $(st "$r2")" 'accepted pending'
  common_end 1 "'$S'" 'request_accepted=1,request_created=2'
}

scenario_2() {
  local r1 r2
  fx 2 3 once 2 2; riders 2 11 2
  r1=$(req "${R[0]}" "$(id 2 201)" "${D[0]}"); r2=$(req "${R[1]}" "$(id 2 202)" "${D[1]}")
  sess_open own; sess_open rid
  # Accept first.
  sess_q own "$(as_user "$O") begin; select public.decide_request('$r1', 'accept')->>'result';" >/dev/null
  sess_send rid "$(as_user "${R[0]}") select public.withdraw_request('$r1')->>'state';"
  wait_until_waiting rid own
  sess_q own 'commit;' >/dev/null
  sess_sync rid; expect_eq 'withdraw after accept' "$(sess_error)" request_not_pending
  # Withdraw first.
  sess_q rid "$(as_user "${R[1]}") begin; select public.withdraw_request('$r2')->>'state';" >/dev/null
  expect_eq 'withdraw' "$SESS_LAST" withdrawn
  sess_send own "$(as_user "$O") select public.decide_request('$r2', 'accept')->>'result';"
  wait_until_waiting own rid
  sess_q rid 'commit;' >/dev/null
  sess_sync own; expect_eq 'accept after withdraw' "$(sess_error)" request_not_pending
  expect_eq 'states' "$(st "$r1") $(st "$r2")" 'accepted withdrawn'
  common_end 2 "'$S'" 'request_accepted=1,request_created=2,request_withdrawn=1'
}

scenario_3() {
  local s1 s2 r1 r2 d1 d2
  fx 3 3 weekdays 1 2; s1=$S; d1=${D[0]}
  fx 3 4 weekdays 1 2; s2=$S; d2=${D[0]}
  riders 3 11 2
  r1=$(req "${R[0]}" "$(id 3 201)" "$d1"); r2=$(req "${R[1]}" "$(id 3 202)" "$d2")
  sess_open a; sess_open b
  # Cancel first.
  sess_q a "$(as_user "$O") begin; select public.cancel_my_ride('$s1', 'all', null, 'change_of_plans')->>'series_status';" >/dev/null
  sess_send b "$(as_user "$O") select public.decide_request('$r1', 'accept')->>'result';"
  wait_until_waiting b a
  sess_q a 'commit;' >/dev/null
  sess_sync b; expect_eq 'accept after cancel' "$(sess_error)" request_not_pending
  expect_eq 'cancel-first state' "$(st "$r1")" expired/ride_cancelled
  # Accept first.
  sess_q a "begin; select public.decide_request('$r2', 'accept')->>'result';" >/dev/null
  expect_eq 'accept' "$SESS_LAST" accepted
  sess_send b "select public.cancel_my_ride('$s2', 'all', null, 'change_of_plans')->>'series_status';"
  wait_until_waiting b a
  sess_q a 'commit;' >/dev/null
  sess_sync b; expect_eq 'cancel after accept' "$SESS_LAST" cancelled
  expect_eq 'accept-first state' "$(st "$r2")" cancelled
  expect_eq 'held holds on S2' "$(q "select count(*) from public.seat_holds h join public.rides r on r.id = h.ride_id where r.series_id = '$s2' and h.status = 'held'")" 0
  common_end 3 "'$s1','$s2'" 'request_accepted=1,request_created=2,request_expired=1,ride_cancelled=2'
}

scenario_4() {
  local k
  fx 4 3 weekdays 2 2; riders 4 11 1; k=$(id 4 201)
  sess_open a; sess_open b
  sess_q a "$(as_user "${R[0]}") begin; select public.request_seat('$k', '${D[0]}', 1, null, null)->>'replayed';" >/dev/null
  expect_eq 'first send' "$SESS_LAST" false
  sess_send b "$(as_user "${R[0]}") select public.request_seat('$k', '${D[0]}', 1, null, null)->>'replayed';"
  wait_until_waiting b a
  sess_q a 'commit;' >/dev/null
  sess_sync b; expect_eq 'replay' "$SESS_LAST" true
  want_error b "select public.request_seat('$k', '${D[1]}', 1, null, null);" 'same key, other ride' request_conflict
  expect_eq 'requests' "$(q "select count(*) from public.seat_requests where rider_id = '${R[0]}'")" 1
  common_end 4 "'$S'" 'request_created=1'
}

scenario_5() {
  fx 5 3 weekdays 3 3; riders 5 11 1
  sess_open a; sess_open b
  sess_q a "$(as_user "${R[0]}") begin; select public.request_seat('$(id 5 201)', '${D[0]}', 1, null, null)->>'state';" >/dev/null
  sess_send b "$(as_user "${R[0]}") select public.request_seat('$(id 5 202)', '${D[0]}', 1, null, null)->>'state';"
  wait_until_waiting b a
  sess_q a 'commit;' >/dev/null
  sess_sync b; expect_eq 'same ride' "$(sess_error)" already_requested
  sess_q a "begin; select public.request_seat('$(id 5 203)', '${D[1]}', 1, null, null)->>'state';" >/dev/null
  sess_send b "select public.request_seat('$(id 5 204)', '${D[2]}', 1, null, null)->>'state';"
  wait_until_waiting b a
  sess_q a 'commit;' >/dev/null
  sess_sync b; expect_eq 'second day' "$SESS_LAST" pending
  expect_eq 'pending requests' "$(q "select count(*) from public.seat_requests where rider_id = '${R[0]}' and status = 'pending'")" 3
  common_end 5 "'$S'" 'request_created=3'
}

scenario_6() {
  local r1 r2
  fx 6 3 weekdays 2 2; riders 6 11 2
  r1=$(req "${R[0]}" "$(id 6 201)" "${D[0]}"); r2=$(req "${R[1]}" "$(id 6 202)" "${D[1]}")
  accept_now "$O" "$r1" >/dev/null; accept_now "$O" "$r2" >/dev/null
  sess_open rid; sess_open own
  # Rider first on day 1.
  sess_q rid "$(as_user "${R[0]}") begin; select public.cancel_my_seat('$r1', 'change_of_plans')->>'state';" >/dev/null
  expect_eq 'rider cancel' "$SESS_LAST" cancelled
  sess_send own "$(as_user "$O") select public.cancel_my_ride('$S', 'one_day', array['${D[0]}']::uuid[], 'car_not_available')->>'series_status';"
  wait_until_waiting own rid
  sess_q rid 'commit;' >/dev/null
  sess_sync own; expect_eq 'owner cancel after rider' "$SESS_LAST" active
  # Owner first on day 2.
  sess_q own "begin; select public.cancel_my_ride('$S', 'one_day', array['${D[1]}']::uuid[], 'car_not_available')->>'series_status';" >/dev/null
  sess_send rid "$(as_user "${R[1]}") select public.cancel_my_seat('$r2', 'change_of_plans')->>'state';"
  wait_until_waiting rid own
  sess_q own 'commit;' >/dev/null
  sess_sync rid; expect_eq 'rider cancel after owner' "$(sess_error)" request_not_cancellable
  expect_eq 'days' "$(q "select string_agg(status || ':' || seats_taken, ' ' order by ride_date) from public.rides where series_id = '$S'")" 'cancelled:0 cancelled:0'
  expect_eq 'cancellation rows' "$(q "select string_agg(actor_side, ' ' order by actor_side) from public.cancellations where series_id = '$S'")" 'owner owner rider'
  common_end 6 "'$S'" 'request_accepted=2,request_created=2,ride_cancelled=2,seat_cancelled=1'
}

scenario_7() {
  local s1 s2 d1 d2
  fx 7 3 once 1 2; s1=$S; d1=${D[0]}
  fx 7 4 once 1 2; s2=$S; d2=${D[0]}
  riders 7 11 1
  sess_open rid; sess_open own
  # Request first.
  sess_q rid "$(as_user "${R[0]}") begin; select public.request_seat('$(id 7 201)', '$d1', 1, null, null)->>'state';" >/dev/null
  sess_send own "$(as_user "$O") select public.cancel_my_ride('$s1', 'all', null, 'change_of_plans')->>'series_status';"
  wait_until_waiting own rid
  sess_q rid 'commit;' >/dev/null
  sess_sync own; expect_eq 'cancel after request' "$SESS_LAST" cancelled
  expect_eq 'request-first state' "$(q "select taw30_conc.state(id) from public.seat_requests where ride_id = '$d1'")" expired/ride_cancelled
  # Cancel first.
  sess_q own "begin; select public.cancel_my_ride('$s2', 'all', null, 'change_of_plans')->>'series_status';" >/dev/null
  sess_send rid "select public.request_seat('$(id 7 202)', '$d2', 1, null, null)->>'state';"
  wait_until_waiting rid own
  sess_q own 'commit;' >/dev/null
  sess_sync rid; expect_eq 'request after cancel' "$(sess_error)" ride_unavailable
  expect_eq 'no request on S2' "$(q "select count(*) from public.seat_requests where series_id = '$s2'")" 0
  common_end 7 "'$s1','$s2'" 'request_created=1,request_expired=1,ride_cancelled=2'
}

scenario_8() {
  local r1 r2 r3 r4
  fx 8 3 weekdays 3 3; riders 8 11 4
  r1=$(req "${R[0]}" "$(id 8 201)" "${D[0]}"); r2=$(req "${R[1]}" "$(id 8 202)" "${D[0]}")
  r3=$(req "${R[2]}" "$(id 8 203)" "${D[2]}"); r4=$(req "${R[3]}" "$(id 8 204)" "${D[2]}")
  q "select taw30_conc.depart_in('${D[2]}', -60)" >/dev/null
  sess_open own; sess_open rid; sess_open job
  # Decline first, then withdraw.
  sess_q own "$(as_user "$O") begin; select public.decide_request('$r1', 'decline')->>'result';" >/dev/null
  sess_send rid "$(as_user "${R[0]}") select public.withdraw_request('$r1')->>'state';"
  wait_until_waiting rid own
  sess_q own 'commit;' >/dev/null
  sess_sync rid; expect_eq 'withdraw after decline' "$(sess_error)" request_not_pending
  # Withdraw first, then decline.
  sess_q rid "$(as_user "${R[1]}") begin; select public.withdraw_request('$r2')->>'state';" >/dev/null
  sess_send own "select public.decide_request('$r2', 'decline')->>'result';"
  wait_until_waiting own rid
  sess_q rid 'commit;' >/dev/null
  sess_sync own; expect_eq 'decline after withdraw' "$(sess_error)" request_not_pending
  # Decline before any sweep: the departed request is already effectively expired.
  want_error own "select public.decide_request('$r4', 'decline');" 'decline before sweep' request_not_pending
  # Sweep first (holds r3 and r4), then decline.
  sess_q job "begin; select public.expire_seat_requests();" >/dev/null; expect_eq 'sweep' "$SESS_LAST" 2
  sess_send own "select public.decide_request('$r3', 'decline')->>'result';"
  wait_until_waiting own job
  sess_q job 'commit;' >/dev/null
  sess_sync own; expect_eq 'decline after sweep' "$(sess_error)" request_not_pending
  expect_eq 'further sweep' "$(q 'select public.expire_seat_requests()')" 0
  expect_eq 'states' "$(st "$r1") $(st "$r2") $(st "$r3") $(st "$r4")" 'declined withdrawn expired/departed expired/departed'
  common_end 8 "'$S'" 'request_created=4,request_declined=1,request_expired=2,request_withdrawn=1'
}

scenario_9() {
  local s1 s2 s3 r1 r2 r3 dep1 dep2 tie
  fx 9 3 weekdays 2 2; s1=$S; dep1=${D[1]}
  fx 9 4 weekdays 2 2; s2=$S; dep2=${D[1]}
  fx 9 5 once 1 2; s3=$S; tie=${D[0]}
  riders 9 11 3
  r1=$(req "${R[0]}" "$(id 9 201)" "$dep1"); r2=$(req "${R[1]}" "$(id 9 202)" "$dep2"); r3=$(req "${R[2]}" "$(id 9 203)" "$tie")
  # Each day departs only when its case needs it, so earlier sweeps cannot reach it.
  q "select taw30_conc.depart_in('$dep1', -120)" >/dev/null
  sess_open own; sess_open job
  # Cancel first: the cancel stores the departure expiry; the sweep skips the locked row.
  sess_q own "$(as_user "$O") begin; select public.cancel_my_ride('$s1', 'all', null, 'change_of_plans')->>'series_status';" >/dev/null
  sess_fast job 'select public.expire_seat_requests();'; expect_eq 'sweep while cancel open' "$SESS_LAST" 0
  sess_q own 'commit;' >/dev/null
  # Sweep first: the cancel waits for the sweep's row lock and leaves the expiry alone.
  q "select taw30_conc.depart_in('$dep2', -120)" >/dev/null
  sess_q job 'begin; select public.expire_seat_requests();' >/dev/null; expect_eq 'sweep' "$SESS_LAST" 1
  sess_send own "select public.cancel_my_ride('$s2', 'all', null, 'change_of_plans')->>'series_status';"
  wait_until_waiting own job
  sess_q job 'commit;' >/dev/null
  sess_sync own; expect_eq 'cancel after sweep' "$SESS_LAST" cancelled
  expect_eq 'departed expiries' "$(q "select string_agg(taw30_conc.state(q.id) || ':' || (q.closed_at = r.departs_at), ' ' order by q.id)
    from public.seat_requests q join public.rides r on r.id = q.ride_id where q.id in ('$r1', '$r2')")" 'expired/departed:true expired/departed:true'
  # Tie fixture: the day was cancelled at its departure instant (owner write, past).
  q "select taw30_conc.depart_in('$tie', -120)" >/dev/null
  q "update public.rides set status = 'cancelled', cancelled_at = departs_at where id = '$tie'" >/dev/null
  expect_eq 'tie sweep' "$(q 'select public.expire_seat_requests()')" 1
  expect_eq 'tie state' "$(q "select taw30_conc.state(q.id) || ':' || q.closed_by_side || ':' || (q.closed_at = r.departs_at)
    from public.seat_requests q join public.rides r on r.id = q.ride_id where q.id = '$r3'")" 'expired/ride_cancelled:owner:true'
  common_end 9 "'$s1','$s2','$s3'" 'request_created=3,request_expired=3,ride_cancelled=2'
}

# Missing window weekdays of a series that are still to depart (what the job would add).
missing_days() {
  q "select count(*) from generate_series((now() at time zone 'Africa/Cairo')::date,
      (now() at time zone 'Africa/Cairo')::date + public.ride_window_days() - 1, interval '1 day') g(t),
      lateral (select t::date as d) x, public.ride_series s
    where s.id = '$1' and extract(dow from d) between 0 and 4 and d >= s.first_date
      and (d + s.departure_time) at time zone 'Africa/Cairo' > clock_timestamp() + interval '1 minute'
      and not exists (select 1 from public.rides r where r.series_id = s.id and r.ride_date = d)"
}
rides_of() { q "select count(*) from public.rides where series_id = '$1'"; }

scenario_10() {
  local s1 s2 s3 s4 d1 d3 n
  fx 10 3 weekdays 2 2 '06:00'; s1=$S; d1=${D[1]}
  fx 10 4 weekdays 2 2 '08:00'; s2=$S
  fx 10 5 weekdays 2 2 '10:00'; s3=$S; d3=${D[0]}
  fx 10 6 weekdays 2 2 '12:00'; s4=$S
  # Only S1 and S2 take part in the cancel-first cases; S3 and S4 are stopped
  # from the job's view until the job-first cases by being complete for now.
  sess_open own; sess_open job
  # Cancel first, chosen_days on S1.
  n=$(rides_of "$s1")
  sess_q own "$(as_user "$O") begin; select public.cancel_my_ride('$s1', 'chosen_days', array['$d1']::uuid[], 'car_not_available')->>'series_status';" >/dev/null
  sess_q job "begin;" >/dev/null
  sess_fast job "select public.extend_weekday_series() >= 0;"
  # Counted inside the job's open transaction: its own uncommitted inserts are visible there.
  expect_eq 'S1 days while held' "$(call job "select count(*) from public.rides where series_id = '$s1';")" "$n"
  sess_q job 'commit;' >/dev/null; sess_q own 'commit;' >/dev/null
  sess_q job 'select public.extend_weekday_series() >= 0;' >/dev/null
  [[ $(rides_of "$s1") -gt $n ]] || { echo '  S1: no missing day inserted after the chosen_days commit' >&2; return 1; }
  expect_eq 'chosen day stays cancelled and unique' "$(q "select count(*) || ':' || min(status) from public.rides where series_id = '$s1' and id = '$d1'")" '1:cancelled'
  expect_eq 'S1 nothing missing' "$(missing_days "$s1")" 0
  # Cancel first, all on S2 (its missing days were filled by the run above, so remove one first).
  q "delete from public.rides where series_id = '$s2' and id <> (select published_ride_id from public.ride_series where id = '$s2') and ride_date = (select max(ride_date) from public.rides where series_id = '$s2')" >/dev/null
  n=$(rides_of "$s2")
  sess_q own "begin; select public.cancel_my_ride('$s2', 'all', null, 'car_not_available')->>'series_status';" >/dev/null
  sess_fast job 'select public.extend_weekday_series() >= 0;'
  expect_eq 'S2 days while held' "$(rides_of "$s2")" "$n"
  sess_q own 'commit;' >/dev/null
  sess_q job 'select public.extend_weekday_series() >= 0;' >/dev/null
  expect_eq 'S2 days after all' "$(rides_of "$s2")" "$n"
  # Job first, chosen_days on S3: remove S3's later days so the job has work.
  q "delete from public.rides where series_id = '$s3' and ride_date > (select min(ride_date) from public.rides where series_id = '$s3')" >/dev/null
  q "delete from public.rides where series_id = '$s4' and ride_date > (select min(ride_date) from public.rides where series_id = '$s4')" >/dev/null
  sess_q job 'begin; select public.extend_weekday_series() > 0;' >/dev/null; expect_eq 'job inserted' "$SESS_LAST" t
  sess_send own "select public.cancel_my_ride('$s3', 'chosen_days', array['$d3']::uuid[], 'car_not_available')->>'series_status';"
  wait_until_waiting own job
  sess_q job 'commit;' >/dev/null
  sess_sync own; expect_eq 'chosen after job' "$SESS_LAST" active
  expect_eq 'S3 states' "$(q "select count(*) filter (where status = 'cancelled') || ':' || count(*) filter (where status = 'scheduled' and id <> '$d3') || ':' || (count(*) > 2) from public.rides where series_id = '$s3'")" \
    "1:$(($(rides_of "$s3") - 1)):true"
  # Job first, all on S4.
  q "delete from public.rides where series_id = '$s4' and ride_date > (select min(ride_date) from public.rides where series_id = '$s4')" >/dev/null
  sess_q job 'begin; select public.extend_weekday_series() > 0;' >/dev/null; expect_eq 'job inserted on S4' "$SESS_LAST" t
  sess_send own "select public.cancel_my_ride('$s4', 'all', null, 'car_not_available')->>'series_status';"
  wait_until_waiting own job
  sess_q job 'commit;' >/dev/null
  sess_sync own; expect_eq 'all after job' "$SESS_LAST" cancelled
  expect_eq 'S4 all cancelled' "$(q "select count(*) filter (where status = 'scheduled' and departs_at > now()) from public.rides where series_id = '$s4'")" 0
  common_end 10 "'$s1','$s2','$s3','$s4'" 'ride_cancelled=4'
}
