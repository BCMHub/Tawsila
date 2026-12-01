begin;
set transaction isolation level read committed;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(47);

-- R-3: Held-lock try_again cases belong in concurrency.sh (spec 8.2).

set local "request.jwt.claim.sub" = '';
set local "request.jwt.claim.role" = '';
set local "request.jwt.claims" = '{}';

create function pg_temp.expiry_id(n integer) returns uuid language sql immutable strict as $$
  select ('a30e0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

-- Driver and two riders. Rider 3 holds seats on the tie and short-accept days.
insert into auth.users(id) select pg_temp.expiry_id(n) from generate_series(1, 3) n;
insert into public.communities(id, name) values (pg_temp.expiry_id(10), 'TAW-30 expiry');
update public.legal_documents set is_current = false where is_current;
insert into public.legal_documents(kind, version, is_current) values
  ('terms', 'taw30-expiry-v1', true), ('privacy', 'taw30-expiry-v1', true);
insert into public.car_types(id, code, name, passenger_seats)
values (pg_temp.expiry_id(11), 'taw30-expiry', 'TAW-30 expiry car type', 4);
insert into public.places(id, name) values
  (pg_temp.expiry_id(12), 'TAW-30 expiry origin'),
  (pg_temp.expiry_id(13), 'TAW-30 expiry destination');
insert into public.routes(id, place_a_id, place_b_id, duration_minutes)
values (pg_temp.expiry_id(14), pg_temp.expiry_id(12), pg_temp.expiry_id(13), 50);

create function pg_temp.expiry_claims(n integer) returns text language sql as $$
  select set_config('request.jwt.claims', case when n is null then '{}'
    else jsonb_build_object('sub', pg_temp.expiry_id(n), 'role', 'authenticated')::text end, true)
$$;

do $$
begin
  for n in 1..3 loop
    perform pg_temp.expiry_claims(n);
    perform public.complete_profile(
      case when n = 1 then 'Driver' else 'Rider' end, 'Fixture', pg_temp.expiry_id(10),
      case when n = 1 then 'car_owner' else 'rider' end, true, 'taw30-expiry-v1', 'taw30-expiry-v1');
  end loop;
  perform pg_temp.expiry_claims(1);
  perform public.submit_car(pg_temp.expiry_id(15), null, 'Expiry brand', null, 'Expiry model',
    pg_temp.expiry_id(11), 2020, 'ب15');
  perform pg_temp.expiry_claims(null);
  perform public.review_item(pg_temp.expiry_id(1), 'car_owner', 1, 'approved', null);
end
$$;

update public.accounts
set phone_e164 = '+20100300400' || right(user_id::text, 1), phone_verified = true
where user_id in (select pg_temp.expiry_id(n) from generate_series(1, 3) n);

create function pg_temp.expiry_call(p_actor int, p_sql text)
returns jsonb language plpgsql as $$
declare
  result jsonb;
begin
  perform pg_temp.expiry_claims(p_actor);
  set local role authenticated;
  execute p_sql into result;
  reset role;
  perform pg_temp.expiry_claims(null);
  return result;
end
$$;

-- F60 uses two scheduled days on a stopped series, one on each side of
-- its scheduled departure at read time. If the stop was over 48 hours
-- ago the future trip is outside the rider's Upcoming closed-item window.
create temp table expiry_days as
with cairo as (select (now() at time zone 'Africa/Cairo')::date as today),
dates as (
  select
    (select max(today - n) from generate_series(1, 7) n where extract(dow from today - n) between 0 and 4) as past_day,
    (select min(today + n) from generate_series(1, 7) n where extract(dow from today + n) between 0 and 4) as future_day
  from cairo
),
days as (
  select v.*, case when past then past_day else future_day end as ride_date
  from dates cross join (values
    (101, 21, true,  time '07:00', 'departed',       'departed'),
    (102, 22, false, time '08:00', 'ride_cancelled', 'cancelled'),
    (103, 23, false, time '09:00', 'ride_cancelled', 'cancelled'),
    (104, 23, true,  time '09:00', 'ride_cancelled', 'cancelled'),
    (105, 25, true,  time '10:00', 'departed',       'departed'),  -- F87
    (106, 26, true,  time '11:00', 'ride_cancelled', 'departed'),  -- F94
    (107, 27, false, time '12:00', 'ride_cancelled', 'cancelled'), -- ride cancels first
    (108, 28, false, time '13:00', 'ride_cancelled', 'cancelled'), -- series cancels first
    (109, 29, false, time '14:00', 'departed',       'departed')   -- AC4 short accept
  ) v(ride_no, series_no, past, departure_time, cause, day_state)
)
select *, (ride_date + departure_time) at time zone 'Africa/Cairo' as departs_at,
  pg_temp.expiry_id(ride_no) as ride_id,
  pg_temp.expiry_id(series_no) as series_id,
  pg_temp.expiry_id(ride_no + 100) as request_id,
  pg_temp.expiry_id(ride_no + 200) as client_id
from days;

insert into public.ride_series(id, owner_id, request_id, route_id, direction, first_date,
  departure_time, flex_minutes, seats_offered, repeat, published_ride_id, published_ride_count)
select series_id, pg_temp.expiry_id(1), pg_temp.expiry_id(series_no + 30), pg_temp.expiry_id(14),
  'a_to_b', min(ride_date), departure_time, 0, 4, 'weekdays',
  (array_agg(ride_id order by ride_date))[1], count(*)::smallint
from pg_temp.expiry_days
group by series_id, series_no, departure_time;

insert into public.rides(id, series_id, owner_id, route_id, direction, ride_date, departs_at,
  seats_offered, seats_taken, share_code)
select ride_id, series_id, pg_temp.expiry_id(1), pg_temp.expiry_id(14), 'a_to_b', ride_date, departs_at,
  4, case when ride_no in (106, 109) then 3 else 0 end, 'EX' || lpad(ride_no::text, 6, '0')
from pg_temp.expiry_days;
set constraints all immediate;

insert into public.seat_requests(id, rider_id, client_request_id, series_id, ride_id, seats, created_at)
select request_id, pg_temp.expiry_id(2), client_id, series_id, ride_id, 2,
  least(now(), departs_at) - interval '10 days'
from pg_temp.expiry_days;

insert into public.seat_requests(id, rider_id, client_request_id, series_id, ride_id, seats,
  status, created_at, decided_at)
select pg_temp.expiry_id(ride_no + 300), pg_temp.expiry_id(3), pg_temp.expiry_id(ride_no + 400),
  series_id, ride_id, 3, 'accepted', least(now(), departs_at) - interval '10 days',
  least(now(), departs_at) - interval '9 days'
from pg_temp.expiry_days where ride_no in (106, 109);

insert into public.seat_holds(id, request_id, ride_id, seats, status, created_at)
select pg_temp.expiry_id(d.ride_no + 500), q.id, q.ride_id, q.seats, 'held', q.decided_at
from pg_temp.expiry_days d
join public.seat_requests q on q.id = pg_temp.expiry_id(d.ride_no + 300);

-- F72 recovery writes are made by the owner. Ride 102 is cancelled after
-- the test transaction starts, so its timestamp is past at RPC call time.
update public.rides r set status = 'cancelled', cancelled_at = v.at
from (values (102, clock_timestamp()), (107, now() - interval '3 minutes'),
             (108, now() - interval '1 minute')) v(ride_no, at)
where r.id = pg_temp.expiry_id(v.ride_no);

update public.ride_series s set status = 'cancelled', cancelled_at = v.at
from (
  select series_id, case ride_no
    when 104 then departs_at - interval '1 minute'
    when 105 then departs_at + interval '1 minute'
    when 106 then departs_at
    when 107 then now() - interval '1 minute'
    when 108 then now() - interval '3 minutes'
  end as at
  from pg_temp.expiry_days where ride_no in (104, 105, 106, 107, 108)
) v where s.id = v.series_id;

create function pg_temp.expiry_seats_balance() returns boolean language sql stable as $$
  select not exists (
    select from public.rides r
    where r.seats_taken <> coalesce((
      select sum(h.seats) from public.seat_holds h where h.ride_id = r.id and h.status = 'held'
    ), 0)
  )
$$;

create function pg_temp.expiry_snapshot() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'requests', (select jsonb_agg(to_jsonb(q) order by q.id) from public.seat_requests q),
    'holds', (select jsonb_agg(to_jsonb(h) order by h.id) from public.seat_holds h),
    'rides', (select jsonb_agg(to_jsonb(r) order by r.id) from public.rides r),
    'series', (select jsonb_agg(to_jsonb(s) order by s.id) from public.ride_series s),
    'cancellations', (select jsonb_agg(to_jsonb(c) order by c.id) from public.cancellations c),
    'events', (select jsonb_agg(to_jsonb(e) order by e.id) from public.pilot_events e)
  )
