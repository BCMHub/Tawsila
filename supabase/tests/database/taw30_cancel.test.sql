begin;
set transaction isolation level read committed;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(60);

-- R-3: Held-lock try_again cases belong in concurrency.sh (spec 8.2).

set local "request.jwt.claim.sub" = '';
set local "request.jwt.claim.role" = '';
set local "request.jwt.claims" = '{}';

create function pg_temp.cancel_id(n integer) returns uuid language sql immutable strict as $$
  select ('a30d0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

-- Driver and three riders with independent requests on the same days.
insert into auth.users(id) select pg_temp.cancel_id(n) from generate_series(1, 4) n;
insert into public.communities(id, name) values (pg_temp.cancel_id(10), 'TAW-30 cancels');
update public.legal_documents set is_current = false where is_current;
insert into public.legal_documents(kind, version, is_current) values
  ('terms', 'taw30-cancels-v1', true), ('privacy', 'taw30-cancels-v1', true);
insert into public.car_types(id, code, name, passenger_seats)
values (pg_temp.cancel_id(11), 'taw30-cancels', 'TAW-30 cancels car type', 4);
insert into public.places(id, name) values
  (pg_temp.cancel_id(12), 'TAW-30 cancels origin'),
  (pg_temp.cancel_id(13), 'TAW-30 cancels destination');
insert into public.routes(id, place_a_id, place_b_id, duration_minutes)
values (pg_temp.cancel_id(14), pg_temp.cancel_id(12), pg_temp.cancel_id(13), 50);

create function pg_temp.cancel_claims(n integer) returns text language sql as $$
  select set_config('request.jwt.claims', case when n is null then '{}'
    else jsonb_build_object('sub', pg_temp.cancel_id(n), 'role', 'authenticated')::text end, true)
$$;

do $$
begin
  for n in 1..4 loop
    perform pg_temp.cancel_claims(n);
    perform public.complete_profile(
      case when n = 1 then 'Driver' else 'Rider' end, 'Fixture', pg_temp.cancel_id(10),
      case when n = 1 then 'car_owner' else 'rider' end, true, 'taw30-cancels-v1', 'taw30-cancels-v1');
  end loop;
  perform pg_temp.cancel_claims(1);
  perform public.submit_car(pg_temp.cancel_id(15), null, 'Cancel brand', null, 'Cancel model',
    pg_temp.cancel_id(11), 2020, 'ب14');
  perform pg_temp.cancel_claims(null);
  perform public.review_item(pg_temp.cancel_id(1), 'car_owner', 1, 'approved', null);
end
$$;

update public.accounts
set phone_e164 = '+20100300300' || right(user_id::text, 1), phone_verified = true
where user_id in (select pg_temp.cancel_id(n) from generate_series(1, 4) n);

-- Series 20 exercises all three owner scopes, using 106 for departure history.
-- Series 21–23 are once rides, 24 is a zero-day stop, 25 is F65, and 26
-- is the operator fixture. The rider also cancels seats on weekday 105.
create temp table cancel_dates as
with cairo as (select (now() at time zone 'Africa/Cairo')::date as today),
future_weekdays as (
  select today + n as day, row_number() over (order by n) as slot
  from cairo cross join generate_series(1, 13) n
  where extract(dow from today + n) between 0 and 4
),
past_weekday as (
  select max(today - n) as day from cairo cross join generate_series(1, 7) n
  where extract(dow from today - n) between 0 and 4
)
select v.series_no, v.ride_no, coalesce(f.day, p.day) as ride_date, v.departure_time
from (values
  (20, 101, 1, time '07:00'), (20, 102, 2, time '07:00'),
  (20, 103, 3, time '07:00'), (20, 104, 4, time '07:00'),
  (20, 105, 5, time '07:00'), (20, 106, 0, time '07:00'),
  (21, 111, 1, time '10:00'), (22, 112, 2, time '10:00'),
  (23, 113, 0, time '10:00'), (24, 114, 0, time '13:00'),
  (25, 115, 1, time '13:00'), (26, 116, 1, time '16:00'),
  (26, 117, 2, time '16:00')
) v(series_no, ride_no, slot, departure_time)
left join future_weekdays f on f.slot = v.slot
cross join past_weekday p;

insert into public.ride_series(id, owner_id, request_id, route_id, direction, first_date,
  departure_time, flex_minutes, seats_offered, repeat, published_ride_id, published_ride_count)
select pg_temp.cancel_id(series_no), pg_temp.cancel_id(1), pg_temp.cancel_id(series_no + 30),
  pg_temp.cancel_id(14), 'a_to_b', min(ride_date), departure_time, 0, 4,
  case when series_no between 21 and 23 then 'once' else 'weekdays' end,
  (array_agg(pg_temp.cancel_id(ride_no) order by ride_date))[1], count(*)::smallint
from pg_temp.cancel_dates
group by series_no, departure_time;

insert into public.rides(id, series_id, owner_id, route_id, direction, ride_date, departs_at,
  seats_offered, share_code)
select pg_temp.cancel_id(ride_no), pg_temp.cancel_id(series_no), pg_temp.cancel_id(1),
  pg_temp.cancel_id(14), 'a_to_b', ride_date, (ride_date + departure_time) at time zone 'Africa/Cairo',
  4, 'CA' || lpad(ride_no::text, 6, '0')
from pg_temp.cancel_dates;
set constraints all immediate;

-- Seed valid request/hold pairs directly so the starting states and IDs are fixed.
-- Every occupied day has a two-seat hold and an independent pending request.
create temp table cancel_request_fixtures (
  request_no int primary key, ride_no int, rider_no int, state text, seats smallint
);
insert into pg_temp.cancel_request_fixtures
select ride_no + 100, ride_no, 2, 'accepted', 2
from pg_temp.cancel_dates;
insert into pg_temp.cancel_request_fixtures
select ride_no + 200, ride_no, 3, 'pending', 1
from pg_temp.cancel_dates where ride_no not in (113, 114);
insert into pg_temp.cancel_request_fixtures values
  (411, 111, 4, 'accepted', 1), (405, 105, 4, 'accepted', 1),
  (421, 111, 2, 'declined', 1), (422, 111, 2, 'withdrawn', 1),
  (423, 113, 3, 'expired', 1);

insert into public.seat_requests(id, rider_id, client_request_id, series_id, ride_id, seats,
  status, created_at, expired_cause, decided_at, closed_at, closed_by_side)
select pg_temp.cancel_id(q.request_no), pg_temp.cancel_id(q.rider_no), pg_temp.cancel_id(q.request_no + 1000),
  r.series_id, r.id, q.seats, q.state, least(now(), r.departs_at) - interval '3 hours',
  case when q.state = 'expired' then 'departed' end,
  case when q.state in ('accepted','declined') then least(now(), r.departs_at) - interval '2 hours' end,
  case q.state when 'expired' then r.departs_at
    when 'declined' then now() - interval '2 hours'
    when 'withdrawn' then now() - interval '1 hour' end,
  case q.state when 'expired' then 'system' when 'declined' then 'owner' when 'withdrawn' then 'rider' end
from pg_temp.cancel_request_fixtures q
join public.rides r on r.id = pg_temp.cancel_id(q.ride_no);

insert into public.seat_holds(id, request_id, ride_id, seats, status, created_at)
select pg_temp.cancel_id(f.request_no + 2000), q.id, q.ride_id, q.seats, 'held', q.decided_at
from pg_temp.cancel_request_fixtures f
join public.seat_requests q on q.id = pg_temp.cancel_id(f.request_no)
where f.state = 'accepted';

update public.rides r set seats_taken = occupied.seats
from (select ride_id, sum(seats) as seats from public.seat_holds group by ride_id) occupied
where r.id = occupied.ride_id;

-- F65: a series was stopped out of band. Its future ride is still scheduled.
update public.ride_series set status = 'cancelled', cancelled_at = now() - interval '1 minute'
where id = pg_temp.cancel_id(25);

create function pg_temp.cancel_call(p_actor int, p_sql text)
returns jsonb language plpgsql as $$
declare
  result jsonb;
begin
  perform pg_temp.cancel_claims(p_actor);
  set local role authenticated;
  execute p_sql into result;
  reset role;
  perform pg_temp.cancel_claims(null);
  return result;
end
$$;

create function pg_temp.cancel_ids(p_days int[]) returns uuid[] language sql immutable strict as $$
  select array(select pg_temp.cancel_id(n) from unnest(p_days) with ordinality d(n, pos) order by pos)
$$;

create function pg_temp.cancel_seat_sql(p_request int, p_reason text) returns text language sql immutable as $$
  select format('select public.cancel_my_seat(%L::uuid, %L::text)', pg_temp.cancel_id(p_request), p_reason)
$$;

create function pg_temp.cancel_ride_sql(p_series int, p_scope text, p_days int[], p_reason text)
returns text language sql immutable as $$
  select format('select public.cancel_my_ride(%L::uuid, %L::text, %L::uuid[], %L::text)',
    pg_temp.cancel_id(p_series), p_scope, pg_temp.cancel_ids(p_days), p_reason)
$$;

create function pg_temp.cancel_invariant() returns boolean language sql stable as $$
  select not exists (
    select from public.rides r
    where r.seats_taken not between 0 and r.seats_offered
      or r.seats_taken <> coalesce((
        select sum(h.seats) from public.seat_holds h where h.ride_id = r.id and h.status = 'held'
      ), 0)
  )
$$;

create function pg_temp.cancel_snapshot() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'requests', (select jsonb_agg(to_jsonb(q) order by q.id) from public.seat_requests q),
    'holds', (select jsonb_agg(to_jsonb(h) order by h.id) from public.seat_holds h),
    'rides', (select jsonb_agg(to_jsonb(r) order by r.id) from public.rides r),
    'series', (select jsonb_agg(to_jsonb(s) order by s.id) from public.ride_series s),
    'cancellations', (select coalesce(jsonb_agg(to_jsonb(c) order by c.id), '[]') from public.cancellations c),
    'events', (select coalesce(jsonb_agg(to_jsonb(e) order by e.id), '[]') from public.pilot_events e),
    'accounts', (select jsonb_agg(to_jsonb(a) order by a.user_id) from public.accounts a)
  )
