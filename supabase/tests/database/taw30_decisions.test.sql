begin;
set transaction isolation level read committed;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
-- 44 refusal cases, 15 action assertions, and 4 event assertions.
select plan(63);

-- R-3: Held-lock try_again cases belong in concurrency.sh (spec 8.2 scenarios 22, 26, 28, 29, 31).

set local "request.jwt.claim.sub" = '';
set local "request.jwt.claim.role" = '';
set local "request.jwt.claims" = '{}';

create function pg_temp.decision_id(n integer) returns uuid language sql immutable strict as $$
  select ('a30c0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

-- Driver, primary rider, and a second rider who will compete for seats.
insert into auth.users(id) select pg_temp.decision_id(n) from generate_series(1, 3) n;
insert into public.communities(id, name) values (pg_temp.decision_id(10), 'TAW-30 decisions');
update public.legal_documents set is_current = false where is_current;
insert into public.legal_documents(kind, version, is_current) values
  ('terms', 'taw30-decisions-v1', true), ('privacy', 'taw30-decisions-v1', true);
insert into public.car_types(id, code, name, passenger_seats)
values (pg_temp.decision_id(11), 'taw30-decisions', 'TAW-30 decisions car type', 4);
insert into public.places(id, name) values
  (pg_temp.decision_id(12), 'TAW-30 decisions origin'),
  (pg_temp.decision_id(13), 'TAW-30 decisions destination');
insert into public.routes(id, place_a_id, place_b_id, duration_minutes)
values (pg_temp.decision_id(14), pg_temp.decision_id(12), pg_temp.decision_id(13), 50);

create function pg_temp.decision_claims(n integer) returns text language sql as $$
  select set_config('request.jwt.claims', case when n is null then '{}'
    else jsonb_build_object('sub', pg_temp.decision_id(n), 'role', 'authenticated')::text end, true)
$$;

do $$
begin
  for n in 1..3 loop
    perform pg_temp.decision_claims(n);
    perform public.complete_profile(
      case when n = 1 then 'Driver' else 'Rider' end, 'Fixture', pg_temp.decision_id(10),
      case when n = 1 then 'car_owner' else 'rider' end, true, 'taw30-decisions-v1', 'taw30-decisions-v1');
  end loop;
  perform pg_temp.decision_claims(1);
  perform public.submit_car(pg_temp.decision_id(15), null, 'Decision brand', null, 'Decision model',
    pg_temp.decision_id(11), 2020, 'ب13');
  perform pg_temp.decision_claims(null);
  perform public.review_item(pg_temp.decision_id(1), 'car_owner', 1, 'approved', null);
end
$$;

update public.accounts
set phone_e164 = '+20100300200' || right(user_id::text, 1), phone_verified = true
where user_id in (select pg_temp.decision_id(n) from generate_series(1, 3) n);

-- 101 has two competing requests, 102 is for decline/F82, 103 is for withdrawal.
-- 104-108 cover departure, day cancellation, series stop, stored expiry and stored cancellation.
create temp table decision_dates as
select (100 + row_number() over (order by d))::integer as ride_number, d
from (
  select (now() at time zone 'Africa/Cairo')::date + n as d
  from generate_series(2, 14) n
  where extract(dow from (now() at time zone 'Africa/Cairo')::date + n) between 0 and 4
  order by n limit 8
) dates;

insert into public.ride_series(id, owner_id, request_id, route_id, direction, first_date,
  departure_time, flex_minutes, seats_offered, repeat, published_ride_id, published_ride_count)
select pg_temp.decision_id(s.series_number), pg_temp.decision_id(1), pg_temp.decision_id(s.series_number + 10),
  pg_temp.decision_id(14), 'a_to_b', d, '07:00', 0, 4, s.repeat, pg_temp.decision_id(ride_number), s.day_count
from (values (20, 101, 'weekdays', 7), (21, 106, 'once', 1)) s(series_number, first_ride, repeat, day_count)
join pg_temp.decision_dates on ride_number = first_ride;

insert into public.rides(id, series_id, owner_id, route_id, direction, ride_date, departs_at,
  seats_offered, share_code)
select pg_temp.decision_id(ride_number), pg_temp.decision_id(case when ride_number = 106 then 21 else 20 end),
  pg_temp.decision_id(1), pg_temp.decision_id(14), 'a_to_b', d,
  (d + time '07:00') at time zone 'Africa/Cairo', 4, 'DC' || lpad(ride_number::text, 6, '0')
from pg_temp.decision_dates;
set constraints all immediate;

create temp table decision_targets(slot integer primary key, request_id uuid not null unique);
grant insert on pg_temp.decision_targets to authenticated;

select pg_temp.decision_claims(2);
set local role authenticated;
insert into pg_temp.decision_targets values (201,
  (public.request_seat(pg_temp.decision_id(301), pg_temp.decision_id(101), 2,
    'Side gate'::text, 'Blue bag'::text)->>'request_id')::uuid);
insert into pg_temp.decision_targets values (202,
  (public.request_seat(pg_temp.decision_id(302), pg_temp.decision_id(102), 1, null, null)->>'request_id')::uuid);
insert into pg_temp.decision_targets values (203,
  (public.request_seat(pg_temp.decision_id(303), pg_temp.decision_id(103), 1, null, null)->>'request_id')::uuid);
reset role;

select pg_temp.decision_claims(3);
set local role authenticated;
insert into pg_temp.decision_targets values (209,
  (public.request_seat(pg_temp.decision_id(309), pg_temp.decision_id(101), 3, null, null)->>'request_id')::uuid);
reset role;
select pg_temp.decision_claims(null);

-- Owner recovery fixtures keep the first three requests stored pending.
update public.rides
set ride_date = ((now() - interval '1 day') at time zone 'Africa/Cairo')::date,
  departs_at = now() - interval '1 day'
where id = pg_temp.decision_id(104);
update public.rides set status = 'cancelled', cancelled_at = now() - interval '1 hour'
where id in (pg_temp.decision_id(105), pg_temp.decision_id(107));
update public.ride_series set status = 'cancelled', cancelled_at = now() - interval '1 hour'
where id = pg_temp.decision_id(21);

insert into pg_temp.decision_targets
select n, pg_temp.decision_id(n) from generate_series(204, 208) n;
insert into public.seat_requests(id, rider_id, client_request_id, series_id, ride_id, seats,
  status, created_at, expired_cause, decided_at, closed_at, closed_by_side)
select t.request_id, pg_temp.decision_id(2), pg_temp.decision_id(t.slot + 100), r.series_id, r.id, 1,
  case t.slot when 207 then 'expired' when 208 then 'cancelled' else 'pending' end,
  now() - interval '3 days', case when t.slot = 207 then 'ride_cancelled' end,
  case when t.slot = 208 then now() - interval '2 hours' end,
  case when t.slot in (207, 208) then now() - interval '1 hour' end,
  case t.slot when 207 then 'owner' when 208 then 'rider' end
from pg_temp.decision_targets t
join public.rides r on r.id = pg_temp.decision_id(t.slot - 100)
where t.slot between 204 and 208;

insert into public.cancellations(id, action_id, actor_id, actor_side, series_id, ride_id,
  request_id, scope, reason, created_at)
values (pg_temp.decision_id(401), pg_temp.decision_id(402), pg_temp.decision_id(2), 'rider',
  pg_temp.decision_id(20), pg_temp.decision_id(108), pg_temp.decision_id(208),
  'one_day', 'change_of_plans', now() - interval '1 hour');
insert into public.seat_holds(id, request_id, ride_id, seats, status,
  cancellation_id, cancelled_at, created_at)
values (pg_temp.decision_id(501), pg_temp.decision_id(208), pg_temp.decision_id(108), 1, 'cancelled',
  pg_temp.decision_id(401), now() - interval '1 hour', now() - interval '2 hours');

create function pg_temp.decision_target(n integer) returns uuid language sql stable as $$
  select case when n = 999 then pg_temp.decision_id(n)
    else (select request_id from pg_temp.decision_targets where slot = n) end
$$;

create function pg_temp.decision_statement(p_slot integer, p_action text)
returns text language sql stable as $$
  select case when p_action = 'withdraw'
    then format('select public.withdraw_request(%L::uuid)', pg_temp.decision_target(p_slot))
    else format('select public.decide_request(%L::uuid, %L::text)', pg_temp.decision_target(p_slot), p_action)
    end
$$;

create function pg_temp.decision_invariant() returns boolean language sql stable as $$
  select not exists (
    select from public.rides r
    where r.seats_taken not between 0 and r.seats_offered
      or r.seats_taken <> coalesce((
        select sum(h.seats) from public.seat_holds h where h.ride_id = r.id and h.status = 'held'
      ), 0)
  )
$$;

-- Compare complete rows, including timestamps, and capture events even if their keys are wrong.
create function pg_temp.decision_snapshot() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'requests', (select jsonb_agg(to_jsonb(q) order by q.id) from public.seat_requests q),
    'holds', (select jsonb_agg(to_jsonb(h) order by h.id) from public.seat_holds h),
    'rides', (select jsonb_agg(to_jsonb(r) order by r.id) from public.rides r),
    'series', (select jsonb_agg(to_jsonb(s) order by s.id) from public.ride_series s),
    'cancellations', (select jsonb_agg(to_jsonb(c) order by c.id) from public.cancellations c),
    'events', (select jsonb_agg(to_jsonb(e) order by e.id) from public.pilot_events e),
    'accounts', (select jsonb_agg(to_jsonb(a) order by a.user_id) from public.accounts a
      where a.user_id in (pg_temp.decision_id(1), pg_temp.decision_id(2), pg_temp.decision_id(3)))
  )