$$;

create temp table expiry_before as select pg_temp.expiry_snapshot() as snapshot;
create temp table expiry_short as
select pg_temp.expiry_call(1, format('select public.decide_request(%L::uuid, %L::text)',
  pg_temp.expiry_id(209), 'accept')) as response;

select ok(response @> '{"result":"seats_unavailable","seats_left":1,"request":{"state":"pending","hold":null}}'::jsonb
  and pg_temp.expiry_snapshot() = snapshot and pg_temp.expiry_seats_balance(),
  'expiry:ac4:short-accept shortage returns the pending view and writes nothing')
from pg_temp.expiry_short cross join pg_temp.expiry_before;

select ok(items @> jsonb_build_array(jsonb_build_object(
    'item_key', 'trip:' || pg_temp.expiry_id(209), 'request', jsonb_build_object('state', 'pending'))),
  'expiry:ac4:upcoming the short request is still pending in Upcoming before departure')
from (select pg_temp.expiry_call(2, 'select public.list_my_trips(''upcoming'')')->'items' as items) t;

-- Move the same AC4 day and its series anchor to a past weekday to cross the
-- departure boundary deterministically while retaining both request IDs.
update public.rides r set ride_date = d.ride_date,
  departs_at = (d.ride_date + time '14:00') at time zone 'Africa/Cairo'