$$;

-- Retain SQLSTATE, message and constraint diagnostics, including when the call
-- unexpectedly succeeds. Check the snapshot and invariant after the probe.
create function pg_temp.cancel_error(p_description text, p_actor int, p_sql text,
  p_message text, p_constraint text default null)
returns text language plpgsql as $$
declare
  before_call jsonb := pg_temp.cancel_snapshot();
  actual_state text;
  actual_message text;
  actual_constraint text;
begin
  begin
    perform pg_temp.cancel_call(p_actor, p_sql);
    raise sqlstate 'ZX001' using message = 'RPC returned instead of raising';
  exception when others then
    get stacked diagnostics actual_state = returned_sqlstate, actual_message = message_text,
      actual_constraint = constraint_name;
  end;
  return is(
    jsonb_build_object('sqlstate', actual_state,
      'error', case when p_constraint is null then actual_message else actual_constraint end,
      'unchanged', pg_temp.cancel_snapshot() = before_call, 'seat_invariant', pg_temp.cancel_invariant()),
    jsonb_build_object('sqlstate', case when p_constraint is null then 'P0001' else '23514' end,
      'error', coalesce(p_constraint, p_message), 'unchanged', true, 'seat_invariant', true),
    p_description
  );
end
$$;

create temp table cancel_before (snapshot jsonb, called_at timestamptz, last_event_id bigint);
create function pg_temp.cancel_checkpoint() returns void language plpgsql as $$
begin
  delete from pg_temp.cancel_before;
  insert into pg_temp.cancel_before
  select pg_temp.cancel_snapshot(), clock_timestamp(), coalesce(max(id), 0) from public.pilot_events;
