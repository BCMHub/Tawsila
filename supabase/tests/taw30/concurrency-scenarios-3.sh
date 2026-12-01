# shellcheck shell=bash
# TAW-30 spec 8.2 scenarios 21-31. Sourced by concurrency.sh (functions only).

lock_timeout_error() { [[ $(sess_error) == 'canceling statement due to lock timeout' ]]; }
revision_of() { q "select revision from public.verification_items where user_id = '$1' and kind = 'car_owner'"; }
# A complete_profile call repeating the user's current values (locks the account for update; P-F23).
same_profile() {
  printf "select public.complete_profile(p.first_name, p.last_name, p.community_id, p.role, true,
    (select version from public.legal_documents where kind = 'terms' and is_current),
    (select version from public.legal_documents where kind = 'privacy' and is_current))
    from public.profiles p where p.user_id = '%s';" "$1"
}
profile_unchanged() { q "select md5(p::text) || ':' || a.profile_completed_at from public.profiles p join public.accounts a using (user_id) where user_id = '$1'"; }

scenario_21() {
  local r proj status
  fx 21 3 once 1 2; riders 21 11 2
  r=$(req "${R[0]}" "$(id 21 201)" "${D[0]}" 2)
  sess_open rd; sess_open own
  proj=$(call rd "$(as_user "${R[1]}") select (public.get_ride('${D[0]}', 'list'))->>'seats_left';")
  sess_q own "$(as_user "$O") select public.decide_request('$r', 'accept')->>'result';" >/dev/null
  status=$(call rd "select concat_ws(' ', s->>'seats_left', s->>'day_state', s->>'can_request') from public.get_my_ride_status('${D[0]}') s;")
  expect_eq 'projection read before the accept' "$proj" 2
  expect_eq 'status after the accept' "$status" '0 full ride_unavailable'
  common_end 21 "'$S'" 'request_accepted=1,request_created=1,ride_viewed=1'
}

