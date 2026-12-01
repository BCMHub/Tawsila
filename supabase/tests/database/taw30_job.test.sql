begin;
set transaction isolation level read committed;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
-- Spec 13 item 7 and 8.3 (the replaced extend_weekday_series). 14 assertions.
-- Written by Claude under owner ruling R-5 (Codex reviews after its reset).
-- R-6: the held-lock skips of 8.3 (a level-2 row, a series row or an account
-- held by another session; the relation guard not granted) need a second
-- session and committed fixtures, which a single rolled-back pgTAP
-- transaction cannot provide; spec 8.2 scenarios 10, 11, 23 and 28 cover them
-- in concurrency.sh, as R-3 does for taw30_request.
select plan(14);

set local "request.jwt.claim.sub" = '';
set local "request.jwt.claim.role" = '';
set local "request.jwt.claims" = '{}';

create function pg_temp.job_id(n integer) returns uuid language sql immutable strict as $$
  select ('a3070000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.job_claims(n integer) returns text language sql as $$
  select set_config('request.jwt.claims', case when n is null then '{}'
    else jsonb_build_object('sub', pg_temp.job_id(n), 'role', 'authenticated')::text end, true)
$$;

-- Owners 1 and 2 are offerable; owner 3 has an approved car but no verified phone.
insert into auth.users(id) select pg_temp.job_id(n) from generate_series(1, 3) n;
insert into public.communities(id, name) values (pg_temp.job_id(10), 'TAW-30 job');
update public.legal_documents set is_current = false where is_current;
insert into public.legal_documents(kind, version, is_current) values
  ('terms', 'taw30-job-v1', true), ('privacy', 'taw30-job-v1', true);
insert into public.car_types(id, code, name, passenger_seats)
values (pg_temp.job_id(11), 'taw30-job', 'TAW-30 job car type', 4);
insert into public.places(id, name) values
  (pg_temp.job_id(12), 'TAW-30 job A'), (pg_temp.job_id(13), 'TAW-30 job B'),
  (pg_temp.job_id(14), 'TAW-30 job C'), (pg_temp.job_id(15), 'TAW-30 job D');
insert into public.routes(id, place_a_id, place_b_id, duration_minutes) values
  (pg_temp.job_id(16), pg_temp.job_id(12), pg_temp.job_id(13), 50),
  (pg_temp.job_id(17), pg_temp.job_id(14), pg_temp.job_id(15), 50);

do $$
begin
  for n in 1..3 loop
    perform pg_temp.job_claims(n);
    perform public.complete_profile('Owner', 'Fixture', pg_temp.job_id(10), 'car_owner', true,
      'taw30-job-v1', 'taw30-job-v1');
    perform public.submit_car(pg_temp.job_id(20 + n), null, 'Job brand', null, 'Job model',
      pg_temp.job_id(11), 2020, 'ب1' || n);
  end loop;
  perform pg_temp.job_claims(null);
  for n in 1..3 loop
    perform public.review_item(pg_temp.job_id(n), 'car_owner', 1, 'approved', null);
  end loop;
end
$$;
update public.accounts set phone_e164 = '+20100307000' || right(user_id::text, 1),
  phone_verified = user_id <> pg_temp.job_id(3)
where user_id in (select pg_temp.job_id(n) from generate_series(1, 3) n);

-- wd[k]: the k-th Cairo weekday (Sunday to Thursday) at least two days ahead.
create temp table job_dates as
select row_number() over (order by d)::integer as k, d
from (select (now() at time zone 'Africa/Cairo')::date + n as d from generate_series(2, 13) n) days
where extract(dow from d) between 0 and 4;
create function pg_temp.wd(k integer) returns date language sql stable as $$
  select d from pg_temp.job_dates where job_dates.k = wd.k
$$;
create function pg_temp.window_last() returns date language sql stable as $$
  select (now() at time zone 'Africa/Cairo')::date + public.ride_window_days() - 1
$$;

-- Boundary series S7: its departure minute M is the next whole minute after
-- the transaction start, so M > now(); the file sleeps past M before the
-- first run, so M <= clock_timestamp() at every insert. On a Friday or
-- Saturday (Cairo) M's date is no weekday and the case is satisfied trivially.
create temp table job_boundary as
select date_trunc('minute', now()) + interval '1 minute' as m;
create function pg_temp.m() returns timestamptz language sql stable as $$
  select m from pg_temp.job_boundary
$$;
create function pg_temp.m_date() returns date language sql stable as $$
  select (pg_temp.m() at time zone 'Africa/Cairo')::date
$$;

-- Series: 1 S1 (owner 1, route 16 a_to_b 08:00), 2 S2 (owner 1, route 16 a_to_b 10:00),
-- 3 S3 once (owner 1, route 16 a_to_b 10:30 on wd[2], conflicts with S2's wd[2]),
-- 4 S4 (owner 2, route 17 a_to_b 12:00), 5 S5 once (owner 2, route 16 a_to_b 12:00 on wd[2]),
-- 6 S6 once (owner 2, route 17 b_to_a 12:15 on wd[2]), 7 S7 boundary (owner 1, route 17
-- a_to_b at M), 8 S8 stopped (owner 1, route 16 b_to_a 15:00), 9 S9 (owner 3, 18:00).
create temp table job_series(n integer primary key, owner_n integer, route_n integer,
  direction text, departure time, repeat text, first_date date, published_date date);
insert into pg_temp.job_series values
  (1, 1, 16, 'a_to_b', '08:00', 'weekdays', pg_temp.wd(1), pg_temp.wd(1)),
  (2, 1, 16, 'a_to_b', '10:00', 'weekdays', pg_temp.wd(1), pg_temp.wd(1)),
  (3, 1, 16, 'a_to_b', '10:30', 'once', pg_temp.wd(2), pg_temp.wd(2)),
  (4, 2, 17, 'a_to_b', '12:00', 'weekdays', pg_temp.wd(1), pg_temp.wd(1)),
  (5, 2, 16, 'a_to_b', '12:00', 'once', pg_temp.wd(2), pg_temp.wd(2)),
  (6, 2, 17, 'b_to_a', '12:15', 'once', pg_temp.wd(2), pg_temp.wd(2)),
  (7, 1, 17, 'a_to_b', (pg_temp.m() at time zone 'Africa/Cairo')::time, 'weekdays',
    pg_temp.m_date(), pg_temp.wd(4)),
  (8, 1, 16, 'b_to_a', '15:00', 'weekdays', pg_temp.wd(1), pg_temp.wd(1)),
  (9, 3, 16, 'a_to_b', '18:00', 'weekdays', pg_temp.wd(1), pg_temp.wd(1));

insert into public.ride_series(id, owner_id, request_id, route_id, direction, first_date,
  departure_time, flex_minutes, seats_offered, repeat, published_ride_id, published_ride_count)
select pg_temp.job_id(100 + n), pg_temp.job_id(owner_n), pg_temp.job_id(200 + n), pg_temp.job_id(route_n),
  direction, first_date, departure, 0, 3, repeat, pg_temp.job_id(300 + n), 1
from pg_temp.job_series;
insert into public.rides(id, series_id, owner_id, route_id, direction, ride_date, departs_at,
  seats_offered, share_code)
select pg_temp.job_id(300 + n), pg_temp.job_id(100 + n), pg_temp.job_id(owner_n), pg_temp.job_id(route_n),
  direction, published_date, (published_date + departure) at time zone 'Africa/Cairo', 3,
  'JB' || lpad(n::text, 6, '0')
from pg_temp.job_series;
-- S1's wd[3] was cancelled by its owner and must never be recreated.
insert into public.rides(id, series_id, owner_id, route_id, direction, ride_date, departs_at,
  seats_offered, share_code, status, cancelled_at)
values (pg_temp.job_id(399), pg_temp.job_id(101), pg_temp.job_id(1), pg_temp.job_id(16), 'a_to_b',
  pg_temp.wd(3), (pg_temp.wd(3) + time '08:00') at time zone 'Africa/Cairo', 3, 'JB000099',
  'cancelled', now());
update public.ride_series set status = 'cancelled', cancelled_at = now() where id = pg_temp.job_id(108);
update public.rides set status = 'cancelled', cancelled_at = now() where id = pg_temp.job_id(308);
set constraints all immediate;

-- The job writes no request, hold, cancellation or TAW-30 event (spec 8.3).
create temp table job_before as
select (select count(*) from public.seat_holds) as holds,
  (select count(*) from public.seat_requests) as requests,
  (select count(*) from public.cancellations) as cancellations,
  (select count(*) from public.pilot_events) as events,
  (select count(*) from public.rides) as rides;

select pg_sleep_until(pg_temp.m() + interval '200 milliseconds');

-- Each run's ride count is read by a later statement, after the run's inserts.
create temp table job_runs(run integer primary key, inserted integer not null, rides bigint);
insert into pg_temp.job_runs select 1, public.extend_weekday_series();
update pg_temp.job_runs set rides = (select count(*) from public.rides) where run = 1;

-- The first reader call (T3) follows the first run before any assertion.
create temp table job_reads(name text primary key, response jsonb);
create temp table job_target as
select id from public.rides where series_id = pg_temp.job_id(101) and ride_date = pg_temp.wd(2);
grant insert on pg_temp.job_reads to authenticated;
grant select on pg_temp.job_target to authenticated;
select pg_temp.job_claims(1);
set local role authenticated;
insert into pg_temp.job_reads
select 'owner-new-day', public.get_my_ride_status(t.id) from pg_temp.job_target t;
reset role;
select pg_temp.job_claims(null);

select is((select inserted::bigint from pg_temp.job_runs where run = 1),
  (select rides from pg_temp.job_runs where run = 1) - (select rides from pg_temp.job_before),
  'job:run:first-count the first run returns the number of rides it inserted');
select set_eq(
  $$select ride_date, departs_at, seats_offered::int, seats_taken::int, status, owner_id, route_id, direction
    from public.rides where series_id = pg_temp.job_id(101) and id not in (pg_temp.job_id(301), pg_temp.job_id(399))$$,
  $$select d as ride_date, (d + time '08:00') at time zone 'Africa/Cairo' as departs_at, 3 as seats_offered,
      0 as seats_taken, 'scheduled'::text as status, pg_temp.job_id(1) as owner_id,
      pg_temp.job_id(16) as route_id, 'a_to_b'::text as direction
    from generate_series(pg_temp.wd(1), pg_temp.window_last(), interval '1 day') g(t), lateral (select t::date as d) x
    where extract(dow from d) between 0 and 4 and d not in (pg_temp.wd(1), pg_temp.wd(3))$$,
  'job:insert:new-days every missing weekday of S1 in the window is inserted scheduled with seats_taken 0');
select ok((select holds = (select count(*) from public.seat_holds)
      and requests = (select count(*) from public.seat_requests)
      and cancellations = (select count(*) from public.cancellations)
      and events = (select count(*) from public.pilot_events) from pg_temp.job_before)
    and not exists (select from public.rides r
      where r.seats_taken <> coalesce((select sum(h.seats) from public.seat_holds h
        where h.ride_id = r.id and h.status = 'held'), 0)),
  'job:insert:no-hold the run writes no request hold cancellation or event and keeps the seat invariant');
select ok((select response from pg_temp.job_reads where name = 'owner-new-day') @>
    '{"is_owner":true,"day_state":"available","seats_left":3,"can_request":"own_ride",
      "requests":[],"owner":{"pending_count":0,"riders_count":0,"series_repeat":"weekdays","series_status":"active"}}'::jsonb,
  'job:reader:new-day the owner reads an inserted day as available with all seats left and no riders');
select ok((select count(*) = 1 and bool_and(status = 'cancelled' and id = pg_temp.job_id(399))
    from public.rides where series_id = pg_temp.job_id(101) and ride_date = pg_temp.wd(3)),
  'job:cancelled:not-recreated an owner-cancelled day stays the only cancelled row for its date');
select ok(not exists (select from public.rides where series_id = pg_temp.job_id(102) and ride_date = pg_temp.wd(2))
    and exists (select from public.rides where series_id = pg_temp.job_id(102) and ride_date = pg_temp.wd(4)),
  'job:f8:skipped a day within 60 minutes of the owner''s scheduled ride on the same route and direction is skipped');
select ok(exists (select from public.rides where series_id = pg_temp.job_id(104) and ride_date = pg_temp.wd(2)
    and seats_taken = 0 and status = 'scheduled'),
  'job:f37:other-route-direction rides on another route or direction within 60 minutes cause no skip');
select ok(pg_temp.m() > transaction_timestamp() and pg_temp.m() <= clock_timestamp()
    and (select departure_time from public.ride_series where id = pg_temp.job_id(107))
      = (pg_temp.m() at time zone 'Africa/Cairo')::time,
  'job:boundary:fixture the boundary departure lies after the transaction start and before the run');
select ok(not exists (select from public.rides where series_id = pg_temp.job_id(107) and ride_date = pg_temp.m_date()),
  'job:boundary:departed a day departing before the insert-time clock is not inserted, even after now()');
select ok(exists (select from public.rides where series_id = pg_temp.job_id(107)
    and ride_date = (select min(d) from generate_series(pg_temp.m_date() + 1, pg_temp.m_date() + 7, interval '1 day') g(t),
      lateral (select t::date as d) x where extract(dow from d) between 0 and 4)),
  'job:boundary:later-days the boundary series still gets its next weekday');
select ok((select count(*) = 1 from public.rides where series_id = pg_temp.job_id(108)),
  'job:stopped:no-days a stopped weekdays series gets no day');
select ok((select count(*) = 1 from public.rides where series_id = pg_temp.job_id(109)),
  'job:offerable:unverified-owner a series whose owner is not offerable gets no day');

-- F8 backfill: the conflicting once ride is cancelled (owner write, past time).
update public.rides set status = 'cancelled', cancelled_at = now() where id = pg_temp.job_id(303);
insert into pg_temp.job_runs select 2, public.extend_weekday_series();
update pg_temp.job_runs set rides = (select count(*) from public.rides) where run = 2;
insert into pg_temp.job_runs select 3, public.extend_weekday_series();
update pg_temp.job_runs set rides = (select count(*) from public.rides) where run = 3;
select ok((select inserted = 1 from pg_temp.job_runs where run = 2)
    and exists (select from public.rides where series_id = pg_temp.job_id(102) and ride_date = pg_temp.wd(2)
      and seats_taken = 0 and status = 'scheduled'
      and departs_at = (pg_temp.wd(2) + time '10:00') at time zone 'Africa/Cairo'),
  'job:f8:backfill the skipped day is inserted by the next run once the conflicting ride is cancelled');
select ok((select inserted = 0 from pg_temp.job_runs where run = 3)
    and (select rides from pg_temp.job_runs where run = 3) = (select rides from pg_temp.job_runs where run = 2),
  'job:run:idempotent a further run over unchanged rows inserts nothing');

select * from finish();
rollback;