end
$$;

-- Build expected rows from the pre-call snapshot, patching only the columns the
-- contract changes. This also checks the full contents of every untouched row.
create function pg_temp.cancel_matches(p_table text, p_after jsonb, p_patches jsonb)
returns boolean language sql stable as $$
  select p_after->p_table is not distinct from (
    select jsonb_agg(row_data || coalesce(p_patches->(row_data->>'id'), '{}'::jsonb) order by (row_data->>'id')::uuid)
    from pg_temp.cancel_before b, jsonb_array_elements(b.snapshot->p_table) as e(row_data)
  )
$$;

create function pg_temp.cancel_audit_preserved() returns boolean language sql stable as $$
  select not exists (
    select from pg_temp.cancel_before b, jsonb_array_elements(b.snapshot->'cancellations') prior
    where not exists (
      select from public.cancellations c where to_jsonb(c) = prior
    ) or exists (
      select from public.cancellations c
      where c.action_id = (prior->>'action_id')::uuid
        and not exists (
          select from jsonb_array_elements(b.snapshot->'cancellations') known
          where known->>'id' = c.id::text
        )
    )
  )
$$;

create function pg_temp.cancel_event(p_type text, p_user uuid, p_series uuid, p_ride uuid,
  p_request uuid, p_scope text, p_reason text, p_count int, p_cause text, p_time timestamptz)
returns jsonb language sql stable as $$
  select jsonb_build_object(
    'event_type', p_type, 'user_id', p_user, 'series_id', p_series, 'ride_id', p_ride,
    'request_id', p_request, 'scope', p_scope, 'reason', p_reason, 'day_count', p_count,
    'cause', p_cause, 'occurred_at', p_time, 'event_day', (p_time at time zone 'Africa/Cairo')::date,
    'seats', null, 'ride_state', null, 'source', null, 'repeat', null, 'ride_count', null)
$$;

create function pg_temp.cancel_events_match(p_expected jsonb[]) returns boolean language sql stable as $$
  select array(select to_jsonb(e) - 'id' from public.pilot_events e, pg_temp.cancel_before b
               where e.id > b.last_event_id order by to_jsonb(e) - 'id')
       = array(select value from unnest(p_expected) as v(value) order by value)
    and (select coalesce(jsonb_agg(to_jsonb(e) order by e.id), '[]')
         from public.pilot_events e where e.id <= b.last_event_id) = b.snapshot->'events'
  from pg_temp.cancel_before b
$$;

