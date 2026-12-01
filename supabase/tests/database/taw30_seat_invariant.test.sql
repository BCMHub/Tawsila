begin;
set transaction isolation level read committed;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(13);

-- R-3: Held-lock try_again cases belong in concurrency.sh (spec 8.2).

set local "request.jwt.claim.sub" = '';
set local "request.jwt.claim.role" = '';
set local "request.jwt.claims" = '{}';

create function pg_temp.invariant_id(n integer) returns uuid language sql immutable strict as $$
  select ('a30f0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

-- Driver and two riders with independent requests on occupied days.
insert into auth.users(id) select pg_temp.invariant_id(n) from generate_series(1, 3) n;
insert into public.communities(id, name) values (pg_temp.invariant_id(10), 'TAW-30 invariant');
update public.legal_documents set is_current = false where is_current;
insert into public.legal_documents(kind, version, is_current) values
  ('terms', 'taw30-invariant-v1', true), ('privacy', 'taw30-invariant-v1', true);
insert into public.car_types(id, code, name, passenger_seats)
values (pg_temp.invariant_id(11), 'taw30-invariant', 'TAW-30 invariant car type', 4);
insert into public.places(id, name) values
  (pg_temp.invariant_id(12), 'TAW-30 invariant origin'),
  (pg_temp.invariant_id(13), 'TAW-30 invariant destination');
insert into public.routes(id, place_a_id, place_b_id, duration_minutes)
values (pg_temp.invariant_id(14), pg_temp.invariant_id(12), pg_temp.invariant_id(13), 50);

create function pg_temp.invariant_claims(n integer) returns text language sql as $$
  select set_config('request.jwt.claims', case when n is null then '{}'
    else jsonb_build_object('sub', pg_temp.invariant_id(n), 'role', 'authenticated')::text end, true)
$$;

do $$
begin
  for n in 1..3 loop
    perform pg_temp.invariant_claims(n);
    perform public.complete_profile(
      case when n = 1 then 'Driver' else 'Rider' end, 'Fixture', pg_temp.invariant_id(10),
      case when n = 1 then 'car_owner' else 'rider' end, true, 'taw30-invariant-v1', 'taw30-invariant-v1');
  end loop;
  perform pg_temp.invariant_claims(1);
  perform public.submit_car(pg_temp.invariant_id(15), null, 'Invariant brand', null, 'Invariant model',
    pg_temp.invariant_id(11), 2020, 'ب16');
  perform pg_temp.invariant_claims(null);
  perform public.review_item(pg_temp.invariant_id(1), 'car_owner', 1, 'approved', null);
end
$$;

update public.accounts
set phone_e164 = '+20100300500' || right(user_id::text, 1), phone_verified = true
where user_id in (select pg_temp.invariant_id(n) from generate_series(1, 3) n);

create function pg_temp.invariant_call(p_actor int, p_sql text)
returns jsonb language plpgsql as $$
declare
  result jsonb;
begin
  perform pg_temp.invariant_claims(p_actor);
  set local role authenticated;
  execute p_sql into result;
  reset role;
  perform pg_temp.invariant_claims(null);
  return result;
end
$$;

-- Series 20 supplies occupied days for all three owner scopes and one
-- departed day with both a pending request and an accepted historical hold.
-- Series 21 is a once ride; series 22 is the separate job insertion control.
create temp table invariant_days as
with cairo as (select (now() at time zone 'Africa/Cairo')::date as today),
future_days as (
  select today + n as day, row_number() over (order by n) as slot
  from cairo cross join generate_series(1, 13) n
  where extract(dow from today + n) between 0 and 4
),
past_day as (
  select max(today - n) as day
  from cairo cross join generate_series(1, 7) n
  where extract(dow from today - n) between 0 and 4
)
select series_no, ride_no, coalesce(f.day, p.day) as ride_date, departure_time, seats_taken,
  pg_temp.invariant_id(series_no) as series_id, pg_temp.invariant_id(ride_no) as ride_id
from (values
  (20, 101, 1, time '07:00', 1), (20, 102, 2, time '07:00', 2),
  (20, 103, 3, time '07:00', 3), (20, 104, 4, time '07:00', 2),
  (20, 105, 5, time '07:00', 1), (20, 106, 0, time '07:00', 3),
  (21, 111, 1, time '13:00', 3), (22, 112, 1, time '19:00', 0)
) v(series_no, ride_no, slot, departure_time, seats_taken)
left join future_days f using (slot)
cross join past_day p;

insert into public.ride_series(id, owner_id, request_id, route_id, direction, first_date,
  departure_time, flex_minutes, seats_offered, repeat, published_ride_id, published_ride_count)
select series_id, pg_temp.invariant_id(1), pg_temp.invariant_id(series_no + 30), pg_temp.invariant_id(14),
  'a_to_b', min(ride_date), departure_time, 0, 4,
  case when series_no = 21 then 'once' else 'weekdays' end,
  (array_agg(ride_id order by ride_date))[1], count(*)::smallint
from pg_temp.invariant_days
group by series_id, series_no, departure_time;

insert into public.rides(id, series_id, owner_id, route_id, direction, ride_date, departs_at,
  seats_offered, seats_taken, share_code)
select ride_id, series_id, pg_temp.invariant_id(1), pg_temp.invariant_id(14), 'a_to_b',
  ride_date, (ride_date + departure_time) at time zone 'Africa/Cairo',
  4, seats_taken, 'SN' || lpad(ride_no::text, 6, '0')
from pg_temp.invariant_days;
set constraints all immediate;

-- Each occupied day has a rider-3 hold. On the once day rider 2 also
-- holds two seats, so cancelling that seat must leave a nonzero balance.
insert into public.seat_requests(id, rider_id, client_request_id, series_id, ride_id, seats,
  status, created_at, decided_at)
select pg_temp.invariant_id(d.ride_no + 100), pg_temp.invariant_id(3), pg_temp.invariant_id(d.ride_no + 500),
  d.series_id, d.ride_id, case when d.ride_no = 111 then 1 else d.seats_taken end, 'accepted',
  least(now(), r.departs_at) - interval '2 hours', least(now(), r.departs_at) - interval '1 hour'
from pg_temp.invariant_days d join public.rides r on r.id = d.ride_id
where d.seats_taken > 0
union all
select pg_temp.invariant_id(311), pg_temp.invariant_id(2), pg_temp.invariant_id(711),
  d.series_id, d.ride_id, 2, 'accepted', now() - interval '2 hours', now() - interval '1 hour'
from pg_temp.invariant_days d where d.ride_no = 111;

insert into public.seat_holds(id, request_id, ride_id, seats, status, created_at)
select pg_temp.invariant_id(f.hold_no), q.id, q.ride_id, q.seats, 'held', q.decided_at
from (values (201, 401), (202, 402), (203, 403), (204, 404), (205, 405),
             (206, 406), (211, 411), (311, 511)) f(request_no, hold_no)
join public.seat_requests q on q.id = pg_temp.invariant_id(f.request_no);

insert into public.seat_requests(id, rider_id, client_request_id, series_id, ride_id, seats, created_at)
select pg_temp.invariant_id(d.ride_no + 200), pg_temp.invariant_id(2), pg_temp.invariant_id(d.ride_no + 600),
  d.series_id, d.ride_id, 2, least(now(), r.departs_at) - interval '2 hours'
from pg_temp.invariant_days d join public.rides r on r.id = d.ride_id
where d.ride_no in (101, 105, 106);

create function pg_temp.invariant_balanced() returns boolean language sql stable as $$
  select not exists (
    select from public.rides r
    left join public.seat_holds h on h.ride_id = r.id and h.status = 'held'
    group by r.id, r.seats_taken
    having r.seats_taken <> coalesce(sum(h.seats), 0)
  )
$$;

-- Every checkpoint checks all database rides. The explicit fixture totals
-- additionally catch a writer that changes both holds and seats consistently
-- but on the wrong day, or that silently does nothing.
create function pg_temp.invariant_fixture_totals() returns integer[] language sql stable as $$
  select array_agg(r.seats_taken::integer order by d.ride_no)
  from pg_temp.invariant_days d join public.rides r on r.id = d.ride_id
$$;

select ok(pg_temp.invariant_balanced()
  and pg_temp.invariant_fixture_totals() = array[1, 2, 3, 2, 1, 3, 3, 0],
  'invariant:fixture opening balances include occupied and empty rides');

create temp table invariant_result as
select pg_temp.invariant_call(1, format('select public.decide_request(%L::uuid, %L::text)',
  pg_temp.invariant_id(301), 'accept')) as response;

select ok(pg_temp.invariant_balanced()
  and pg_temp.invariant_fixture_totals() = array[3, 2, 3, 2, 1, 3, 3, 0]
  and response @> '{"result":"accepted","request":{"state":"accepted"}}'::jsonb
  and exists (select from public.seat_holds where request_id = pg_temp.invariant_id(301)
    and ride_id = pg_temp.invariant_id(101) and status = 'held' and seats = 2),
  'invariant:accept acceptance adds exactly two held seats and every ride balances')
from pg_temp.invariant_result;

update pg_temp.invariant_result set response = pg_temp.invariant_call(2,
  format('select public.cancel_my_seat(%L::uuid, %L::text)', pg_temp.invariant_id(301), 'something_else'));
select ok(pg_temp.invariant_balanced()
  and pg_temp.invariant_fixture_totals() = array[1, 2, 3, 2, 1, 3, 3, 0]
  and exists (select from public.seat_holds where request_id = pg_temp.invariant_id(301) and status = 'cancelled'),
  'invariant:rider:weekdays the rider releases only their seats on an occupied weekday');

update pg_temp.invariant_result set response = pg_temp.invariant_call(2,
  format('select public.cancel_my_seat(%L::uuid, %L::text)', pg_temp.invariant_id(311), 'something_else'));
select ok(pg_temp.invariant_balanced()
  and pg_temp.invariant_fixture_totals() = array[1, 2, 3, 2, 1, 3, 1, 0]
  and exists (select from public.seat_holds where request_id = pg_temp.invariant_id(311) and status = 'cancelled'),
  'invariant:rider:once the rider releases only their seats on the once ride');

create function pg_temp.invariant_cancel(p_series int, p_scope text, p_days int[]) returns jsonb
language plpgsql as $$
declare
  ids uuid[];
begin
  if p_days is not null then
    ids := array(select pg_temp.invariant_id(n) from unnest(p_days) n);
  end if;
  return pg_temp.invariant_call(1, format('select public.cancel_my_ride(%L::uuid, %L::text, %L::uuid[], %L::text)',
    pg_temp.invariant_id(p_series), p_scope, ids, 'change_of_plans'));
end
$$;

-- Run the sweep before any owner cancellation, so cancel_my_ride
-- cannot consume the departed pending request reserved for this test.
create temp table invariant_sweep as select public.expire_seat_requests() as changed;
select ok(changed = 1 and pg_temp.invariant_balanced()
  and pg_temp.invariant_fixture_totals() = array[1, 2, 3, 2, 1, 3, 1, 0]
  and exists (select from public.seat_requests where id = pg_temp.invariant_id(306) and status = 'expired')
  and exists (select from public.seat_requests where id = pg_temp.invariant_id(305) and status = 'pending')
  and exists (select from public.seat_holds where request_id = pg_temp.invariant_id(206) and status = 'held'),
  'invariant:sweep expiry processes the pending request and preserves the occupied historical day')
from pg_temp.invariant_sweep;

update pg_temp.invariant_result set response = pg_temp.invariant_cancel(20, 'one_day', array[102]);
select ok(pg_temp.invariant_balanced()
  and pg_temp.invariant_fixture_totals() = array[1, 0, 3, 2, 1, 3, 1, 0]
  and exists (select from public.rides where id = pg_temp.invariant_id(102) and status = 'cancelled')
  and exists (select from public.seat_holds where request_id = pg_temp.invariant_id(202) and status = 'cancelled'),
  'invariant:owner:one-day one day releases its occupied seats and every other day keeps its balance');

update pg_temp.invariant_result set response = pg_temp.invariant_cancel(20, 'chosen_days', array[104, 103]);
select ok(pg_temp.invariant_balanced()
  and pg_temp.invariant_fixture_totals() = array[1, 0, 0, 0, 1, 3, 1, 0]
  and (select count(*) from public.rides where id in (pg_temp.invariant_id(103), pg_temp.invariant_id(104))
    and status = 'cancelled') = 2
  and (select count(*) from public.seat_holds where request_id in (pg_temp.invariant_id(203), pg_temp.invariant_id(204))
    and status = 'cancelled') = 2,
  'invariant:owner:chosen-days both chosen days release seats and the remaining days keep their balances');

update pg_temp.invariant_result set response = pg_temp.invariant_cancel(20, 'all', null);
select ok(pg_temp.invariant_balanced()
  and pg_temp.invariant_fixture_totals() = array[0, 0, 0, 0, 0, 3, 1, 0]
  and exists (select from public.ride_series where id = pg_temp.invariant_id(20) and status = 'cancelled')
  and exists (
    select from public.seat_requests q join public.rides r on r.id = q.ride_id
    where q.id = pg_temp.invariant_id(305) and q.status = 'expired'
      and q.expired_cause = 'ride_cancelled' and q.closed_by_side = 'owner' and q.closed_at = r.cancelled_at
  )
  and exists (select from public.seat_holds where request_id = pg_temp.invariant_id(206) and status = 'held')
  and (select count(*) from public.seat_holds where request_id in (pg_temp.invariant_id(201), pg_temp.invariant_id(205))
    and status = 'cancelled') = 2,
  'invariant:owner:all-weekdays stopping the series releases future seats and keeps the departed hold');

update pg_temp.invariant_result set response = pg_temp.invariant_cancel(21, 'all', null);
select ok(pg_temp.invariant_balanced()
  and pg_temp.invariant_fixture_totals() = array[0, 0, 0, 0, 0, 3, 0, 0]
  and exists (select from public.ride_series where id = pg_temp.invariant_id(21) and status = 'cancelled')
  and exists (select from public.seat_holds where request_id = pg_temp.invariant_id(211) and status = 'cancelled'),
  'invariant:owner:all-once stopping the once ride releases its remaining hold');

-- Save all IDs before the owner-only call so a no-op cannot satisfy the
-- job check. Require new days in the control series as well as global balance.
create temp table invariant_pre_job as select id from public.rides;
create temp table invariant_job as select public.extend_weekday_series() as inserted;
select ok(j.inserted > 0 and j.inserted = (select count(*) from public.rides r
    where not exists (select from pg_temp.invariant_pre_job b where b.id = r.id))
  and exists (select from public.rides r where r.series_id = pg_temp.invariant_id(22)
    and not exists (select from pg_temp.invariant_pre_job b where b.id = r.id))
  and not exists (select from public.rides r
    where not exists (select from pg_temp.invariant_pre_job b where b.id = r.id)
      and (r.seats_taken <> 0 or exists (select from public.seat_holds h where h.ride_id = r.id)))
  and pg_temp.invariant_balanced()
  and pg_temp.invariant_fixture_totals() = array[0, 0, 0, 0, 0, 3, 0, 0],
  'invariant:job new weekday rides start at zero with no holds and existing balances stay fixed')
from pg_temp.invariant_job j;

select throws_ok(format('update public.rides set seats_taken = seats_offered + 1 where id = %L::uuid',
  pg_temp.invariant_id(106)), '23514', null,
  'invariant:bound:above the TAW-29 check rejects an owner write above seats offered');
select throws_ok(format('update public.rides set seats_taken = -1 where id = %L::uuid',
  pg_temp.invariant_id(106)), '23514', null,
  'invariant:bound:below the TAW-29 check rejects an owner write below zero');
select ok(pg_temp.invariant_balanced() and pg_temp.invariant_fixture_totals() = array[0, 0, 0, 0, 0, 3, 0, 0],
  'invariant:bound:preserved both rejected counter writes preserve the balances');

select * from finish();
rollback;
