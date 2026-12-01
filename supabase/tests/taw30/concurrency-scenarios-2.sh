# shellcheck shell=bash
# TAW-30 spec 8.2 scenarios 11-20. Sourced by concurrency.sh (functions only).
# A failure that matches a concurrency mutation's named symptom prints
# SYMPTOM:<name> on stdout; concurrency-mutations.sh requires that line.

symptom() { echo "SYMPTOM:$1"; }
hold_account() { sess_q "$1" "$(as_owner_sql) begin; select 1 from public.accounts where user_id = '$2' for update;" >/dev/null; }

scenario_11() {
  local a b sa sb rb x out
  # (a) Owners A < B; B's series id < A's (series order is the reverse of account order).
  a=$(id 11 1); b=$(id 11 9)
  q "select taw30_conc.car_type('$(id 11 2)', 4), taw30_conc.user('$a', '$(id 11 2)'), taw30_conc.user('$b', '$(id 11 2)')" >/dev/null
  sb=$(id 11 3); sa=$(id 11 4)
  q "select taw30_conc.series('$sb', '$b', 'weekdays', '09:00', array['$(id 11 301)']::uuid[], array[taw30_conc.weekday(1)]),
            taw30_conc.series('$sa', '$a', 'weekdays', '11:00', array['$(id 11 401)']::uuid[], array[taw30_conc.weekday(1)])" >/dev/null
  rb=$(req "$b" "$(id 11 201)" "$(id 11 401)")
  sess_open x; sess_open job; sess_open own
  hold_account x "$b"
  if ! sess_fast job 'select public.extend_weekday_series() >= 0;'; then
    if sess_waiting job x; then symptom 11a-job-waits-on-blocker; fi
    return 1
  fi
  [[ $(rides_of "$sa") -gt 1 && $(rides_of "$sb") == 1 ]] || { echo '  (a) the job did not process only A' >&2; return 1; }
  sess_fast own "$(as_user "$a") select public.decide_request('$rb', 'accept')->>'result';"
  expect_eq '(a) decide while B is held' "$(sess_error)" try_again
  sess_q x 'commit;' >/dev/null
  q 'select public.extend_weekday_series()' >/dev/null
  [[ $(rides_of "$sb") -gt 1 ]] || { echo '  (a) B not processed after release' >&2; return 1; }
  expect_eq '(a) decide after release' "$(call own "select public.decide_request('$rb', 'accept')->>'result';")" accepted

  # (b) withdraw_request vs expire_seat_requests on the same request, both orders.
  local rw1 rw2 d1 d2
  fx 11 5 weekdays 2 2 '13:00' 1; d1=${D[0]}; d2=${D[1]}
  riders 11 11 2
  rw1=$(req "${R[0]}" "$(id 11 202)" "$d1"); rw2=$(req "${R[1]}" "$(id 11 203)" "$d2")
  q "select taw30_conc.depart_in('$d1', -60)" >/dev/null
  sess_q job 'begin; select public.expire_seat_requests();' >/dev/null
  sess_send own "$(as_user "${R[0]}") select public.withdraw_request('$rw1')->>'state';"
  wait_until_waiting own job
  sess_q job 'commit;' >/dev/null
  sess_sync own; expect_eq '(b) withdraw after sweep' "$(sess_error)" request_not_pending
  q "select taw30_conc.depart_in('$d2', 3)" >/dev/null
  sess_q own "$(as_user "${R[1]}") begin; select public.withdraw_request('$rw2')->>'state';" >/dev/null
  sleep 3.5
  sess_fast job 'select public.expire_seat_requests();'
  sess_q own 'commit;' >/dev/null
  expect_eq '(b) states' "$(st "$rw1") $(st "$rw2")" 'expired/departed withdrawn'

  # (c) cancel_my_ride expiring R's request vs request_seat by R on the same series.
  local sc rc
  fx 11 6 weekdays 3 3 '15:00' 1; sc=$S
  rc=$(req "${R[0]}" "$(id 11 204)" "${D[0]}")
  sess_q own "$(as_user "${R[0]}") begin; select public.request_seat('$(id 11 205)', '${D[1]}', 1, null, null)->>'state';" >/dev/null
  sess_send x "$(as_user "$O") select public.cancel_my_ride('$sc', 'all', null, 'change_of_plans')->>'series_status';"
  wait_until_waiting x own
  sess_q own 'commit;' >/dev/null
  sess_sync x; expect_eq '(c) cancel after request' "$SESS_LAST" cancelled
  expect_eq '(c) expired' "$(q "select count(*) from public.seat_requests where series_id = '$sc' and status = 'expired' and expired_cause = 'ride_cancelled'")" 2
  local sc2
  fx 11 7 weekdays 2 2 '17:00' 1; sc2=$S
  sess_q x "begin; select public.cancel_my_ride('$sc2', 'all', null, 'change_of_plans')->>'series_status';" >/dev/null
  sess_send own "select public.request_seat('$(id 11 206)', '${D[0]}', 1, null, null)->>'state';"
  wait_until_waiting own x
  sess_q x 'commit;' >/dev/null
  sess_sync own; expect_eq '(c) request after cancel' "$(sess_error)" ride_unavailable

  # (d) Share codes with a test-only random source (same first candidate per session).
  scenario_11d || return 1
  # (e) Three sessions: cancel holds S2 at a barrier; B's publish holds B's account; the job.
  scenario_11e || return 1
  [[ $(q 'select taw30_conc.invariant()') == t ]] || { echo '  seat invariant broken' >&2; return 1; }
}