create function pg_temp.cancel_check_seat(p_description text, p_request int, p_reason text, p_view jsonb)
returns text language sql as $$
  with req as (
    select * from public.seat_requests where id = pg_temp.cancel_id(p_request)
  ), audit as (
    select c.* from public.cancellations c join req q on q.id = c.request_id
  ), actual as (select pg_temp.cancel_snapshot() as snapshot)
  select ok(coalesce((
    select (select count(*) from audit) = 1
      and jsonb_array_length(a.snapshot->'cancellations') = jsonb_array_length(b.snapshot->'cancellations') + 1
      and pg_temp.cancel_audit_preserved()
      and c.actor_side = 'rider' and c.actor_id = q.rider_id
      and c.ride_id = q.ride_id and c.series_id = q.series_id
      and c.scope = 'one_day' and c.reason = p_reason and c.action_id is not null
      and c.created_at between b.called_at and clock_timestamp()
      and p_view @> jsonb_build_object('request_id', q.id, 'state', 'cancelled', 'closed_by_side', 'rider',
        'closed_at', c.created_at, 'decided_at', q.decided_at, 'cancellable', false,
        'hold', jsonb_build_object('state', 'cancelled', 'by', 'rider', 'cancelled_at', c.created_at))
      and pg_temp.cancel_matches('requests', a.snapshot, jsonb_build_object(q.id,
        jsonb_build_object('status', 'cancelled', 'closed_at', c.created_at, 'closed_by_side', 'rider')))
      and pg_temp.cancel_matches('holds', a.snapshot, (
        select jsonb_build_object(h.id, jsonb_build_object('status', 'cancelled',
          'cancelled_at', c.created_at, 'cancellation_id', c.id))
        from public.seat_holds h where h.request_id = q.id
      ))
      and pg_temp.cancel_matches('rides', a.snapshot, jsonb_build_object(q.ride_id,
        jsonb_build_object('seats_taken', (old_ride->>'seats_taken')::int - q.seats)))
      and a.snapshot->'series' = b.snapshot->'series'
      and a.snapshot->'accounts' = b.snapshot->'accounts'
      and pg_temp.cancel_events_match(array[pg_temp.cancel_event('seat_cancelled',
        q.rider_id, q.series_id, q.ride_id, q.id, null, p_reason, null, null, c.created_at)])
      and pg_temp.cancel_invariant()
    from req q join audit c on c.request_id = q.id cross join actual a
    cross join pg_temp.cancel_before b cross join jsonb_array_elements(b.snapshot->'rides') as v(old_ride)
    where old_ride->>'id' = q.ride_id::text
  ), false), p_description)
$$;

-- At T1 the first seat_requests insert is expected to fail. At T2 the first
-- missing writer must raise out of this file, before the caught refusal probes.
create temp table cancel_result (response jsonb);
select pg_temp.cancel_checkpoint();
insert into pg_temp.cancel_result
select pg_temp.cancel_call(2, pg_temp.cancel_seat_sql(211, 'found_another_ride'));
select pg_temp.cancel_check_seat('cancel:rider:once releases two seats with a linked hold, audit row and event',
  211, 'found_another_ride', (select response from pg_temp.cancel_result));

-- Rejecting the event must undo the whole action, including earlier expiry
-- events when the rejected event is the final ride_cancelled event.
alter table public.pilot_events add constraint tap_cancel_reject_event
  check (event_type not in ('seat_cancelled', 'ride_cancelled')) not valid;
select pg_temp.cancel_error('cancel:atomic:seat event insert failure rolls back the rider action',
  4, pg_temp.cancel_seat_sql(411, 'something_else'), null, 'tap_cancel_reject_event');
select pg_temp.cancel_error('cancel:atomic:chosen event insert failure rolls back both days and expiries',
  1, pg_temp.cancel_ride_sql(20, 'chosen_days', array[102, 103], 'car_not_available'), null, 'tap_cancel_reject_event');
select pg_temp.cancel_error('cancel:atomic:all event insert failure rolls back the series stop',
  1, pg_temp.cancel_ride_sql(20, 'all', null, 'not_enough_riders'), null, 'tap_cancel_reject_event');
alter table public.pilot_events drop constraint tap_cancel_reject_event;

select pg_temp.cancel_checkpoint();
update pg_temp.cancel_result set response = pg_temp.cancel_call(4, pg_temp.cancel_seat_sql(411, 'something_else'));
select pg_temp.cancel_check_seat('cancel:rider:once-other-reason releases the remaining seat',
  411, 'something_else', (select response from pg_temp.cancel_result));

select pg_temp.cancel_checkpoint();
update pg_temp.cancel_result set response = pg_temp.cancel_call(2, pg_temp.cancel_seat_sql(205, 'owner_changed_plan'));
select pg_temp.cancel_check_seat('cancel:rider:weekdays releases the rider hold and keeps the other rider hold',
  205, 'owner_changed_plan', (select response from pg_temp.cancel_result));

select pg_temp.cancel_checkpoint();
update pg_temp.cancel_result set response = pg_temp.cancel_call(4, pg_temp.cancel_seat_sql(405, 'change_of_plans'));
select pg_temp.cancel_check_seat('cancel:rider:weekdays-other-reason releases the remaining seat',
  405, 'change_of_plans', (select response from pg_temp.cancel_result));

select pg_temp.cancel_error('cancel:rider:pending refuses pending requests',
  3, pg_temp.cancel_seat_sql(311, 'something_else'), 'request_not_cancellable');
select pg_temp.cancel_error('cancel:rider:declined refuses declined requests',
  2, pg_temp.cancel_seat_sql(421, 'something_else'), 'request_not_cancellable');
select pg_temp.cancel_error('cancel:rider:withdrawn refuses withdrawn requests',
  2, pg_temp.cancel_seat_sql(422, 'something_else'), 'request_not_cancellable');
select pg_temp.cancel_error('cancel:rider:expired refuses stored expired requests',
  3, pg_temp.cancel_seat_sql(423, 'something_else'), 'request_not_cancellable');
select pg_temp.cancel_error('cancel:rider:replay refuses an already cancelled request',
  2, pg_temp.cancel_seat_sql(211, 'something_else'), 'request_not_cancellable');