$$;

create function pg_temp.call_decision(p_caller integer, p_statement text)
returns jsonb language plpgsql as $$
declare
  response jsonb;
begin
  perform pg_temp.decision_claims(p_caller);
  set local role authenticated;
  execute p_statement into response;
  reset role;
  return response;
end
$$;

-- The exception block also rolls back an unexpected success so later probes use the same fixture.
create function pg_temp.decision_refusal(p_description text, p_caller integer,
  p_slot integer, p_action text, p_expected text)
returns text language plpgsql as $$
declare
  before_call jsonb := pg_temp.decision_snapshot();
  invocation text := pg_temp.decision_statement(p_slot, p_action);
  actual_state text;
  actual_message text;
begin
  begin
    perform pg_temp.call_decision(p_caller, invocation);
    raise sqlstate 'ZX001' using message = 'RPC returned instead of raising';
  exception when others then
    get stacked diagnostics actual_state = returned_sqlstate, actual_message = message_text;
  end;
  return is(
    jsonb_build_object('sqlstate', actual_state, 'message', actual_message,
      'unchanged', pg_temp.decision_snapshot() = before_call, 'seat_invariant', pg_temp.decision_invariant()),
    jsonb_build_object('sqlstate', 'P0001', 'message', p_expected,
      'unchanged', true, 'seat_invariant', true),
    p_description);