scenario_22() {
  local o t s rev r o2 t2 s2 rq
  # Owner o's car is under review (not offerable).
  o=$(id 22 1); t=$(id 22 2); s=$(id 22 3)
  q "select taw30_conc.car_type('$t', 4), taw30_conc.user('$o', '$t', true, false)" >/dev/null
  q "select taw30_conc.series('$s', '$o', 'weekdays', '07:00',
       array['$(id 22 301)', '$(id 22 302)', '$(id 22 303)']::uuid[],
       array[taw30_conc.weekday(1), taw30_conc.weekday(2), taw30_conc.weekday(3)])" >/dev/null
  riders 22 11 1
  sess_open s1; sess_open s2; sess_open s3
  # (a) Approval open in session 1; the send meets the locked item and refuses at once.
  rev=$(revision_of "$o")
  q "select taw30_conc.depart_in('$(id 22 301)', 3)" >/dev/null
  sess_q s1 "$(as_owner_sql) begin; select public.review_item('$o', 'car_owner', $rev, 'approved', null);" >/dev/null
  sess_fast s2 "$(as_user "${R[0]}") select public.request_seat('$(id 22 201)', '$(id 22 301)', 1, null, null);"
  expect_eq '(a) send during the approval' "$(sess_error)" try_again
  sleep 3.5; sess_q s1 'commit;' >/dev/null
  want_error s2 "select public.request_seat('$(id 22 201)', '$(id 22 301)', 1, null, null);" '(a) retry after departure' ride_unavailable
  # (b) Session 1 holds the series; the send holds levels 1-2 and waits at level 3.
  q "select taw30_conc.depart_in('$(id 22 302)', 3)" >/dev/null
  sess_q s1 "begin; select 1 from public.ride_series where id = '$s' for no key update;" >/dev/null
  sess_send s2 "select public.request_seat('$(id 22 202)', '$(id 22 302)', 1, null, null);"
  wait_until_waiting s2 s1
  sess_qe s3 "$(as_owner_sql) set lock_timeout = '200ms'; select public.review_item('$o', 'car_owner', $(revision_of "$o"), 'rejected', null);" >/dev/null
  lock_timeout_error || { echo "  (b) review_item did not block: [$(sess_error)]" >&2; return 1; }
  sess_qe s3 "update public.accounts set phone_verified = false where user_id = '$o';" >/dev/null
  lock_timeout_error || { echo "  (b) phone update did not block: [$(sess_error)]" >&2; return 1; }
  sess_q s3 "set lock_timeout = 0;" >/dev/null
  sleep 3.5; sess_q s1 'commit;' >/dev/null
  sess_sync s2; expect_eq '(b) send after departure' "$(sess_error)" ride_unavailable
  # (c) Approval committed before the call, ride in the future: a pending request.
  expect_eq '(c) send' "$(call s2 "select public.request_seat('$(id 22 203)', '$(id 22 303)', 1, null, null)->>'state';")" pending
  # (d) Capacity: 5 seats on a 4-passenger type (not offerable).
  o2=$(id 22 41); t2=$(id 22 42); s2=$(id 22 43)
  q "select taw30_conc.car_type('$t2', 4), taw30_conc.user('$o2', '$t2')" >/dev/null
  q "select taw30_conc.series('$s2', '$o2', 'weekdays', '09:00',
       array['$(id 22 431)', '$(id 22 432)', '$(id 22 433)', '$(id 22 434)']::uuid[],
       array[taw30_conc.weekday(1), taw30_conc.weekday(2), taw30_conc.weekday(3), taw30_conc.weekday(4)], 5)" >/dev/null
  q "select taw30_conc.depart_in('$(id 22 431)', 3)" >/dev/null
  sess_q s1 "$(as_service) begin; update public.car_types set passenger_seats = 5 where id = '$t2';" >/dev/null
  sess_fast s2 "select public.request_seat('$(id 22 204)', '$(id 22 431)', 1, null, null);"
  expect_eq '(d) send during the capacity change' "$(sess_error)" try_again
  sleep 3.5; sess_q s1 'commit;' >/dev/null
  want_error s2 "select public.request_seat('$(id 22 204)', '$(id 22 431)', 1, null, null);" '(d) retry after departure' ride_unavailable
  q "update public.car_types set passenger_seats = 4 where id = '$t2'" >/dev/null
  sess_q s1 "$(as_owner_sql) begin; select 1 from public.ride_series where id = '$s2' for no key update;" >/dev/null
  sess_send s2 "select public.request_seat('$(id 22 205)', '$(id 22 432)', 1, null, null);"
  wait_until_waiting s2 s1
  sess_qe s3 "$(as_service) set lock_timeout = '200ms'; update public.car_types set passenger_seats = 6 where id = '$t2';" >/dev/null
  lock_timeout_error || { echo "  (d) capacity update did not block: [$(sess_error)]" >&2; return 1; }
  sess_q s3 "set lock_timeout = 0;" >/dev/null
  sess_q s1 'commit;' >/dev/null
  sess_sync s2; expect_eq '(d) send on the committed capacity' "$(sess_error)" ride_unavailable
  # The same race for accept: a request made while offerable, then capacity back to 4.
  q "update public.car_types set passenger_seats = 5 where id = '$t2'" >/dev/null
  rq=$(req "${R[0]}" "$(id 22 206)" "$(id 22 433)")
  q "update public.car_types set passenger_seats = 4 where id = '$t2'; select taw30_conc.depart_in('$(id 22 433)', 3);" >/dev/null
  sess_q s1 "$(as_service) begin; update public.car_types set passenger_seats = 5 where id = '$t2';" >/dev/null
  sess_fast s3 "$(as_user "$o2") select public.decide_request('$rq', 'accept');"
  expect_eq '(d) accept during the capacity change' "$(sess_error)" try_again
  sleep 3.5; sess_q s1 'commit;' >/dev/null
  want_error s3 "select public.decide_request('$rq', 'accept');" '(d) accept after departure' request_not_pending
  # While accept holds its level-2 locks (waiting at level 3), a capacity update blocks.
  local rq2; rq2=$(req "${R[0]}" "$(id 22 207)" "$(id 22 434)")
  sess_q s1 "$(as_owner_sql) begin; select 1 from public.ride_series where id = '$s2' for no key update;" >/dev/null
  sess_send s3 "select public.decide_request('$rq2', 'accept')->>'result';"
  wait_until_waiting s3 s1
  sess_qe s2 "$(as_service) set lock_timeout = '200ms'; update public.car_types set passenger_seats = 6 where id = '$t2';" >/dev/null
  lock_timeout_error || { echo "  (d) capacity update did not block the held accept: [$(sess_error)]" >&2; return 1; }
  sess_q s2 "set lock_timeout = 0;" >/dev/null
  sess_q s1 'commit;' >/dev/null
  sess_sync s3; expect_eq '(d) accept on the committed capacity' "$SESS_LAST" accepted
  # The job: the type row held for update; the series is skipped, then decided on the committed capacity.
  q "update public.car_types set passenger_seats = 4 where id = '$t2';
     update public.ride_series set status = 'cancelled', cancelled_at = now() where id = '$s';
     delete from public.rides where series_id = '$s2' and ride_date > taw30_conc.weekday(1) and status = 'scheduled'
       and not exists (select 1 from public.seat_requests q where q.ride_id = rides.id);" >/dev/null
  local before
  before=$(rides_of "$s2")
  sess_q s1 "$(as_service) begin; update public.car_types set passenger_seats = 5 where id = '$t2';" >/dev/null
  sess_fast s3 "$(as_owner_sql) select public.extend_weekday_series() >= 0;"
  expect_eq '(d) job while the type is held' "$(rides_of "$s2")" "$before"
  sess_q s1 'commit;' >/dev/null
  q 'select public.extend_weekday_series()' >/dev/null
  [[ $(rides_of "$s2") -gt $before ]] || { echo '  (d) the next run did not insert on the committed capacity' >&2; return 1; }
  [[ $(q 'select taw30_conc.invariant()') == t ]]
}