select pg_temp.cancel_error('cancel:rider:departed preserves the accepted request and hold after departure',
  2, pg_temp.cancel_seat_sql(206, 'something_else'), 'request_not_cancellable');
select pg_temp.cancel_error('cancel:rider:other-user hides another rider request from the driver',
  1, pg_temp.cancel_seat_sql(201, 'something_else'), 'request_not_found');
select pg_temp.cancel_error('cancel:rider:missing-request uses the same code for an unknown request',
  2, pg_temp.cancel_seat_sql(999, 'something_else'), 'request_not_found');
select pg_temp.cancel_error('cancel:rider:reason rejects an owner-only reason on a cancellable seat',
  2, pg_temp.cancel_seat_sql(201, 'car_not_available'), 'invalid_reason');
select pg_temp.cancel_error('cancel:rider:no-auth checks authentication before arguments',
  null, pg_temp.cancel_seat_sql(null, null), 'not_authenticated');
select pg_temp.cancel_error('cancel:rider:missing-argument rejects a null reason',
  2, pg_temp.cancel_seat_sql(201, null), 'missing_argument');

select pg_temp.cancel_error('cancel:owner:other-user hides a series from a non-owner',
  2, pg_temp.cancel_ride_sql(20, 'all', null, 'change_of_plans'), 'series_not_found');
select pg_temp.cancel_error('cancel:owner:reason rejects a rider-only reason on an active series',
  1, pg_temp.cancel_ride_sql(20, 'all', null, 'found_another_ride'), 'invalid_reason');
select pg_temp.cancel_error('cancel:owner:scope rejects an unknown scope',
  1, pg_temp.cancel_ride_sql(20, 'sometimes', null, 'change_of_plans'), 'invalid_scope');
select pg_temp.cancel_error('cancel:owner:no-auth checks authentication before arguments',
  null, pg_temp.cancel_ride_sql(null, null, null, null), 'not_authenticated');
select pg_temp.cancel_error('cancel:owner:missing-argument rejects a null scope',
  1, pg_temp.cancel_ride_sql(20, null, null, 'change_of_plans'), 'missing_argument');

select pg_temp.cancel_error('cancel:days:departed rejects a mixed list containing a departed day',
  1, pg_temp.cancel_ride_sql(20, 'chosen_days', array[102, 106], 'change_of_plans'), 'invalid_days');
select pg_temp.cancel_error('cancel:days:foreign rejects a mixed list containing another series day',
  1, pg_temp.cancel_ride_sql(20, 'chosen_days', array[102, 112], 'change_of_plans'), 'invalid_days');
select pg_temp.cancel_error('cancel:days:duplicate rejects duplicate day IDs',
  1, pg_temp.cancel_ride_sql(20, 'chosen_days', array[102, 102], 'change_of_plans'), 'invalid_days');
select pg_temp.cancel_error('cancel:days:null-element rejects a null element after a valid day',
  1, pg_temp.cancel_ride_sql(20, 'chosen_days', array[102, null], 'change_of_plans'), 'invalid_days');
select pg_temp.cancel_error('cancel:days:empty rejects an empty chosen-days list',
  1, pg_temp.cancel_ride_sql(20, 'chosen_days', array[]::int[], 'change_of_plans'), 'invalid_days');
select pg_temp.cancel_error('cancel:days:null-list rejects a null chosen-days list',
  1, pg_temp.cancel_ride_sql(20, 'chosen_days', null, 'change_of_plans'), 'invalid_days');
select pg_temp.cancel_error('cancel:days:one-day-count rejects two valid days for one_day',
  1, pg_temp.cancel_ride_sql(20, 'one_day', array[101, 102], 'change_of_plans'), 'invalid_days');
select pg_temp.cancel_error('cancel:days:one-day-null-list rejects a null list for one_day',
  1, pg_temp.cancel_ride_sql(20, 'one_day', null, 'change_of_plans'), 'invalid_days');
select pg_temp.cancel_error('cancel:days:one-day-null rejects a single null element for one_day',
  1, pg_temp.cancel_ride_sql(20, 'one_day', array[null]::int[], 'change_of_plans'), 'invalid_days');
select pg_temp.cancel_error('cancel:days:all-list requires null even when all listed days are valid',
  1, pg_temp.cancel_ride_sql(20, 'all', array[101, 102, 103, 104, 105], 'change_of_plans'), 'invalid_days');
select pg_temp.cancel_error('cancel:days:once-one-day requires all even for one future once day',
  1, pg_temp.cancel_ride_sql(22, 'one_day', array[112], 'change_of_plans'), 'invalid_days');
select pg_temp.cancel_error('cancel:days:once-chosen requires all even for a valid chosen once day',
  1, pg_temp.cancel_ride_sql(22, 'chosen_days', array[112], 'change_of_plans'), 'invalid_days');
select pg_temp.cancel_error('cancel:days:once-departed preserves the departed once ride and its hold',
  1, pg_temp.cancel_ride_sql(23, 'all', null, 'change_of_plans'), 'invalid_days');