end
$$;

create temp table decision_event_baseline as select id from public.pilot_events;

select pg_temp.decision_refusal(description, caller, slot, action, expected)
from (values
  ('decisions:auth:decide-no-caller authentication precedes required arguments', null, null, null, 'not_authenticated'),
  ('decisions:auth:withdraw-no-caller authentication precedes required request id', null, null, 'withdraw', 'not_authenticated'),
  ('decisions:required:decide-id decide requires a request id', 1, null, 'accept', 'missing_argument'),
  ('decisions:required:decision decide requires a decision', 1, 201, null, 'missing_argument'),
  ('decisions:required:withdraw-id withdraw requires a request id', 2, null, 'withdraw', 'missing_argument'),
  ('decisions:invalid:decision invalid decision is checked before request lookup', 1, 999, 'approve', 'invalid_decision'),
  ('decisions:private:accept-rider a requesting rider cannot accept', 2, 201, 'accept', 'request_not_found'),
  ('decisions:private:decline-rider a requesting rider cannot decline', 2, 202, 'decline', 'request_not_found'),
  ('decisions:private:accept-outsider an unrelated rider cannot accept', 3, 201, 'accept', 'request_not_found'),
  ('decisions:private:decline-outsider an unrelated rider cannot decline', 3, 202, 'decline', 'request_not_found'),
  ('decisions:private:accept-missing a missing id gives the same accept refusal', 1, 999, 'accept', 'request_not_found'),
  ('decisions:private:decline-missing a missing id gives the same decline refusal', 1, 999, 'decline', 'request_not_found'),
  ('decisions:private:withdraw-owner a driver cannot withdraw the rider request', 1, 203, 'withdraw', 'request_not_found'),
  ('decisions:private:withdraw-other-rider another rider cannot withdraw the request', 3, 203, 'withdraw', 'request_not_found'),
  ('decisions:private:withdraw-missing a missing withdrawal id gives the same refusal', 2, 999, 'withdraw', 'request_not_found')
) v(description, caller, slot, action, expected);