# One interleaving of scenario 23's chain. $1: release T2 before T3 commits (1) or after (0).
chain_23() {
  local early=$1 o tA rr s rq tb
  o=$(id 23 $((10 + early * 10))); tA=$(id 23 $((11 + early * 10))); rr=$(id 23 $((12 + early * 10)))
  s=$(id 23 $((13 + early * 10))); tb=$(id 23 $((14 + early * 10)))
  q "select taw30_conc.car_type('$tA', 4), taw30_conc.car_type('$tb', 4), taw30_conc.user('$o', '$tA'), taw30_conc.user('$rr')" >/dev/null
  q "select taw30_conc.series('$s', '$o', 'weekdays', '07:00', array['$(id 23 $((300 + early * 10 + 1)))', '$(id 23 $((300 + early * 10 + 2)))']::uuid[],
       array[taw30_conc.weekday(1), taw30_conc.weekday(2)])" >/dev/null
  rq=$(req "$rr" "$(id 23 $((200 + early)))" "$(id 23 $((300 + early * 10 + 1)))")
  q "select taw30_conc.call('$rr', 'select jsonb_build_object(''done'', true) from (select public.set_role(''car_owner'')) x')" >/dev/null
  install_barrier
  sess_open "ctl$early"; sess_open "t2$early"; sess_open "t3$early"; sess_open "t4$early"; sess_open "t1$early"
  sess_q "ctl$early" "select pg_advisory_lock(hashtext('taw30c-barrier'));" >/dev/null
  sess_send "t2$early" "$(as_user "$o") select public.cancel_my_ride('$s', 'one_day', array['$(id 23 $((300 + early * 10 + 1)))']::uuid[], 'car_not_available')->>'series_status';"
  wait_until_waiting "t2$early" "ctl$early"
  sess_q "t4$early" "$(as_service) begin; update public.car_types set name = name where id = '$tb';" >/dev/null
  sess_send "t3$early" "$(as_user "$rr") begin; select public.submit_car(gen_random_uuid(), null, 'Chain brand', null, 'Chain model', '$tb', 2020, 'ب77$early') is not null;"
  wait_until_waiting "t3$early" "t4$early"
  sess_q "t1$early" "$(as_owner_sql) begin;" >/dev/null
  sess_fast "t1$early" 'select public.extend_weekday_series() >= 0;' \
    || { sess_waiting "t1$early" "t2$early" && symptom 23-job-waits-on-series; return 1; }
  # Read inside the job's open transaction (its inserts are not committed yet).
  expect_eq 'S skipped while held' "$(call "t1$early" "select count(*) from public.rides where series_id = '$s';")" 2 || return 1
  sess_send "t4$early" "update public.car_types set name = name where id = '$tA';"
  wait_until_waiting "t4$early" "t1$early"
  sess_q "t1$early" 'commit;' >/dev/null
  sess_sync "t4$early"; sess_q "t4$early" 'commit;' >/dev/null
  sess_sync "t3$early"
  if ((early == 0)); then sess_q "t3$early" 'commit;' >/dev/null; fi
  sess_q "ctl$early" "select pg_advisory_unlock(hashtext('taw30c-barrier'));" >/dev/null
  if ! sess_sync "t2$early" 1; then
    sess_waiting "t2$early" "t3$early" && symptom 23-cancel-waits-on-account
    return 1
  fi
  expect_eq 'cancel' "$SESS_LAST" active || return 1
  if ((early == 1)); then sess_q "t3$early" 'commit;' >/dev/null; fi
  expect_eq 'expiry with a null user' "$(q "select count(*) from public.pilot_events where request_id = '$rq' and event_type = 'request_expired' and user_id is null")" 1 || return 1
  remove_barrier
  q 'select public.extend_weekday_series()' >/dev/null
  [[ $(rides_of "$s") -gt 2 ]] || { echo '  a later run did not insert the active series days' >&2; return 1; }
  if grep -q 'deadlock detected' "$tmp_dir"/*"$early".out; then echo '  40P01 observed' >&2; return 1; fi
}

scenario_23() {
  chain_23 0 || return 1
  chain_23 1 || return 1
  # Multi-row catalogue update vs the job: types A < B; the job skips exactly B's series.
  local ta tb oa ob sa sb n_b
  ta=$(id 23 40); tb=$(id 23 41); oa=$(id 23 42); ob=$(id 23 43); sa=$(id 23 44); sb=$(id 23 45)
  q "select taw30_conc.car_type('$ta', 4), taw30_conc.car_type('$tb', 4), taw30_conc.user('$oa', '$ta'), taw30_conc.user('$ob', '$tb');
     select taw30_conc.series('$sa', '$oa', 'weekdays', '13:00', array['$(id 23 441)']::uuid[], array[taw30_conc.weekday(1)]),
            taw30_conc.series('$sb', '$ob', 'weekdays', '15:00', array['$(id 23 451)']::uuid[], array[taw30_conc.weekday(1)]);" >/dev/null
  sess_open c1; sess_open c2
  sess_q c1 "$(as_service) begin; update public.car_types set name = name where id = '$tb';" >/dev/null
  sess_q c2 "$(as_owner_sql) begin;" >/dev/null
  sess_fast c2 'select public.extend_weekday_series() >= 0;' || { symptom 23-catalogue-wait; return 1; }
  # Counted inside the job's open transaction (its inserts are not committed yet).
  n_b=$(call c2 "select count(*) from public.rides where series_id = '$sb';")
  [[ $(call c2 "select count(*) from public.rides where series_id = '$sa';") -gt 1 && $n_b == 1 ]] || { echo '  catalogue: the job did not skip exactly B' >&2; return 1; }
  sess_send c1 "update public.car_types set name = name where id = '$ta';"
  wait_until_waiting c1 c2
  sess_q c2 'commit;' >/dev/null; sess_sync c1; sess_q c1 'commit;' >/dev/null
  q 'select public.extend_weekday_series()' >/dev/null
  [[ $(rides_of "$sb") -gt 1 ]] || { echo '  catalogue: a later run did not insert B' >&2; return 1; }
  # The other interleaving: the job holds both types first; session 1 waits for it.
  q "delete from public.rides where series_id in ('$sa', '$sb') and id not in ('$(id 23 441)', '$(id 23 451)')" >/dev/null
  sess_q c2 'begin;' >/dev/null
  sess_fast c2 'select public.extend_weekday_series() >= 0;' || return 1
  [[ $(call c2 "select count(*) from public.rides where series_id = '$sa';") -gt 1 && $(call c2 "select count(*) from public.rides where series_id = '$sb';") -gt 1 ]] \
    || { echo '  catalogue: job-first did not insert both before the commit' >&2; return 1; }
  sess_send c1 "begin; update public.car_types set name = name where id = '$tb';"
  wait_until_waiting c1 c2
  sess_q c2 'commit;' >/dev/null; sess_sync c1; sess_q c1 'commit;' >/dev/null
  [[ $(rides_of "$sa") -gt 1 && $(rides_of "$sb") -gt 1 ]] || { echo '  catalogue: job-first did not insert both' >&2; return 1; }
  if grep -q 'deadlock detected' "$tmp_dir"/c1.out "$tmp_dir"/c2.out; then echo '  40P01 observed' >&2; return 1; fi
  [[ $(q 'select taw30_conc.invariant()') == t ]]
}

scenario_24() {
  local k1 k2 first
  fx 24 3 weekdays 1 2; riders 24 11 1
  k1=$(id 24 201); k2=$(id 24 202)
  sess_open a; sess_open b
  first=$(call a "$(as_user "${R[0]}") select public.request_seat('$k1', '${D[0]}', 1, null, null)->>'request_id';")
  sess_q b "$(as_user "${R[0]}") begin; select public.withdraw_request('$first')->>'state';
    select public.request_seat('$k2', '${D[0]}', 1, null, null)->>'state'; commit;" >/dev/null
  expect_eq 'K reconciles to the withdrawn request' "$(call a "select concat_ws(' ', r->'request'->>'state', r->'request'->>'client_request_id') from public.get_request_by_client_id('$k1') r;")" "withdrawn $k1"
  expect_eq 'K2' "$(call a "select public.get_request_by_client_id('$k2')->'request'->>'state';")" pending
  # 5.7: the open request (K2) first; the latest request is K2 itself, so no second entry.
  expect_eq 'status shows the newer request first' "$(call a "select string_agg(e->>'client_request_id', ' ' order by o) from jsonb_array_elements(public.get_my_ride_status('${D[0]}')->'requests') with ordinality x(e, o);")" "$k2"
  q "update public.accounts set phone_verified = false where user_id = '${R[0]}'" >/dev/null
  expect_eq 'K after revocation' "$(call a "select public.get_request_by_client_id('$k1')->'request'->>'state';")" withdrawn
  common_end 24 "'$S'" 'request_created=2,request_withdrawn=1'
}

scenario_25() {
  local o ta tb x rr s rq
  o=$(id 25 1); ta=$(id 25 2); tb=$(id 25 3); x=$(id 25 4); rr=$(id 25 5); s=$(id 25 6)
  q "select taw30_conc.car_type('$ta', 4), taw30_conc.car_type('$tb', 4), taw30_conc.user('$o', '$ta'), taw30_conc.user('$x'), taw30_conc.user('$rr');
     select taw30_conc.series('$s', '$o', 'weekdays', '07:00', array['$(id 25 601)', '$(id 25 602)']::uuid[], array[taw30_conc.weekday(1), taw30_conc.weekday(2)]);" >/dev/null
  rq=$(req "$rr" "$(id 25 201)" "$(id 25 601)")
  q "select taw30_conc.call('$rr', 'select jsonb_build_object(''done'', true) from (select public.set_role(''car_owner'')) x')" >/dev/null
  install_barrier
  sess_open ctl; sess_open can; sess_open xs; sess_open sub; sess_open svc
  sess_q ctl "select pg_advisory_lock(hashtext('taw30c-barrier'));" >/dev/null
  sess_send can "$(as_user "$o") select public.cancel_my_ride('$s', 'all', null, 'car_not_available')->>'series_status';"
  wait_until_waiting can ctl
  sess_send xs "$(as_user "$x") select public.request_seat('$(id 25 202)', '$(id 25 602)', 1, null, null);"
  wait_until_waiting xs can
  sess_q svc "$(as_service) begin; update public.car_types set name = name where id = '$tb';" >/dev/null
  sess_send sub "$(as_user "$rr") begin; select public.submit_car(gen_random_uuid(), null, 'Chain brand', null, 'Chain model', '$tb', 2020, 'ب88') is not null;"
  wait_until_waiting sub svc
  sess_send svc "update public.car_types set name = name where id = '$ta';"
  wait_until_waiting svc xs
  sess_q ctl "select pg_advisory_unlock(hashtext('taw30c-barrier'));" >/dev/null
  if ! sess_sync can 1; then
    sess_waiting can sub && symptom 25-cancel-waits-on-account
    sess_error | grep -q deadlock && symptom 25-deadlock
    return 1
  fi
  expect_eq 'cancel' "$SESS_LAST" cancelled
  sess_sync xs; expect_eq 'request after the stop' "$(sess_error)" ride_unavailable
  sess_sync svc; sess_q svc 'commit;' >/dev/null
  sess_sync sub; sess_q sub 'commit;' >/dev/null
  expect_eq 'expiry with a null user' "$(q "select count(*) from public.pilot_events where request_id = '$rq' and event_type = 'request_expired' and user_id is null")" 1
  if grep -q 'deadlock detected' "$tmp_dir"/*.out; then symptom 25-deadlock; return 1; fi
  common_end 25 "'$s'" 'request_created=1,request_expired=1,ride_cancelled=1'
}

scenario_26() {
  local r1 rq
  fx 26 3 weekdays 3 2; riders 26 11 1
  rq=$(req "${R[0]}" "$(id 26 201)" "${D[0]}")
  sess_open svc; sess_open c; sess_open own
  for variant in type-first review-first; do
    if [[ $variant == type-first ]]; then
      sess_q svc "$(as_service) begin; update public.car_types set name = name where id = '$T';" >/dev/null
    else
      sess_q svc "$(as_service) begin; select public.review_item('$O', 'car_owner', $(revision_of "$O"), 'approved', null);" >/dev/null
    fi
    sess_fast c "$(as_user "${R[0]}") select public.request_seat('$(id 26 202)', '${D[1]}', 1, null, null);"
    expect_eq "$variant send" "$(sess_error)" try_again
    sess_fast own "$(as_user "$O") select public.decide_request('$rq', 'accept');"
    expect_eq "$variant accept" "$(sess_error)" try_again
    if [[ $variant == type-first ]]; then
      sess_fast svc "select public.review_item('$O', 'car_owner', $(revision_of "$O"), 'approved', null);"
    else
      sess_fast svc "update public.car_types set name = name where id = '$T';"
    fi
    sess_q svc 'commit;' >/dev/null
  done
  expect_eq 'retry send' "$(call c "select public.request_seat('$(id 26 202)', '${D[1]}', 1, null, null)->>'state';")" pending
  expect_eq 'retry accept' "$(call own "select public.decide_request('$rq', 'accept')->>'result';")" accepted
  if grep -q 'deadlock detected' "$tmp_dir"/*.out; then echo '  40P01 observed' >&2; return 1; fi
  common_end 26 "'$S'" 'request_accepted=1,request_created=2'
}

scenario_27() {
  local r
  fx 27 3 weekdays 1 2; riders 27 11 1
  r=$(req "${R[0]}" "$(id 27 201)" "${D[0]}")
  q "select taw30_conc.depart_in('${D[0]}', -60)" >/dev/null
  sess_open h; sess_open job
  sess_q h "$(as_owner_sql) begin; select 1 from public.accounts where user_id = '${R[0]}' for update;" >/dev/null
  if ! sess_fast job 'select public.expire_seat_requests();'; then
    sess_waiting job h && symptom 27-sweep-waits-on-account
    return 1
  fi
  expect_eq 'sweep' "$SESS_LAST" 1
  sess_q h 'commit;' >/dev/null
  expect_eq 'expiry' "$(q "select count(*) from public.pilot_events where request_id = '$r' and event_type = 'request_expired' and user_id is null")" 1
  common_end 27 "'$S'" 'request_created=1,request_expired=1'
}

scenario_28() {
  local mode i r_acc r_wd r_cs before k actor call_sql p0 ws wd
  local due_ride=() due_req=()
  # One due request per catalogue mode, each on its own one-day series (so moving it to
  # depart never puts two rides of one series on one date) and by its own rider.
  riders 28 11 4
  for k in 1 2 3; do
    fx 28 $((3 + k)) once 1 2 "0$((3 + k)):00"
    due_ride+=("${D[0]}"); due_req+=("$(req "${R[$k]}" "$(id 28 $((240 + k)))" "${D[0]}")")
  done
  fx 28 3 weekdays 8 2
  r_acc=$(req "${R[0]}" "$(id 28 201)" "${D[0]}")
  r_wd=$(req "${R[0]}" "$(id 28 202)" "${D[1]}")
  r_cs=$(req "${R[0]}" "$(id 28 203)" "${D[2]}"); accept_now "$O" "$r_cs" >/dev/null
  # A known missing future weekday (D7's date) and none beyond weekday 8, so a job run
  # that is not refused would insert at least one day.
  q "delete from public.rides where series_id = '$S' and (ride_date > taw30_conc.weekday(8) or id = '${D[7]}')" >/dev/null
  sess_open svc; sess_open w; sess_open job
  i=0
  for mode in 'lock table public.car_types in exclusive mode' 'lock table public.car_types in access exclusive mode' \
              'reindex index public.car_types_pkey' 'lock table public.places in access exclusive mode'; do
    i=$((i + 1))
    sess_q svc "$(as_service "${R[0]}") begin; $mode;" >/dev/null
    [[ -z $(sess_error) ]] || { echo "  service role could not take [$mode]: $(sess_error)" >&2; return 2; }
    sess_fast w "$(as_user "${R[0]}") select public.request_seat('$(id 28 $((210 + i)))', '${D[3]}', 1, null, null);"
    expect_eq "$mode: send" "$(sess_error)" try_again
    sess_fast w "select public.withdraw_request('$r_wd');"; expect_eq "$mode: withdraw" "$(sess_error)" try_again
    sess_fast w "select public.cancel_my_seat('$r_cs', 'change_of_plans');"; expect_eq "$mode: cancel seat" "$(sess_error)" try_again
    sess_fast w "$(as_user "$O") select public.decide_request('$r_acc', 'accept');"; expect_eq "$mode: accept" "$(sess_error)" try_again
    before=$(rides_of "$S")
    sess_fast job "$(as_owner_sql) select public.extend_weekday_series();"; expect_eq "$mode: job" "$SESS_LAST" 0
    expect_eq "$mode: no day" "$(rides_of "$S")" "$before"
    if [[ $mode == *car_types* ]]; then
      sess_fast w "select public.cancel_my_ride('$S', 'one_day', array['${D[$((3 + i))]}']::uuid[], 'change_of_plans')->>'series_status';"
      expect_eq "$mode: cancel_my_ride" "$SESS_LAST" active
      q "select taw30_conc.depart_in('${due_ride[$((i - 1))]}', -60)" >/dev/null
      sess_fast job 'select public.expire_seat_requests();'; expect_eq "$mode: sweep" "$SESS_LAST" 1
      expect_eq "$mode: due request expired" "$(st "${due_req[$((i - 1))]}") $(q "select count(*) from public.pilot_events where request_id = '${due_req[$((i - 1))]}' and event_type = 'request_expired' and user_id is null")" 'expired/departed 1'
    fi
    # The service-role transaction continues without waiting for any TAW-30 writer.
    sess_fast svc "select public.review_item('$O', 'car_owner', $(revision_of "$O"), 'approved', null);"
    [[ -z $(sess_error) ]] || { echo "  $mode: review_item failed: $(sess_error)" >&2; return 1; }
    sess_q svc 'rollback;' >/dev/null
    # Second run, per guarded caller and the job: after the TAW-30 call, the same
    # service-role transaction locks that caller's accounts row for update
    # (complete_profile with the user's claims) without waiting.
    for k in send withdraw cancel_seat accept job; do
      case $k in
        send) actor=${R[0]}; call_sql="select public.request_seat('$(id 28 $((220 + i)))', '${D[3]}', 1, null, null);" ;;
        withdraw) actor=${R[0]}; call_sql="select public.withdraw_request('$r_wd');" ;;
        cancel_seat) actor=${R[0]}; call_sql="select public.cancel_my_seat('$r_cs', 'change_of_plans');" ;;
        accept) actor=$O; call_sql="select public.decide_request('$r_acc', 'accept');" ;;
        job) actor=$O; call_sql='' ;;
      esac
      p0=$(profile_unchanged "$actor")
      sess_q svc "$(as_service "$actor") begin; $mode;" >/dev/null
      if [[ $k == job ]]; then
        sess_fast job "$(as_owner_sql) select public.extend_weekday_series();"; expect_eq "$mode: job (second run)" "$SESS_LAST" 0
      else
        sess_fast w "$(as_user "$actor") $call_sql"; expect_eq "$mode: $k (second run)" "$(sess_error)" try_again
      fi
      sess_fast svc "$(same_profile "$actor")"
      [[ -z $(sess_error) ]] || { echo "  $mode: complete_profile after $k failed: $(sess_error)" >&2; return 1; }
      sess_q svc 'commit;' >/dev/null
      expect_eq "$mode: profile unchanged after $k" "$(profile_unchanged "$actor")" "$p0"
    done
  done
  # After the catalogue is free again, a job run inserts the series' missing days (R-6).
  sess_q job 'select public.extend_weekday_series() > 0;' >/dev/null; expect_eq 'job after release' "$SESS_LAST" t
  expect_eq 'no missing day after release' "$(missing_days "$S")" 0
  # (b) Reverse order: the send holds its guard and level-2 locks, waiting at level 3.
  sess_open h
  sess_q h "$(as_owner_sql) begin; select 1 from public.ride_series where id = '$S' for no key update;" >/dev/null
  sess_send w "$(as_user "${R[0]}") select public.request_seat('$(id 28 230)', '${D[3]}', 1, null, null)->>'state';"
  wait_until_waiting w h
  sess_qe svc "$(as_service) set lock_timeout = '200ms'; begin; lock table public.car_types in exclusive mode;" >/dev/null
  lock_timeout_error || { echo "  (b) the table lock was not blocked: [$(sess_error)]" >&2; return 1; }
  sess_q svc 'rollback; set lock_timeout = 0;' >/dev/null
  sess_q h 'commit;' >/dev/null
  sess_sync w; expect_eq '(b) send completes' "$SESS_LAST" pending
  sess_q svc "begin; lock table public.car_types in exclusive mode; select public.review_item('$O', 'car_owner', $(revision_of "$O"), 'approved', null); commit;" >/dev/null
  [[ -z $(sess_error) ]] || { echo "  (b) service role after release: $(sess_error)" >&2; return 1; }
  if grep -q 'deadlock detected' "$tmp_dir"/*.out; then echo '  40P01 observed' >&2; return 1; fi
  [[ $(q 'select taw30_conc.invariant()') == t ]]
}

scenario_29() {
  local a b ta sa sb rb ra before
  a=$(id 29 1); b=$(id 29 9); ta=$(id 29 2)
  q "select taw30_conc.car_type('$ta', 4), taw30_conc.user('$a', '$ta'), taw30_conc.user('$b', '$ta')" >/dev/null
  sa=$(id 29 3); sb=$(id 29 4)
  q "select taw30_conc.series('$sa', '$a', 'weekdays', '07:00', array['$(id 29 301)']::uuid[], array[taw30_conc.weekday(1)]),
            taw30_conc.series('$sb', '$b', 'weekdays', '09:00', array['$(id 29 401)']::uuid[], array[taw30_conc.weekday(1)])" >/dev/null
  rb=$(req "$b" "$(id 29 201)" "$(id 29 301)")
  sess_open svc; sess_open w; sess_open job
  # (a) The service role holds B (first call), then, after the barrier, calls for A.
  sess_q svc "$(as_service "$b") begin; $(same_profile "$b")" >/dev/null
  sess_fast w "$(as_user "$a") select public.decide_request('$rb', 'accept');"; expect_eq '(a) decide' "$(sess_error)" try_again
  sess_fast w "select public.request_seat('$(id 29 202)', '$(id 29 401)', 1, null, null);"; expect_eq '(a) send' "$(sess_error)" try_again
  sess_fast svc "$(as_service "$a") $(same_profile "$a")"
  sess_q svc 'commit;' >/dev/null
  # (b) The job with candidates A and B while the service role holds B.
  sess_q svc "$(as_service "$b") begin; $(same_profile "$b")" >/dev/null
  sess_q job "$(as_owner_sql) begin;" >/dev/null
  sess_fast job 'select public.extend_weekday_series() >= 0;'
  [[ $(call job "select count(*) from public.rides where series_id = '$sa';") -gt 1 && $(call job "select count(*) from public.rides where series_id = '$sb';") == 1 ]] \
    || { echo '  (b) the job did not skip exactly B' >&2; return 1; }
  sess_send svc "$(as_service "$a") $(same_profile "$a")"
  wait_until_waiting svc job
  sess_q job 'commit;' >/dev/null; sess_sync svc; sess_q svc 'commit;' >/dev/null
  q 'select public.extend_weekday_series()' >/dev/null
  [[ $(rides_of "$sb") -gt 1 ]] || { echo '  (b) a later run did not insert B' >&2; return 1; }
  # (c) Reverse: the writer holds A and B for share; the service-role call for B waits.
  sess_q w "begin; select public.decide_request('$rb', 'accept')->>'result';" >/dev/null
  expect_eq '(c) decide' "$SESS_LAST" accepted
  sess_send svc "$(as_service "$b") begin; $(same_profile "$b")"
  wait_until_waiting svc w
  sess_q w 'commit;' >/dev/null; sess_sync svc; sess_q svc 'commit;' >/dev/null
  if grep -q 'deadlock detected' "$tmp_dir"/*.out; then echo '  40P01 observed' >&2; return 1; fi
  common_end 29 "'$sa','$sb'" 'request_accepted=1,request_created=1'
}

scenario_30() {
  local x w u t su sw rx deadlocks
  x=$(id 30 1); w=$(id 30 2); u=$(id 30 3); t=$(id 30 9)
  q "select taw30_conc.car_type('$t', 4), taw30_conc.user('$x'), taw30_conc.user('$w', '$t'), taw30_conc.user('$u', '$t')" >/dev/null
  su=$(id 30 4); sw=$(id 30 5)
  q "select taw30_conc.series('$su', '$u', 'weekdays', '07:00', array['$(id 30 401)', '$(id 30 402)']::uuid[], array[taw30_conc.weekday(1), taw30_conc.weekday(2)]),
            taw30_conc.series('$sw', '$w', 'weekdays', '09:00', array['$(id 30 501)']::uuid[], array[taw30_conc.weekday(1)])" >/dev/null
  rx=$(req "$x" "$(id 30 201)" "$(id 30 401)")
  sess_open s; sess_open p; sess_open c; sess_open job
  # (1) S holds the catalogue table; (2) P's publish holds U and waits for S.
  sess_q s "$(as_service "$u") begin; lock table public.car_types in access exclusive mode;" >/dev/null
  sess_send p "$(as_owner_sql) $(claims_do "$(claims_json "$u" authenticated)") begin;
    select public.publish_ride('$(id 30 202)', taw30_conc.route(), 'b_to_a', taw30_conc.weekday(3), time '12:00', 0, 2, null, null, 'once');"
  wait_until_waiting p s
  # (3) The TAW-30 calls refuse at once; the job skips U and, without the guard, returns 0.
  sess_fast c "$(as_user "$x") select public.request_seat('$(id 30 203)', '$(id 30 402)', 1, null, null);"; expect_eq '(3) send' "$(sess_error)" try_again
  sess_fast c "$(as_user "$u") select public.decide_request('$rx', 'accept');"; expect_eq '(3) decide' "$(sess_error)" try_again
  sess_fast job "$(as_owner_sql) select public.extend_weekday_series();"; expect_eq '(3) job' "$SESS_LAST" 0
  # (4) S calls complete_profile for U, which waits for P: exactly one 40P01, in P or S.
  sess_send s "$(same_profile "$u")"
  for _ in $(seq 1 200); do
    grep -q 'deadlock detected' "$tmp_dir/s.out" "$tmp_dir/p.out" && break
    sleep 0.05
  done
  # The victim's transaction keeps its locks until it ends: end both now.
  sess_send s 'commit;'; sess_send p 'commit;'
  sess_sync s 15; sess_sync p 15
  deadlocks=$(cat "$tmp_dir/s.out" "$tmp_dir/p.out" | grep -c 'deadlock detected' || true)
  expect_eq '(4) one inherited deadlock' "$deadlocks" 1
  # The other transaction committed: the publish exists exactly when P was not the victim.
  local pub want_pub=1
  grep -q 'deadlock detected' "$tmp_dir/p.out" && want_pub=0
  pub=$(q "select count(*) from public.ride_series where owner_id = '$u' and request_id = '$(id 30 202)'")
  expect_eq '(4) survivor committed' "$pub" "$want_pub"
  # When P was the victim, S's transaction (complete_profile, commit) raised nothing else.
  if ((want_pub == 0)); then
    expect_eq '(4) S without error' "$(grep -c 'ERROR:' "$tmp_dir/s.out" || true)" 0
  fi
  if grep -q 'deadlock detected' "$tmp_dir/c.out" "$tmp_dir/job.out"; then echo '  a TAW-30 session saw 40P01' >&2; return 1; fi
  # (5) Afterwards the TAW-30 calls succeed or refuse on the committed state.
  expect_eq '(5) decide' "$(call c "select public.decide_request('$rx', 'accept')->>'result';")" accepted
  [[ $(q 'select taw30_conc.invariant()') == t ]]
}

scenario_31() {
  local o r k1 k3 rk3 d dp e id_new job_id
  fx 31 3 weekdays 3 2; riders 31 11 2
  d=${D[0]}; dp=${D[1]}; e=${D[2]}
  # Duplicate case. The expiry job inactive with no run in progress (F109).
  job_id=$(q "select jobid from cron.job where jobname = 'taw30-expire-seat-requests'")
  [[ -n $job_id ]] || { echo '  no taw30-expire-seat-requests job' >&2; return 2; }
  q "select cron.alter_job($job_id, active => false)" >/dev/null
  for _ in $(seq 1 100); do
    [[ $(q "select count(*) from cron.job_run_details where jobid = $job_id and status in ('starting', 'running')") == 0 ]] && break
    sleep 0.1
  done
  install_pause
  sess_open sw; sess_open ctl; sess_open snd; sess_open chk
  # Expiry fence (F111): the sweep session holds the expiry lock for the whole case.
  sess_q sw "$(as_owner_sql) begin; select pg_advisory_xact_lock(hashtext('taw30-expire'));" >/dev/null
  k1=$(req "${R[0]}" "$(id 31 201)" "$d")
  rk3=$(req "${R[1]}" "$(id 31 203)" "$dp")
  q "select taw30_conc.depart_in('$dp', -60)" >/dev/null
  q "select taw30_conc.depart_in('$d', 3)" >/dev/null
  sess_q ctl "select pg_advisory_lock(hashtext('taw30-test-pause'));" >/dev/null
  sess_send snd "$(as_user "${R[0]}") select public.request_seat('$(id 31 202)', '$d', 1, null, null);"
  wait_until_waiting snd ctl
  q "select pg_sleep_until((select departs_at from public.rides where id = '$d') + interval '500 milliseconds')" >/dev/null
  sess_fast sw 'select public.expire_seat_requests();'; expect_eq 'first sweep (K3 only)' "$SESS_LAST" 1
  # Read inside the sweep's open transaction: K3 expired by this run, K1 not.
  expect_eq 'K1 pending, K3 expired (in the sweep)' "$(call sw "select taw30_conc.state('$k1') || ' ' || taw30_conc.state('$rk3');")" 'pending expired/departed'
  sess_q ctl "select pg_advisory_unlock(hashtext('taw30-test-pause'));" >/dev/null
  sess_sync snd; expect_eq 'paused send' "$(sess_error)" already_requested
  expect_eq 'second sweep (K1)' "$(call sw 'select public.expire_seat_requests();')" 1
  expect_eq 'K1 expired once (in the sweep)' "$(call sw "select taw30_conc.state('$k1') || ' ' || (select count(*) from public.pilot_events where request_id = '$k1' and event_type = 'request_expired');")" 'expired/departed 1'
  sess_q sw 'commit;' >/dev/null
  restore_pause
  expect_eq 'states' "$(st "$k1") $(st "$rk3")" 'expired/departed expired/departed'
  expect_eq 'one request on D for R' "$(q "select count(*) from public.seat_requests where rider_id = '${R[0]}' and ride_id = '$d'")" 1
  # Uncommitted new request: other sessions of R cannot see or act on it.
  id_new=$(call snd "begin; select public.request_seat('$(id 31 204)', '$e', 1, null, null)->>'request_id';")
  sess_q chk "$(as_user "${R[0]}")" >/dev/null
  sess_fast chk "select public.withdraw_request('$id_new');"; expect_eq 'withdraw before commit' "$(sess_error)" request_not_found
  sess_fast chk "select public.get_seat_request('$id_new');"; expect_eq 'detail before commit' "$(sess_error)" request_not_found
  expect_eq 'status before commit' "$(call chk "select jsonb_array_length(public.get_my_ride_status('$e')->'requests');")" 0
  expect_eq 'trips before commit' "$(call chk "select count(*) from jsonb_array_elements(public.list_my_trips('upcoming')->'items') i where i->>'item_key' = 'trip:$id_new';")" 0
  sess_q snd 'commit;' >/dev/null
  expect_eq 'detail after commit' "$(call chk "select public.get_seat_request('$id_new')->>'state';")" pending
  expect_eq 'trips after commit' "$(call chk "select count(*) from jsonb_array_elements(public.list_my_trips('upcoming')->'items') i where i->>'item_key' = 'trip:$id_new';")" 1
  common_end 31 "'$S'" 'request_created=3,request_expired=2'
}