create function pg_temp.cancel_check_owner(p_description text, p_series int, p_scope text,
  p_days int[], p_reason text, p_response jsonb, p_departed int default null,
  p_check_response boolean default true)
returns text language sql as $$
  with args as (
    select pg_temp.cancel_id(p_series) as series_id, pg_temp.cancel_ids(p_days) as days,
      pg_temp.cancel_id(p_departed) as departed_id, pg_temp.cancel_id(1) as actor_id,
      case when p_scope = 'all' then 'cancelled' else 'active' end as series_status
  ), audit as (
    select c.* from public.cancellations c, pg_temp.cancel_before b
    where not exists (
      select from jsonb_array_elements(b.snapshot->'cancellations') old_row
      where old_row->>'id' = c.id::text
    )
  ), action as (
    select min(created_at) as action_time, count(*) as row_count, count(distinct action_id) as action_ids
    from audit
  ), expected_audit_days as (
    select unnest(case when cardinality(days) = 0 then array[null]::uuid[] else days end) as ride_id
    from args
  ), request_changes as (
    select old_row->>'id' as id, coalesce(day.ride_id, a.departed_id) as ride_id,
      case old_row->>'status' when 'accepted' then 'cancelled' else 'expired' end as state,
      case
        when day.ride_id is null then 'departed'
        when old_row->>'status' = 'pending' then 'ride_cancelled'
      end as cause,
      case when day.ride_id is null then 'system' else 'owner' end as side,
      case when day.ride_id is null then past.departs_at else x.action_time end as closed_at
    from pg_temp.cancel_before b cross join args a cross join action x
    cross join jsonb_array_elements(b.snapshot->'requests') old_row
    left join audit day on day.ride_id = (old_row->>'ride_id')::uuid
      and day.ride_id = any(a.days)
    left join public.rides past on past.id = a.departed_id
    where (day.ride_id is not null and old_row->>'status' in ('pending','accepted'))
       or ((old_row->>'ride_id')::uuid = a.departed_id and old_row->>'status' = 'pending')
  ), actual as (select pg_temp.cancel_snapshot() as snapshot)
  select ok(coalesce((
    select x.row_count = greatest(1, cardinality(a.days)) and x.action_ids = 1
      and pg_temp.cancel_audit_preserved()
      and x.action_time between b.called_at and clock_timestamp()
      and not exists (
        select from expected_audit_days d
        where (select count(*) from audit c where c.ride_id is not distinct from d.ride_id) <> 1
      )
      and not exists (
        select from audit c
        where (c.series_id, c.actor_id, c.actor_side, c.scope, c.reason, c.created_at)
          is distinct from (a.series_id, a.actor_id, 'owner'::text, p_scope, p_reason, x.action_time)
          or c.request_id is not null
      )
      and (not p_check_response or (
        p_response - 'cancelled_ride_ids' = jsonb_build_object('series_id', a.series_id, 'series_status', a.series_status)
        and jsonb_typeof(p_response->'cancelled_ride_ids') = 'array'
        and array(select value::uuid from jsonb_array_elements_text(p_response->'cancelled_ride_ids') v(value) order by value::uuid)
          = array(select id from unnest(a.days) v(id) order by id)
      ))
      and pg_temp.cancel_matches('rides', t.snapshot, (
        select jsonb_object_agg(id, jsonb_build_object('status', 'cancelled', 'cancelled_at', x.action_time, 'seats_taken', 0))
        from unnest(a.days) v(id)
      ))
      and pg_temp.cancel_matches('series', t.snapshot, case when p_scope = 'all'
        then jsonb_build_object(a.series_id, jsonb_build_object('status', 'cancelled', 'cancelled_at', x.action_time))
        else '{}'::jsonb end)
      and pg_temp.cancel_matches('holds', t.snapshot, (
        select jsonb_object_agg(h->>'id', jsonb_build_object(
          'status', 'cancelled', 'cancelled_at', x.action_time, 'cancellation_id', c.id))
        from jsonb_array_elements(b.snapshot->'holds') h
        join audit c on c.ride_id = (h->>'ride_id')::uuid
        where h->>'status' = 'held'
      ))
      and pg_temp.cancel_matches('requests', t.snapshot, (
        select jsonb_object_agg(q.id, jsonb_build_object(
          'status', q.state, 'expired_cause', q.cause, 'closed_at', q.closed_at, 'closed_by_side', q.side))
        from request_changes q
      ))
      and t.snapshot->'accounts' = b.snapshot->'accounts'
      and pg_temp.cancel_events_match(
        array[pg_temp.cancel_event('ride_cancelled', a.actor_id, a.series_id, a.days[1],
          null, p_scope, p_reason, cardinality(a.days), null, x.action_time)]
        || array(
          select pg_temp.cancel_event('request_expired', null, a.series_id, q.ride_id,
            q.id::uuid, null, null, null, q.cause, x.action_time)
          from request_changes q where q.state = 'expired'
        )
      )
      and pg_temp.cancel_invariant()
    from args a cross join action x cross join actual t cross join pg_temp.cancel_before b
  ), false), p_description)
$$;

select pg_temp.cancel_checkpoint();
update pg_temp.cancel_result set response = pg_temp.cancel_call(
  1, pg_temp.cancel_ride_sql(20, 'one_day', array[101], 'change_of_plans'));
