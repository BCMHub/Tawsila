begin;
set transaction isolation level read committed;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
-- Spec 13 item 11 and 3.5 (account deletion contract). 8 assertions.
-- Fixtures are built through the client writers so the rows have the shapes
-- the writers produce. Written by Claude under owner ruling R-5.
select plan(8);

set local "request.jwt.claim.sub" = '';
set local "request.jwt.claim.role" = '';
set local "request.jwt.claims" = '{}';

create function pg_temp.del_id(n integer) returns uuid language sql immutable strict as $$
  select ('a3090000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.del_claims(n integer) returns text language sql as $$
  select set_config('request.jwt.claims', case when n is null then '{}'
    else jsonb_build_object('sub', pg_temp.del_id(n), 'role', 'authenticated')::text end, true)
$$;

-- 1 and 2 owners; 3 and 4 riders with TAW-30 rows; 5 a rider with none.
insert into auth.users(id) select pg_temp.del_id(n) from generate_series(1, 5) n;
insert into public.communities(id, name) values (pg_temp.del_id(10), 'TAW-30 deletion');
update public.legal_documents set is_current = false where is_current;
insert into public.legal_documents(kind, version, is_current) values
  ('terms', 'taw30-deletion-v1', true), ('privacy', 'taw30-deletion-v1', true);
insert into public.car_types(id, code, name, passenger_seats)
values (pg_temp.del_id(11), 'taw30-deletion', 'TAW-30 deletion car type', 4);
insert into public.places(id, name) values
  (pg_temp.del_id(12), 'TAW-30 deletion origin'), (pg_temp.del_id(13), 'TAW-30 deletion destination');
insert into public.routes(id, place_a_id, place_b_id, duration_minutes)
values (pg_temp.del_id(14), pg_temp.del_id(12), pg_temp.del_id(13), 50);

do $$
begin
  for n in 1..5 loop
    perform pg_temp.del_claims(n);
    perform public.complete_profile(case when n <= 2 then 'Driver' else 'Rider' end, 'Fixture',
      pg_temp.del_id(10), case when n <= 2 then 'car_owner' else 'rider' end, true,
      'taw30-deletion-v1', 'taw30-deletion-v1');
  end loop;
  for n in 1..2 loop
    perform pg_temp.del_claims(n);
    perform public.submit_car(pg_temp.del_id(15 + n), null, 'Deletion brand', null, 'Deletion model',
      pg_temp.del_id(11), 2020, 'ب2' || n);
  end loop;
  perform pg_temp.del_claims(null);
  for n in 1..2 loop
    perform public.review_item(pg_temp.del_id(n), 'car_owner', 1, 'approved', null);
  end loop;
end
$$;
update public.accounts set phone_e164 = '+20100309000' || right(user_id::text, 1), phone_verified = true
where user_id in (select pg_temp.del_id(n) from generate_series(1, 5) n);

-- Series 20 (owner 1, the one deleted) and 30 (owner 2, survives), each with
-- days on the next three Cairo weekdays at least two days ahead.
create temp table del_days as
select (row_number() over (order by d))::integer as k, d
from (select (now() at time zone 'Africa/Cairo')::date + n as d from generate_series(2, 9) n) x
where extract(dow from d) between 0 and 4
order by d limit 3;
insert into public.ride_series(id, owner_id, request_id, route_id, direction, first_date,
  departure_time, flex_minutes, seats_offered, repeat, published_ride_id, published_ride_count)
select pg_temp.del_id(s), pg_temp.del_id(o), pg_temp.del_id(s + 1), pg_temp.del_id(14), 'a_to_b',
  (select min(d) from pg_temp.del_days), t, 0, 4, 'weekdays', pg_temp.del_id(s * 10 + 1), 3
from (values (20, 1, time '07:00'), (30, 2, time '09:00')) v(s, o, t);
insert into public.rides(id, series_id, owner_id, route_id, direction, ride_date, departs_at,
  seats_offered, share_code)
select pg_temp.del_id(s * 10 + k), pg_temp.del_id(s), pg_temp.del_id(o), pg_temp.del_id(14), 'a_to_b', d,
  (d + t) at time zone 'Africa/Cairo', 4, 'DN' || lpad((s * 10 + k)::text, 6, '0')
from pg_temp.del_days cross join (values (20, 1, time '07:00'), (30, 2, time '09:00')) v(s, o, t);
set constraints all immediate;

create function pg_temp.del_call(actor integer, statement text) returns jsonb language plpgsql as $$
declare response jsonb;
begin
  perform pg_temp.del_claims(actor);
  set local role authenticated;
  execute statement into response;
  reset role;
  perform pg_temp.del_claims(null);
  return response;
end
$$;
create function pg_temp.del_request(actor integer, client_n integer, ride integer, seats integer)
returns uuid language sql as $$
  select (pg_temp.del_call(actor, format(
    'select public.request_seat(%L::uuid, %L::uuid, %s, null::text, null::text)',
    pg_temp.del_id(client_n), pg_temp.del_id(ride), seats))->>'request_id')::uuid
$$;
create function pg_temp.del_decide(actor integer, request uuid, decision text) returns jsonb language sql as $$
  select pg_temp.del_call(actor, format('select public.decide_request(%L::uuid, %L)', request, decision))
$$;

-- Owner 1's series: rider 3 held + cancelled seats, rider 4 pending, an owner
-- one_day cancellation. Owner 2's series: rider 3 and rider 4 held seats.
create temp table del_req(slot integer primary key, id uuid not null);
insert into pg_temp.del_req values (1, pg_temp.del_request(3, 501, 201, 2));
insert into pg_temp.del_req values (2, pg_temp.del_request(3, 502, 202, 1));
insert into pg_temp.del_req values (3, pg_temp.del_request(4, 503, 201, 1));
insert into pg_temp.del_req values (4, pg_temp.del_request(4, 504, 203, 1));
insert into pg_temp.del_req values (5, pg_temp.del_request(3, 505, 301, 1));
insert into pg_temp.del_req values (6, pg_temp.del_request(4, 506, 302, 2));
create function pg_temp.q(slot integer) returns uuid language sql stable as $$
  select id from pg_temp.del_req where del_req.slot = q.slot
$$;
select pg_temp.del_decide(1, pg_temp.q(1), 'accept');
select pg_temp.del_decide(1, pg_temp.q(2), 'accept');
select pg_temp.del_decide(1, pg_temp.q(4), 'accept');
select pg_temp.del_decide(2, pg_temp.q(5), 'accept');
select pg_temp.del_decide(2, pg_temp.q(6), 'accept');
select pg_temp.del_call(3, format('select public.cancel_my_seat(%L::uuid, %L)', pg_temp.q(2), 'change_of_plans'));
select pg_temp.del_call(1, format('select public.cancel_my_ride(%L::uuid, %L, array[%L::uuid], %L)',
  pg_temp.del_id(20), 'one_day', pg_temp.del_id(203), 'car_not_available'));

create function pg_temp.del_state() returns jsonb language sql stable as $$
  select jsonb_build_object(
    'accounts', (select jsonb_agg(user_id order by user_id) from public.accounts
      where user_id in (select pg_temp.del_id(n) from generate_series(1, 5) n)),
    'series', (select jsonb_agg(to_jsonb(s) order by s.id) from public.ride_series s),
    'rides', (select jsonb_agg(to_jsonb(r) order by r.id) from public.rides r),
    'requests', (select jsonb_agg(to_jsonb(x) order by x.id) from public.seat_requests x),
    'holds', (select jsonb_agg(to_jsonb(h) order by h.id) from public.seat_holds h),
    'cancellations', (select jsonb_agg(to_jsonb(c) order by c.id) from public.cancellations c),
    'events', (select jsonb_agg(to_jsonb(e) order by e.id) from public.pilot_events e))
$$;
create function pg_temp.del_invariant() returns boolean language sql stable as $$
  select not exists (select from public.rides r
    where r.seats_taken <> coalesce((select sum(h.seats) from public.seat_holds h
      where h.ride_id = r.id and h.status = 'held'), 0) or r.seats_taken > r.seats_offered)
$$;
create temp table del_before as select pg_temp.del_state() as state;

-- Rider 3 made requests and cancelled as a rider; rider 4 made requests.
select throws_ok(format('delete from auth.users where id = %L', pg_temp.del_id(3)), '23503', null,
  'deletion:rider-with-cancellation deleting a rider who requested and cancelled fails on a foreign key');
select throws_ok(format('delete from auth.users where id = %L', pg_temp.del_id(4)), '23503', null,
  'deletion:rider-with-requests deleting a rider who requested fails on a foreign key');
select is(pg_temp.del_state(), (select state from pg_temp.del_before),
  'deletion:rider-unchanged the refused rider deletions changed nothing');
select lives_ok(format('delete from auth.users where id = %L', pg_temp.del_id(5)),
  'deletion:rider-without-rows a rider with no TAW-30 rows can still be deleted');

-- Owner deletion is maintenance-only and holds the expiry advisory lock (3.5).
create temp table del_owner_rows as
select (select array_agg(id order by id) from public.seat_requests where series_id = pg_temp.del_id(20)) as requests,
  (select array_agg(h.id order by h.id) from public.seat_holds h join public.rides r on r.id = h.ride_id
    where r.series_id = pg_temp.del_id(20)) as holds,
  (select array_agg(id order by id) from public.cancellations where series_id = pg_temp.del_id(20)) as cancellations,
  (select state from pg_temp.del_before) -> 'requests' as all_requests;
select pg_advisory_xact_lock(hashtext('taw30-expire'));
select lives_ok(format('delete from auth.users where id = %L', pg_temp.del_id(1)),
  'deletion:owner an owner who made no request or rider cancellation can be deleted');
select ok((select cardinality(requests) = 4 and cardinality(holds) = 3 and cardinality(cancellations) = 2
      from pg_temp.del_owner_rows)
    and not exists (select from public.ride_series where id = pg_temp.del_id(20))
    and not exists (select from public.accounts where user_id = pg_temp.del_id(1))
    and not exists (select from public.rides where owner_id = pg_temp.del_id(1))
    and not exists (select from public.seat_requests where id = any ((select requests from pg_temp.del_owner_rows)::uuid[]))
    and not exists (select from public.seat_holds where id = any ((select holds from pg_temp.del_owner_rows)::uuid[]))
    and not exists (select from public.cancellations where id = any ((select cancellations from pg_temp.del_owner_rows)::uuid[])),
  'deletion:owner-cascade the owner''s series took its requests, holds and cancellations with it');
select ok(exists (select from public.accounts where user_id = pg_temp.del_id(3))
    and exists (select from public.accounts where user_id = pg_temp.del_id(4))
    and (select count(*) = 2 from public.seat_requests where series_id = pg_temp.del_id(30) and status = 'accepted')
    and (select count(*) = 2 from public.seat_holds h join public.rides r on r.id = h.ride_id
      where r.series_id = pg_temp.del_id(30) and h.status = 'held'),
  'deletion:survivors the riders and the surviving owner''s requests and holds remain');
select ok(pg_temp.del_invariant(),
  'deletion:invariant every surviving ride keeps seats_taken equal to its held seats');

select * from finish();
rollback;