from pg_temp.expiry_days d where d.ride_no = 101 and r.id = pg_temp.expiry_id(109);
update public.ride_series s set first_date = r.ride_date
from public.rides r where r.id = pg_temp.expiry_id(109) and s.id = r.series_id;

-- Expected closure timestamps deliberately select the winning source per
-- fixture. This stays independent of the production earliest-trigger logic.
create temp view expiry_expected as
select d.*, r.departs_at as actual_departure, q.seats,
  e.closed_at, jsonb_build_object('state', 'expired', 'expired_cause', d.cause,
    'closed_by_side', case when d.cause = 'departed' then 'system' else 'owner' end,
    'closed_at', e.closed_at) as fields
from pg_temp.expiry_days d
join public.rides r on r.id = d.ride_id
join public.ride_series s on s.id = d.series_id
join public.seat_requests q on q.id = d.request_id
cross join lateral (values (case d.ride_no
  when 102 then r.cancelled_at
  when 103 then s.cancelled_at
  when 104 then s.cancelled_at
  when 106 then r.departs_at
  when 107 then r.cancelled_at
  when 108 then s.cancelled_at
  else r.departs_at
end)) e(closed_at);

update pg_temp.expiry_before set snapshot = pg_temp.expiry_snapshot();

select ok(
  to_jsonb(public.taw30_request_state(e.request_id, e.closed_at - interval '1 second'))->>'state' = 'pending'
  and to_jsonb(public.taw30_request_state(e.request_id, e.closed_at)) @> e.fields
  and to_jsonb(public.taw30_request_state(e.request_id, clock_timestamp())) @> e.fields,
  v.description)