-- F82: the day is future and scheduled, its series active, and all four seats are free.
select public.review_item(pg_temp.decision_id(1), 'car_owner', 1, 'rejected', 'Decision fixture');
select pg_temp.decision_refusal(
  'decisions:accept:f82-not-offerable-car step 6.1 refuses an accept after car rejection without writes',
  1, 202, 'accept', 'ride_unavailable');
select public.review_item(pg_temp.decision_id(1), 'car_owner', 1, 'approved', null);

update public.accounts set phone_verified = false where user_id = pg_temp.decision_id(1);
select pg_temp.decision_refusal(
  'decisions:accept:f82-not-offerable-phone step 6.1 refuses an accept after owner phone revocation',
  1, 202, 'accept', 'ride_unavailable');
update public.accounts set phone_verified = true where user_id = pg_temp.decision_id(1);

update public.accounts set phone_verified = false where user_id = pg_temp.decision_id(2);
select pg_temp.decision_refusal(
  'decisions:accept:requester-unavailable step 6.2 refuses an accept after rider phone revocation',
  1, 202, 'accept', 'requester_unavailable');
update public.accounts set phone_verified = true where user_id = pg_temp.decision_id(2);

create temp table decision_results(
  label text primary key, response jsonb, started_at timestamptz, ended_at timestamptz
);
create function pg_temp.record_decision(p_label text, p_caller integer, p_slot integer, p_action text)
returns void language plpgsql as $$
declare
  started_at timestamptz := clock_timestamp();
  response jsonb;
begin
  response := pg_temp.call_decision(p_caller, pg_temp.decision_statement(p_slot, p_action));
  insert into pg_temp.decision_results values (p_label, response, started_at, clock_timestamp());
end
$$;