select pg_temp.cancel_check_owner('cancel:owner:one-day cancels only the selected day and expires its pending request',
  20, 'one_day', array[101], 'change_of_plans', (select response from pg_temp.cancel_result));

select pg_temp.cancel_error('cancel:rider:owner-cancelled refuses a seat already released by the owner',
  2, pg_temp.cancel_seat_sql(201, 'something_else'), 'request_not_cancellable');

-- A cached choice now contains a cancelled day. The error is a bare code;
-- the caller obtains the replacement choices through a separate reader call.
select pg_temp.cancel_error('cancel:days:stale rejects a stale list without cancelling its still-valid day',
  1, pg_temp.cancel_ride_sql(20, 'chosen_days', array[101, 102], 'change_of_plans'), 'invalid_days');
select is(
  (select array_agg(d->>'ride_id' order by d->>'ride_id')
   from jsonb_array_elements(pg_temp.cancel_call(1, format('select public.list_ride_requests(%L::uuid)',
     pg_temp.cancel_id(102)))->'cancellable_days') d),
  array(select id::text from unnest(pg_temp.cancel_ids(array[102, 103, 104, 105])) v(id)),
  'cancel:days:refetch returns exactly the remaining cancellable days after invalid_days');

-- Run the owner-only extension while the cancelled day is still a candidate
-- date of an active series. Require a new day as a positive control, then
-- roll back the extension so it cannot change the later cancellation cases.
create function pg_temp.cancel_extension_probe() returns jsonb language plpgsql as $$
declare
  cancelled_day jsonb := (select to_jsonb(r) from public.rides r where id = pg_temp.cancel_id(101));
  last_day date := (select max(ride_date) from public.rides where series_id = pg_temp.cancel_id(20));
  result jsonb;
begin
  begin
    perform public.extend_weekday_series();
    result := jsonb_build_object(
      'unchanged_day', (select to_jsonb(r) from public.rides r where id = pg_temp.cancel_id(101)) = cancelled_day,
      'extended_series', exists (
        select from public.rides where series_id = pg_temp.cancel_id(20) and ride_date > last_day
      ),
      'seat_invariant', pg_temp.cancel_invariant());
    raise sqlstate 'ZX002' using message = 'Roll back test extension';
  exception when sqlstate 'ZX002' then
    return result;
  end;
end
$$;

select is(pg_temp.cancel_extension_probe(),
  '{"unchanged_day":true,"extended_series":true,"seat_invariant":true}'::jsonb,
  'cancel:job:keep-cancelled-day extension grows the active series and preserves its cancelled day');

select pg_temp.cancel_checkpoint();
-- Supply the days backwards. The event's first affected day is chronological.
update pg_temp.cancel_result set response = pg_temp.cancel_call(
  1, pg_temp.cancel_ride_sql(20, 'chosen_days', array[103, 102], 'car_not_available'));
select pg_temp.cancel_check_owner('cancel:owner:chosen-days cancels both occupied days with one action and day-specific linked holds',
  20, 'chosen_days', array[102, 103], 'car_not_available', (select response from pg_temp.cancel_result));

select pg_temp.cancel_checkpoint();
update pg_temp.cancel_result set response = pg_temp.cancel_call(
  1, pg_temp.cancel_ride_sql(20, 'all', null, 'not_enough_riders'));
select pg_temp.cancel_check_owner('cancel:owner:all stops the series, keeps departed accepted history and stores due expiries',
  20, 'all', array[104, 105], 'not_enough_riders', (select response from pg_temp.cancel_result), 106);

select is(
  (select item->'request'->'day_state'
   from jsonb_array_elements(pg_temp.cancel_call(2, 'select public.list_my_trips(''past'')')->'items') item
   where item->>'item_key' = 'trip:' || pg_temp.cancel_id(206)::text),
  '"departed"'::jsonb, 'cancel:history:rider-past past Trips keeps the departed weekday trip');
select is(
  (select item->'day_state'
   from jsonb_array_elements(pg_temp.cancel_call(1, 'select public.list_my_trips(''past'')')->'items') item
   where item->>'item_key' = 'drive:' || pg_temp.cancel_id(106)::text),
  '"departed"'::jsonb, 'cancel:history:owner-past past Trips keeps the departed weekday drive');

select pg_temp.cancel_checkpoint();
update pg_temp.cancel_result set response = pg_temp.cancel_call(
  1, pg_temp.cancel_ride_sql(24, 'all', null, 'something_else'));
select pg_temp.cancel_check_owner('cancel:owner:zero-day stops a weekdays series with a null-day audit row and zero-day event',
  24, 'all', array[]::int[], 'something_else', (select response from pg_temp.cancel_result));

select pg_temp.cancel_checkpoint();
update pg_temp.cancel_result set response = pg_temp.cancel_call(
  1, pg_temp.cancel_ride_sql(22, 'all', null, 'change_of_plans'));
select pg_temp.cancel_check_owner('cancel:owner:once stops a future once series and releases its hold',
  22, 'all', array[112], 'change_of_plans', (select response from pg_temp.cancel_result));