from (values
  (101, 'expiry:state:departure departure expires at the boundary as system'),
  (102, 'expiry:state:ride-cancel a future cancelled ride expires at its cancellation as owner'),
  (103, 'expiry:state:series-cancel a future scheduled day expires at the series stop as owner'),
  (104, 'expiry:state:f60-after the series stop remains the first trigger after scheduled departure'),
  (105, 'expiry:state:f87 departure wins over a later series stop'),
  (106, 'expiry:state:f94 cancellation wins the exact series-stop tie'),
  (107, 'expiry:state:earliest-ride ride cancellation wins over a later series cancellation'),
  (108, 'expiry:state:earliest-series series cancellation wins over a later ride cancellation'),
  (109, 'expiry:state:ac4 the short request expires at its departure')
) v(ride_no, description)
join pg_temp.expiry_expected e using (ride_no)
order by v.ride_no;

-- Every public reader that exposes a request view uses the same closure as
-- the owner-only helper. Owner Recent exposes the documented smaller shape.
create function pg_temp.expiry_readers_match(p_ride_no int) returns boolean language plpgsql as $$
declare
  e record;
  request_view jsonb;
  ride_status jsonb;
  board jsonb;
  rider_upcoming jsonb;
  rider_past jsonb;
  owner_upcoming jsonb;
  owner_past jsonb;
  trip_item jsonb;
  drive_item jsonb;
begin
  select * into strict e from pg_temp.expiry_expected where ride_no = p_ride_no;
  request_view := e.fields || jsonb_build_object('request_id', e.request_id, 'day_state', e.day_state);
  ride_status := pg_temp.expiry_call(2, format('select public.get_my_ride_status(%L::uuid)', e.ride_id));
  board := pg_temp.expiry_call(1, format('select public.list_ride_requests(%L::uuid)', e.ride_id));
  rider_upcoming := pg_temp.expiry_call(2, 'select public.list_my_trips(''upcoming'')');
  rider_past := pg_temp.expiry_call(2, 'select public.list_my_trips(''past'')');
  owner_upcoming := pg_temp.expiry_call(1, 'select public.list_my_trips(''upcoming'')');
  owner_past := pg_temp.expiry_call(1, 'select public.list_my_trips(''past'')');
  trip_item := jsonb_build_object('item_key', 'trip:' || e.request_id, 'request', request_view);
  drive_item := jsonb_build_object('item_key', 'drive:' || e.ride_id, 'day_state', e.day_state);

  return pg_temp.expiry_call(2, format('select public.get_seat_request(%L::uuid)', e.request_id)) @> request_view
    and pg_temp.expiry_call(1, format('select public.get_seat_request(%L::uuid)', e.request_id)) @> request_view
    and pg_temp.expiry_call(2, format('select public.get_request_by_client_id(%L::uuid)', e.client_id))
      @> jsonb_build_object('request', request_view)
    and ride_status @> jsonb_build_object('day_state', e.day_state, 'can_request', 'ride_unavailable',
      'requests', jsonb_build_array(request_view))
    and board @> jsonb_build_object('day_state', e.day_state)
    and board->'pending' = '[]'::jsonb
    and case when e.closed_at > clock_timestamp() - interval '48 hours' then
      board->'recent' @> jsonb_build_array(
        (e.fields - 'expired_cause') || jsonb_build_object('request_id', e.request_id))
      else board->'recent' = '[]'::jsonb end
    and case when e.actual_departure <= clock_timestamp() then
      rider_past->'items' @> jsonb_build_array(trip_item)
      and owner_past->'items' @> jsonb_build_array(drive_item)
      and not exists (select from jsonb_array_elements(rider_upcoming->'items') item
        where item->>'item_key' = trip_item->>'item_key')
      and not exists (select from jsonb_array_elements(owner_upcoming->'items') item
        where item->>'item_key' = drive_item->>'item_key')
    else
      owner_upcoming->'items' @> jsonb_build_array(drive_item)
      and case when e.closed_at > clock_timestamp() - interval '48 hours' then
        rider_upcoming->'items' @> jsonb_build_array(trip_item)
      else not exists (select from jsonb_array_elements(rider_upcoming->'items') item
        where item->>'item_key' = trip_item->>'item_key') end
    end
    and rider_upcoming->'next' = 'null'::jsonb
    and owner_upcoming->'next' = 'null'::jsonb;