RANDOM_DEF=''
# Test-only random source: extensions.gen_random_bytes is a C function owned by
# supabase_admin; only the replace and the restore run as that superuser (ruling R-11).
admin=(docker exec -i "$container" psql -X -q -A -t -v ON_ERROR_STOP=1 -U supabase_admin -d postgres)
install_draws() {
  RANDOM_DEF=$(q "select pg_get_functiondef('extensions.gen_random_bytes(integer)'::regprocedure)") || return 1
  [[ -n $RANDOM_DEF ]] || return 1
  "${admin[@]}" -c "create or replace function extensions.gen_random_bytes(integer) returns bytea language plpgsql volatile as \$r\$
       declare n int := coalesce(nullif(current_setting('taw30c.draw', true), ''), '0')::int
         + coalesce(nullif(current_setting('taw30c.step', true), ''), '1')::int;
       begin perform set_config('taw30c.draw', n::text, false);
         return decode(lpad(to_hex(abs(n) % 4096), \$1 * 2, '0'), 'hex'); end \$r\$" >/dev/null
}
restore_draws() {
  [[ -n $RANDOM_DEF ]] || return 0
  printf '%s;\n' "$RANDOM_DEF" | "${admin[@]}" >/dev/null || return 1
  [[ $(q "select l.lanname = 'c' and p.proowner = 'supabase_admin'::regrole from pg_proc p
      join pg_language l on l.oid = p.prolang
      where p.oid = 'extensions.gen_random_bytes(integer)'::regprocedure") == t ]] \
    || { echo '  gen_random_bytes not restored' >&2; return 1; }
  RANDOM_DEF=''
}

# The k-th last Cairo weekday inside the ride window (k = 1 is the last).
window_weekday() {
  q "select d from (select (now() at time zone 'Africa/Cairo')::date + n as d
     from generate_series(0, public.ride_window_days() - 1) n) x where extract(dow from d) between 0 and 4
     order by d desc offset $(($1 - 1)) limit 1"
}

scenario_11d() {
  local p1 p2 sj last2 last1
  p1=$(id 11 21); p2=$(id 11 22); sj=$(id 11 8)
  q "select taw30_conc.user('$p1', '$(id 11 2)'), taw30_conc.user('$p2', '$(id 11 2)')" >/dev/null
  last1=$(window_weekday 1); last2=$(window_weekday 2)
  # Series 8 (owner 1) has only the second-to-last window weekday: the job adds exactly one day.
  q "update public.ride_series set status = 'cancelled', cancelled_at = now() where owner_id = '$(id 11 1)' and status = 'active' and repeat = 'weekdays'" >/dev/null
  q "select taw30_conc.series('$sj', '$(id 11 1)', 'weekdays', '19:00', array['$(id 11 801)']::uuid[], array['$last2'::date])" >/dev/null
  # taw30_conc is owner-only: resolve the route before the authenticated publishes.
  local route; route=$(q 'select taw30_conc.route()')
  # Called from an || list, so errexit is off here: every status is checked explicitly.
  install_draws || { echo '  (d) random source not installed' >&2; restore_draws; return 1; }
  [[ $(q "select l.lanname from pg_proc p join pg_language l on l.oid = p.prolang
      where p.oid = 'extensions.gen_random_bytes(integer)'::regprocedure") == plpgsql ]] \
    || { echo '  (d) random source not active' >&2; restore_draws; return 1; }
  sess_open p; sess_open j2
  # The job and a publish by another owner draw the same first candidate (draw 1).
  sess_q j2 "$(as_owner_sql) set taw30c.draw = '0'; set taw30c.step = '1'; begin; select public.extend_weekday_series();" >/dev/null
  expect_eq '(d) job inserted one day' "$SESS_LAST" 1 || { restore_draws; return 1; }
  sess_fast p "$(as_user "$p1") set taw30c.draw = '0'; set taw30c.step = '1'; select (public.publish_ride('$(id 11 221)', '$route', 'b_to_a', '$last1', time '08:00', 0, 2, null, null, 'once'))->>'series_id' is not null;" \
    || { restore_draws; return 1; }
  expect_eq '(d) publish beside the job' "$SESS_LAST" t || { restore_draws; return 1; }
  sess_q j2 'commit;' >/dev/null
  # Two weekday publishes of two days each, candidates in opposite order (101, 102 vs 102, 101, 100).
  sess_q j2 "$(as_user "$p2") set taw30c.draw = '100'; set taw30c.step = '1'; begin;
    select (public.publish_ride('$(id 11 222)', '$route', 'b_to_a', '$last2', time '10:00', 0, 2, null, null, 'weekdays'))->>'series_id' is not null;" >/dev/null
  sess_fast p "set taw30c.draw = '103'; set taw30c.step = '-1';
    select (public.publish_ride('$(id 11 223)', '$route', 'b_to_a', '$last2', time '14:00', 0, 2, null, null, 'weekdays'))->>'series_id' is not null;" \
    || { restore_draws; return 1; }
  expect_eq '(d) opposite-order publish' "$SESS_LAST" t || { restore_draws; return 1; }
  sess_q j2 'commit;' >/dev/null
  restore_draws || { echo '  (d) random source not restored' >&2; return 1; }
  expect_eq '(d) codes distinct' "$(q 'select count(*) = count(distinct share_code) from public.rides')" t
}

scenario_11e() {
  local o1 o2 bb s1 s2 rq ctl
  o1=$(id 11 31); o2=$(id 11 32); bb=$(id 11 33)
  q "select taw30_conc.user('$o1', '$(id 11 2)'), taw30_conc.user('$o2', '$(id 11 2)'), taw30_conc.user('$bb', '$(id 11 2)')" >/dev/null
  s1=$(id 11 34); s2=$(id 11 35)
  q "select taw30_conc.series('$s1', '$o1', 'weekdays', '06:30', array['$(id 11 341)']::uuid[], array[taw30_conc.weekday(1)]),
            taw30_conc.series('$s2', '$o2', 'weekdays', '07:30', array['$(id 11 351)', '$(id 11 352)']::uuid[], array[taw30_conc.weekday(1), taw30_conc.weekday(2)])" >/dev/null
  rq=$(req "$bb" "$(id 11 207)" "$(id 11 351)")
  local route d4; route=$(q 'select taw30_conc.route()'); d4=$(q 'select taw30_conc.weekday(4)')
  install_barrier
  sess_open ctl; sess_open can; sess_open pub; sess_open jb
  sess_q ctl "select pg_advisory_lock(hashtext('taw30c-barrier'));" >/dev/null
  sess_send can "$(as_user "$o2") select public.cancel_my_ride('$s2', 'all', null, 'change_of_plans')->>'series_status';"
  wait_until_waiting can ctl
  sess_q pub "$(as_user "$bb") begin; select (public.publish_ride('$(id 11 224)', '$route', 'b_to_a', '$d4', time '12:00', 0, 2, null, null, 'once'))->>'series_id' is not null;" >/dev/null
  expect_eq '(e) publish holds B' "$SESS_LAST" t
  sess_fast jb "$(as_owner_sql) select public.extend_weekday_series() >= 0;" \
    || { sess_waiting jb can && symptom 11e-job-waits-on-series; return 1; }
  [[ $(rides_of "$s1") -gt 1 && $(rides_of "$s2") == 2 ]] || { echo '  (e) the job did not insert on S1 and skip S2' >&2; return 1; }
  sess_q ctl "select pg_advisory_unlock(hashtext('taw30c-barrier'));" >/dev/null
  if ! sess_sync can 1; then
    sess_waiting can pub && symptom 11e-cancel-waits-on-account
    return 1
  fi
  expect_eq '(e) cancel' "$SESS_LAST" cancelled
  # The publisher was still open, holding B's account, when the cancellation finished.
  expect_eq '(e) publisher still open' "$(q "select state from pg_stat_activity where application_name = 'taw30c_pub'")" 'idle in transaction'
  local probe_out
  if probe_out=$(q "select 1 from public.accounts where user_id = '$bb' for share nowait" 2>&1); then
    echo "  (e) B's account was not held by the publisher" >&2; return 1
  fi
  [[ $probe_out == *'could not obtain lock on row'* ]] || { echo "  (e) probe failed for another reason: $probe_out" >&2; return 2; }
  sess_q pub 'commit;' >/dev/null
  expect_eq '(e) expiry user' "$(q "select count(*) from public.pilot_events where request_id = '$rq' and event_type = 'request_expired' and user_id is null")" 1
  remove_barrier
}

scenario_12() {
  local r_acc r_wd r_cs own_ride sx out
  fx 12 3 weekdays 5 2; riders 12 11 3
  r_acc=$(req "${R[0]}" "$(id 12 201)" "${D[0]}")
  r_wd=$(req "${R[1]}" "$(id 12 202)" "${D[2]}")
  r_cs=$(req "${R[2]}" "$(id 12 203)" "${D[3]}"); accept_now "$O" "$r_cs" >/dev/null
  sess_open h; sess_open w
  cross() { # label day writer-sql expected
    q "select taw30_conc.depart_in('$2', 3)" >/dev/null
    sess_q h "$(as_owner_sql) begin; select 1 from public.ride_series where id = '$S' for no key update;" >/dev/null
    sess_send w "$3"
    wait_until_waiting w h || return 1
    sleep 3.5
    sess_q h 'commit;' >/dev/null
    sess_sync w; expect_eq "$1" "$(sess_error)" "$4"
  }
  cross decide "${D[0]}" "$(as_user "$O") select public.decide_request('$r_acc', 'accept');" request_not_pending || return 1
  cross request "${D[1]}" "$(as_user "${R[0]}") select public.request_seat('$(id 12 204)', '${D[1]}', 1, null, null);" ride_unavailable || return 1
  cross withdraw "${D[2]}" "$(as_user "${R[1]}") select public.withdraw_request('$r_wd');" request_not_pending || return 1
  cross cancel_my_seat "${D[3]}" "$(as_user "${R[2]}") select public.cancel_my_seat('$r_cs', 'change_of_plans');" request_not_cancellable || return 1
  cross cancel_my_ride "${D[4]}" "$(as_user "$O") select public.cancel_my_ride('$S', 'one_day', array['${D[4]}']::uuid[], 'change_of_plans');" invalid_days || return 1
  # The job waits at level 1 (the owner is its only candidate); the day departs meanwhile.
  local o2 sj m today
  o2=$(id 12 41); sj=$(id 12 42)
  q "select taw30_conc.user('$o2', '$(id 12 2)')" >/dev/null
  m=$(q "select to_char(date_trunc('minute', (clock_timestamp() + interval '20 seconds') at time zone 'Africa/Cairo') + interval '1 minute', 'HH24:MI')")
  today=$(q "select ((date_trunc('minute', (clock_timestamp() + interval '20 seconds') at time zone 'Africa/Cairo') + interval '1 minute'))::date")
  q "select taw30_conc.series('$sj', '$o2', 'weekdays', '$m', array['$(id 12 421)']::uuid[], array[taw30_conc.weekday(5)])" >/dev/null
  q "update public.ride_series set first_date = '$today' where id = '$sj'" >/dev/null
  q "update public.ride_series set status = 'cancelled', cancelled_at = now() where id = '$S'" >/dev/null
  hold_account h "$o2"
  sess_send w "$(as_owner_sql) select public.extend_weekday_series();"
  wait_until_waiting w h
  q "select pg_sleep_until(('$today'::date + '$m'::time) at time zone 'Africa/Cairo' + interval '1 second')" >/dev/null
  sess_q h 'commit;' >/dev/null
  sess_sync w 30
  expect_eq 'job: departed day not inserted' "$(q "select count(*) from public.rides where series_id = '$sj' and ride_date = '$today'")" 0
  [[ $(q 'select taw30_conc.invariant()') == t ]]
}

revoke_case() { # label caller-session call-sql rider revoke-first|call-first rider-position expected
  local label=$1 call_sql=$2 rider=$3 order=$4 pos=$5 expected=$6
  if [[ $order == revoke-first ]]; then
    sess_q rv "$(as_owner_sql) begin; update public.accounts set phone_verified = false where user_id = '$rider';" >/dev/null
    if [[ $pos == first ]]; then
      sess_send c "$call_sql"; wait_until_waiting c rv || return 1
      sess_q rv 'commit;' >/dev/null; sess_sync c
      expect_eq "$label" "$(sess_error)" "$expected" || return 1
    else
      sess_fast c "$call_sql" || return 1
      expect_eq "$label while open" "$(sess_error)" try_again || return 1
      sess_q rv 'commit;' >/dev/null
      sess_qe c "$call_sql" >/dev/null
      expect_eq "$label retry" "$(sess_error)" "$expected" || return 1
    fi
  else
    sess_qe c "begin; ${call_sql%;} is not null;" >/dev/null
    [[ -z $(sess_error) ]] || { echo "  $label: call failed: $(sess_error)" >&2; return 1; }
    sess_send rv "$(as_owner_sql) update public.accounts set phone_verified = false where user_id = '$rider';"
    wait_until_waiting rv c || return 1
    sess_q c 'commit;' >/dev/null; sess_sync rv
  fi
  q "update public.accounts set phone_verified = true where user_id = '$rider'" >/dev/null
}

scenario_13() {
  local lo hi r1 r2 r3 r4
  # Owner id 50; rider lo (id 10) sorts before it, rider hi (id 90) after it.
  fx 13 3 weekdays 4 3 '07:00' 50
  lo=$(id 13 10); hi=$(id 13 90)
  q "select taw30_conc.user('$lo'), taw30_conc.user('$hi')" >/dev/null
  sess_open rv; sess_open c
  sess_q c "$(as_user "$lo")" >/dev/null
  revoke_case 'request, rider first, revoke-first' "select public.request_seat('$(id 13 201)', '${D[0]}', 1, null, null);" "$lo" revoke-first first phone_unverified || return 1
  revoke_case 'request, rider first, call-first' "select public.request_seat('$(id 13 202)', '${D[0]}', 1, null, null);" "$lo" call-first first - || return 1
  sess_q c "$(as_user "$hi")" >/dev/null
  revoke_case 'request, rider second, revoke-first' "select public.request_seat('$(id 13 203)', '${D[1]}', 1, null, null);" "$hi" revoke-first second phone_unverified || return 1
  revoke_case 'request, rider second, call-first' "select public.request_seat('$(id 13 204)', '${D[1]}', 1, null, null);" "$hi" call-first second - || return 1
  r1=$(req "$lo" "$(id 13 205)" "${D[2]}"); r2=$(req "$lo" "$(id 13 206)" "${D[3]}")
  r3=$(req "$hi" "$(id 13 207)" "${D[2]}"); r4=$(req "$hi" "$(id 13 208)" "${D[3]}")
  sess_q c "$(as_user "$O")" >/dev/null
  revoke_case 'accept, rider first, revoke-first' "select public.decide_request('$r1', 'accept');" "$lo" revoke-first first requester_unavailable || return 1
  revoke_case 'accept, rider first, call-first' "select public.decide_request('$r2', 'accept');" "$lo" call-first first - || return 1
  revoke_case 'accept, rider second, revoke-first' "select public.decide_request('$r3', 'accept');" "$hi" revoke-first second requester_unavailable || return 1
  revoke_case 'accept, rider second, call-first' "select public.decide_request('$r4', 'accept');" "$hi" call-first second - || return 1
  expect_eq 'call-first outcomes' "$(q "select count(*) from public.seat_requests where series_id = '$S' and ((client_request_id in ('$(id 13 202)', '$(id 13 204)') and status = 'pending') or (id in ('$r2', '$r4') and status = 'accepted'))")" 4
  common_end 13 "'$S'" 'request_accepted=2,request_created=6'
}

scenario_14() {
  local s rides i n r_acc
  fx 14 3 weekdays 8 4; riders 14 11 3
  # (1) 19 requests in the window (closed, so the pending limit does not apply).
  q "insert into public.seat_requests(rider_id, client_request_id, series_id, ride_id, seats, status, created_at, closed_at, closed_by_side)
     select '${R[0]}', gen_random_uuid(), '$S', '${D[7]}', 1, 'withdrawn', now() - interval '1 hour', now() - interval '30 minutes', 'rider'
     from generate_series(1, 19)" >/dev/null
  sess_open a; sess_open b
  sess_q a "$(as_user "${R[0]}") begin; select public.request_seat('$(id 14 201)', '${D[0]}', 1, null, null)->>'state';" >/dev/null
  sess_send b "$(as_user "${R[0]}") select public.request_seat('$(id 14 202)', '${D[1]}', 1, null, null)->>'state';"
  wait_until_waiting b a; sess_q a 'commit;' >/dev/null; sess_sync b
  expect_eq 'rate limit' "$(sess_error)" rate_limited
  # (2) Four pending requests.
  for i in 0 1 2 3; do req "${R[1]}" "$(id 14 $((210 + i)))" "${D[$i]}" >/dev/null; done
  sess_q a "$(as_user "${R[1]}") begin; select public.request_seat('$(id 14 214)', '${D[4]}', 1, null, null)->>'state';" >/dev/null
  sess_send b "$(as_user "${R[1]}") select public.request_seat('$(id 14 215)', '${D[5]}', 1, null, null)->>'state';"
  wait_until_waiting b a; sess_q a 'commit;' >/dev/null; sess_sync b
  expect_eq 'pending limit' "$(sess_error)" too_many_pending
  # (3) F107: four pending and one accepted seat on another series; the seat is
  # cancelled while a send is paused after its v_now.
  local s2 d2
  s2=$S; fx 14 4 once 1 2 '18:00'; d2=${D[0]}; S=$s2
  for i in 0 1 2 3; do req "${R[2]}" "$(id 14 $((220 + i)))" "$(q "select id from public.rides where series_id = '$s2' order by ride_date offset $i limit 1")" >/dev/null; done
  r_acc=$(req "${R[2]}" "$(id 14 224)" "$d2"); accept_now "$O" "$r_acc" >/dev/null
  install_pause
  sess_open ctl
  sess_q ctl "select pg_advisory_lock(hashtext('taw30-test-pause'));" >/dev/null
  sess_send a "$(as_user "${R[2]}") select public.request_seat('$(id 14 225)', '$(q "select id from public.rides where series_id = '$s2' order by ride_date offset 4 limit 1")', 1, null, null)->>'state';"
  wait_until_waiting a ctl
  sess_q b "$(as_user "${R[2]}") select public.cancel_my_seat('$r_acc', 'change_of_plans')->>'state';" >/dev/null
  expect_eq 'seat cancelled during the pause' "$SESS_LAST" cancelled
  sess_q ctl "select pg_advisory_unlock(hashtext('taw30-test-pause'));" >/dev/null
  sess_sync a
  if [[ $(sess_error) == too_many_pending ]]; then symptom 14-too-many-pending; return 1; fi
  expect_eq 'paused send' "$SESS_LAST" pending
  restore_pause
  common_end 14 "'$s2','$(id 14 4)'" 'request_accepted=1,request_created=12,seat_cancelled=1'
}

# probe_rows SESSION "table:id:strength ..." -- each row must exist; for key share nowait
# succeeds and for update nowait fails 55P03 (spec 8.2 item 15). The strength tag pins
# the exact lock of 8.1: s (for share): for share nowait succeeds and for no key update
# nowait fails; n (for no key update): for share nowait fails.
probe_one() { # session table key lock -> 0 granted, 1 refused (55P03); harness error otherwise
  # Locking clauses cannot be combined with aggregates: select a literal per row.
  sess_qe "$1" "begin; select 'row' from public.$2 where $(key_of "$2") = '$3' for $4 nowait; rollback;" >/dev/null || return 2
  if [[ -z $(sess_error) ]]; then
    [[ $(printf '%s\n' "$SESS_LAST" | grep -cx 'row') == 1 ]] || { echo "  probe: no $2 row $3" >&2; return 2; }
    return 0
  fi
  [[ $(sess_error) == could\ not\ obtain\ lock\ on\ row* ]] && return 1
  echo "  probe on $2: $(sess_error)" >&2; return 2
}
probe_rows() {
  local p=$1 item t k rest strength rc
  for item in $2; do
    t=${item%%:*}; rest=${item#*:}; k=${rest%%:*}; strength=${rest#*:}; [[ $strength == "$rest" ]] && strength=''
    if probe_one "$p" "$t" "$k" 'key share'; then :; else rc=$?; ((rc == 1)) && echo "  for key share on $t blocked" >&2; return "$rc"; fi
    if probe_one "$p" "$t" "$k" update; then echo "  for update on $t was not refused (55P03)" >&2; return 1; else rc=$?; ((rc == 1)) || return "$rc"; fi
    case $strength in
      s) if probe_one "$p" "$t" "$k" share; then :; else rc=$?; ((rc == 1)) && echo "  for share on $t refused: the lock is stronger than for share" >&2; return "$rc"; fi
         if probe_one "$p" "$t" "$k" 'no key update'; then echo "  for no key update on $t granted: the row is not share-locked" >&2; return 1; else rc=$?; ((rc == 1)) || return "$rc"; fi ;;
      n) if probe_one "$p" "$t" "$k" share; then echo "  for share on $t granted: the lock is weaker than for no key update" >&2; return 1; else rc=$?; ((rc == 1)) || return "$rc"; fi ;;
    esac
  done
}
key_of() { case $1 in accounts|verification_items|vehicles) echo user_id ;; *) echo id ;; esac; }
probe_accounts_share() {
  local p=$1 u
  for u in $2; do probe_rows "$p" "accounts:$u:s" || return $?; done
}

scenario_15() {
  local r1 r2 r3 t
  fx 15 3 weekdays 4 2; riders 15 11 1; t=$T
  r1=$(req "${R[0]}" "$(id 15 201)" "${D[0]}"); r2=$(req "${R[0]}" "$(id 15 202)" "${D[1]}"); accept_now "$O" "$r2" >/dev/null
  r3=$(req "${R[0]}" "$(id 15 203)" "${D[2]}")
  sess_open w; sess_open p
  sess_q p "$(as_owner_sql)" >/dev/null
  run_probe() { # label sql rows accounts
    sess_qe w "begin; $2" >/dev/null
    [[ -z $(sess_error) ]] || { echo "  $1 failed: $(sess_error)" >&2; return 1; }
    probe_rows p "$3" && probe_accounts_share p "$4"
    local rc=$?; sess_q w 'rollback;' >/dev/null; return $rc
  }
  sess_q w "$(as_user "${R[0]}")" >/dev/null
  local h2; h2=$(q "select id from public.seat_holds where request_id = '$r2'")
  run_probe request_seat "select public.request_seat('$(id 15 204)', '${D[3]}', 1, null, null);" "accounts:${R[0]}:s accounts:$O:s verification_items:$O:s vehicles:$O:s car_types:$t:s ride_series:$S:s" "${R[0]} $O" || return 1
  # Spec 5.2 step 3: the send locks the caller's own open requests on the ride (a replay
  # of r1's key reaches that step and returns r1).
  run_probe request_seat_own "select public.request_seat('$(id 15 201)', '${D[0]}', 1, null, null);" "seat_requests:$r1:n" "${R[0]}" || return 1
  run_probe withdraw "select public.withdraw_request('$r1');" "accounts:${R[0]}:s ride_series:$S:s seat_requests:$r1:n" "${R[0]}" || return 1
  run_probe cancel_my_seat "select public.cancel_my_seat('$r2', 'change_of_plans');" "accounts:${R[0]}:s ride_series:$S:n rides:${D[1]}:n seat_requests:$r2:n seat_holds:$h2:n" "${R[0]}" || return 1
  sess_q w "$(as_user "$O")" >/dev/null
  run_probe decide "select public.decide_request('$r3', 'accept');" "accounts:$O:s accounts:${R[0]}:s verification_items:$O:s vehicles:$O:s car_types:$t:s ride_series:$S:n rides:${D[2]}:n seat_requests:$r3:n" "$O ${R[0]}" || return 1
  run_probe cancel_my_ride "select public.cancel_my_ride('$S', 'one_day', array['${D[3]}']::uuid[], 'change_of_plans');" "accounts:$O:s ride_series:$S:n rides:${D[3]}:n" "$O" || return 1
  # The job's account and level-2 locks (its series lock ends with the run's commit).
  q "delete from public.rides where series_id = '$S' and ride_date > taw30_conc.weekday(4)" >/dev/null
  sess_q w "$(as_owner_sql)" >/dev/null
  run_probe job "select public.extend_weekday_series();" "accounts:$O:s verification_items:$O:s vehicles:$O:s car_types:$t:s ride_series:$S:n" "$O" || return 1
}

scenario_16() {
  local r out
  fx 16 3 weekdays 1 2; riders 16 11 2
  r=$(req "${R[0]}" "$(id 16 201)" "${D[0]}")
  sess_open h; sess_open b
  sess_q h "$(as_owner_sql) begin; select 1 from public.seat_requests where id = '$r' for update; select 1 from public.ride_series where id = '$S' for update;" >/dev/null
  sess_q b "$(as_user "${R[1]}") set statement_timeout = '1s';" >/dev/null
  sess_fast b "select public.withdraw_request('$r');"; expect_eq 'withdraw by another rider' "$(sess_error)" request_not_found
  sess_fast b "select public.cancel_my_seat('$r', 'change_of_plans');"; expect_eq 'cancel by another rider' "$(sess_error)" request_not_found
  sess_fast b "select public.decide_request('$r', 'accept');"; expect_eq 'decide by a non-owner' "$(sess_error)" request_not_found
  sess_q h 'commit;' >/dev/null
  common_end 16 "'$S'" 'request_created=1'
}

scenario_17() {
  local r out1 out2
  fx 17 3 weekdays 2 2; riders 17 11 1
  r=$(req "${R[0]}" "$(id 17 201)" "${D[0]}")
  q "create or replace function taw30_conc.twice_request(p uuid) returns jsonb language plpgsql stable as \$w\$
       declare a jsonb; b jsonb; begin a := public.get_seat_request(p); perform pg_advisory_xact_lock_shared(hashtext('taw30c-17')); b := public.get_seat_request(p);
       return jsonb_build_object('same', a = b, 'state', a->>'state'); end \$w\$;
     create or replace function taw30_conc.twice_list(p uuid) returns jsonb language plpgsql stable as \$w\$
       declare a jsonb; b jsonb; begin a := public.list_ride_requests(p); perform pg_advisory_xact_lock_shared(hashtext('taw30c-17')); b := public.list_ride_requests(p);
       return jsonb_build_object('same', a = b, 'state', a->>'day_state'); end \$w\$;
     grant usage on schema taw30_conc to authenticated;
     grant execute on function taw30_conc.twice_request(uuid), taw30_conc.twice_list(uuid) to authenticated;" >/dev/null
  sess_open rd; sess_open own; sess_open ctl
  # Barrier (spec 8.2 item 17): ctl holds the advisory lock the reader takes between its reads.
  sess_q ctl "select pg_advisory_lock(hashtext('taw30c-17'));" >/dev/null
  sess_send rd "$(as_user "${R[0]}") select taw30_conc.twice_request('$r')::text;"
  wait_until_waiting rd ctl
  sess_q own "$(as_user "$O") select public.cancel_my_ride('$S', 'one_day', array['${D[0]}']::uuid[], 'change_of_plans')->>'series_status';" >/dev/null
  sess_waiting rd ctl || { echo '  the reader left the barrier before the cancellation committed' >&2; return 1; }
  sess_q ctl "select pg_advisory_unlock(hashtext('taw30c-17'));" >/dev/null
  sess_sync rd; expect_eq 'one snapshot (request view)' "$(q "select ('$SESS_LAST'::jsonb)->>'same' || ':' || (('$SESS_LAST'::jsonb)->>'state')")" true:pending
  expect_eq 'new call' "$(call rd "select public.get_seat_request('$r')->>'state';")" expired
  sess_q ctl "select pg_advisory_lock(hashtext('taw30c-17'));" >/dev/null
  sess_send rd "$(as_user "$O") select taw30_conc.twice_list('${D[1]}')::text;"
  wait_until_waiting rd ctl
  sess_q own "select public.cancel_my_ride('$S', 'one_day', array['${D[1]}']::uuid[], 'change_of_plans')->>'series_status';" >/dev/null
  sess_waiting rd ctl || { echo '  the reader left the barrier before the cancellation committed' >&2; return 1; }
  sess_q ctl "select pg_advisory_unlock(hashtext('taw30c-17'));" >/dev/null
  sess_sync rd; expect_eq 'one snapshot (list)' "$(q "select ('$SESS_LAST'::jsonb)->>'same' || ':' || (('$SESS_LAST'::jsonb)->>'state')")" true:available
  expect_eq 'new list call' "$(call rd "select public.list_ride_requests('${D[1]}')->>'day_state';")" cancelled
  common_end 17 "'$S'" 'request_created=1,request_expired=1,ride_cancelled=2'
}

scenario_18() {
  local r1 r2
  fx 18 3 weekdays 2 2; riders 18 11 2
  r1=$(req "${R[0]}" "$(id 18 201)" "${D[0]}"); r2=$(req "${R[1]}" "$(id 18 202)" "${D[1]}")
  sess_open a; sess_open b
  sess_q a "$(as_user "$O") begin; select public.cancel_my_ride('$S', 'one_day', array['${D[0]}']::uuid[], 'change_of_plans')->>'series_status';" >/dev/null
  sess_send b "$(as_user "$O") select public.decide_request('$r1', 'accept');"
  wait_until_waiting b a; sess_q a 'commit;' >/dev/null; sess_sync b
  expect_eq 'accept after the day cancel' "$(sess_error)" request_not_pending
  sess_q a "$(as_owner_sql) begin; select 1 from public.ride_series where id = '$S' for no key update;" >/dev/null
  sess_fast b "begin isolation level repeatable read; select public.decide_request('$r2', 'accept');"
  expect_eq 'repeatable read' "$(sess_error)" unsupported_isolation
  sess_q b 'rollback;' >/dev/null; sess_q a 'commit;' >/dev/null
  expect_eq 'r2 untouched' "$(st "$r2")" pending
  common_end 18 "'$S'" 'request_created=2,request_expired=1,ride_cancelled=1'
}

scenario_19() {
  fx 19 3 weekdays 2 2; riders 19 11 1
  sess_open a; sess_open b
  sess_q a "$(as_user "$O") begin; select public.cancel_my_ride('$S', 'one_day', array['${D[0]}']::uuid[], 'change_of_plans')->>'series_status';" >/dev/null
  sess_send b "$(as_user "${R[0]}") select public.request_seat('$(id 19 201)', '${D[0]}', 1, null, null);"
  wait_until_waiting b a; sess_q a 'commit;' >/dev/null; sess_sync b
  expect_eq 'request after the day cancel' "$(sess_error)" ride_unavailable
  expect_eq 'series stays active' "$(q "select status from public.ride_series where id = '$S'")" active
  expect_eq 'no request' "$(q "select count(*) from public.seat_requests where series_id = '$S'")" 0
  common_end 19 "'$S'" 'ride_cancelled=1'
}

scenario_20() {
  local r closed s2
  fx 20 3 weekdays 1 2; riders 20 11 1
  r=$(req "${R[0]}" "$(id 20 201)" "${D[0]}"); accept_now "$O" "$r" >/dev/null
  sess_open a; sess_open b
  sess_q a "$(as_user "${R[0]}") begin; select public.cancel_my_seat('$r', 'change_of_plans')->>'state';" >/dev/null
  sess_send b "$(as_user "${R[0]}") select public.cancel_my_seat('$r', 'change_of_plans');"
  wait_until_waiting b a; sess_q a 'commit;' >/dev/null
  closed=$(q "select closed_at from public.seat_requests where id = '$r'")
  sess_sync b; expect_eq 'second seat cancel' "$(sess_error)" request_not_cancellable
  expect_eq 'closing time unchanged' "$(q "select closed_at from public.seat_requests where id = '$r'")" "$closed"
  expect_eq 'one rider cancellation' "$(q "select count(*) from public.cancellations where request_id = '$r'")" 1
  # Two stops of a weekdays series with zero future days.
  s2=$(id 20 4)
  q "select taw30_conc.series('$s2', '$O', 'weekdays', '11:00', array['$(id 20 401)']::uuid[], array[taw30_conc.weekday(1)])" >/dev/null
  q "select taw30_conc.depart_in('$(id 20 401)', -3600)" >/dev/null
  sess_q a "$(as_user "$O") begin; select public.cancel_my_ride('$s2', 'all', null, 'not_enough_riders')->>'series_status';" >/dev/null
  sess_send b "$(as_user "$O") select public.cancel_my_ride('$s2', 'all', null, 'not_enough_riders');"
  wait_until_waiting b a; sess_q a 'commit;' >/dev/null
  closed=$(q "select cancelled_at from public.ride_series where id = '$s2'")
  sess_sync b; expect_eq 'second stop' "$(sess_error)" series_not_active
  expect_eq 'stop time unchanged' "$(q "select cancelled_at from public.ride_series where id = '$s2'")" "$closed"
  expect_eq 'one zero-day row' "$(q "select count(*) || ':' || count(*) filter (where ride_id is null) from public.cancellations where series_id = '$s2'")" '1:1'
  common_end 20 "'$S','$s2'" 'request_accepted=1,request_created=1,ride_cancelled=1,seat_cancelled=1'
}