-- Literal expected role/state/seat inputs, with generated ids and timestamps from the fixture.
-- The oracle uses no TAW-30 view helpers or readers.
create function pg_temp.expected_decision_view(p_slot integer, p_state text, p_seats_left integer,
  p_owner_view boolean, p_offerable boolean default true) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'request_id', q.id, 'seats', case p_slot when 201 then 2 when 209 then 3 else 1 end,
    'state', p_state, 'expired_cause', null,
    'closed_by_side', case p_state when 'declined' then 'owner' when 'withdrawn' then 'rider' end,
    'created_at', q.created_at, 'decided_at', q.decided_at, 'closed_at', q.closed_at,
    'ride_id', r.id, 'ride_date', r.ride_date,
    'pickup_text', case when p_slot = 201 then 'Side gate' end,
    'message', case when p_slot = 201 then 'Blue bag' end,
    'role', case when p_owner_view then 'owner' else 'rider' end,
    'ride', jsonb_build_object(
      'ride_id', r.id, 'share_code', r.share_code, 'route_id', pg_temp.decision_id(14),
      'direction', 'a_to_b', 'from_name', 'TAW-30 decisions origin', 'from_area', null,
      'to_name', 'TAW-30 decisions destination', 'to_area', null, 'duration_minutes', 50,
      'ride_date', r.ride_date, 'departure_time', time '07:00', 'departs_at', r.departs_at,
      'flex_minutes', 0, 'seats_offered', 4, 'seats_left', p_seats_left,
      'repeat', 'weekdays', 'pickup_note', null, 'notes', null, 'created_at', r.created_at,
      'state', case when p_offerable then 'available' else 'withdrawn' end,
      'is_own', p_owner_view, 'owner_display', 'Driver F.',
      'owner_initials', 'DF', 'owner_member_since', to_char(owner_account.created_at at time zone 'Africa/Cairo', 'Mon YYYY'),
      'owner_phone_verified', p_offerable,
      'car_label', case when p_offerable then 'TAW-30 decisions car type' end),
    'day_state', case when p_offerable then 'available' else 'withdrawn' end,
    'series_id', pg_temp.decision_id(20),
    'series_repeat', 'weekdays', 'series_status', 'active', 'last_cancel_reason', null,
    'hold', case when p_state = 'accepted'
      then '{"state":"confirmed","by":null,"cancelled_at":null}'::jsonb end
  ) || case when p_owner_view then jsonb_build_object(
    'rider', jsonb_build_object('display', 'Rider F.', 'initials', 'RF', 'phone_verified', true,
      'member_since', to_char(rider_account.created_at at time zone 'Africa/Cairo', 'Mon YYYY'))
  ) else jsonb_build_object(
    'client_request_id', pg_temp.decision_id(p_slot + 100), 'cancellable', false,
    'driver', jsonb_build_object('display', 'Driver F.', 'initials', 'DF', 'phone_verified', true,
      'member_since', to_char(owner_account.created_at at time zone 'Africa/Cairo', 'Mon YYYY'))
  ) end
  from public.seat_requests q
  join public.rides r on r.id = q.ride_id
  join public.accounts owner_account on owner_account.user_id = pg_temp.decision_id(1)
  join public.accounts rider_account on rider_account.user_id = q.rider_id
  where q.id = pg_temp.decision_target(p_slot)
$$;

select pg_temp.record_decision('accept', 1, 201, 'accept');
select is((select response from pg_temp.decision_results where label = 'accept'),
  jsonb_build_object('result', 'accepted', 'request', pg_temp.expected_decision_view(201, 'accepted', 2, true)),
  'decisions:accept:payload accept returns the exact owner response with a confirmed hold');
select ok((
  select q.status = 'accepted' and q.decided_at between d.started_at and d.ended_at
    and q.closed_at is null and q.closed_by_side is null and q.expired_cause is null
  from public.seat_requests q cross join pg_temp.decision_results d
  where q.id = pg_temp.decision_target(201) and d.label = 'accept'
), 'decisions:accept:state accept records the decision time and leaves the request open');
select is((
  select jsonb_agg(to_jsonb(h) - 'id') from public.seat_holds h where h.ride_id = pg_temp.decision_id(101)
), (
  select jsonb_build_array(jsonb_build_object(
    'request_id', pg_temp.decision_target(201), 'ride_id', pg_temp.decision_id(101), 'seats', 2,
    'status', 'held', 'cancellation_id', null, 'cancelled_at', null, 'created_at', decided_at))
  from public.seat_requests where id = pg_temp.decision_target(201)
), 'decisions:accept:hold accept writes one matching hold at the request decision time');
select is((select seats_taken::integer from public.rides where id = pg_temp.decision_id(101)), 2,
  'decisions:accept:counter accept adds the two held seats to the day');
select ok(pg_temp.decision_invariant(), 'decisions:accept:invariant every ride balances after acceptance');

-- Both riders could request seats before the first acceptance. Three now exceeds the two left.
update public.accounts set phone_verified = false
where user_id in (pg_temp.decision_id(1), pg_temp.decision_id(3));
select pg_temp.decision_refusal(
  'decisions:accept:offerability-first step 6.1 precedes rider verification and seat arithmetic',
  1, 209, 'accept', 'ride_unavailable');
update public.accounts set phone_verified = true where user_id = pg_temp.decision_id(1);
select pg_temp.decision_refusal(
  'decisions:accept:requester-before-seats step 6.2 precedes seat arithmetic',
  1, 209, 'accept', 'requester_unavailable');