end
$$;

select ok(pg_temp.expiry_readers_match(v.ride_no), v.description)
from (values
  (101, 'expiry:read:departure readers agree on departure and show the trip in Past'),
  (102, 'expiry:read:ride-cancel readers agree on expiry of a future cancelled day'),
  (103, 'expiry:read:f60-before the scheduled day of a stopped series is cancelled before departure and never Next'),
  (104, 'expiry:read:f60-after the scheduled day of a stopped series stays cancelled after departure and never Next'),
  (105, 'expiry:read:f87 readers show departure before the later stop'),
  (106, 'expiry:read:f94 readers show ride_cancelled expiry on a departed day'),
  (107, 'expiry:read:earliest-ride readers retain the earlier ride cancellation time'),
  (108, 'expiry:read:earliest-series readers retain the earlier series cancellation time'),
  (109, 'expiry:read:ac4 the short request has moved from Upcoming to Past as expired')
) v(ride_no, description)
order by v.ride_no;

select ok(pg_temp.expiry_call(3, format('select public.get_seat_request(%L::uuid)', pg_temp.expiry_id(406)))
    @> '{"state":"accepted","day_state":"departed","cancellable":false,"hold":{"state":"departed"}}'::jsonb
  and exists (select from public.seat_holds where request_id = pg_temp.expiry_id(406) and status = 'held')
  and pg_temp.expiry_call(1, format('select public.list_ride_requests(%L::uuid)', pg_temp.expiry_id(106)))
    ->'riders' @> jsonb_build_array(jsonb_build_object('request_id', pg_temp.expiry_id(406), 'hold_state', 'departed'))
  and pg_temp.expiry_call(3, 'select public.list_my_trips(''upcoming'')')->'next' = 'null'::jsonb,
  'expiry:f94:accepted the accepted request and held seat survive the tie and the hold view is departed');

create function pg_temp.expiry_refusal(p_actor int, p_sql text) returns text language plpgsql as $$
begin
  perform pg_temp.expiry_call(p_actor, p_sql);
  raise sqlstate 'ZX001' using message = 'RPC returned instead of refusing';
exception when others then
  return sqlstate || ':' || sqlerrm;
end
$$;

select is(array[
    pg_temp.expiry_refusal(2, format('select public.withdraw_request(%L::uuid)', e.request_id)),
    pg_temp.expiry_refusal(1, format('select public.decide_request(%L::uuid, %L::text)', e.request_id, 'decline')),
    pg_temp.expiry_refusal(1, format('select public.decide_request(%L::uuid, %L::text)', e.request_id, 'accept'))
  ], array_fill('P0001:request_not_pending'::text, array[3]), v.description)
from (values
  (101, 'expiry:write:departure withdraw decline and accept refuse after departure'),
  (102, 'expiry:write:ride-cancel withdraw decline and accept refuse after an out-of-band day cancellation'),
  (103, 'expiry:write:series-cancel withdraw decline and accept refuse after an out-of-band series stop'),
  (104, 'expiry:write:f60-after withdraw decline and accept still refuse after the stopped day passes'),
  (105, 'expiry:write:f87 withdraw decline and accept refuse on a day that departed before the stop'),
  (106, 'expiry:write:f94 withdraw decline and accept refuse at the series-stop tie outcome'),
  (107, 'expiry:write:earliest-ride withdraw decline and accept refuse when ride cancellation wins'),
  (108, 'expiry:write:earliest-series withdraw decline and accept refuse when series cancellation wins'),
  (109, 'expiry:write:ac4 withdraw decline and accept refuse once the short request expires')
) v(ride_no, description)
join pg_temp.expiry_expected e using (ride_no)
order by v.ride_no;

select is(
  (select count(*) from pg_temp.expiry_expected e
    where pg_temp.expiry_call(2, format('select public.request_seat(%L::uuid, %L::uuid, %s, null, null)',
      e.client_id, e.ride_id, e.seats)) =
      jsonb_build_object('request_id', e.request_id, 'state', 'expired', 'replayed', true)),
  9::bigint, 'expiry:write:replay request replay reports effective expiry for every fixture');