-- F65: status precedence applies even when the supplied list itself is invalid.
select pg_temp.cancel_error('cancel:f65:one-day stopped status wins over a foreign day',
  1, pg_temp.cancel_ride_sql(25, 'one_day', array[101], 'something_else'), 'series_not_active');
select pg_temp.cancel_error('cancel:f65:chosen-days stopped status wins over an empty list',
  1, pg_temp.cancel_ride_sql(25, 'chosen_days', array[]::int[], 'something_else'), 'series_not_active');
select pg_temp.cancel_error('cancel:f65:all refuses an already stopped series with null days',
  1, pg_temp.cancel_ride_sql(25, 'all', null, 'something_else'), 'series_not_active');
select pg_temp.cancel_error('cancel:f65:rider refuses a held seat on a scheduled day of a stopped series',
  2, pg_temp.cancel_seat_sql(215, 'something_else'), 'request_not_cancellable');

select pg_temp.cancel_checkpoint();
select ok(jsonb_typeof(view->'series') = 'array' and not exists (
    select from jsonb_array_elements(view->'series') item
    where item->>'series_id' = pg_temp.cancel_id(25)::text
  ), 'cancel:f65:list-series omits the stopped weekdays series')
from (select pg_temp.cancel_call(1, 'select public.list_my_series()') as view) s;
select is(pg_temp.cancel_call(1, format('select public.list_ride_requests(%L::uuid)',
  pg_temp.cancel_id(115)))->'cancellable_days', '[]'::jsonb,
  'cancel:f65:list-days returns no cancellable days on the stopped series');
select ok(pg_temp.cancel_call(2, format('select public.get_seat_request(%L::uuid)', pg_temp.cancel_id(215)))
    @> '{"state":"accepted","day_state":"cancelled","cancellable":false,"hold":{"state":"unavailable","by":null,"cancelled_at":null}}'::jsonb
  and exists (select from public.seat_holds where request_id = pg_temp.cancel_id(215) and status = 'held'),
  'cancel:f65:hold-view keeps the stored hold held and shows it as unavailable and non-cancellable');
select ok(pg_temp.cancel_call(3, format('select public.get_seat_request(%L::uuid)', pg_temp.cancel_id(315)))
    @> jsonb_build_object('state', 'expired', 'expired_cause', 'ride_cancelled',
      'closed_by_side', 'owner', 'closed_at', s.cancelled_at)
  and exists (select from public.seat_requests where id = pg_temp.cancel_id(315) and status = 'pending'),
  'cancel:f65:effective-expiry shows the series stop before the stored pending request is swept')
from public.ride_series s where s.id = pg_temp.cancel_id(25);
select ok(pg_temp.cancel_snapshot() = snapshot and pg_temp.cancel_invariant(),
  'cancel:f65:read-only recovery readers preserve stored state, events and the seat invariant')
from pg_temp.cancel_before;

select pg_temp.cancel_checkpoint();
update pg_temp.cancel_result set response = to_jsonb(public.expire_seat_requests());
select is((select response from pg_temp.cancel_result), '1'::jsonb,
  'cancel:f65:sweep-count stores exactly one expiry');
select ok(
  pg_temp.cancel_matches('requests', t.snapshot, jsonb_build_object(pg_temp.cancel_id(315),
    jsonb_build_object('status', 'expired', 'expired_cause', 'ride_cancelled',
      'closed_by_side', 'owner', 'closed_at', s.cancelled_at)))
  and t.snapshot - 'requests' - 'events' = b.snapshot - 'requests' - 'events'
  and e.occurred_at between b.called_at and clock_timestamp()
  and pg_temp.cancel_events_match(array[pg_temp.cancel_event('request_expired', null, s.id,
    pg_temp.cancel_id(115), pg_temp.cancel_id(315), null, null, null, 'ride_cancelled', e.occurred_at)])
  and pg_temp.cancel_invariant(),
  'cancel:f65:sweep-state stores the effective expiry with one system event and leaves the hold intact')
from public.ride_series s cross join pg_temp.cancel_before b
cross join lateral (select pg_temp.cancel_snapshot() as snapshot) t
left join lateral (
  select min(occurred_at) as occurred_at from public.pilot_events e where e.id > b.last_event_id
) e on true
where s.id = pg_temp.cancel_id(25);

select is(
  (select count(*) from information_schema.columns
   where table_schema = 'public' and table_name in ('seat_requests', 'seat_holds', 'cancellations')
     and column_name ~* 'penalt|fee|strike|score'),
  0::bigint, 'cancel:schema:no-penalties cancellation tables have no penalty, fee, strike or score column');

-- This is the literal operator snippet body. The wrapper transaction is above.
select pg_temp.cancel_checkpoint();
-- taw30-cancel-snippet:start
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a30d0000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select public.cancel_my_ride('a30d0000-0000-4000-8000-000000000026', 'all', null, 'something_else');
-- taw30-cancel-snippet:end
reset role;
select pg_temp.cancel_check_owner('cancel:runbook:stop the operator snippet stops the live series, releases holds and records expiries and events',
  26, 'all', array[116, 117], 'something_else', null, null, false);

select * from finish();
rollback;