update public.accounts set phone_verified = true where user_id = pg_temp.decision_id(3);

create temp table before_short_accept as select pg_temp.decision_snapshot() as snapshot;
select lives_ok($$select pg_temp.record_decision('short', 1, 209, 'accept')$$,
  'decisions:accept:short-no-exception step 6.3 returns a shortage without raising');
select is((select response from pg_temp.decision_results where label = 'short'),
  jsonb_build_object('result', 'seats_unavailable', 'seats_left', 2,
    'request', pg_temp.expected_decision_view(209, 'pending', 2, true)),
  'decisions:accept:seats-unavailable step 6.3 returns the exact pending response with two seats left');
select ok(pg_temp.decision_snapshot() = (select snapshot from pg_temp.before_short_accept)
  and (select status from public.seat_requests where id = pg_temp.decision_target(209)) = 'pending',
  'decisions:accept:short-no-writes a shortage leaves the request pending and writes nothing');
select ok(pg_temp.decision_invariant(), 'decisions:accept:short-invariant every ride balances after the shortage');

-- Step 5 can close a pending request while the day is withdrawn.
select public.review_item(pg_temp.decision_id(1), 'car_owner', 1, 'rejected', 'Decision fixture');
select pg_temp.record_decision('decline', 1, 202, 'decline');
select is((select response from pg_temp.decision_results where label = 'decline'),
  jsonb_build_object('result', 'declined', 'request', pg_temp.expected_decision_view(202, 'declined', 4, true, false)),
  'decisions:decline:payload decline returns the exact owner response on a withdrawn day');
select ok((
  select q.status = 'declined' and q.decided_at between d.started_at and d.ended_at
    and q.closed_at = q.decided_at and q.closed_by_side = 'owner' and q.expired_cause is null
  from public.seat_requests q cross join pg_temp.decision_results d
  where q.id = pg_temp.decision_target(202) and d.label = 'decline'
), 'decisions:decline:state decline sets equal decision and closure times and closes by owner');
select ok(pg_temp.decision_invariant() and not exists (
  select from public.seat_holds where ride_id = pg_temp.decision_id(102)
), 'decisions:decline:invariant decline creates no hold and every ride balances');
select public.review_item(pg_temp.decision_id(1), 'car_owner', 1, 'approved', null);

select pg_temp.record_decision('withdraw', 2, 203, 'withdraw');
select is((select response from pg_temp.decision_results where label = 'withdraw'),
  pg_temp.expected_decision_view(203, 'withdrawn', 4, false),
  'decisions:withdraw:payload withdrawal returns the exact rider view directly');
select ok((
  select q.status = 'withdrawn' and q.closed_at between d.started_at and d.ended_at
    and q.decided_at is null and q.closed_by_side = 'rider' and q.expired_cause is null
  from public.seat_requests q cross join pg_temp.decision_results d
  where q.id = pg_temp.decision_target(203) and d.label = 'withdraw'
), 'decisions:withdraw:state withdrawal closes by rider and leaves decided_at null');
select ok(pg_temp.decision_invariant() and not exists (
  select from public.seat_holds where ride_id = pg_temp.decision_id(103)
) and not exists (
  select from public.cancellations where request_id = pg_temp.decision_target(203)
    or ride_id = pg_temp.decision_id(103)
), 'decisions:withdraw:invariant withdrawal creates no hold or cancellation and every ride balances');

-- Each probe checks request_not_pending, zero writes, and the invariant across all rides.
select pg_temp.decision_refusal(description, case when action = 'withdraw' then 2 else 1 end,
  slot, action, 'request_not_pending')