select ok(pg_temp.expiry_snapshot() = snapshot and pg_temp.expiry_seats_balance(),
  'expiry:pre-sweep:no-writes readers replays and refusals preserve stored pending rows holds seats and events')
from pg_temp.expiry_before;

create temp table expiry_sweep as select clock_timestamp() as started_at,
  (select coalesce(max(id), 0) from public.pilot_events) as last_event_id;
alter table pg_temp.expiry_sweep add column changed integer;
update pg_temp.expiry_sweep set changed = public.expire_seat_requests();
select is(changed, 9, 'expiry:sweep:count the first sweep stores every due pending request')
from pg_temp.expiry_sweep;

select ok(
  jsonb_build_object('state', q.status, 'expired_cause', q.expired_cause,
    'closed_by_side', q.closed_by_side, 'closed_at', q.closed_at) = e.fields
  and to_jsonb(public.taw30_request_state(e.request_id, clock_timestamp())) @> e.fields, v.description)
from (values
  (101, 'expiry:sweep:departure stores departure time and system closure'),
  (102, 'expiry:sweep:ride-cancel stores the day cancellation time and owner closure'),
  (103, 'expiry:sweep:series-cancel stores the series stop time and owner closure'),
  (104, 'expiry:sweep:f60-after stores the earlier stop even after departure'),
  (105, 'expiry:sweep:f87 stores departure before the later series stop'),
  (106, 'expiry:sweep:f94 stores owner cancellation at the tied timestamp'),
  (107, 'expiry:sweep:earliest-ride stores the earlier ride cancellation'),
  (108, 'expiry:sweep:earliest-series stores the earlier series cancellation'),
  (109, 'expiry:sweep:ac4 stores the short request as expired only after departure')
) v(ride_no, description)
join pg_temp.expiry_expected e using (ride_no)
left join public.seat_requests q on q.id = e.request_id
order by v.ride_no;

select ok((select count(*) from public.pilot_events p where p.id > s.last_event_id) = 9
  and not exists (
    select from pg_temp.expiry_expected e where (
      select count(*) from public.pilot_events p
      where p.id > s.last_event_id and p.event_type = 'request_expired'
        and p.request_id = e.request_id and p.ride_id = e.ride_id and p.series_id = e.series_id
        and p.cause = e.cause and p.user_id is null
        and p.occurred_at between s.started_at and clock_timestamp()
        and p.event_day = (p.occurred_at at time zone 'Africa/Cairo')::date
    ) <> 1
  ), 'expiry:sweep:events each expiry emits exactly one attributed event with a null user')
from pg_temp.expiry_sweep s;

select ok(pg_temp.expiry_snapshot() - 'events' - 'requests' = snapshot - 'events' - 'requests'
  and pg_temp.expiry_seats_balance()
  and exists (select from public.seat_requests where id = pg_temp.expiry_id(406) and status = 'accepted')
  and pg_temp.expiry_call(3, format('select public.get_seat_request(%L::uuid)', pg_temp.expiry_id(406)))
    @> '{"state":"accepted","day_state":"departed","hold":{"state":"departed"}}'::jsonb,
  'expiry:sweep:preserves-seats sweeping pending requests preserves the accepted tie request and all held seats')
from pg_temp.expiry_before;

update pg_temp.expiry_before set snapshot = pg_temp.expiry_snapshot();
select is(public.expire_seat_requests()::bigint, 0::bigint, 'expiry:sweep:second the second unchanged sweep returns zero');
select ok(pg_temp.expiry_snapshot() = snapshot and pg_temp.expiry_seats_balance(),
  'expiry:sweep:idempotent the second sweep changes no data and writes no duplicate event')
from pg_temp.expiry_before;

-- The harness quiesces the job without changing its schedule; cron-run.sh
-- separately supplies actual scheduler evidence for both jobs.
select is((select schedule from cron.job where jobname = 'taw30-expire-seat-requests'),
  '*/5 * * * *', 'expiry:cron:schedule the expiry job has the five-minute schedule');

select * from finish();
rollback;
