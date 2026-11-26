begin;
set transaction isolation level read committed;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
-- Spec 13 item 10 (events, AC7) through the writers; the shape matrix of the
-- 3.4 checks is in taw30_schema.test.sql (P-F31). 17 assertions.
-- Written by Claude under owner ruling R-5 (Codex reviews after its reset).
select plan(17);

set local "request.jwt.claim.sub" = '';
set local "request.jwt.claim.role" = '';
set local "request.jwt.claims" = '{}';

create function pg_temp.ev_id(n integer) returns uuid language sql immutable strict as $$
  select ('a3080000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.ev_claims(n integer) returns text language sql as $$
  select set_config('request.jwt.claims', case when n is null then '{}'
    else jsonb_build_object('sub', pg_temp.ev_id(n), 'role', 'authenticated')::text end, true)
$$;

-- 1 owner, 2 and 3 riders.
insert into auth.users(id) select pg_temp.ev_id(n) from generate_series(1, 3) n;
insert into public.communities(id, name) values (pg_temp.ev_id(10), 'TAW-30 events');
update public.legal_documents set is_current = false where is_current;
insert into public.legal_documents(kind, version, is_current) values
  ('terms', 'taw30-events-v1', true), ('privacy', 'taw30-events-v1', true);
insert into public.car_types(id, code, name, passenger_seats)
values (pg_temp.ev_id(11), 'taw30-events', 'TAW-30 events car type', 4);
insert into public.places(id, name) values
  (pg_temp.ev_id(12), 'TAW-30 events origin'), (pg_temp.ev_id(13), 'TAW-30 events destination');
insert into public.routes(id, place_a_id, place_b_id, duration_minutes)
values (pg_temp.ev_id(14), pg_temp.ev_id(12), pg_temp.ev_id(13), 50);

do $$
begin
  for n in 1..3 loop
    perform pg_temp.ev_claims(n);
    perform public.complete_profile(case when n = 1 then 'Driver' else 'Rider' end, 'Fixture',
      pg_temp.ev_id(10), case when n = 1 then 'car_owner' else 'rider' end, true,
      'taw30-events-v1', 'taw30-events-v1');
  end loop;
  perform pg_temp.ev_claims(1);
  perform public.submit_car(pg_temp.ev_id(15), null, 'Events brand', null, 'Events model',
    pg_temp.ev_id(11), 2020, 'ب18');
  perform pg_temp.ev_claims(null);
  perform public.review_item(pg_temp.ev_id(1), 'car_owner', 1, 'approved', null);
end
$$;
update public.accounts set phone_e164 = '+20100308000' || right(user_id::text, 1), phone_verified = true
where user_id in (select pg_temp.ev_id(n) from generate_series(1, 3) n);

-- Ride 100 departed yesterday; rides 101-104 are the next four Cairo weekdays
-- at least two days ahead. All belong to weekdays series 20.
create temp table ev_days as
select 100 as ride_no, ((now() - interval '1 day') at time zone 'Africa/Cairo')::date as d
union all
select (100 + row_number() over (order by d))::integer, d
from (select (now() at time zone 'Africa/Cairo')::date + n as d from generate_series(2, 9) n) x
where extract(dow from d) between 0 and 4
order by 1 limit 5;
insert into public.ride_series(id, owner_id, request_id, route_id, direction, first_date,
  departure_time, flex_minutes, seats_offered, repeat, published_ride_id, published_ride_count)
select pg_temp.ev_id(20), pg_temp.ev_id(1), pg_temp.ev_id(21), pg_temp.ev_id(14), 'a_to_b',
  min(d), '07:00', 0, 4, 'weekdays', pg_temp.ev_id(101), 5 from pg_temp.ev_days;
insert into public.rides(id, series_id, owner_id, route_id, direction, ride_date, departs_at,
  seats_offered, share_code)
select pg_temp.ev_id(ride_no), pg_temp.ev_id(20), pg_temp.ev_id(1), pg_temp.ev_id(14), 'a_to_b', d,
  (d + time '07:00') at time zone 'Africa/Cairo', 4, 'EV' || lpad(ride_no::text, 6, '0')
from pg_temp.ev_days;
set constraints all immediate;

-- Request 200 is stored pending on the departed day, for the sweep.
insert into public.seat_requests(id, rider_id, client_request_id, series_id, ride_id, seats, created_at)
values (pg_temp.ev_id(200), pg_temp.ev_id(3), pg_temp.ev_id(700), pg_temp.ev_id(20), pg_temp.ev_id(100), 1,
  now() - interval '2 days');

create temp table ev_mark as select coalesce(max(id), 0) as last_event_id from public.pilot_events;

-- Calls run as authenticated with the actor's claims; no exception handling,
-- so a missing function or an unexpected error stops the file.
create function pg_temp.ev_call(actor integer, statement text) returns jsonb language plpgsql as $$
declare response jsonb;
begin
  perform pg_temp.ev_claims(actor);
  set local role authenticated;
  execute statement into response;
  reset role;
  perform pg_temp.ev_claims(null);
  return response;
end
$$;
-- Refusal probe: returns the error message (the call's writes roll back with its subtransaction).
create function pg_temp.ev_try(actor integer, statement text) returns text language plpgsql as $$
declare response jsonb;
begin
  perform pg_temp.ev_claims(actor);
  set local role authenticated;
  begin
    execute statement into response;
  exception when others then
    reset role;
    perform pg_temp.ev_claims(null);
    return 'error:' || sqlerrm;
  end;
  reset role;
  perform pg_temp.ev_claims(null);
  return response::text;
end
$$;
create function pg_temp.ev_request(actor integer, client_n integer, ride_no integer, seats integer)
returns uuid language sql as $$
  select (pg_temp.ev_call(actor, format(
    'select public.request_seat(%L::uuid, %L::uuid, %s, null::text, null::text)',
    pg_temp.ev_id(client_n), pg_temp.ev_id(ride_no), seats))->>'request_id')::uuid
$$;

create temp table ev_req(slot integer primary key, id uuid not null);
insert into pg_temp.ev_req values (1, pg_temp.ev_request(2, 701, 101, 2));
insert into pg_temp.ev_req values (2, pg_temp.ev_request(3, 702, 101, 1));
create function pg_temp.r(slot integer) returns uuid language sql stable as $$
  select id from pg_temp.ev_req where ev_req.slot = r.slot
$$;
-- The injection probes below read slots while acting as authenticated.
grant select on pg_temp.ev_req to authenticated;
select pg_temp.ev_call(1, format('select public.decide_request(%L::uuid, %L)', pg_temp.r(1), 'accept'));
select pg_temp.ev_call(1, format('select public.decide_request(%L::uuid, %L)', pg_temp.r(2), 'decline'));
insert into pg_temp.ev_req values (3, pg_temp.ev_request(3, 703, 102, 1));
select pg_temp.ev_call(3, format('select public.withdraw_request(%L::uuid)', pg_temp.r(3)));
select pg_temp.ev_call(2, format('select public.cancel_my_seat(%L::uuid, %L)', pg_temp.r(1), 'found_another_ride'));
insert into pg_temp.ev_req values (4, pg_temp.ev_request(2, 704, 103, 1));
select pg_temp.ev_call(1, format('select public.cancel_my_ride(%L::uuid, %L, array[%L::uuid], %L)',
  pg_temp.ev_id(20), 'chosen_days', pg_temp.ev_id(103), 'car_not_available'));
create temp table ev_sweep as select clock_timestamp() as started, public.expire_seat_requests() as expired;
alter table pg_temp.ev_sweep add column finished timestamptz;
update pg_temp.ev_sweep set finished = clock_timestamp();

create temp view ev_new as
select e.* from public.pilot_events e, pg_temp.ev_mark m where e.id > m.last_event_id;
-- Expected rows carry every column except id; TAW-29-only columns are null.
create function pg_temp.ev_row(event_type text, user_id uuid, ride_no integer, request_id uuid,
  seats integer, scope text, reason text, day_count integer, cause text, occurred_at timestamptz)
returns jsonb language sql stable as $$
  select jsonb_build_object('event_type', event_type, 'user_id', user_id, 'series_id', pg_temp.ev_id(20),
    'ride_id', pg_temp.ev_id(ride_no), 'request_id', request_id, 'seats', seats, 'scope', scope,
    'reason', reason, 'day_count', day_count, 'cause', cause, 'source', null, 'ride_state', null,
    'repeat', null, 'ride_count', null, 'occurred_at', occurred_at,
    'event_day', (occurred_at at time zone 'Africa/Cairo')::date)
$$;
create function pg_temp.ev_actual(kind text) returns setof jsonb language sql stable as $$
  select to_jsonb(e) - 'id' from pg_temp.ev_new e where e.event_type = kind
$$;

select is((select jsonb_object_agg(event_type, n) from (select event_type, count(*) as n
    from pg_temp.ev_new group by event_type) c),
  '{"request_created":4,"request_accepted":1,"request_declined":1,"request_withdrawn":1,
    "seat_cancelled":1,"ride_cancelled":1,"request_expired":2}'::jsonb,
  'events:count each action wrote exactly one event of its type and nothing else was written');
select set_eq($$select * from pg_temp.ev_actual('request_created')$$,
  $$select pg_temp.ev_row('request_created', q.rider_id, null, q.id, q.seats, null, null, null, null, q.created_at)
      || jsonb_build_object('ride_id', q.ride_id)
    from public.seat_requests q where q.id in (select id from pg_temp.ev_req)$$,
  'events:request_created rider, keys, seats and the request creation time');
select set_eq($$select * from pg_temp.ev_actual('request_accepted')$$,
  $$select pg_temp.ev_row('request_accepted', pg_temp.ev_id(1), 101, q.id, 2, null, null, null, null, q.decided_at)
    from public.seat_requests q where q.id = pg_temp.r(1)$$,
  'events:request_accepted owner, keys, seats and the decision time');
select set_eq($$select * from pg_temp.ev_actual('request_declined')$$,
  $$select pg_temp.ev_row('request_declined', pg_temp.ev_id(1), 101, q.id, null, null, null, null, null, q.closed_at)
    from public.seat_requests q where q.id = pg_temp.r(2) and q.decided_at = q.closed_at$$,
  'events:request_declined owner, keys and the decision time');
select set_eq($$select * from pg_temp.ev_actual('request_withdrawn')$$,
  $$select pg_temp.ev_row('request_withdrawn', pg_temp.ev_id(3), 102, q.id, null, null, null, null, null, q.closed_at)
    from public.seat_requests q where q.id = pg_temp.r(3)$$,
  'events:request_withdrawn rider, keys and the withdrawal time');
select set_eq($$select * from pg_temp.ev_actual('seat_cancelled')$$,
  $$select pg_temp.ev_row('seat_cancelled', pg_temp.ev_id(2), 101, c.request_id, null, null,
      'found_another_ride', null, null, c.created_at)
    from public.cancellations c where c.request_id = pg_temp.r(1) and c.actor_side = 'rider'$$,
  'events:seat_cancelled rider, keys, rider reason and the cancellation time');
select set_eq($$select * from pg_temp.ev_actual('ride_cancelled')$$,
  $$select pg_temp.ev_row('ride_cancelled', pg_temp.ev_id(1), 103, null, null, 'chosen_days',
      'car_not_available', 1, null, c.created_at)
    from public.cancellations c where c.actor_side = 'owner' and c.ride_id = pg_temp.ev_id(103)$$,
  'events:ride_cancelled owner, series, first affected day, scope, reason, day count and no request');
select set_eq($$select e from pg_temp.ev_actual('request_expired') e where e->>'cause' = 'ride_cancelled'$$,
  $$select pg_temp.ev_row('request_expired', null, 103, q.id, null, null, null, null, 'ride_cancelled', c.created_at)
    from public.seat_requests q join public.cancellations c on c.ride_id = q.ride_id and c.actor_side = 'owner'
    where q.id = pg_temp.r(4) and q.status = 'expired' and q.closed_at = c.created_at$$,
  'events:request_expired:cancel the cancel stores the expiry with a null user, the request and the cause');
select ok((select count(*) = 1 from pg_temp.ev_actual('request_expired') e
    cross join pg_temp.ev_sweep s
    where e->>'cause' = 'departed' and e->'user_id' = 'null'::jsonb
      and e->>'request_id' = pg_temp.ev_id(200)::text and e->>'ride_id' = pg_temp.ev_id(100)::text
      and e->>'series_id' = pg_temp.ev_id(20)::text
      and (e->>'occurred_at')::timestamptz between s.started and s.finished
      and (e->>'event_day')::date = ((e->>'occurred_at')::timestamptz at time zone 'Africa/Cairo')::date
      and e - array['event_type','user_id','series_id','ride_id','request_id','cause','occurred_at','event_day']
        = '{"seats":null,"scope":null,"reason":null,"day_count":null,"source":null,"ride_state":null,"repeat":null,"ride_count":null}'::jsonb)
    and (select expired = 1 from pg_temp.ev_sweep),
  'events:request_expired:sweep the sweep writes one departed expiry with a null user at its own time');

-- Refusals, replays and reads write no event (spec 10).
create temp table ev_before_quiet as select count(*) as n from public.pilot_events;
create temp table ev_refusals(name text primary key, response text);
insert into pg_temp.ev_refusals values
  ('replay', pg_temp.ev_try(2, format('select public.request_seat(%L::uuid, %L::uuid, 2, null::text, null::text)',
    pg_temp.ev_id(701), pg_temp.ev_id(101)))),
  ('invalid-seats', pg_temp.ev_try(2, format('select public.request_seat(%L::uuid, %L::uuid, 0, null::text, null::text)',
    pg_temp.ev_id(711), pg_temp.ev_id(104)))),
  ('decide-closed', pg_temp.ev_try(1, format('select public.decide_request(%L::uuid, %L)', pg_temp.r(2), 'accept'))),
  ('withdraw-closed', pg_temp.ev_try(3, format('select public.withdraw_request(%L::uuid)', pg_temp.r(3)))),
  ('seat-closed', pg_temp.ev_try(2, format('select public.cancel_my_seat(%L::uuid, %L)', pg_temp.r(1), 'change_of_plans'))),
  ('ride-invalid', pg_temp.ev_try(1, format('select public.cancel_my_ride(%L::uuid, %L, array[%L::uuid], %L)',
    pg_temp.ev_id(20), 'one_day', pg_temp.ev_id(100), 'change_of_plans')));
select ok((select n = (select count(*) from public.pilot_events) from pg_temp.ev_before_quiet)
    and (select (response::jsonb)->>'replayed' = 'true' from pg_temp.ev_refusals where name = 'replay')
    and (select array_agg(response order by name) from pg_temp.ev_refusals where name <> 'replay')
      -- names in order: decide-closed, invalid-seats, ride-invalid, seat-closed, withdraw-closed
      = array['error:request_not_pending', 'error:invalid_seats', 'error:invalid_days',
        'error:request_not_cancellable', 'error:request_not_pending'],
  'events:none-on-refusal a replay and refusals of every writer leave the event count unchanged');

create temp table ev_reads(name text primary key, response jsonb);
insert into pg_temp.ev_reads values
  ('status', pg_temp.ev_call(2, format('select public.get_my_ride_status(%L::uuid)', pg_temp.ev_id(101)))),
  ('detail', pg_temp.ev_call(2, format('select public.get_seat_request(%L::uuid)', pg_temp.r(1)))),
  ('lookup', pg_temp.ev_call(2, format('select public.get_request_by_client_id(%L::uuid)', pg_temp.ev_id(701)))),
  ('list', pg_temp.ev_call(1, format('select public.list_ride_requests(%L::uuid)', pg_temp.ev_id(101)))),
  ('trips', pg_temp.ev_call(2, 'select public.list_my_trips(''upcoming'')')),
  ('series', pg_temp.ev_call(1, 'select public.list_my_series()')),
  ('can', pg_temp.ev_call(2, 'select to_jsonb(public.can_request())'));
select ok((select n = (select count(*) from public.pilot_events) from pg_temp.ev_before_quiet)
    and (select count(*) = 7 from pg_temp.ev_reads where response is not null),
  'events:none-on-read every reader returns without writing an event');
select ok(not exists (select from pg_temp.ev_new e where e.event_day <> (e.occurred_at at time zone 'Africa/Cairo')::date
      or e.series_id is null or (e.event_type <> 'ride_cancelled' and e.request_id is null)
      or (e.event_type = 'request_expired') <> (e.user_id is null)),
  'events:keys every new event has the Cairo event day, a series, a request (except ride_cancelled) and a user unless expired');

-- Injected failures (spec 3.4, 13 item 10): a rejected event insert fails the
-- action, which therefore cannot swallow it; the action's writes roll back with it.
insert into pg_temp.ev_req values (5, pg_temp.ev_request(2, 705, 104, 1));
insert into public.seat_requests(id, rider_id, client_request_id, series_id, ride_id, seats, created_at)
values (pg_temp.ev_id(201), pg_temp.ev_id(2), pg_temp.ev_id(706), pg_temp.ev_id(20), pg_temp.ev_id(100), 1,
  now() - interval '2 days');
create temp table ev_before_inject as
select (select count(*) from public.pilot_events) as events, (select count(*) from public.seat_holds) as holds,
  (select count(*) from public.seat_requests) as requests;

alter table public.pilot_events add constraint tap_events_reject
  check (event_type not in ('request_created', 'request_accepted', 'request_withdrawn', 'request_expired')) not valid;
select pg_temp.ev_claims(3);
set local role authenticated;
select throws_ok(format('select public.request_seat(%L::uuid, %L::uuid, 1, null::text, null::text)',
    pg_temp.ev_id(707), pg_temp.ev_id(104)), '23514', null,
  'events:inject:request_seat a failed request_created insert fails the send');
reset role;
select pg_temp.ev_claims(1);
set local role authenticated;
select throws_ok(format('select public.decide_request(%L::uuid, %L)', pg_temp.r(5), 'accept'), '23514', null,
  'events:inject:accept a failed request_accepted insert fails the acceptance');
reset role;
select pg_temp.ev_claims(2);
set local role authenticated;
select throws_ok(format('select public.withdraw_request(%L::uuid)', pg_temp.r(5)), '23514', null,
  'events:inject:withdraw a failed request_withdrawn insert fails the withdrawal');
reset role;
select pg_temp.ev_claims(null);
select throws_ok('select public.expire_seat_requests()', '23514', null,
  'events:inject:sweep a failed request_expired insert fails the sweep');
alter table public.pilot_events drop constraint tap_events_reject;

select ok((select events = (select count(*) from public.pilot_events)
      and holds = (select count(*) from public.seat_holds)
      and requests = (select count(*) from public.seat_requests) from pg_temp.ev_before_inject)
    and (select status = 'pending' and decided_at is null and closed_at is null
      from public.seat_requests where id = pg_temp.r(5))
    and (select status = 'pending' from public.seat_requests where id = pg_temp.ev_id(201)),
  'events:inject:unchanged the failed actions left requests, holds and events as they were');

select * from finish();
rollback;