from (values
  ('decisions:closed:accepted-accept accepted request cannot be accepted again', 201, 'accept'),
  ('decisions:closed:accepted-decline accepted request cannot be declined', 201, 'decline'),
  ('decisions:closed:accepted-withdraw accepted request cannot be withdrawn', 201, 'withdraw'),
  ('decisions:closed:declined-accept declined request cannot be accepted', 202, 'accept'),
  ('decisions:closed:declined-decline declined request cannot be declined again', 202, 'decline'),
  ('decisions:closed:declined-withdraw declined request cannot be withdrawn', 202, 'withdraw'),
  ('decisions:closed:withdrawn-accept withdrawn request cannot be accepted', 203, 'accept'),
  ('decisions:closed:withdrawn-decline withdrawn request cannot be declined', 203, 'decline'),
  ('decisions:closed:withdrawn-withdraw withdrawn request cannot be withdrawn again', 203, 'withdraw'),
  ('decisions:expiry:departed-accept departure takes precedence over the open-for-seats check', 204, 'accept'),
  ('decisions:expiry:departed-decline a departed day makes a stored pending request non-declinable', 204, 'decline'),
  ('decisions:expiry:departed-withdraw a departed day makes a stored pending request non-withdrawable', 204, 'withdraw'),
  ('decisions:expiry:cancelled-day-accept day cancellation takes precedence over the open-for-seats check', 205, 'accept'),
  ('decisions:expiry:cancelled-day-decline day cancellation makes a stored pending request non-declinable', 205, 'decline'),
  ('decisions:expiry:cancelled-day-withdraw day cancellation makes a stored pending request non-withdrawable', 205, 'withdraw'),
  ('decisions:expiry:stopped-series-accept a stopped series takes precedence over the open-for-seats check', 206, 'accept'),
  ('decisions:expiry:stopped-series-decline a stopped series makes a stored pending request non-declinable', 206, 'decline'),
  ('decisions:expiry:stopped-series-withdraw a stopped series makes a stored pending request non-withdrawable', 206, 'withdraw'),
  ('decisions:closed:expired-accept a stored expired request cannot be accepted', 207, 'accept'),
  ('decisions:closed:expired-decline a stored expired request cannot be declined', 207, 'decline'),
  ('decisions:closed:expired-withdraw a stored expired request cannot be withdrawn', 207, 'withdraw'),
  ('decisions:closed:cancelled-accept a stored cancelled request cannot be accepted', 208, 'accept'),
  ('decisions:closed:cancelled-decline a stored cancelled request cannot be declined', 208, 'decline'),
  ('decisions:closed:cancelled-withdraw a stored cancelled request cannot be withdrawn', 208, 'withdraw')
) v(description, slot, action);

-- Compare the complete action event rows after all retries and refusals.
select is((select count(*) from public.pilot_events e
  where not exists (select from pg_temp.decision_event_baseline b where b.id = e.id)),
  3::bigint, 'decisions:events:total the three actions add only three events');
select is((
    select jsonb_agg(to_jsonb(e) - 'id' order by e.id)
    from public.pilot_events e
    where e.event_type = v.event_type
      and not exists (select from pg_temp.decision_event_baseline b where b.id = e.id)
  ), (
    select jsonb_build_array(jsonb_build_object(
      'event_type', v.event_type, 'user_id', pg_temp.decision_id(v.actor),
      'series_id', pg_temp.decision_id(20), 'ride_id', pg_temp.decision_id(v.ride_number),
      'request_id', pg_temp.decision_target(v.slot), 'seats', v.seats,
      'source', null, 'ride_state', null, 'repeat', null, 'ride_count', null,
      'scope', null, 'reason', null, 'day_count', null, 'cause', null,
      'occurred_at', action_time, 'event_day', (action_time at time zone 'Africa/Cairo')::date))
    from public.seat_requests q
    cross join lateral (
      select case when v.slot = 203 then q.closed_at else q.decided_at end as action_time
    ) times
    where q.id = pg_temp.decision_target(v.slot)
  ), v.description)
from (values
  ('decisions:events:accepted exactly one accept event has the owner, request seats, keys and decision time',
    'request_accepted', 1, 101, 201, 2),
  ('decisions:events:declined exactly one decline event has the owner, keys and decision time',
    'request_declined', 1, 102, 202, null),
  ('decisions:events:withdrawn exactly one withdrawal event has the rider, keys and closure time',
    'request_withdrawn', 2, 103, 203, null)
) v(description, event_type, actor, ride_number, slot, seats);

select * from finish();
rollback;
